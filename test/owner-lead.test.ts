import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createListing, findProperty, publishOffer } from "../src/catalog/catalog.js";
import {
  countContacts,
  countNewContacts,
  listOpenContacts,
  monthSummary,
  purgeExpiredContacts,
} from "../src/contacts/contacts.js";
import { DISTRIBUTION_KEY } from "../src/contacts/distribution.js";
import { createGlobalCap, HONEYPOT_FIELD, signFormStamp } from "../src/contacts/form-guard.js";
import { eraseLink } from "../src/contacts/notify.js";
import {
  OWNER_LEAD_CONSENT_TEXT,
  OWNER_LEAD_PATH,
  type OwnerLeadRequest,
  ownerNotes,
} from "../src/contacts/owner-lead.js";
import { convertOwnerLead, saveOwnerLead } from "../src/contacts/owner-leads.js";
import {
  appSettings,
  contacts,
  neighborhoods,
  ownerLeads,
  properties,
  propertyOwners,
  teamMembers,
} from "../src/db/schema.js";
import { createManualConnection, revokeConnection } from "../src/marketplace/credentials.js";
import { createStorage } from "../src/media/storage.js";
import { OWNER_NOTES_MAX } from "../src/owners/model.js";
import { exportEntries } from "../src/portability/export.js";
import { createPortalKeys } from "../src/portals/keys.js";
import { identityRows, SITE_KEYS } from "../src/site/settings.js";
import {
  browse,
  CookieJar,
  csrfFrom,
  csrfToken,
  loginWithLink,
  nextAddress,
  type SeededBroker,
  type SeededUsers,
  seedBroker,
  seedUsers,
} from "./auth-helpers.js";
import { createTestApp, resetAuthData, resetCatalogData, seedNeighborhood } from "./helpers.js";

const PORTO_SEGURO = { ibgeCode: 2925303, name: "Porto Seguro", stateCode: "BA" };

const lead: OwnerLeadRequest = {
  purpose: "sale",
  propertyType: "house",
  city: PORTO_SEGURO,
  neighborhood: "Centro",
  area: 120,
  bedrooms: 3,
  name: "Olga Prado",
  phone: "5573988887777",
  email: "olga@exemplo.test",
  message: "Tem quintal.",
  origin: "direct",
};

const validForm = {
  finalidade: "vender",
  tipo: "house",
  uf: "BA",
  municipio: "2925303",
  bairro: "Centro",
  area: "120",
  quartos: "3",
  nome: "Olga Prado",
  telefone: "(73) 98888-7777",
  email: "",
  mensagem: "",
  consentimento: "sim",
};

/** Conversão sem bairro nem oferta. */
const NO_CHOICES = { neighborhoodId: null, offer: null };

