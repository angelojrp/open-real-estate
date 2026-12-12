import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../src/auth/users.js";
import {
  type CatalogActor,
  canManageProperty,
  managedPropertiesFilter,
} from "../src/catalog/access.js";
import {
  createListing,
  findProperty,
  listProperties,
  listPublishedOffers,
  offerWhatsapp,
  publishOffer,
  setResponsibleMember,
} from "../src/catalog/catalog.js";
import type { PropertyInput } from "../src/catalog/forms.js";
import {
  offers,
  ownerReportLinks,
  properties,
  propertyOwners,
  propertyPhotos,
  teamMembers,
  users,
} from "../src/db/schema.js";
import { createMember, type MemberData } from "../src/site/team.js";
import {
  browse,
  type CookieJar,
  csrfToken,
  loginWithLink,
  type SeededBroker,
  type SeededUsers,
  seedBroker,
  seedUsers,
} from "./auth-helpers.js";
import { JPEG } from "./fixtures/images.js";
import { multipart } from "./fixtures/multipart.js";
import { createTestApp, resetAuthData, resetCatalogData } from "./helpers.js";

const property: PropertyInput = {
  type: "house",
  title: "Casa do corretor",
  description: "Casa de exemplo.",
  bedrooms: 2,
  bathrooms: 1,
  parkingSpaces: 1,
  builtArea: 90,
  landArea: null,
  cityCode: 2925303, // Porto Seguro (BA)
  city: "",
  neighborhoodId: null,
  reference: "",
  latitude: null,
  longitude: null,
  locationPrecision: "city",
};

/** Formulário do imóvel, como o navegador envia. */
const propertyForm = {
  type: "house",
  title: "Casa cadastrada pelo corretor",
  description: "Quintal amplo.",
  bedrooms: "3",
  bathrooms: "2",
  parkingSpaces: "1",
  builtArea: "120",
  landArea: "",
  state: "BA",
  cityCode: "2925303",
  neighborhoodId: "",
  reference: "",
  latitude: "",
  longitude: "",
  locationPrecision: "city",
};

const ana: MemberData = {
  name: "Ana Exemplo",
  role: "Vendas",
  creci: null,
  whatsapp: "5573999990001",
  instagram: null,
  isPublic: true,
};

