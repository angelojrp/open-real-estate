import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { eq } from "drizzle-orm";
import jpeg from "jpeg-js";
import { Value } from "typebox/value";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  addOffer,
  createAttribute,
  createListing,
  findProperty,
  publishOffer,
  setOfferAvailability,
  setResponsibleMember,
  withdrawOffer,
} from "../src/catalog/catalog.js";
import type { PropertyInput } from "../src/catalog/forms.js";
import { noConditions } from "../src/catalog/model.js";
import {
  appSettings,
  marketplaceConnections,
  offers as offersTable,
  propertyAttributeValues,
  propertyPhotos,
} from "../src/db/schema.js";
import {
  FEED_RATE_LIMIT_PER_MINUTE,
  FEED_V2_DEFAULT_LIMIT,
  FEED_V2_LOOKUP_PATH,
  FEED_V2_MAX_LIMIT,
  FEED_V2_MAX_LOOKUP_IDS,
  FEED_V2_PATH,
  FEED_V2_VERSION,
  FeedCursor,
  FeedLookup,
  type FeedLookupData,
  FeedPage,
  type FeedPageData,
  FeedV2Error,
} from "../src/marketplace/contract.js";
import { bearerToken, hashToken } from "../src/marketplace/credentials.js";
import { decodeCursor, encodeCursor } from "../src/marketplace/cursor.js";
import { MAX_MARKETPLACE_CONNECTIONS } from "../src/marketplace/protocol.js";
import { createStorage } from "../src/media/storage.js";
import { VARIANT_MAX_PIXELS } from "../src/media/variants.js";
import { identityRows, SITE_KEYS } from "../src/site/settings.js";
import { createMember } from "../src/site/team.js";
import {
  browse,
  type CookieJar,
  csrfFrom,
  csrfToken,
  loginWithLink,
  type SeededUsers,
  seedBroker,
  seedUsers,
} from "./auth-helpers.js";
import {
  createTestApp,
  expectNoThirdPartyData,
  resetAuthData,
  resetCatalogData,
  seedNeighborhood,
  seedThirdPartyData,
  TEST_BASE_URL,
} from "./helpers.js";

const apartment: PropertyInput = {
  type: "apartment",
  title: "Apartamento de 3 quartos perto da praia",
  description: "Apartamento ventilado, com varanda e duas vagas, perto da praia.",
  bedrooms: 3,
  bathrooms: 2,
  parkingSpaces: 2,
  builtArea: 92.5,
  landArea: null,
  cityCode: 2925303, // Porto Seguro (BA)
  city: "",
  neighborhoodId: null,
  reference: "Rua Escondida, 123",
  latitude: "-16.443210",
  longitude: "-39.065430",
  locationPrecision: "neighborhood",
};

/** Lê a chave mostrada na página depois de conectar. */
function tokenFrom(html: string): string {
  const match = html.match(/value="(imobiliaria_aberta_feed_[A-Za-z0-9_-]{43})"/);
  if (!match?.[1]) throw new Error("Página sem a chave do feed.");
  return match[1];
}