describe("pedido do proprietário pelo site (#210)", async () => {
  const { app, db, mailer, config } = await createTestApp();
  const secret = config.AUTH_SECRET;
  let team: SeededUsers;
  let broker: SeededBroker;

  afterAll(async () => {
    await resetCatalogData(db);
    await app.close();
  });

  beforeEach(async () => {
    await resetCatalogData(db);
    await resetAuthData(db);
    mailer.messages.length = 0;
    await db
      .insert(appSettings)
      .values([
        ...identityRows({ name: "Imobiliária Exemplo", city: "Cidade Exemplo", color: "#1f5f8b" }),
        { key: SITE_KEYS.whatsapp, value: "5573999990000" },
      ]);
    team = await seedUsers(db);
    broker = await seedBroker(db);
  });

  /** Mensagens ao interessado: sem o aviso de contato novo a quem atende (#232). */
  const confirmations = () =>
    mailer.messages.filter((message) => !message.subject.startsWith("Novo pedido"));

  const allContacts = () => db.select().from(contacts);
  const ownerActor = () => ({ userId: team.owner.id, role: "owner" as const, memberId: null });
  const brokerActor = (memberId: string | null = broker.memberId) => ({
    userId: broker.id,
    role: "broker" as const,
    memberId,
  });
  const assign = (id: string, memberId: string) =>
    db.update(contacts).set({ assignedMemberId: memberId }).where(eq(contacts.id, id));

  /** Abre a página e envia o formulário; `path` é o envio ou a troca de municípios. */
  async function submit(
    form: Record<string, string>,
    { target = app, path = OWNER_LEAD_PATH, remoteAddress = nextAddress(), stampAge = 10_000 } = {},
  ) {
    const jar = new CookieJar();
    const page = await browse(target, jar, { url: OWNER_LEAD_PATH });
    return browse(target, jar, {
      method: "POST",
      url: path,
      form: {
        _csrf: csrfFrom(page.body),
        t: signFormStamp(secret, new Date(Date.now() - stampAge)),
        ...form,
      },
      remoteAddress,
    });
  }

  describe("formulário público", () => {
    it("fica no menu, no rodapé e no mapa do site, com o consentimento e sem terceiros", async () => {
      const home = await app.inject({ url: "/" });
      // Menu do cabeçalho (duas vezes: largo e celular) e rodapé.
      expect(home.body.split(`href="${OWNER_LEAD_PATH}"`)).toHaveLength(4);
      expect((await app.inject({ url: "/sitemap.xml" })).body).toContain(OWNER_LEAD_PATH);
      const page = await app.inject({ url: `${OWNER_LEAD_PATH}?o=qr` });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain(OWNER_LEAD_CONSENT_TEXT);
      expect(page.body).toContain("Não anote documentos, dados bancários");
      expect(page.body).toContain('name="origem" value="qr"');
      expect(page.body).toContain(`name="${HONEYPOT_FIELD}"`);
      expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(page.headers["cache-control"]).toBe("no-store");
    });

    it("grava o contato de captação com o consentimento versionado", async () => {
      const response = await submit({ ...validForm, origem: "qr", mensagem: "Tem quintal." });
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe(`${OWNER_LEAD_PATH}?pedido=enviado`);
      const [row, ...rest] = await allContacts();
      expect(rest).toHaveLength(0);
      expect(row).toMatchObject({
        offerId: null,
        kind: "owner",
        period: null,
        name: "Olga Prado",
        phone: "5573988887777",
        email: null,
        message: "Tem quintal.",
        origin: "qr",
        status: "new",
        consentVersion: "owner-lead-v1",
      });
      expect(await db.select().from(ownerLeads)).toEqual([
        {
          contactId: row?.id,
          purpose: "sale",
          propertyType: "house",
          cityCode: 2925303,
          neighborhood: "Centro",
          area: 120,
          bedrooms: 3,
        },
      ]);
      const sent = await app.inject({ url: `${OWNER_LEAD_PATH}?pedido=enviado` });
      expect(sent.body).toContain("Recebemos seu pedido");
      expect(sent.body).not.toContain('name="nome"');
    });

    it("sem o consentimento marcado, não grava nada e devolve o que foi digitado, escapado", async () => {
      const { consentimento: _consent, ...form } = validForm;
      const response = await submit({ ...form, nome: 'Olga "<b>' });
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain("Marque a autorização para enviarmos o pedido.");
      expect(response.body).not.toContain('"<b>');
      expect(await allContacts()).toHaveLength(0);
      expect(await db.select().from(ownerLeads)).toHaveLength(0);
    });

    it("recusa campos inválidos, com a mensagem de cada um", async () => {
      const response = await submit({
        ...validForm,
        finalidade: "doar",
        tipo: "barco",
        uf: "SP", // o município enviado é da Bahia
        bairro: " ",
        area: "grande",
        quartos: "-1",
        telefone: "8888-7777",
      });
      expect(response.statusCode).toBe(400);
      for (const message of [
        "Escolha entre vender, alugar e avaliar.",
        "Escolha o tipo do imóvel.",
        "Escolha o município na lista.",
        "Informe o bairro ou a localidade",
        "Informe a área em m²",
        "Informe de 0 a 99 quartos",
        "Informe um telefone com DDD",
      ]) {
        expect(response.body).toContain(message);
      }
      expect(await allContacts()).toHaveLength(0);
    });

    it("isca, carimbo rápido e falta de CSRF não gravam", async () => {
      const bait = await submit({ ...validForm, [HONEYPOT_FIELD]: "https://spam.test" });
      expect(bait.headers.location).toBe(`${OWNER_LEAD_PATH}?pedido=enviado`);
      const fast = await submit(validForm, { stampAge: 0 });
      expect(fast.statusCode).toBe(400);
      expect(fast.body).toContain("Confira os dados e envie de novo.");
      expect(fast.body).toContain('value="Olga Prado"');
      const forged = await app.inject({
        method: "POST",
        url: OWNER_LEAD_PATH,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams(validForm).toString(),
      });
      expect(forged.statusCode).toBe(403);
      expect(await allContacts()).toHaveLength(0);
    });

    it("troca a lista de municípios sem JavaScript, sem gravar, e responde a lista em JSON", async () => {
      const path = `${OWNER_LEAD_PATH}/municipios`;
      const page = await submit({ ...validForm, uf: "SP", municipio: "" }, { path });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain("Campinas");
      expect(page.body).toContain('value="Olga Prado"');
      expect(await allContacts()).toHaveLength(0);
      const list = await app.inject({ url: `${path}?uf=BA` });
      expect(list.json()).toContainEqual({ code: 2925303, name: "Porto Seguro" });
      expect((await app.inject({ url: `${path}?uf=bahia` })).statusCode).toBe(400);
    });

    it("limita os envios por IP e, no teto da hora, dá lugar ao WhatsApp", async () => {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 6; attempt++) {
        const form = { ...validForm, quartos: String(attempt) };
        statuses.push((await submit(form, { remoteAddress: "203.0.113.67" })).statusCode);
      }
      expect(statuses).toEqual([303, 303, 303, 303, 303, 429]);
      const capped = await createTestApp({}, { ownerLeadCap: createGlobalCap(1) });
      try {
        expect((await submit(validForm, { target: capped.app })).statusCode).toBe(303);
        const page = await capped.app.inject({ url: OWNER_LEAD_PATH });
        expect(page.body).toContain("Recebemos muitos pedidos pelo site nesta hora");
        expect(page.body).not.toContain('name="nome"');
      } finally {
        await capped.app.close();
      }
    });

    it("o mesmo pedido em 24 horas atualiza; outro imóvel ou outro e-mail é um pedido novo", async () => {
      const first = await saveOwnerLead(db, lead);
      const again = await saveOwnerLead(db, { ...lead, purpose: "rent", neighborhood: "CENTRO" });
      expect(again).toMatchObject({ id: first.id, outcome: "updated" });
      expect((await db.select().from(ownerLeads))[0]?.purpose).toBe("rent");
      expect((await saveOwnerLead(db, { ...lead, bedrooms: 2 })).outcome).toBe("created");
      expect((await saveOwnerLead(db, { ...lead, email: null })).outcome).toBe("created");
      expect(await allContacts()).toHaveLength(3);
    });

    it("não registra no log o que foi digitado", async () => {
      const lines: string[] = [];
      const logStream = new Writable({
        write(chunk, _encoding, done) {
          lines.push(String(chunk));
          done();
        },
      });
      const logged = await createTestApp({ LOG_LEVEL: "info" }, { logStream });
      try {
        const form = { ...validForm, nome: "Sentinela Log", bairro: "Sentinela Bairro" };
        expect((await submit(form, { target: logged.app })).statusCode).toBe(303);
        expect(lines.join("")).toContain(OWNER_LEAD_PATH);
        expect(lines.join("")).not.toMatch(/Sentinela|988887777/);
      } finally {
        await logged.app.close();
      }
    });
  });

  describe("confirmação por e-mail", () => {
    it("sai na hora, sem o texto livre, e o link apaga o pedido", async () => {
      const response = await submit({
        ...validForm,
        email: "olga@exemplo.test",
        bairro: "Bairro Livre",
        mensagem: "Mensagem livre",
      });
      expect(response.headers.location).toBe(`${OWNER_LEAD_PATH}?pedido=enviado-email`);
      await app.backgroundTasks.settled();
      const [message, ...rest] = confirmations();
      expect(rest).toHaveLength(0);
      expect(message?.to).toBe("olga@exemplo.test");
      expect(message?.subject).toContain("Recebemos seu pedido para vender o imóvel");
      expect(message?.text).toContain("Casa em Porto Seguro – BA");
      expect(`${message?.text}${message?.html}`).not.toMatch(/Bairro Livre|Mensagem livre/);

      const [row] = await allContacts();
      const link = new URL(eraseLink(config.BASE_URL, secret, row?.id ?? ""));
      expect(message?.text).toContain(link.href);
      const jar = new CookieJar();
      const url = `${link.pathname}${link.search}`;
      const page = await browse(app, jar, { url });
      expect(page.statusCode).toBe(200);
      expect(page.body).not.toContain("Olga");
      await browse(app, jar, { method: "POST", url, form: { _csrf: csrfFrom(page.body) } });
      expect((await allContacts())[0]).toMatchObject({ name: null, phone: null, email: null });
      expect(await db.select().from(ownerLeads)).toHaveLength(0);
    });
  });

  describe("painel", () => {
    it("segue o rodízio, e o corretor só vê a captação atribuída a ele", async () => {
      const unassigned = await saveOwnerLead(db, lead);
      expect(unassigned.assignedMemberId).toBeNull();
      await db.insert(appSettings).values({ key: DISTRIBUTION_KEY, value: "rotation" });
      await db.update(teamMembers).set({ inRotation: true });
      const assigned = await saveOwnerLead(db, { ...lead, name: "Rita Lima", bedrooms: 1 });
      expect(assigned.assignedMemberId).toBe(broker.memberId);

      const jar = await loginWithLink(app, mailer, broker.email);
      const list = await browse(app, jar, { url: "/painel/contatos" });
      expect(list.body).toContain("Rita Lima · captação");
      expect(list.body).not.toContain("Olga Prado");
      for (const path of ["", "/etapa", "/apagar"]) {
        const hidden = await browse(app, jar, { url: `/painel/contatos/${unassigned.id}${path}` });
        expect(hidden.statusCode, path).toBe(404);
      }
      // O contador do menu (#249) segue a mesma regra: um para o corretor, dois para o dono.
      expect(list.body).toContain(
        '<b class="pn-count" data-new-contacts>1<span class="sr-only"> contato novo</span></b>',
      );
      const ownerJar = await loginWithLink(app, mailer, team.owner.email);
      expect((await browse(app, ownerJar, { url: "/painel/agenda" })).body).toContain(
        '<b class="pn-count" data-new-contacts>2<span class="sr-only"> contatos novos</span></b>',
      );
      const noMember = await countNewContacts(db, brokerActor(null));
      expect(noMember).toBe(0);
      const convert = await browse(app, jar, {
        method: "POST",
        url: `/painel/contatos/${unassigned.id}/converter`,
        form: { _csrf: await csrfToken(app, jar, "/painel/seguranca") },
      });
      expect(convert.statusCode).toBe(404);
      expect(await db.select().from(properties)).toHaveLength(0);
      // Corretor sem pessoa na Equipe não vê nenhuma; o dono vê as duas.
      expect((await countContacts(db, brokerActor(null))).new).toBe(0);
      expect((await countContacts(db, ownerActor())).new).toBe(2);
      expect((await monthSummary(db, ownerActor())).total).toBe(2);
    });

    it("mostra o detalhe, aparece no quadro e no Início e fica fora do Marcar visita", async () => {
      const { id } = await saveOwnerLead(db, lead);
      const jar = await loginWithLink(app, mailer, team.assistant.email);
      const detail = await browse(app, jar, { url: `/painel/contatos/${id}` });
      expect(detail.body).toContain("Captação · quer vender");
      expect(detail.body).toContain("Casa · Centro, Porto Seguro – BA · 120 m² · 3 quartos");
      expect(detail.body).toContain("Converter em imóvel");
      expect(detail.body).not.toContain("Marcar visita");
      for (const url of ["/painel", "/painel/contatos?vista=etapas"]) {
        expect((await browse(app, jar, { url })).body, url).toContain("Olga Prado · captação");
      }
      const stage = await browse(app, jar, { url: `/painel/contatos/${id}/etapa?etapa=lost` });
      expect(stage.body).toContain("Fechou com outro corretor");
      expect(await listOpenContacts(db, ownerActor())).toHaveLength(0);
      const agenda = await browse(app, jar, { url: `/painel/agenda/nova?contato=${id}` });
      expect(agenda.statusCode).toBe(200);
      expect(agenda.body).not.toContain("Olga Prado");
    });

    it("converte em imóvel em rascunho e move o titular, sem duplicar", async () => {
      const neighborhoodId = await seedNeighborhood(db, "Centro");
      const { id } = await saveOwnerLead(db, { ...lead, neighborhood: "centro" });
      await assign(id, broker.memberId);
      const jar = await loginWithLink(app, mailer, broker.email);
      // A conferência (#274) já traz a finalidade e o bairro do pedido.
      const detail = await browse(app, jar, { url: `/painel/contatos/${id}/converter` });
      expect(detail.body).toContain('name="purpose" value="sale" checked');
      expect(detail.body).toContain(`<option value="${neighborhoodId}" selected`);
      expect(detail.body).not.toContain('name="newNeighborhood"');
      const convert = () =>
        browse(app, jar, {
          method: "POST",
          url: `/painel/contatos/${id}/converter`,
          form: { _csrf: csrfFrom(detail.body), purpose: "sale", price: "", neighborhoodId },
        });
      const response = await convert();
      expect(response.statusCode).toBe(303);
      const [property, ...others] = await db.select().from(properties);
      expect(others).toHaveLength(0);
      expect(response.headers.location).toBe(
        `/painel/imoveis/${property?.id}/preco?aviso=captacao`,
      );
      expect(property).toMatchObject({
        type: "house",
        title: "Casa com 3 quartos em Porto Seguro",
        bedrooms: 3,
        builtArea: 120,
        landArea: null,
        cityCode: 2925303,
        neighborhoodId,
        locationPrecision: "city",
        createdByUserId: broker.id,
        responsibleMemberId: broker.memberId,
      });
      expect(await db.select().from(propertyOwners)).toMatchObject([
        {
          propertyId: property?.id,
          name: "Olga Prado",
          phone: "5573988887777",
          email: "olga@exemplo.test",
          notes: "Pedido pelo site: quer vender.\nTem quintal.",
          authType: null,
        },
      ]);
      // O contato fica só para a contagem: os dados da pessoa estão num lugar só.
      expect((await allContacts())[0]).toMatchObject({
        name: null,
        phone: null,
        email: null,
        message: null,
        status: "closed",
        convertedPropertyId: property?.id,
      });
      expect(await db.select().from(ownerLeads)).toHaveLength(0);

      // O segundo clique e o endereço antigo levam ao mesmo imóvel.
      const again = await convert();
      expect(again.headers.location).toBe(`/painel/imoveis/${property?.id}`);
      const old = await browse(app, jar, { url: `/painel/contatos/${id}` });
      expect(old.headers.location).toBe(`/painel/imoveis/${property?.id}`);
      expect(await db.select().from(properties)).toHaveLength(1);

      const page = await browse(app, jar, { url: response.headers.location as string });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain("Rascunho criado, com o proprietário do pedido");
      expect(page.body).toContain("Nova oferta de");
      const ownerTab = await browse(app, jar, {
        url: `/painel/imoveis/${property?.id}/proprietario`,
      });
      expect(ownerTab.body).toContain('value="Olga Prado"');
      const drafts = await browse(app, jar, { url: "/painel/imoveis?situacao=rascunhos" });
      expect(drafts.body).toContain("Casa com 3 quartos em Porto Seguro");
      expect((await app.inject({ url: "/" })).body).not.toContain("Casa com 3 quartos");
    });

    it("a conferência cria a oferta e sugere o bairro parecido, sem perder o que foi informado", async () => {
      const neighborhoodId = await seedNeighborhood(db, "Jardim América");
      const other = await seedNeighborhood(db, "Centro", { cityCode: 2927705 });
      const { id } = await saveOwnerLead(db, {
        ...lead,
        purpose: "rent",
        neighborhood: "Jd. América",
      });
      const url = `/painel/contatos/${id}/converter`;
      const jar = await loginWithLink(app, mailer, team.owner.email);
      const page = await browse(app, jar, { url });
      expect(page.body).toContain('name="purpose" value="rent" checked');
      expect(page.body).toContain(`<option value="${neighborhoodId}" selected`);
      expect(page.body).toContain("Jd. América, Porto Seguro – BA");
      const send = (form: Record<string, string>) =>
        browse(app, jar, { method: "POST", url, form: { _csrf: csrfFrom(page.body), ...form } });

      for (const [form, message] of [
        [{ purpose: "rent", price: "abc", neighborhoodId }, "Informe o preço em reais"],
        [{ price: "2.500", neighborhoodId }, "Escolha venda, aluguel ou temporada."],
        [{ purpose: "rent", price: "", neighborhoodId: other }, "Escolha o bairro na lista."],
      ] as const) {
        const refused = await send(form);
        expect(refused.statusCode, message).toBe(400);
        expect(refused.body).toContain(message);
      }
      expect(await db.select().from(properties)).toHaveLength(0);
      expect((await allContacts())[0]?.name).toBe("Olga Prado");

      const response = await send({ purpose: "rent", price: "2.500", neighborhoodId });
      const [property] = await db.select().from(properties);
      expect(response.headers.location).toBe(
        `/painel/imoveis/${property?.id}/preco?aviso=captacao-oferta`,
      );
      expect(property).toMatchObject({ neighborhoodId, locationPrecision: "city" });
      expect((await findProperty(db, property?.id ?? ""))?.offers).toMatchObject([
        { purpose: "rent", priceCents: 250_000, status: "draft" },
      ]);
      const [owner] = await db.select().from(propertyOwners);
      expect(owner?.notes).toContain("quer alugar. Bairro informado: Jd. América.");
    });

    it("a conferência segue o acesso ao contato, e só o dono cria o bairro que falta", async () => {
      const { id } = await saveOwnerLead(db, { ...lead, neighborhood: "Vila Nova" });
      const url = `/painel/contatos/${id}/converter`;
      expect((await app.inject({ url })).headers.location).toContain("/entrar");
      const brokerJar = await loginWithLink(app, mailer, broker.email);
      expect((await browse(app, brokerJar, { url })).statusCode).toBe(404);
      const assistant = await loginWithLink(app, mailer, team.assistant.email);
      expect((await browse(app, assistant, { url })).body).not.toContain('name="newNeighborhood"');
      const jar = await loginWithLink(app, mailer, team.owner.email);
      const page = await browse(app, jar, { url });
      expect(page.body).toContain('name="newNeighborhood" value="Vila Nova"');
      await browse(app, jar, {
        method: "POST",
        url,
        form: { _csrf: csrfFrom(page.body), newNeighborhood: "Vila Nova" },
      });
      const [property] = await db.select().from(properties);
      const [area] = await db.select().from(neighborhoods);
      expect(area?.name).toBe("Vila Nova");
      expect(property?.neighborhoodId).toBe(area?.id);
    });

    it("dois cliques ao mesmo tempo criam um imóvel só", async () => {
      const { id } = await saveOwnerLead(db, lead);
      const results = await Promise.all([
        convertOwnerLead(db, ownerActor(), id, NO_CHOICES),
        convertOwnerLead(db, ownerActor(), id, NO_CHOICES),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await db.select().from(properties)).toHaveLength(1);
      expect(await db.select().from(propertyOwners)).toHaveLength(1);
    });

    it("o bairro fora da lista vai para as observações, que cabem no limite", async () => {
      const { id } = await saveOwnerLead(db, {
        ...lead,
        propertyType: "land",
        bedrooms: null,
        neighborhood: "b".repeat(100),
        message: "m".repeat(500),
      });
      const propertyId = await convertOwnerLead(db, ownerActor(), id, NO_CHOICES);
      const property = await findProperty(db, propertyId ?? "");
      expect(property).toMatchObject({
        title: "Terreno ou lote em Porto Seguro",
        landArea: 120,
        builtArea: null,
        neighborhoodId: null,
        neighborhood: "",
      });
      const [owner] = await db.select().from(propertyOwners);
      expect(owner?.notes).toContain(`Bairro informado: ${"b".repeat(100)}.`);
      const longest = ownerNotes("appraisal", "b".repeat(100), "m".repeat(500));
      expect(longest.length).toBeLessThanOrEqual(OWNER_NOTES_MAX);
    });

    it("pedido do anúncio não vira imóvel", async () => {
      const listing = await seedListing();
      const id = randomUUID();
      const now = new Date();
      await db.insert(contacts).values({
        id,
        offerId: listing.offerId,
        kind: "visit",
        period: "morning",
        name: "Ana Souza",
        phone: "5511900000000",
        origin: "qr",
        status: "new",
        consentVersion: "contact-v2",
        consentAt: now,
        createdAt: now,
        updatedAt: now,
      });
      expect(await convertOwnerLead(db, ownerActor(), id, NO_CHOICES)).toBeNull();
      expect((await allContacts())[0]?.name).toBe("Ana Souza");
    });

    it("apaga agora pelo painel", async () => {
      const { id } = await saveOwnerLead(db, lead);
      const jar = await loginWithLink(app, mailer, team.owner.email);
      const confirm = await browse(app, jar, { url: `/painel/contatos/${id}/apagar` });
      const response = await browse(app, jar, {
        method: "POST",
        url: `/painel/contatos/${id}/apagar`,
        form: { _csrf: csrfFrom(confirm.body) },
      });
      expect(response.headers.location).toBe("/painel/contatos?aviso=apagado");
      expect((await allContacts())[0]).toMatchObject({ name: null, phone: null, status: "lost" });
      expect(await db.select().from(ownerLeads)).toHaveLength(0);
    });
  });

  it("apaga no prazo o pedido não convertido, e mantém o proprietário do convertido", async () => {
    const now = new Date("2026-12-07T15:00:00Z");
    const closedAt = new Date("2026-06-06T15:00:00Z");
    const recent = new Date("2026-06-08T15:00:00Z");
    const converted = await saveOwnerLead(db, { ...lead, name: "Convertida" }, closedAt);
    await convertOwnerLead(db, ownerActor(), converted.id, NO_CHOICES, closedAt);
    const forgotten = await saveOwnerLead(db, { ...lead, bedrooms: 1 }, closedAt);
    const expired = await saveOwnerLead(db, { ...lead, bedrooms: 2 }, closedAt);
    const kept = await saveOwnerLead(db, { ...lead, bedrooms: 4 }, closedAt);
    for (const [id, date] of [
      [expired.id, closedAt],
      [kept.id, recent],
    ] as const) {
      await db
        .update(contacts)
        .set({ status: "lost", lostReason: "gave_up", closedAt: date })
        .where(eq(contacts.id, id));
    }
    expect(await purgeExpiredContacts(db, now)).toBe(2);
    const rows = new Map((await allContacts()).map((row) => [row.id, row]));
    expect(rows.get(forgotten.id)).toMatchObject({ name: null, lostReason: "no_reply" });
    expect(rows.get(expired.id)).toMatchObject({ name: null, lostReason: "gave_up" });
    expect(rows.get(kept.id)?.name).toBe("Olga Prado");
    expect((await db.select().from(ownerLeads)).map((row) => row.contactId)).toEqual([kept.id]);
    expect((await db.select().from(propertyOwners)).map((row) => row.name)).toEqual(["Convertida"]);
  });

  /** Imóvel publicado, no marketplace, para as respostas públicas terem conteúdo. */
  async function seedListing() {
    const neighborhoodId = await seedNeighborhood(db, "Centro");
    const id = await createListing(
      db,
      {
        type: "house",
        title: "Casa Exemplo",
        description: "Casa térrea.",
        bedrooms: 3,
        bathrooms: 2,
        parkingSpaces: 1,
        builtArea: 120,
        landArea: 300,
        cityCode: 2925303,
        city: "",
        neighborhoodId,
        reference: "",
        latitude: null,
        longitude: null,
        locationPrecision: "neighborhood",
      },
      { purpose: "sale", priceCents: 48_000_000 },
    );
    const offerId = (await findProperty(db, id))?.offers[0]?.id ?? "";
    await publishOffer(db, id, offerId);
    return { id, offerId };
  }

  it("nenhuma resposta pública mostra o pedido, antes ou depois da conversão (teste-sentinela)", async () => {
    const { id } = await seedListing();
    const connection = await createManualConnection(db, team.owner.id, "Portal Exemplo");
    if (connection === "limit") throw new Error("limite");
    const { token } = connection;
    const { shareOnMarketplace, shareOnPortals } = (await findProperty(db, id))?.offers[0] ?? {};
    expect([shareOnMarketplace, shareOnPortals]).toEqual([true, true]);
    const portals = createPortalKeys(secret, config.BASE_URL);
    const portal = await portals.add(db, team.owner.id, "Portal Exemplo");
    if (portal === "limit") throw new Error("limite");
    const feed = new URL(portal.url);
    const marker = "Sentinela210";
    const marked = {
      ...lead,
      name: `Nome ${marker}`,
      neighborhood: `Bairro ${marker}`,
      message: `Mensagem ${marker}`,
      email: "sentinela210@exemplo.test",
      phone: "5511987654321",
    };
    await saveOwnerLead(db, marked);
    const second = await saveOwnerLead(db, { ...marked, bedrooms: 7 });
    expect(await convertOwnerLead(db, ownerActor(), second.id, NO_CHOICES)).not.toBeNull();
    const [draft] = await db
      .select({ id: properties.id })
      .from(properties)
      .where(eq(properties.bedrooms, 7));

    const responses: [string, Record<string, string>?][] = [
      ["/"],
      ["/?local=Centro"],
      [`/?local=${marker}`],
      [`/imoveis/${id}`],
      [`/imoveis/${draft?.id}`],
      ["/bairros"],
      ["/bairros/centro"],
      ["/sitemap.xml"],
      ["/robots.txt"],
      [OWNER_LEAD_PATH],
      [`${OWNER_LEAD_PATH}?pedido=enviado`],
      ["/privacidade"],
      ["/contato"],
      ["/api/marketplace/v2/offers", { authorization: `Bearer ${token}` }],
      [`${feed.pathname}${feed.search}`],
    ];
    for (const [url, headers = {}] of responses) {
      const response = await app.inject({ url, headers });
      // A busca devolve ao campo o que a própria pessoa digitou na URL.
      const body = response.body.replaceAll(`value="${marker}"`, "");
      if (url !== `/?local=${marker}`) expect(body, url).not.toContain(marker);
      expect(body, url).not.toMatch(/Nome Sentinela|sentinela210|987654321/);
    }
    for (const url of ["/api/marketplace/v2/offers", `${feed.pathname}${feed.search}`]) {
      const headers = { authorization: `Bearer ${token}` };
      expect((await app.inject({ url, headers })).statusCode, url).toBe(200);
    }
    // O pacote de exportação leva o rascunho, mas nada do pedido nem do proprietário.
    for await (const entry of exportEntries(db, createStorage(config))) {
      expect(entry.data.toString(), entry.name).not.toMatch(/sentinela210|987654321/i);
    }
    await portals.disable(db, portal.id);
    await revokeConnection(db, connection.id);
  });

  it("explica o caso em /privacidade", async () => {
    const page = await app.inject({ url: "/privacidade" });
    expect(page.body).toContain("Pedido para anunciar ou avaliar um imóvel");
    expect(page.body).toContain("passam para o cadastro do proprietário");
  });
});