describe("papel de corretor", async () => {
  const { app, db, mailer } = await createTestApp();
  let users_: SeededUsers;
  let bia: SeededBroker;
  let caio: SeededBroker;
  afterAll(async () => {
    await resetCatalogData(db);
    await app.close();
  });
  beforeEach(async () => {
    await resetCatalogData(db);
    await resetAuthData(db);
    mailer.messages.length = 0;
    users_ = await seedUsers(db);
    bia = await seedBroker(db, "Bia Corretora", "bia@imobiliaria-exemplo.test", "5573999991001");
    caio = await seedBroker(db, "Caio Corretor", "caio@imobiliaria-exemplo.test", "5573999991002");
  });

  /** Imóvel com uma oferta de venda em rascunho, gravado direto no banco. */
  async function listing(author: { userId: string; responsibleMemberId?: string | null }) {
    const id = await createListing(
      db,
      property,
      { purpose: "sale", priceCents: 30_000_000 },
      author,
    );
    const offer = (await findProperty(db, id))?.offers[0];
    if (!offer) throw new Error("sem oferta");
    return { id, offerId: offer.id };
  }

  async function post(jar: CookieJar, url: string, form: Record<string, string> = {}) {
    const csrf = await csrfToken(app, jar, "/painel/imoveis/novo");
    return browse(app, jar, { method: "POST", url, form: { _csrf: csrf, ...form } });
  }

  async function upload(jar: CookieJar, url: string, field: string) {
    const csrf = await csrfToken(app, jar, "/painel/imoveis/novo");
    const body = multipart({ _csrf: csrf }, [{ field, filename: "casa.jpg", data: JPEG }]);
    const response = await app.inject({
      method: "POST",
      url,
      headers: { cookie: jar.header(), "content-type": body.contentType },
      payload: body.payload,
    });
    jar.store(response);
    return response;
  }

  /** Estado gravado do imóvel e de tudo o que é dele, para conferir que nada mudou. */
  async function snapshot(id: string) {
    const [row] = await db.select().from(properties).where(eq(properties.id, id));
    const offerRows = await db.select().from(offers).where(eq(offers.propertyId, id));
    const photoRows = await db
      .select()
      .from(propertyPhotos)
      .where(eq(propertyPhotos.propertyId, id))
      .orderBy(asc(propertyPhotos.position));
    const ownerRows = await db
      .select()
      .from(propertyOwners)
      .where(eq(propertyOwners.propertyId, id));
    const reportRows = await db
      .select()
      .from(ownerReportLinks)
      .where(eq(ownerReportLinks.propertyId, id));
    return { row, offerRows, photoRows, ownerRows, reportRows };
  }

  describe("canManageProperty", () => {
    const broker: CatalogActor = { userId: "u-bia", role: "broker", memberId: "m-bia" };
    const cases: [
      string,
      CatalogActor,
      { createdByUserId: string | null; responsibleMemberId: string | null },
      boolean,
    ][] = [
      [
        "dono, imóvel de qualquer um",
        { userId: "u-dona", role: "owner", memberId: null },
        { createdByUserId: "u-caio", responsibleMemberId: "m-caio" },
        true,
      ],
      [
        "assistente, imóvel sem autor",
        { userId: "u-ass", role: "assistant", memberId: null },
        { createdByUserId: null, responsibleMemberId: null },
        true,
      ],
      [
        "corretor que cadastrou",
        broker,
        { createdByUserId: "u-bia", responsibleMemberId: "m-caio" },
        true,
      ],
      [
        "corretor responsável",
        broker,
        { createdByUserId: "u-dona", responsibleMemberId: "m-bia" },
        true,
      ],
      [
        "corretor de fora",
        broker,
        { createdByUserId: "u-caio", responsibleMemberId: "m-caio" },
        false,
      ],
      [
        "corretor e imóvel sem autor nem responsável",
        broker,
        { createdByUserId: null, responsibleMemberId: null },
        false,
      ],
      [
        "corretor sem pessoa na Equipe",
        { ...broker, memberId: null },
        { createdByUserId: "u-dona", responsibleMemberId: null },
        false,
      ],
    ];
    it.each(cases)("%s", (_label, actor, ownership, expected) => {
      expect(canManageProperty(actor, ownership)).toBe(expected);
    });

    it("a lista usa a mesma regra que a checagem", async () => {
      const own = await listing({ userId: bia.id });
      const responsible = await listing({
        userId: users_.owner.id,
        responsibleMemberId: bia.memberId,
      });
      await listing({ userId: caio.id, responsibleMemberId: caio.memberId });
      await listing({ userId: users_.owner.id });
      const actor: CatalogActor = { userId: bia.id, role: "broker", memberId: bia.memberId };

      const scoped = await listProperties(db, managedPropertiesFilter(actor));
      expect(scoped.map((item) => item.id).sort()).toEqual([own.id, responsible.id].sort());
      for (const item of await listProperties(db)) {
        expect(canManageProperty(actor, item)).toBe(scoped.some((s) => s.id === item.id));
      }
      // Cada imóvel traz só as próprias ofertas.
      expect(scoped.every((item) => item.offers.every((o) => o.propertyId === item.id))).toBe(true);
      expect(managedPropertiesFilter({ ...actor, role: "assistant" })).toBeUndefined();
    });
  });

  describe("convite", () => {
    it("o dono liga o acesso de corretor a uma pessoa da Equipe que já existe", async () => {
      const memberId = (await createMember(db, ana)) as string;
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      const page = await browse(app, owner, { url: "/painel/seguranca/usuarios/novo" });
      expect(page.body).toContain('name="role" value="broker"');
      expect(page.body).toContain(`<option value="${memberId}">Ana Exemplo</option>`);
      // Pessoa já ligada a outro acesso não aparece.
      expect(page.body).not.toContain(`<option value="${bia.memberId}">`);

      const csrf = await csrfToken(app, owner, "/painel/seguranca");
      const response = await browse(app, owner, {
        method: "POST",
        url: "/painel/seguranca/usuarios",
        form: {
          _csrf: csrf,
          name: "Ana Exemplo",
          email: "ana@imobiliaria-exemplo.test",
          role: "broker",
          memberId,
          whatsapp: "",
        },
      });
      expect(response.headers.location).toBe("/painel/seguranca/usuarios?aviso=convite-enviado");
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, "ana@imobiliaria-exemplo.test"));
      expect(user?.role).toBe("broker");
      const [member] = await db.select().from(teamMembers).where(eq(teamMembers.id, memberId));
      expect(member?.userId).toBe(user?.id);

      const list = await browse(app, owner, { url: "/painel/seguranca/usuarios" });
      expect(list.body).toContain("Corretor (Ana Exemplo na Equipe)");
    });

    it("o dono cria a pessoa da Equipe no próprio convite, com o WhatsApp", async () => {
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      const csrf = await csrfToken(app, owner, "/painel/seguranca");
      const invite = (form: Record<string, string>) =>
        browse(app, owner, {
          method: "POST",
          url: "/painel/seguranca/usuarios",
          form: {
            _csrf: csrf,
            name: "Davi Exemplo",
            email: "davi@imobiliaria-exemplo.test",
            role: "broker",
            ...form,
          },
        });

      const missing = await invite({ memberId: "", whatsapp: "" });
      expect(missing.statusCode).toBe(400);
      expect(missing.body).toContain("Informe o WhatsApp com DDD");
      // O que foi digitado continua na tela (#274).
      expect(missing.body).toContain('value="Davi Exemplo"');
      expect(missing.body).toContain('value="davi@imobiliaria-exemplo.test"');
      expect(missing.body).toContain('value="broker" checked');
      expect(
        await db.select().from(users).where(eq(users.email, "davi@imobiliaria-exemplo.test")),
      ).toEqual([]);

      const created = await invite({ memberId: "", whatsapp: "(73) 99999-1003" });
      expect(created.headers.location).toBe("/painel/seguranca/usuarios?aviso=convite-enviado");
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, "davi@imobiliaria-exemplo.test"));
      const [member] = await db
        .select()
        .from(teamMembers)
        .where(eq(teamMembers.userId, user?.id ?? ""));
      expect(member).toMatchObject({
        name: "Davi Exemplo",
        whatsapp: "5573999991003",
        isPublic: true,
      });
    });

    it("uma pessoa da Equipe tem no máximo um acesso", async () => {
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      const csrf = await csrfToken(app, owner, "/painel/seguranca");
      const response = await browse(app, owner, {
        method: "POST",
        url: "/painel/seguranca/usuarios",
        form: {
          _csrf: csrf,
          name: "Outra Pessoa",
          email: "outra@imobiliaria-exemplo.test",
          role: "broker",
          memberId: bia.memberId,
        },
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain("Essa pessoa já tem acesso ou saiu da Equipe.");
      // A transação desfaz o acesso criado.
      expect(
        await db.select().from(users).where(eq(users.email, "outra@imobiliaria-exemplo.test")),
      ).toEqual([]);
      const [member] = await db.select().from(teamMembers).where(eq(teamMembers.id, bia.memberId));
      expect(member?.userId).toBe(bia.id);
    });

    it("o convite de assistente e de dono continua igual, sem pessoa da Equipe", async () => {
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      const csrf = await csrfToken(app, owner, "/painel/seguranca");
      const before = await db.select().from(teamMembers);
      const response = await browse(app, owner, {
        method: "POST",
        url: "/painel/seguranca/usuarios",
        form: {
          _csrf: csrf,
          name: "Eva Exemplo",
          email: "eva@imobiliaria-exemplo.test",
          role: "assistant",
        },
      });
      expect(response.headers.location).toBe("/painel/seguranca/usuarios?aviso=convite-enviado");
      expect(await db.select().from(teamMembers)).toHaveLength(before.length);
    });

    it("o corretor não dá acesso a ninguém nem remove acessos", async () => {
      const jar = await loginWithLink(app, mailer, bia.email);
      const page = await browse(app, jar, { url: "/painel/seguranca" });
      expect(page.statusCode).toBe(200);
      expect(page.body).not.toContain("Dar acesso");
      const invite = await post(jar, "/painel/seguranca/usuarios", {
        name: "Intrusa",
        email: "intrusa@imobiliaria-exemplo.test",
        role: "owner",
      });
      expect(invite.statusCode).toBe(403);
      const remove = await post(jar, `/painel/seguranca/usuarios/${users_.owner.id}/remover`);
      expect(remove.statusCode).toBe(403);
    });
  });

  describe("escopo do catálogo", () => {
    it("a lista, os filtros e os contadores mostram só os imóveis do corretor", async () => {
      const own = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      const responsible = await listing({
        userId: users_.owner.id,
        responsibleMemberId: bia.memberId,
      });
      const foreign = await listing({ userId: caio.id, responsibleMemberId: caio.memberId });
      await publishOffer(db, own.id, own.offerId);
      await publishOffer(db, foreign.id, foreign.offerId);
      await db.update(properties).set({ title: "Casa da Bia" }).where(eq(properties.id, own.id));
      await db
        .update(properties)
        .set({ title: "Casa sob responsabilidade da Bia" })
        .where(eq(properties.id, responsible.id));
      await db
        .update(properties)
        .set({ title: "Casa do Caio" })
        .where(eq(properties.id, foreign.id));

      const jar = await loginWithLink(app, mailer, bia.email);
      const list = await browse(app, jar, { url: "/painel/imoveis" });
      expect(list.statusCode).toBe(200);
      expect(list.body).toContain("Casa da Bia");
      expect(list.body).toContain("Casa sob responsabilidade da Bia");
      expect(list.body).not.toContain("Casa do Caio");
      expect(list.body).not.toContain(foreign.id);

      const published = await browse(app, jar, { url: "/painel/imoveis?situacao=publicadas" });
      expect(published.body).toContain("Casa da Bia");
      expect(published.body).not.toContain("Casa do Caio");

      // A busca (#255) olha só os imóveis do corretor, inclusive pelo código.
      const found = await browse(app, jar, { url: "/painel/imoveis?q=casa" });
      expect(found.body).toContain("Casa da Bia");
      expect(found.body).not.toContain("Casa do Caio");
      const byCode = await browse(app, jar, {
        url: `/painel/imoveis?q=${foreign.id.slice(0, 8)}`,
      });
      expect(byCode.body).toContain("Nenhum imóvel para");
      expect(byCode.body).not.toContain("Casa do Caio");

      const home = await browse(app, jar, { url: "/painel" });
      const stats = [...home.body.matchAll(/<b class="num">(\d+)<\/b>/g)].map((m) => m[1]);
      // Uma publicada (a da Bia), uma em rascunho; a publicada do Caio fica de fora.
      expect(stats).toEqual(["1", "1", "0"]);
    });

    it("o corretor sem imóveis vê a lista vazia", async () => {
      await listing({ userId: caio.id, responsibleMemberId: caio.memberId });
      const jar = await loginWithLink(app, mailer, bia.email);
      const list = await browse(app, jar, { url: "/painel/imoveis" });
      expect(list.body).toContain("Nenhum imóvel seu ainda.");
    });

    it("ao cadastrar, o corretor vira o autor e o responsável", async () => {
      const jar = await loginWithLink(app, mailer, bia.email);
      const response = await post(jar, "/painel/imoveis", {
        ...propertyForm,
        purpose: "sale",
        price: "300.000",
      });
      expect(response.statusCode).toBe(303);
      const id = String(response.headers.location).match(/imoveis\/([0-9a-f-]{36})\//)?.[1] ?? "";
      const saved = await findProperty(db, id);
      expect(saved).toMatchObject({ createdByUserId: bia.id, responsibleMemberId: bia.memberId });

      const page = await browse(app, jar, { url: `/painel/imoveis/${id}` });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain("Responsável: Bia Corretora.");
      expect(page.body).not.toContain('name="memberId"');
      expect(page.body).not.toContain("Configurar os campos de cada tipo");
    });

    it("o dono e o assistente registram a autoria e não viram responsáveis", async () => {
      const jar = await loginWithLink(app, mailer, users_.assistant.email);
      const response = await post(jar, "/painel/imoveis", {
        ...propertyForm,
        purpose: "rent",
        price: "2.000",
      });
      const id = String(response.headers.location).match(/imoveis\/([0-9a-f-]{36})\//)?.[1] ?? "";
      expect(await findProperty(db, id)).toMatchObject({
        createdByUserId: users_.assistant.id,
        responsibleMemberId: null,
      });
    });

    it("o corretor não troca o responsável, nem enviando o formulário à mão", async () => {
      const own = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      const jar = await loginWithLink(app, mailer, bia.email);
      for (const memberId of [caio.memberId, ""]) {
        const response = await post(jar, `/painel/imoveis/${own.id}/responsavel`, { memberId });
        expect(response.statusCode).toBe(403);
      }
      // Campo a mais no formulário do imóvel é descartado pela validação (removeAdditional).
      const edit = await post(jar, `/painel/imoveis/${own.id}/dados`, {
        ...propertyForm,
        responsibleMemberId: caio.memberId,
      });
      expect(edit.statusCode).toBe(303);
      expect((await findProperty(db, own.id))?.responsibleMemberId).toBe(bia.memberId);
    });

    it("o corretor não exclui imóveis: não há rota para isso", async () => {
      const own = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      const jar = await loginWithLink(app, mailer, bia.email);
      const page = await browse(app, jar, { url: `/painel/imoveis/${own.id}` });
      expect(page.body).not.toMatch(/imoveis\/[0-9a-f-]{36}\/(excluir|remover)"/);
      for (const path of ["remover", "excluir"]) {
        const response = await post(jar, `/painel/imoveis/${own.id}/${path}`);
        expect(response.statusCode).toBe(404);
      }
      expect(await findProperty(db, own.id)).not.toBeNull();
    });

    it("o corretor edita, publica, retira e confirma a disponibilidade dos próprios imóveis", async () => {
      const own = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      const jar = await loginWithLink(app, mailer, bia.email);
      const base = `/painel/imoveis/${own.id}`;
      expect(
        (await post(jar, `${base}/dados`, { ...propertyForm, title: "Título novo" })).headers
          .location,
      ).toBe(`${base}/dados?aviso=imovel-salvo`);
      expect((await post(jar, `${base}/ofertas/${own.offerId}/publicar`)).headers.location).toBe(
        `${base}?aviso=oferta-publicada`,
      );
      expect((await post(jar, `${base}/ofertas/${own.offerId}/disponivel`)).headers.location).toBe(
        `${base}?aviso=disponibilidade-confirmada`,
      );
      expect((await post(jar, `${base}/ofertas/${own.offerId}/retirar`)).headers.location).toBe(
        `${base}?aviso=oferta-retirada`,
      );
      expect((await upload(jar, `${base}/fotos`, "fotos")).headers.location).toBe(
        `${base}/fotos?aviso=fotos-adicionadas`,
      );
      expect((await post(jar, `${base}/localizacao`, propertyForm)).headers.location).toBe(
        `${base}/localizacao?aviso=localizacao-salva`,
      );
      expect((await findProperty(db, own.id))?.title).toBe("Título novo");
    });

    it("quando o responsável muda, o corretor antigo perde o acesso na requisição seguinte", async () => {
      const assigned = await listing({
        userId: users_.owner.id,
        responsibleMemberId: bia.memberId,
      });
      const authored = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      const jar = await loginWithLink(app, mailer, bia.email);
      expect((await browse(app, jar, { url: `/painel/imoveis/${assigned.id}` })).statusCode).toBe(
        200,
      );

      const owner = await loginWithLink(app, mailer, users_.owner.email);
      for (const id of [assigned.id, authored.id]) {
        const response = await post(owner, `/painel/imoveis/${id}/responsavel`, {
          memberId: caio.memberId,
        });
        expect(response.headers.location).toBe(`/painel/imoveis/${id}?aviso=responsavel-salvo`);
      }

      // Mesma sessão, requisição seguinte: sem acesso ao que só era dela por ser responsável...
      expect((await browse(app, jar, { url: `/painel/imoveis/${assigned.id}` })).statusCode).toBe(
        404,
      );
      // ... e com acesso ao que ela cadastrou.
      expect((await browse(app, jar, { url: `/painel/imoveis/${authored.id}` })).statusCode).toBe(
        200,
      );
      // O novo responsável passa a ver os dois.
      const caioJar = await loginWithLink(app, mailer, caio.email);
      for (const id of [assigned.id, authored.id]) {
        expect((await browse(app, caioJar, { url: `/painel/imoveis/${id}` })).statusCode).toBe(200);
      }
    });

    it("id fora do formato não pula a checagem (espaço no fim, maiúsculas)", async () => {
      const foreign = await listing({ userId: caio.id, responsibleMemberId: caio.memberId });
      const jar = await loginWithLink(app, mailer, bia.email);
      const urls = [
        `/painel/imoveis/${foreign.id}%20`,
        `/painel/imoveis/${foreign.id}%20/ofertas`,
        `/painel/imoveis/${foreign.id}%20/fotos`,
        `/painel/imoveis/${foreign.id.toUpperCase()}`,
      ];
      for (const url of urls) {
        for (const response of [
          await browse(app, jar, { url }),
          await post(jar, url, { purpose: "rent", price: "1.000" }),
        ]) {
          if (response.statusCode === 404 && !response.body.includes("Imóvel não encontrado")) {
            // Rota inexistente para o método (ex.: GET /ofertas): 404 do Fastify.
            continue;
          }
          expect(response.statusCode).toBe(404);
          expect(response.body).not.toContain(property.title);
        }
      }
      expect((await findProperty(db, foreign.id))?.offers).toHaveLength(1);
      // O dono e o assistente seguem como antes: o schema recusa o id e nada muda.
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      const page = await browse(app, owner, { url: `/painel/imoveis/${foreign.id}%20` });
      expect(page.statusCode).toBe(400);
    });

    it("imóveis antigos, sem autor nem responsável, ficam fora do escopo do corretor", async () => {
      const old = await listing({ userId: users_.owner.id });
      await db.update(properties).set({ createdByUserId: null }).where(eq(properties.id, old.id));
      const jar = await loginWithLink(app, mailer, bia.email);
      expect((await browse(app, jar, { url: `/painel/imoveis/${old.id}` })).statusCode).toBe(404);
      const assistant = await loginWithLink(app, mailer, users_.assistant.email);
      expect((await browse(app, assistant, { url: `/painel/imoveis/${old.id}` })).statusCode).toBe(
        200,
      );
    });
  });

  describe("acesso direto pela URL a imóvel de outro corretor", () => {
    /** Rotas do catálogo, das ofertas e das fotos com :id; o teste abaixo confere que estão todas aqui. */
    type Route = {
      method: "GET" | "POST";
      path: string;
      form?: Record<string, string>;
      upload?: string;
    };
    const routes: Route[] = [
      { method: "GET", path: "/painel/imoveis/:id" },
      { method: "GET", path: "/painel/imoveis/:id/preco" },
      { method: "GET", path: "/painel/imoveis/:id/dados" },
      { method: "GET", path: "/painel/imoveis/:id/fotos" },
      { method: "GET", path: "/painel/imoveis/:id/localizacao" },
      { method: "GET", path: "/painel/imoveis/:id/proprietario" },
      {
        method: "POST",
        path: "/painel/imoveis/:id/dados",
        form: { ...propertyForm, title: "Invadido" },
      },
      { method: "POST", path: "/painel/imoveis/:id/localizacao", form: propertyForm },
      { method: "POST", path: "/painel/imoveis/:id/midia", form: { videoUrl: "", tourUrl: "" } },
      {
        method: "POST",
        path: "/painel/imoveis/:id/ofertas",
        form: { purpose: "rent", price: "1.000" },
      },
      {
        method: "POST",
        path: "/painel/imoveis/:id/ofertas/:offerId",
        form: { price: "1,00", condoFee: "500" },
      },
      { method: "POST", path: "/painel/imoveis/:id/ofertas/:offerId/publicar" },
      { method: "POST", path: "/painel/imoveis/:id/ofertas/:offerId/retirar" },
      { method: "POST", path: "/painel/imoveis/:id/ofertas/:offerId/disponivel" },
      { method: "POST", path: "/painel/imoveis/:id/ofertas/:offerId/indisponivel" },
      { method: "GET", path: "/painel/imoveis/:id/ofertas/:offerId/indisponivel" },
      { method: "GET", path: "/painel/imoveis/:id/ofertas/:offerId/ficha" },
      { method: "GET", path: "/painel/imoveis/:id/ofertas/:offerId/qr.png" },
      { method: "GET", path: "/painel/imoveis/:id/ofertas/:offerId/qr.svg" },
      { method: "GET", path: "/painel/imoveis/:id/divulgar" },
      { method: "POST", path: "/painel/imoveis/:id/responsavel", form: { memberId: "" } },
      { method: "POST", path: "/painel/imoveis/:id/proprietario", form: { name: "Invasor" } },
      { method: "GET", path: "/painel/imoveis/:id/proprietario/apagar" },
      { method: "POST", path: "/painel/imoveis/:id/proprietario/apagar" },
      { method: "POST", path: "/painel/imoveis/:id/proprietario/relatorio" },
      { method: "GET", path: "/painel/imoveis/:id/proprietario/relatorio/revogar" },
      { method: "POST", path: "/painel/imoveis/:id/proprietario/relatorio/revogar" },
      { method: "POST", path: "/painel/imoveis/:id/fotos", upload: "fotos" },
      { method: "POST", path: "/painel/imoveis/:id/fotos/:photoId/substituir", upload: "foto" },
      { method: "GET", path: "/painel/imoveis/:id/fotos/:photoId/excluir" },
      { method: "POST", path: "/painel/imoveis/:id/fotos/:photoId/remover" },
      { method: "POST", path: "/painel/imoveis/:id/fotos/:photoId/principal" },
      { method: "POST", path: "/painel/imoveis/:id/fotos/:photoId/subir" },
      { method: "POST", path: "/painel/imoveis/:id/fotos/:photoId/descer" },
      { method: "GET", path: "/painel/imoveis/:id/fotos/:file" },
    ];

    it("a lista cobre todas as rotas registradas com o imóvel na URL", () => {
      // A árvore do printRoutes traz um trecho do caminho por linha; a indentação
      // diz de qual trecho ele continua.
      const registered = new Set<string>();
      const stack: string[] = [];
      for (const line of app.printRoutes({ commonPrefix: false }).split("\n")) {
        const at = line.indexOf("── ");
        if (at < 0) continue;
        const depth = Math.floor(at / 4);
        const match = line.slice(at + 3).match(/^(.*?)(?: \(([^)]+)\))?$/);
        stack.length = depth;
        stack[depth] = match?.[1] ?? "";
        const path = stack
          .join("")
          // Parâmetros no mesmo nó da árvore saem juntos ("/:photoId|:file").
          .replace(":photoId|:file/", ":photoId/")
          .replace(/:photoId\|:file$/, ":file");
        if (!match?.[2] || !path.startsWith("/painel/imoveis/:id")) continue;
        for (const method of match[2].split(", ")) {
          if (method !== "HEAD") registered.add(`${method} ${path}`);
        }
      }
      expect([...registered].sort()).toEqual(
        routes.map((route) => `${route.method} ${route.path}`).sort(),
      );
    });

    it.each(routes)("$method $path responde 404 e não muda nada", async (route) => {
      // Imóvel do Caio, com foto, e um da Bia para a prova de que a rota existe.
      const caioJar = await loginWithLink(app, mailer, caio.email);
      const foreign = await listing({ userId: caio.id, responsibleMemberId: caio.memberId });
      await upload(caioJar, `/painel/imoveis/${foreign.id}/fotos`, "fotos");
      const [photo] = await db
        .select()
        .from(propertyPhotos)
        .where(eq(propertyPhotos.propertyId, foreign.id));
      if (!photo) throw new Error("sem foto");
      const url = route.path
        .replace(":id", foreign.id)
        .replace(":offerId", foreign.offerId)
        .replace(":photoId", photo.id)
        .replace(":file", photo.storageKey);
      const before = await snapshot(foreign.id);

      const jar = await loginWithLink(app, mailer, bia.email);
      const response =
        route.method === "GET"
          ? await browse(app, jar, { url })
          : route.upload
            ? await upload(jar, url, route.upload)
            : await post(jar, url, route.form);
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain(property.title);
      expect(await snapshot(foreign.id)).toEqual(before);

      // O imóvel que não existe recebe a mesma resposta: o 404 não revela nada.
      const missing = url.replace(foreign.id, randomUUID());
      const absent =
        route.method === "GET"
          ? await browse(app, jar, { url: missing })
          : route.upload
            ? await upload(jar, missing, route.upload)
            : await post(jar, missing, route.form);
      expect(absent.statusCode).toBe(404);
      // O token também vai no data-csrf do painel, para o script dos avisos no celular (#234).
      const withoutCsrf = (html: string) => html.replace(/(?:value|data-csrf)="[^"]+"/g, "");
      expect(withoutCsrf(absent.body)).toBe(withoutCsrf(response.body));

      // O dono do imóvel (o Caio) chega à mesma rota.
      const own =
        route.method === "GET"
          ? await browse(app, caioJar, { url })
          : route.upload
            ? await upload(caioJar, url, route.upload)
            : await post(caioJar, url, route.form);
      expect(own.statusCode).not.toBe(404);
    });
  });

  describe("áreas do dono", () => {
    it.each(["/painel/site", "/painel/site/equipe", "/painel/imoveis/campos", "/painel/email"])(
      "GET %s responde 403 ao corretor",
      async (url) => {
        const jar = await loginWithLink(app, mailer, bia.email);
        expect((await browse(app, jar, { url })).statusCode).toBe(403);
      },
    );

    it("o corretor não edita a própria pessoa pela tela da Equipe", async () => {
      const jar = await loginWithLink(app, mailer, bia.email);
      expect(
        (await browse(app, jar, { url: `/painel/site/equipe/${bia.memberId}` })).statusCode,
      ).toBe(403);
      const response = await post(jar, `/painel/site/equipe/${bia.memberId}/remover`);
      expect(response.statusCode).toBe(403);
    });

    it("Minha conta leva o corretor ao perfil, e o menu não tem as telas do dono", async () => {
      const jar = await loginWithLink(app, mailer, bia.email);
      const page = await browse(app, jar, { url: "/painel/seguranca" });
      expect(page.body).toContain("<span data-role>corretor</span>");
      expect(page.body).toContain('href="/painel/perfil"');
      for (const href of ["/painel/configuracoes", "/painel/google", "/painel/destinos"]) {
        expect(page.body).not.toContain(`href="${href}"`);
      }
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      expect((await browse(app, owner, { url: "/painel/seguranca" })).body).not.toContain(
        'href="/painel/perfil"',
      );
    });
  });

  describe("próprio perfil na Equipe", () => {
    it("o corretor muda o WhatsApp, e os anúncios dele passam a usá-lo", async () => {
      const own = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      await publishOffer(db, own.id, own.offerId);
      const jar = await loginWithLink(app, mailer, bia.email);
      const page = await browse(app, jar, { url: "/painel/perfil" });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain("Bia Corretora");
      expect(page.body).not.toContain('name="name"');
      expect(page.body).not.toContain('name="isPublic"');

      const response = await post(jar, "/painel/perfil", {
        whatsapp: "(73) 98888-7777",
        instagram: "https://instagram.com/bia.exemplo",
        creci: "12345-F",
      });
      expect(response.headers.location).toBe("/painel/perfil?aviso=perfil-salvo");
      const [member] = await db.select().from(teamMembers).where(eq(teamMembers.id, bia.memberId));
      expect(member).toMatchObject({
        name: "Bia Corretora",
        whatsapp: "5573988887777",
        creci: "12345-F",
        isPublic: true,
      });
      const [offer] = await listPublishedOffers(db);
      expect(offerWhatsapp(offer as never, "5573999990000")).toBe("5573988887777");
    });

    it("nome e visibilidade continuam com o dono, mesmo enviados à mão", async () => {
      const jar = await loginWithLink(app, mailer, bia.email);
      const response = await post(jar, "/painel/perfil", {
        whatsapp: "(73) 98888-7777",
        name: "Outro Nome",
        isPublic: "",
      });
      expect(response.statusCode).toBe(303);
      const [member] = await db.select().from(teamMembers).where(eq(teamMembers.id, bia.memberId));
      // Só o WhatsApp muda; os campos a mais são descartados pela validação.
      expect(member).toMatchObject({
        name: "Bia Corretora",
        whatsapp: "5573988887777",
        isPublic: true,
      });
    });

    it("WhatsApp inválido volta com a mensagem e nada muda", async () => {
      const jar = await loginWithLink(app, mailer, bia.email);
      const response = await post(jar, "/painel/perfil", { whatsapp: "123" });
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain("Informe o WhatsApp com DDD");
    });

    it("o corretor troca a própria foto e só vê a dele", async () => {
      const jar = await loginWithLink(app, mailer, bia.email);
      const saved = await upload(jar, "/painel/perfil/foto", "imagem");
      expect(saved.headers.location).toBe("/painel/perfil?aviso=foto-salva");
      const [member] = await db.select().from(teamMembers).where(eq(teamMembers.id, bia.memberId));
      const key = member?.photoKey ?? "";
      expect(key).not.toBe("");
      expect((await browse(app, jar, { url: `/painel/perfil/fotos/${key}` })).statusCode).toBe(200);

      // A foto do Caio não sai pelo perfil da Bia.
      const caioJar = await loginWithLink(app, mailer, caio.email);
      await upload(caioJar, "/painel/perfil/foto", "imagem");
      const [other] = await db.select().from(teamMembers).where(eq(teamMembers.id, caio.memberId));
      const otherUrl = `/painel/perfil/fotos/${other?.photoKey}`;
      expect((await browse(app, jar, { url: otherUrl })).statusCode).toBe(404);

      const removed = await post(jar, "/painel/perfil/foto/remover");
      expect(removed.headers.location).toBe("/painel/perfil?aviso=foto-removida");
    });

    it("dono e assistente não usam a tela do perfil do corretor", async () => {
      for (const email of [users_.owner.email, users_.assistant.email]) {
        const jar = await loginWithLink(app, mailer, email);
        expect((await browse(app, jar, { url: "/painel/perfil" })).statusCode).toBe(403);
      }
    });

    it("sem pessoa na Equipe, o corretor vê o aviso e mantém o que cadastrou", async () => {
      const own = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      await db.delete(teamMembers).where(eq(teamMembers.id, bia.memberId));
      const jar = await loginWithLink(app, mailer, bia.email);
      const page = await browse(app, jar, { url: "/painel/perfil" });
      expect(page.statusCode).toBe(404);
      expect(page.body).toContain("não está ligado a uma pessoa da Equipe");
      expect((await browse(app, jar, { url: `/painel/imoveis/${own.id}` })).statusCode).toBe(200);
    });
  });

  describe("remoção do acesso", () => {
    it("os imóveis continuam no catálogo e no site; o autor fica em branco", async () => {
      const own = await listing({ userId: bia.id, responsibleMemberId: bia.memberId });
      await publishOffer(db, own.id, own.offerId);
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      const response = await post(owner, `/painel/seguranca/usuarios/${bia.id}/remover`);
      expect(response.headers.location).toBe("/painel/seguranca/usuarios?aviso=usuario-removido");

      expect(await findProperty(db, own.id)).toMatchObject({
        createdByUserId: null,
        responsibleMemberId: bia.memberId,
      });
      const [member] = await db.select().from(teamMembers).where(eq(teamMembers.id, bia.memberId));
      expect(member?.userId).toBeNull();
      // A pessoa continua na Equipe e responsável: o anúncio segue com o WhatsApp dela.
      const [offer] = await listPublishedOffers(db);
      expect(offer?.responsible?.id).toBe(bia.memberId);
      expect((await app.inject({ url: `/imoveis/${own.id}` })).statusCode).toBe(200);
    });

    it("sempre resta um dono: o corretor não muda isso", async () => {
      const second = await createUser(db, {
        name: "Segundo Dono",
        email: "dono2@imobiliaria-exemplo.test",
        role: "owner",
      });
      const owner = await loginWithLink(app, mailer, users_.owner.email);
      await post(owner, `/painel/seguranca/usuarios/${second}/remover`);
      const self = await post(owner, `/painel/seguranca/usuarios/${users_.owner.id}/remover`);
      expect(self.headers.location).toBe("/painel/seguranca/usuarios?aviso=proprio-usuario");
      const owners = await db.select().from(users).where(eq(users.role, "owner"));
      expect(owners).toHaveLength(1);
    });
  });

  it("o assistente mantém todos os imóveis, inclusive os dos corretores", async () => {
    const foreign = await listing({ userId: caio.id, responsibleMemberId: caio.memberId });
    const jar = await loginWithLink(app, mailer, users_.assistant.email);
    const list = await browse(app, jar, { url: "/painel/imoveis" });
    expect(list.body).toContain(foreign.id);
    const memberId = (await createMember(db, ana)) as string;
    const response = await post(jar, `/painel/imoveis/${foreign.id}/responsavel`, { memberId });
    expect(response.headers.location).toBe(`/painel/imoveis/${foreign.id}?aviso=responsavel-salvo`);
    expect(await setResponsibleMember(db, foreign.id, null)).toBe("saved");
  });
});