describe("feed do marketplace", async () => {
  const logStream = new PassThrough();
  const log: string[] = [];
  logStream.on("data", (chunk) => log.push(String(chunk)));
  const { app, db, mailer, config } = await createTestApp({ LOG_LEVEL: "info" }, { logStream });
  const storage = createStorage(config);
  let users: SeededUsers;
  let owner: CookieJar;
  afterAll(() => app.close());

  beforeEach(async () => {
    await db.delete(marketplaceConnections);
    await resetCatalogData(db);
    await resetAuthData(db);
    mailer.messages.length = 0;
    users = await seedUsers(db);
    await db
      .insert(appSettings)
      .values([
        ...identityRows({ name: "Imobiliária Exemplo", city: "Porto Seguro", color: "#1f5f8b" }),
        { key: SITE_KEYS.whatsapp, value: "5573999990000" },
        { key: SITE_KEYS.creci, value: "J-00000" },
      ]);
    owner = await loginWithLink(app, mailer, users.owner.email);
  });

  const feed = (token?: string, headers: Record<string, string> = {}, query = "") =>
    app.inject({
      method: "GET",
      url: `${FEED_V2_PATH}${query}`,
      headers: token ? { authorization: `Bearer ${token}`, ...headers } : headers,
    });

  const page = (token: string, params: Record<string, string>) =>
    feed(token, {}, `?${new URLSearchParams(params)}`);

  const lookup = (token: string | undefined, ids: string) =>
    app.inject({
      method: "GET",
      url: `${FEED_V2_LOOKUP_PATH}?ids=${ids}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  async function connect(name = "Portal Exemplo", jar = owner): Promise<string> {
    const csrf = await csrfToken(app, jar, "/painel/destinos");
    const response = await browse(app, jar, {
      method: "POST",
      url: "/painel/marketplace/conectar",
      form: { _csrf: csrf, nome: name },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    return tokenFrom(response.body);
  }

  /** Id da conexão ativa com o nome. */
  async function connectionId(name: string): Promise<string> {
    const rows = await db.select().from(marketplaceConnections);
    const row = rows.find((item) => item.name === name && item.revokedAt === null);
    if (!row) throw new Error(`Sem a conexão ${name}.`);
    return row.id;
  }

  const disconnectUrl = (id: string) => `/painel/marketplace/conexoes/${id}/desligar`;

  async function post(jar: CookieJar, url: string, form: Record<string, string> = {}) {
    const csrf = await csrfToken(app, jar, "/painel/seguranca");
    return browse(app, jar, { method: "POST", url, form: { _csrf: csrf, ...form } });
  }

  /** Envia um formulário de escolha: as ofertas mostradas na tela e, delas, as marcadas. */
  async function choose(jar: CookieJar, url: string, shown: string[], marked: string[]) {
    const csrf = await csrfToken(app, jar, "/painel/seguranca");
    const form: [string, string][] = [
      ["_csrf", csrf],
      ...shown.map((id): [string, string] => ["oferta", id]),
      ...marked.map((id): [string, string] => ["enviar", id]),
    ];
    return browse(app, jar, { method: "POST", url, form });
  }

  /** Salva o ponto de partida: o que entra nos marketplaces novos. */
  const share = (jar: CookieJar, shown: string[], marked: string[]) =>
    choose(jar, "/painel/marketplace/ofertas", shown, marked);

  /** Salva a escolha de uma conexão, na tela dela (#400). */
  const shareWith = async (name: string, shown: string[], marked: string[]) =>
    choose(owner, `/painel/destinos/${await connectionId(name)}/ofertas`, shown, marked);

  /** Ofertas que a tela da conexão lista no filtro. */
  async function filtered(name: string, situacao: string): Promise<string[]> {
    const url = `/painel/destinos/${await connectionId(name)}?situacao=${situacao}`;
    const { body } = await browse(app, owner, { url });
    return [...body.matchAll(/data-offer="([^"]+)"/g)].map((match) => match[1] ?? "").sort();
  }

  /** Imóvel com a venda publicada; devolve o id do imóvel e das ofertas por finalidade. */
  async function seedListing(property: Partial<PropertyInput> = {}) {
    const neighborhoodId = await seedNeighborhood(db, "Centro");
    const id = await createListing(
      db,
      { ...apartment, neighborhoodId, ...property },
      {
        purpose: "sale",
        priceCents: 68_000_000,
        terms: {
          condoFeeCents: 65_000,
          iptuCents: 180_000,
          iptuPeriod: "year",
          conditions: { ...noConditions(), acceptsFinancing: true, acceptsPets: true },
        },
      },
    );
    const sale = (await findProperty(db, id))?.offers[0];
    if (!sale) throw new Error("oferta não criada");
    await publishOffer(db, id, sale.id);
    return { id, saleId: sale.id };
  }

  /** Uma página, conferida pelo schema. */
  async function readPage(token: string, params: Record<string, string> = {}) {
    const response = await page(token, params);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json() as FeedPageData;
    expect(Value.Check(FeedPage, body)).toBe(true);
    return body;
  }

  /**
   * Leitura completa: segue nextCursor até null e junta as ofertas, com o
   * bloco advertiser da última página. `between` roda entre duas páginas.
   */
  async function readFeed(
    token: string,
    { limit, between }: { limit?: number; between?: (index: number) => Promise<void> } = {},
  ) {
    const offers: FeedPageData["offers"] = [];
    let cursor: string | null = null;
    let last: FeedPageData | undefined;
    for (let index = 0; index < 1000; index++) {
      const params: Record<string, string> = {};
      if (limit !== undefined) params.limit = String(limit);
      if (cursor) params.cursor = cursor;
      last = await readPage(token, params);
      offers.push(...last.offers);
      cursor = last.nextCursor;
      if (!cursor) break;
      await between?.(index);
    }
    if (!last || cursor) throw new Error("Leitura sem fim.");
    return { ...last, offers };
  }

  async function readLookup(token: string, ids: string[]) {
    const response = await lookup(token, ids.join(","));
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json() as FeedLookupData;
    expect(Value.Check(FeedLookup, body)).toBe(true);
    return body;
  }

  describe("conexão", () => {
    it("começa desligada: sem chave ativa, o feed recusa", async () => {
      await seedListing();
      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain("Desconectado");
      expect(page.body).toContain("Gerar chave para copiar");
      expect(page.body).toContain(`0 de ${MAX_MARKETPLACE_CONNECTIONS} conexões.`);
      // O que entra num marketplace novo fica recolhido, antes mesmo de conectar.
      expect(page.body).toContain('data-starting-point="marketplace"');
      expect(page.body).toContain("Um marketplace novo começa enviando 1 oferta.");

      const response = await feed();
      expect(response.statusCode).toBe(401);
      expect(response.headers["www-authenticate"]).toContain("Bearer");
      expect(response.json()).toEqual({ error: "invalid_token" });
      expect(await db.select().from(marketplaceConnections)).toHaveLength(0);
    });

    it("a oferta tirada antes de conectar não vai na primeira leitura", async () => {
      const { saleId } = await seedListing();
      const { saleId: keptId } = await seedListing({ title: "Casa que continua" });
      const saved = await share(owner, [saleId, keptId], [keptId]);
      expect(saved.headers.location).toBe("/painel/destinos?aviso=salva");
      const { body } = await feed(await connect());
      expect(body).toContain(keptId);
      expect(body).not.toContain(saleId);
    });

    it("o dono conecta e recebe a chave uma vez; o banco guarda só o hash", async () => {
      const token = await connect();
      const [row] = await db.select().from(marketplaceConnections);
      expect(row?.tokenHash).toBe(hashToken(token));
      expect(JSON.stringify(row)).not.toContain(token);
      expect(row?.createdByUserId).toBe(users.owner.id);
      expect(row?.connectedVia).toBe("manual");
      expect(row?.name).toBe("Portal Exemplo");
      expect(row?.origin).toBeNull();

      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toContain("Ligado · ");
      expect(page.body).toContain("Portal Exemplo");
      expect(page.body).toContain(`1 de ${MAX_MARKETPLACE_CONNECTIONS} conexões.`);
      expect(page.body).toContain(`chave terminada em ${token.slice(-4)}`);
      expect(page.body).not.toContain(token);
      // A chave não vai para o log.
      expect(log.join("")).not.toContain(token);
    });

    it("não leva dados de terceiros (teste-sentinela do ADR-011)", async () => {
      const { id, saleId } = await seedListing();
      await seedThirdPartyData(db, { propertyId: id, offerId: saleId }, "Sentinela27");
      const response = await feed(await connect());
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(saleId);
      expectNoThirdPartyData(response.body, "Sentinela27");
    });

    it("entrega o feed com a chave e registra a consulta", async () => {
      await seedListing();
      const token = await connect();
      const body = await readFeed(token);
      expect(body.version).toBe(FEED_V2_VERSION);
      expect(body.offers).toHaveLength(1);
      const [row] = await db.select().from(marketplaceConnections);
      expect(row?.lastUsedAt).toBeInstanceOf(Date);
      expect(log.join("")).not.toContain(token);
    });

    it("recusa chave desconhecida, fora do formato e na URL", async () => {
      const token = await connect();
      const other = `imobiliaria_aberta_feed_${"A".repeat(43)}`;
      expect((await feed(other)).statusCode).toBe(401);
      expect((await feed(`ore_feed_${"A".repeat(43)}`)).statusCode).toBe(401);
      expect((await feed("abc")).statusCode).toBe(401);
      expect((await feed(undefined, { authorization: `Basic ${token}` })).statusCode).toBe(401);
      const inUrl = await app.inject({ method: "GET", url: `${FEED_V2_PATH}?token=${token}` });
      expect(inUrl.statusCode).toBe(401);
      const lookupInUrl = await app.inject({
        method: "GET",
        url: `${FEED_V2_LOOKUP_PATH}?ids=${randomUUID()}&token=${token}`,
      });
      expect(lookupInUrl.statusCode).toBe(401);
    });

    it("desligar invalida a chave na hora", async () => {
      await seedListing();
      const token = await connect();
      expect((await feed(token)).statusCode).toBe(200);
      const id = await connectionId("Portal Exemplo");

      const confirm = await browse(app, owner, { url: disconnectUrl(id) });
      expect(confirm.statusCode).toBe(200);
      expect(confirm.body).toContain("Desligar a conexão com Portal Exemplo?");
      const response = await post(owner, disconnectUrl(id));
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe("/painel/destinos?aviso=desligada");

      expect((await feed(token)).statusCode).toBe(401);
      const page = await browse(app, owner, { url: "/painel/destinos?aviso=desligada" });
      expect(page.body).toContain("Desconectado");
      expect(page.body).toContain("Conexão desligada.");

      const again = await post(owner, disconnectUrl(id));
      expect(again.headers.location).toBe("/painel/destinos?aviso=nao-conectada");
      const gone = await browse(app, owner, { url: disconnectUrl(id) });
      expect(gone.headers.location).toBe("/painel/destinos?aviso=nao-conectada");
      const unknown = await post(owner, disconnectUrl(randomUUID()));
      expect(unknown.headers.location).toBe("/painel/destinos?aviso=nao-conectada");
    });

    it("duas conexões leem ao mesmo tempo, e desligar uma não afeta a outra", async () => {
      await seedListing();
      const first = await connect("Portal Exemplo");
      const second = await connect("Vitrine Exemplo");
      expect(second).not.toBe(first);
      expect((await feed(first)).statusCode).toBe(200);
      expect((await feed(second)).statusCode).toBe(200);
      const rows = await db.select().from(marketplaceConnections);
      expect(rows.filter((row) => row.revokedAt === null)).toHaveLength(2);
      expect(rows.every((row) => row.lastUsedAt instanceof Date)).toBe(true);

      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toContain("Portal Exemplo");
      expect(page.body).toContain("Vitrine Exemplo");
      expect(page.body.match(/data-connection="/g)).toHaveLength(2);

      await post(owner, disconnectUrl(await connectionId("Portal Exemplo")));
      expect((await feed(first)).statusCode).toBe(401);
      expect((await feed(second)).statusCode).toBe(200);
    });

    it("a conexão manual precisa de nome", async () => {
      for (const name of ["", "   ", "\u0000\u200b"]) {
        const csrf = await csrfToken(app, owner, "/painel/destinos");
        const response = await browse(app, owner, {
          method: "POST",
          url: "/painel/marketplace/conectar",
          form: { _csrf: csrf, nome: name },
        });
        expect(response.statusCode).toBe(422);
        expect(response.body).toContain("Dê um nome à conexão");
        expect(response.body).not.toMatch(/imobiliaria_aberta_feed_/);
      }
      expect(await db.select().from(marketplaceConnections)).toHaveLength(0);
    });

    it(`aceita até ${MAX_MARKETPLACE_CONNECTIONS} conexões ativas`, async () => {
      for (let i = 1; i <= MAX_MARKETPLACE_CONNECTIONS; i++) await connect(`Portal ${i}`);
      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toContain("Limite de 10 conexões atingido");
      expect(page.body).not.toContain('action="/painel/marketplace/conectar"');

      const response = await post(owner, "/painel/marketplace/conectar", { nome: "Portal a mais" });
      expect(response.headers.location).toBe("/painel/destinos?aviso=limite");
      expect(await db.select().from(marketplaceConnections)).toHaveLength(
        MAX_MARKETPLACE_CONNECTIONS,
      );

      // Desligar uma abre a vaga.
      await post(owner, disconnectUrl(await connectionId("Portal 1")));
      expect((await feed(await connect("Portal a mais"))).statusCode).toBe(200);
    });

    it("a tela de Usuários mostra a conexão ao dono e revoga por ela", async () => {
      const token = await connect();
      const kept = await connect("Vitrine Exemplo");
      const id = await connectionId("Portal Exemplo");
      const page = await browse(app, owner, { url: "/painel/seguranca/usuarios" });
      expect(page.body).toContain("Marketplace");
      expect(page.body).toContain("Portal Exemplo");
      expect(page.body).toContain("Vitrine Exemplo");
      expect(page.body).toContain("Revogar acesso");
      expect(page.body).toContain(`data-confirm-action="${disconnectUrl(id)}"`);

      const assistant = await loginWithLink(app, mailer, users.assistant.email);
      const other = await browse(app, assistant, { url: "/painel/seguranca/usuarios" });
      expect(other.statusCode).toBe(403);
      expect(other.body).not.toContain("Revogar acesso");

      const csrf = csrfFrom(page.body);
      const response = await browse(app, owner, {
        method: "POST",
        url: disconnectUrl(id),
        form: { _csrf: csrf },
      });
      expect(response.statusCode).toBe(303);
      expect((await feed(token)).statusCode).toBe(401);
      expect((await feed(kept)).statusCode).toBe(200);
    });

    it("limita as consultas por chave", async () => {
      const token = await connect();
      for (let i = 0; i < FEED_RATE_LIMIT_PER_MINUTE; i++) {
        expect((await feed(token)).statusCode).toBe(200);
      }
      expect((await feed(token)).statusCode).toBe(429);
    });
  });

  describe("acesso à tela", () => {
    it("exige sessão", async () => {
      const response = await app.inject({ method: "GET", url: "/painel/destinos" });
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toMatch(/^\/entrar(\?|$)/);
    });

    it("é só do dono: assistente e corretor recebem 403", async () => {
      const { id, saleId } = await seedListing();
      await connect();
      const connection = await connectionId("Portal Exemplo");
      const assistant = await loginWithLink(app, mailer, users.assistant.email);
      const broker = await seedBroker(db);
      const brokerJar = await loginWithLink(app, mailer, broker.email);
      for (const jar of [assistant, brokerJar]) {
        expect((await browse(app, jar, { url: "/painel/destinos" })).statusCode).toBe(403);
        const create = await post(jar, "/painel/marketplace/conectar", { nome: "Portal Outro" });
        expect(create.statusCode).toBe(403);
        expect((await post(jar, disconnectUrl(connection))).statusCode).toBe(403);
        expect((await browse(app, jar, { url: disconnectUrl(connection) })).statusCode).toBe(403);
        expect((await share(jar, [saleId], [])).statusCode).toBe(403);
        const screen = `/painel/destinos/${connection}`;
        expect((await browse(app, jar, { url: screen })).statusCode).toBe(403);
        expect((await choose(jar, `${screen}/ofertas`, [saleId], [])).statusCode).toBe(403);
        const menu = await browse(app, jar, { url: "/painel" });
        expect(menu.body).not.toContain('href="/painel/marketplace"');
      }
      const rows = await db.select().from(marketplaceConnections);
      expect(rows.map((row) => [row.name, row.revokedAt])).toEqual([["Portal Exemplo", null]]);
      expect((await findProperty(db, id))?.offers[0]?.shareOnMarketplace).toBe(true);
    });

    it("recusa POST sem CSRF", async () => {
      const response = await browse(app, owner, {
        method: "POST",
        url: "/painel/marketplace/conectar",
        form: { nome: "Portal Exemplo" },
      });
      expect(response.statusCode).toBe(403);
      expect(await db.select().from(marketplaceConnections)).toHaveLength(0);
    });
  });

  describe("conteúdo", () => {
    it("só ofertas publicadas, disponíveis e divulgadas", async () => {
      const shown = await seedListing();
      expect(await addOffer(db, shown.id, { purpose: "rent", priceCents: 320_000 })).toBe("added");
      const rent = (await findProperty(db, shown.id))?.offers.find((o) => o.purpose === "rent");
      if (!rent) throw new Error("aluguel não criado");
      await publishOffer(db, shown.id, rent.id);
      const draft = await createListing(
        db,
        { ...apartment, title: "Rascunho" },
        { purpose: "sale", priceCents: 1_000_000 },
      );
      const withdrawn = await seedListing({ title: "Retirada" });
      await withdrawOffer(db, withdrawn.id, withdrawn.saleId);
      const unavailable = await seedListing({ title: "Indisponível" });
      await setOfferAvailability(db, unavailable.id, unavailable.saleId, false);
      const hidden = await seedListing({ title: "Não divulgada" });

      const token = await connect();
      const saved = await shareWith(
        "Portal Exemplo",
        [hidden.saleId, shown.saleId],
        [shown.saleId],
      );
      expect(saved.headers.location).toMatch(/^\/painel\/destinos\/[0-9a-f-]{36}\?aviso=salva$/);

      const body = await readFeed(token);
      expect(body.offers.map((offer) => offer.id).sort()).toEqual([shown.saleId, rent.id].sort());
      expect(body.offers.every((offer) => offer.propertyId === shown.id)).toBe(true);
      expect(JSON.stringify(body)).not.toContain(draft);

      expect(await filtered("Portal Exemplo", "no-feed")).toEqual([shown.saleId, rent.id].sort());
      expect(await filtered("Portal Exemplo", "fora")).toEqual([hidden.saleId]);
      expect(await filtered("Portal Exemplo", "indisponivel")).toHaveLength(3);

      // Voltar a divulgar devolve a oferta ao feed.
      await shareWith("Portal Exemplo", [hidden.saleId], [hidden.saleId]);
      const again = await readFeed(token);
      expect(again.offers.map((offer) => offer.id)).toContain(hidden.saleId);
    });

    it("leva os campos do contrato sem dados internos", async () => {
      const { id, saleId } = await seedListing();
      const now = new Date();
      await db.insert(propertyPhotos).values({
        id: randomUUID(),
        propertyId: id,
        storageKey: "0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c.jpg",
        format: "jpeg",
        width: 2048,
        height: 1365,
        byteSize: 1000,
        position: 1,
        createdAt: now,
        updatedAt: now,
      });
      const publicField = await createAttribute(db, {
        propertyType: "apartment",
        valueType: "number",
        label: "Distância da praia",
        unit: "m",
        isPublic: true,
      });
      const internalField = await createAttribute(db, {
        propertyType: "apartment",
        valueType: "text",
        label: "Chave com o porteiro",
        unit: "",
        isPublic: false,
      });
      await db.insert(propertyAttributeValues).values([
        { propertyId: id, attributeId: publicField, numberValue: 400, updatedAt: now },
        {
          propertyId: id,
          attributeId: internalField,
          textValue: "Senha do portão 4321",
          updatedAt: now,
        },
      ]);
      const memberId = await createMember(db, {
        name: "Corretora Exemplo",
        role: "Corretora",
        creci: "F-00000",
        whatsapp: "5573988880000",
        instagram: null,
        isPublic: true,
      });
      if (!memberId) throw new Error("pessoa não criada");
      await setResponsibleMember(db, id, memberId);

      const token = await connect();
      const body = await readFeed(token);
      expect(body.advertiser).toEqual({
        name: "Imobiliária Exemplo",
        url: `${TEST_BASE_URL}/`,
        creci: "J-00000",
        whatsapp: "5573999990000",
        email: null,
      });
      const [offer] = body.offers;
      expect(offer).toMatchObject({
        id: saleId,
        propertyId: id,
        url: `${TEST_BASE_URL}/imoveis/${id}?finalidade=sale`,
        purpose: "sale",
        priceCents: 68_000_000,
        currency: "BRL",
        condoFeeCents: 65_000,
        iptu: { amountCents: 180_000, period: "year" },
        // Animais é condição de aluguel: não vai na venda.
        conditions: ["acceptsFinancing"],
        property: { type: "apartment", bedrooms: 3, builtArea: 92.5, landArea: null },
        location: {
          precision: "neighborhood",
          cityCode: 2925303,
          city: "Porto Seguro",
          state: "BA",
          neighborhood: "Centro",
          // Guardados, mas não autorizados pela precisão.
          reference: null,
          latitude: null,
          longitude: null,
        },
        photos: [
          {
            url: `${TEST_BASE_URL}/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c.jpg`,
            position: 1,
            width: 2048,
            height: 1365,
            variants: [160, 480, 800, 1200, 1600].map((width) => ({
              url: `${TEST_BASE_URL}/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c-${width}.jpg`,
              width,
              height: { 160: 107, 480: 320, 800: 533, 1200: 800, 1600: 1066 }[width],
            })),
          },
        ],
        attributes: [{ label: "Distância da praia", value: 400, unit: "m" }],
        responsible: { name: "Corretora Exemplo", creci: "F-00000", whatsapp: "5573988880000" },
      });
      expect(offer?.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(offer?.availabilityCheckedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      const raw = JSON.stringify(body);
      for (const secret of [
        "Rua Escondida",
        "-16.44321",
        "Senha do portão",
        "Chave com o porteiro",
        users.owner.id,
        users.owner.email,
        "seoTitle",
        "createdByUserId",
      ]) {
        expect(raw).not.toContain(secret);
      }
    });

    it("informa as versões reduzidas das fotos, iguais às geradas e só enquanto a oferta está no ar (#387)", async () => {
      const { id, saleId } = await seedListing();
      const now = new Date();
      // Original real de 1000 × 667: gera 160, 480 e 800; 1200 e 1600 ampliariam.
      const width = 1000;
      const height = 667;
      const pixels = Buffer.alloc(width * height * 4, 200);
      const key = `${randomUUID()}.jpg`;
      await storage.put(key, jpeg.encode({ width, height, data: pixels }, 80).data);
      const row = (storageKey: string, w: number, h: number, position: number) => ({
        id: randomUUID(),
        propertyId: id,
        storageKey,
        format: "jpeg" as const,
        width: w,
        height: h,
        byteSize: 1000,
        position,
        createdAt: now,
        updatedAt: now,
      });
      // Acima de VARIANT_MAX_PIXELS a geração recusa; abaixo de 160 px não há o que reduzir.
      const huge = { width: 6000, height: Math.ceil(VARIANT_MAX_PIXELS / 6000) + 1 };
      await db
        .insert(propertyPhotos)
        .values([
          row(key, width, height, 1),
          row(`${randomUUID()}.jpg`, huge.width, huge.height, 2),
          row(`${randomUUID()}.png`, 150, 100, 3),
        ]);

      const token = await connect();
      const [offer] = (await readFeed(token)).offers;
      const [photo, big, small] = offer?.photos ?? [];
      const uuid = key.slice(0, 36);
      expect(photo?.variants).toEqual([
        { url: `${TEST_BASE_URL}/fotos/${uuid}-160.jpg`, width: 160, height: 107 },
        { url: `${TEST_BASE_URL}/fotos/${uuid}-480.jpg`, width: 480, height: 320 },
        { url: `${TEST_BASE_URL}/fotos/${uuid}-800.jpg`, width: 800, height: 534 },
      ]);
      expect(big).not.toHaveProperty("variants");
      expect(small).not.toHaveProperty("variants");
      // A busca por ids monta a mesma foto.
      const [found] = (await readLookup(token, [saleId])).offers;
      expect(found?.photos).toEqual(offer?.photos);

      // O declarado é igual ao gerado.
      for (const variant of photo?.variants ?? []) {
        const response = await app.inject({ url: new URL(variant.url).pathname });
        expect(response.statusCode).toBe(200);
        expect(response.headers["content-type"]).toContain("image/jpeg");
        const image = jpeg.decode(response.rawPayload);
        expect({ width: image.width, height: image.height }).toEqual({
          width: variant.width,
          height: variant.height,
        });
      }

      // Retirada a oferta, a variante some com a original.
      await withdrawOffer(db, id, saleId);
      for (const url of [photo?.url, ...(photo?.variants ?? []).map((v) => v.url)]) {
        const response = await app.inject({ url: new URL(url ?? "").pathname });
        expect(response.statusCode).toBe(404);
      }
    });

    it("mostra referência e ponto só com a precisão que os autoriza", async () => {
      await seedListing({ locationPrecision: "point" });
      const token = await connect();
      const [offer] = (await readFeed(token)).offers;
      expect(offer?.location).toMatchObject({
        precision: "point",
        reference: "Rua Escondida, 123",
        latitude: -16.44321,
        longitude: -39.06543,
      });
    });

    it("responsável oculto no site não vai para o feed", async () => {
      const { id } = await seedListing();
      const memberId = await createMember(db, {
        name: "Pessoa Oculta",
        role: "Corretora",
        creci: null,
        whatsapp: "5573977770000",
        instagram: null,
        isPublic: false,
      });
      if (!memberId) throw new Error("pessoa não criada");
      await setResponsibleMember(db, id, memberId);
      const token = await connect();
      const [offer] = (await readFeed(token)).offers;
      expect(offer?.responsible).toBeNull();
      expect(JSON.stringify(offer)).not.toContain("Pessoa Oculta");
    });
  });

  describe("leitura paginada", () => {
    /** Publica `count` imóveis com a venda divulgada; devolve os ids das ofertas. */
    async function seedMany(count: number): Promise<string[]> {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        ids.push((await seedListing({ title: `Imóvel ${i + 1} para o feed` })).saleId);
      }
      return ids;
    }

    const sorted = (ids: string[]) => [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    it("ler todas as páginas traz cada oferta divulgada uma vez, em ordem crescente de id", async () => {
      const ids = await seedMany(5);
      const hidden = await seedListing({ title: "Não divulgada" });
      const token = await connect();
      await shareWith("Portal Exemplo", [hidden.saleId], []);

      const first = await readPage(token, { limit: "2" });
      expect(first.offers).toHaveLength(2);
      expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(first.advertiser.name).toBe("Imobiliária Exemplo");
      expect(first.version).toBe(FEED_V2_VERSION);
      expect(first).toHaveProperty("installationVersion");

      const all = await readFeed(token, { limit: 2 });
      expect(all.offers.map((offer) => offer.id)).toEqual(sorted(ids));
      expect(all.offers.map((offer) => offer.id)).not.toContain(hidden.saleId);

      // Página do tamanho exato do que falta: a última já vem com nextCursor null.
      const exact = await readPage(token, { limit: "5" });
      expect(exact.offers).toHaveLength(5);
      expect(exact.nextCursor).toBeNull();
      // Sem limit, o padrão.
      const whole = await readPage(token);
      expect(whole.offers).toHaveLength(Math.min(5, FEED_V2_DEFAULT_LIMIT));
      expect(whole.nextCursor).toBeNull();
      // limit pode mudar de uma página para a outra.
      const next = await readPage(token, { limit: "1", cursor: first.nextCursor ?? "" });
      expect(next.offers.map((offer) => offer.id)).toEqual([sorted(ids)[2]]);
    });

    it("sem ofertas, a única página vem vazia e com nextCursor null", async () => {
      const token = await connect();
      const body = await readPage(token, { limit: "1" });
      expect(body.offers).toEqual([]);
      expect(body.nextCursor).toBeNull();
    });

    it("editar ou retirar ofertas entre duas páginas não pula nem repete as que continuam", async () => {
      const ids = sorted(await seedMany(6));
      const token = await connect();
      const [read, kept, withdrawn] = [ids[0], ids[3], ids[4]];
      if (!read || !kept || !withdrawn) throw new Error("ofertas não criadas");
      const later = new Date(Date.now() + 60_000);

      const all = await readFeed(token, {
        limit: 2,
        between: async (index) => {
          if (index !== 0) return;
          // Uma já entregue e uma por entregar mudam de preço e de data: na
          // ordem de publicação, as duas iriam para o começo da lista.
          for (const id of [read, kept]) {
            await db
              .update(offersTable)
              .set({ priceCents: 70_000_000, publishedAt: later, updatedAt: later })
              .where(eq(offersTable.id, id));
          }
          const [row] = await db.select().from(offersTable).where(eq(offersTable.id, withdrawn));
          if (!row) throw new Error("oferta sumiu");
          await withdrawOffer(db, row.propertyId, withdrawn);
        },
      });

      const got = all.offers.map((offer) => offer.id);
      expect(new Set(got).size).toBe(got.length);
      // Toda oferta que existiu do começo ao fim da leitura veio exatamente uma vez.
      expect(got).toEqual(ids.filter((id) => id !== withdrawn));
      expect(all.offers.find((offer) => offer.id === kept)?.priceCents).toBe(70_000_000);
    });

    it("recusa limit fora da faixa ou não inteiro com 400 invalid_request", async () => {
      await seedListing();
      const token = await connect();
      for (const limit of ["0", String(FEED_V2_MAX_LIMIT + 1), "abc", "1.5", "-1", "", "010"]) {
        const response = await page(token, { limit });
        expect(response.statusCode, limit).toBe(400);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(Value.Check(FeedV2Error, response.json())).toBe(true);
        expect(response.json().error).toBe("invalid_request");
      }
      const repeated = await feed(token, {}, "?limit=1&limit=2");
      expect(repeated.statusCode).toBe(400);
      expect((await page(token, { limit: String(FEED_V2_MAX_LIMIT) })).statusCode).toBe(200);
    });

    it("cursor fora do formato é invalid_request; adulterado ou de outra chave, invalid_cursor", async () => {
      const [id] = await seedMany(3);
      if (!id) throw new Error("oferta não criada");
      const token = await connect();
      const { nextCursor } = await readPage(token, { limit: "1" });
      if (!nextCursor) throw new Error("sem próxima página");

      for (const cursor of ["", "não+é/base64", "A".repeat(513), "abc=", "a.b"]) {
        const response = await page(token, { limit: "1", cursor });
        expect(response.statusCode, cursor).toBe(400);
        expect(response.json().error, cursor).toBe("invalid_request");
      }
      const flipped = `${nextCursor.slice(0, 10)}${nextCursor[10] === "A" ? "B" : "A"}${nextCursor.slice(11)}`;
      for (const cursor of [
        flipped,
        nextCursor.slice(0, -1),
        `${nextCursor}AA`,
        "ZXhlbXBsby1kZS1jdXJzb3Itb3BhY28",
        encodeCursor("outro-segredo-0123456789abcdef0123456789", id),
        Buffer.from(id).toString("base64url"),
      ]) {
        const response = await page(token, { limit: "1", cursor });
        expect(response.statusCode, cursor).toBe(400);
        expect(response.json()).toEqual({
          error: "invalid_cursor",
          error_description: "O cursor não vale mais. Recomece a leitura completa do início.",
        });
      }
      expect((await page(token, { limit: "1", cursor: nextCursor })).statusCode).toBe(200);
    });

    it("confere a chave antes do pedido: sem chave válida, 401 mesmo com cursor inválido", async () => {
      const response = await feed(undefined, {}, "?limit=0&cursor=!!!");
      expect(response.statusCode).toBe(401);
      expect(response.headers["www-authenticate"]).toContain("Bearer");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({ error: "invalid_token" });
    });

    it("o v1 não é mais servido", async () => {
      const token = await connect();
      const response = await app.inject({
        url: "/api/marketplace/v1/offers",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
    });
  });

  describe("busca por ids", () => {
    it("devolve só as ofertas divulgadas pedidas, em ordem crescente de id e uma vez cada", async () => {
      const a = await seedListing({ title: "Primeira" });
      const b = await seedListing({ title: "Segunda" });
      const withdrawn = await seedListing({ title: "Retirada" });
      const unavailable = await seedListing({ title: "Indisponível" });
      const hidden = await seedListing({ title: "Não divulgada" });
      const draft = await createListing(
        db,
        { ...apartment, title: "Rascunho" },
        { purpose: "sale", priceCents: 1_000_000 },
      );
      const draftOffer = (await findProperty(db, draft))?.offers[0]?.id;
      if (!draftOffer) throw new Error("rascunho sem oferta");
      const token = await connect();
      await shareWith("Portal Exemplo", [hidden.saleId], []);

      const before = await readLookup(token, [withdrawn.saleId]);
      expect(before.offers.map((offer) => offer.id)).toEqual([withdrawn.saleId]);
      await withdrawOffer(db, withdrawn.id, withdrawn.saleId);
      await setOfferAvailability(db, unavailable.id, unavailable.saleId, false);

      const asked = [
        b.saleId,
        withdrawn.saleId,
        unavailable.saleId,
        hidden.saleId,
        draftOffer,
        randomUUID(),
        a.saleId,
        b.saleId,
      ];
      const body = await readLookup(token, asked);
      const expected = [a.saleId, b.saleId].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
      expect(body.offers.map((offer) => offer.id)).toEqual(expected);
      expect(body.version).toBe(FEED_V2_VERSION);
      expect(body.advertiser.name).toBe("Imobiliária Exemplo");
      expect(body).not.toHaveProperty("nextCursor");

      // A mesma montagem da página: a oferta vem igual nas duas rotas.
      const feedOffers = (await readFeed(token)).offers;
      expect(body.offers).toEqual(feedOffers.filter((offer) => expected.includes(offer.id)));
    });

    it("id que não existe não revela nada: a resposta é a mesma de uma oferta retirada", async () => {
      const { id, saleId } = await seedListing();
      const token = await connect();
      await withdrawOffer(db, id, saleId);
      const withdrawn = await readLookup(token, [saleId]);
      const unknown = await readLookup(token, [randomUUID()]);
      expect(withdrawn.offers).toEqual([]);
      expect(unknown.offers).toEqual([]);
    });

    it(`aceita até ${FEED_V2_MAX_LOOKUP_IDS} ids e recusa lista vazia, longa ou fora do formato`, async () => {
      const token = await connect();
      const many = Array.from({ length: FEED_V2_MAX_LOOKUP_IDS }, () => randomUUID());
      expect((await lookup(token, many.join(","))).statusCode).toBe(200);
      for (const ids of [
        "",
        [...many, randomUUID()].join(","),
        "abc",
        `${randomUUID()},`,
        `${randomUUID()},,${randomUUID()}`,
        `${randomUUID()} `,
      ]) {
        const response = await lookup(token, encodeURIComponent(ids));
        expect(response.statusCode, ids).toBe(400);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual({
          error: "invalid_request",
          error_description: `ids precisa ter de 1 a ${FEED_V2_MAX_LOOKUP_IDS} ids no formato UUID, separados por vírgula.`,
        });
      }
      const missing = await app.inject({
        url: FEED_V2_LOOKUP_PATH,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(missing.statusCode).toBe(400);
      const repeated = await app.inject({
        url: `${FEED_V2_LOOKUP_PATH}?ids=${randomUUID()}&ids=${randomUUID()}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(repeated.statusCode).toBe(400);
    });

    it("sem chave válida, 401 antes de validar os ids", async () => {
      for (const ids of ["", "abc", randomUUID()]) {
        const response = await lookup(undefined, ids);
        expect(response.statusCode).toBe(401);
        expect(response.headers["www-authenticate"]).toContain("Bearer");
        expect(response.json()).toEqual({ error: "invalid_token" });
      }
      const revoked = await lookup(`imobiliaria_aberta_feed_${"A".repeat(43)}`, randomUUID());
      expect(revoked.statusCode).toBe(401);
    });

    it("páginas e buscas dividem o limite de leituras da chave", async () => {
      const token = await connect();
      const other = await connect("Vitrine Exemplo");
      for (let i = 0; i < FEED_RATE_LIMIT_PER_MINUTE; i++) {
        const response = i % 2 === 0 ? await feed(token) : await lookup(token, randomUUID());
        expect(response.statusCode).toBe(200);
      }
      expect((await lookup(token, randomUUID())).statusCode).toBe(429);
      expect((await feed(token)).statusCode).toBe(429);
      // Cada chave tem o próprio balde.
      expect((await lookup(other, randomUUID())).statusCode).toBe(200);
    });
  });

  describe("contrato", () => {
    it("o cursor emitido segue o formato do contrato e volta ao mesmo id", () => {
      const secret = "test-secret-0123456789abcdef0123456789";
      const id = randomUUID();
      const cursor = encodeCursor(secret, id);
      expect(Value.Check(FeedCursor, cursor)).toBe(true);
      expect(decodeCursor(secret, cursor)).toBe(id);
      expect(decodeCursor(`${secret}x`, cursor)).toBeNull();
      expect(decodeCursor(secret, encodeCursor(secret, id.toUpperCase()))).toBe(id);
    });

    it("lê a chave só do cabeçalho Bearer", () => {
      expect(bearerToken("Bearer abc")).toBe("abc");
      expect(bearerToken("bearer abc ")).toBe("abc");
      expect(bearerToken("Bearer")).toBeUndefined();
      expect(bearerToken("Basic abc")).toBeUndefined();
      expect(bearerToken("Bearer a b")).toBeUndefined();
      expect(bearerToken(undefined)).toBeUndefined();
    });
  });
});
