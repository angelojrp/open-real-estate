import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateXML } from "xmllint-wasm";
import { deriveKey, HKDF_SALT, LEGACY_HKDF_SALT } from "../src/auth/derived-keys.js";
import {
  addOffer,
  createListing,
  findProperty,
  publishOffer,
  setOfferAvailability,
  withdrawOffer,
} from "../src/catalog/catalog.js";
import type { PropertyInput } from "../src/catalog/forms.js";
import { parseProperty } from "../src/catalog/forms.js";
import {
  noConditions,
  type OfferPurpose,
  parsePostalCode,
  publicLocation,
} from "../src/catalog/model.js";
import { findCity } from "../src/catalog/places.js";
import {
  appSettings,
  destinationOffers,
  marketplaceConnections,
  offers,
  portalFeedKeys,
  propertyPhotos,
} from "../src/db/schema.js";
import { loadFacts } from "../src/install-stats/collect.js";
import { FEED_V2_PATH } from "../src/marketplace/contract.js";
import { createManualConnection } from "../src/marketplace/credentials.js";
import type { ImageFormat } from "../src/media/images.js";
import {
  createPortalKeys,
  MAX_PORTALS,
  PORTAL_FEED_PATH,
  PORTAL_FEED_RATE_LIMIT_PER_MINUTE,
} from "../src/portals/keys.js";
import { charCount, xmlSafe } from "../src/portals/vrsync.js";
import { identityRows, SITE_KEYS } from "../src/site/settings.js";
import { readAgo } from "../src/views/destination.js";
import {
  browse,
  type CookieJar,
  createListingByPanel,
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

const XSD = readFileSync(new URL("../docs/api/vrsync/vrsync.xsd", import.meta.url), "utf8");

/** Valida o XML no esquema VRSync de docs/api/vrsync/ e devolve os erros. */
async function schemaErrors(xml: string): Promise<string[]> {
  const result = await validateXML({
    xml: { fileName: "feed.xml", contents: xml },
    schema: { fileName: "vrsync.xsd", contents: XSD },
  });
  return result.errors.map((error) => error.rawMessage);
}

const DESCRIPTION =
  "Apartamento ventilado no terceiro andar, a quatro quadras da orla, com varanda e duas vagas.";

const apartment: PropertyInput = {
  type: "apartment",
  title: "Apartamento de 3 quartos perto da praia",
  description: DESCRIPTION,
  bedrooms: 3,
  bathrooms: 2,
  parkingSpaces: 2,
  builtArea: 92.5,
  landArea: null,
  cityCode: 2925303, // Porto Seguro (BA)
  city: "",
  neighborhoodId: null,
  reference: "Rua Escondida, 123",
  postalCode: "45810000",
  latitude: "-16.443210",
  longitude: "-39.065430",
  locationPrecision: "neighborhood",
};

/** Endereço do feed com a chave, lido da tela do dono. */
function feedUrlFrom(html: string): string {
  const match = html.match(
    /value="(https?:\/\/[^"]+\/feed\/vrsync\.xml\?chave=[A-Za-z0-9_-]{43})"/,
  );
  if (!match?.[1]) throw new Error("Página sem o endereço do feed.");
  return match[1].replaceAll("&amp;", "&");
}

describe("feed VRSync para os portais", async () => {
  const logStream = new PassThrough();
  const log: string[] = [];
  logStream.on("data", (chunk) => log.push(String(chunk)));
  const { app, db, mailer } = await createTestApp({ LOG_LEVEL: "info" }, { logStream });
  let users: SeededUsers;
  let owner: CookieJar;
  afterAll(async () => {
    await db.delete(portalFeedKeys);
    await resetCatalogData(db);
    await app.close();
  });

  beforeEach(async () => {
    await db.delete(portalFeedKeys);
    await resetCatalogData(db);
    await resetAuthData(db);
    mailer.messages.length = 0;
    users = await seedUsers(db);
    await db
      .insert(appSettings)
      .values([
        ...identityRows({ name: "Imobiliária Exemplo", city: "Porto Seguro", color: "#1f5f8b" }),
        { key: SITE_KEYS.whatsapp, value: "5573999990000" },
        { key: SITE_KEYS.email, value: "contato@imobiliaria.example.com" },
      ]);
    owner = await loginWithLink(app, mailer, users.owner.email);
  });

  /** Caminho relativo (o inject não fala com o host) de um endereço absoluto. */
  const pathOf = (url: string) => {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  };
  const read = (url: string) => app.inject({ method: "GET", url: pathOf(url) });

  async function post(jar: CookieJar, url: string, form: Record<string, string> = {}) {
    const csrf = await csrfToken(app, jar, "/painel/seguranca");
    return browse(app, jar, { method: "POST", url, form: { _csrf: csrf, ...form } });
  }

  /** Id do único portal ligado. */
  async function portalId(): Promise<string> {
    const [row] = await db.select().from(portalFeedKeys);
    if (!row) throw new Error("sem portal");
    return row.id;
  }

  /** Salva a escolha do portal na tela dele: as mostradas e, delas, as marcadas. */
  async function share(jar: CookieJar, shown: string[], marked: string[]) {
    const csrf = await csrfToken(app, jar, "/painel/seguranca");
    const form: [string, string][] = [
      ["_csrf", csrf],
      ...shown.map((id): [string, string] => ["oferta", id]),
      ...marked.map((id): [string, string] => ["enviar", id]),
    ];
    const url = `/painel/destinos/${await portalId()}/ofertas`;
    return browse(app, jar, { method: "POST", url, form });
  }

  /** A tela do portal, com o filtro pedido. */
  const screen = async (situacao?: string) =>
    browse(app, owner, {
      url: `/painel/destinos/${await portalId()}${situacao ? `?situacao=${situacao}` : ""}`,
    });

  /** Ofertas que a tela do portal lista no filtro. */
  async function filtered(situacao: string): Promise<string[]> {
    const { body } = await screen(situacao);
    return [...body.matchAll(/data-offer="([^"]+)"/g)].map((match) => match[1] ?? "").sort();
  }

  /** Adiciona um portal pela tela e devolve o id e o endereço mostrado. */
  async function addPortal(nome: string): Promise<{ id: string; url: string }> {
    const response = await post(owner, "/painel/portais/adicionar", { nome });
    expect(response.headers.location).toBe("/painel/destinos?aviso=adicionado");
    const [row] = await db.select().from(portalFeedKeys).where(eq(portalFeedKeys.name, nome));
    if (!row) throw new Error("portal não gravado");
    return { id: row.id, url: await urlOf(row.id) };
  }

  /** Endereço de um portal, lido da linha dele na tela. */
  async function urlOf(id: string): Promise<string> {
    const page = await browse(app, owner, { url: "/painel/destinos" });
    return feedUrlFrom(page.body.split(`data-portal="${id}"`)[1]?.split("</li>")[0] ?? "");
  }

  const feed = (token: string) =>
    app.inject({ url: FEED_V2_PATH, headers: { authorization: `Bearer ${token}` } });
  const enable = async () => (await addPortal("Portal Exemplo")).url;
  const rowOf = async (id: string) =>
    (await db.select().from(portalFeedKeys).where(eq(portalFeedKeys.id, id)))[0];

  /** Fotos fictícias (só as linhas: o feed leva os endereços). */
  async function seedPhotos(
    propertyId: string,
    count: number,
    file: { format?: ImageFormat; byteSize?: number; width?: number; height?: number } = {},
  ) {
    const now = new Date();
    const extension = { jpeg: "jpg", png: "png", webp: "webp" }[file.format ?? "jpeg"];
    const keys: string[] = [];
    for (let position = 1; position <= count; position++) {
      const storageKey = `${randomUUID()}.${extension}`;
      keys.push(storageKey);
      await db.insert(propertyPhotos).values({
        id: randomUUID(),
        propertyId,
        storageKey,
        format: file.format ?? "jpeg",
        width: file.width ?? 1600,
        height: file.height ?? 1067,
        byteSize: file.byteSize ?? 400_000,
        position,
        createdAt: now,
        updatedAt: now,
      });
    }
    return keys;
  }

  async function offerIdOf(propertyId: string, purpose: OfferPurpose): Promise<string> {
    const offer = (await findProperty(db, propertyId))?.offers.find((o) => o.purpose === purpose);
    if (!offer) throw new Error("oferta não criada");
    return offer.id;
  }

  /**
   * Imóvel com venda (e, se pedido, aluguel) publicados e 5 fotos JPG: pronto
   * para os portais. Devolve os ids.
   */
  async function seedListing(
    property: Partial<PropertyInput> = {},
    { rent = false, photos = 5 }: { rent?: boolean; photos?: number } = {},
  ) {
    const neighborhoodId = await seedNeighborhood(db, "Centro");
    const id = await createListing(
      db,
      { ...apartment, neighborhoodId, ...property },
      {
        purpose: "sale",
        priceCents: 52_000_050,
        terms: {
          condoFeeCents: 70_000,
          iptuCents: 150_000,
          iptuPeriod: "year",
          conditions: { ...noConditions(), acceptsFinancing: true, documentsOk: true },
        },
      },
    );
    const sale = (await findProperty(db, id))?.offers[0];
    if (!sale) throw new Error("oferta não criada");
    await publishOffer(db, id, sale.id);
    let rentId: string | undefined;
    if (rent) {
      await addOffer(db, id, {
        purpose: "rent",
        priceCents: 280_000,
        terms: {
          condoFeeCents: 65_000,
          iptuCents: 144_000,
          iptuPeriod: "year",
          conditions: {
            ...noConditions(),
            furnished: true,
            acceptsPets: true,
            securityDeposit: true,
            suretyInsurance: true,
          },
        },
      });
      rentId = await offerIdOf(id, "rent");
      await publishOffer(db, id, rentId);
    }
    const photoKeys = await seedPhotos(id, photos);
    return { id, saleId: sale.id, rentId, photoKeys };
  }

  describe("endereço e chave", () => {
    it("começa desligado: a tela oferece gerar o endereço e o feed responde 404", async () => {
      await seedListing();
      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('id="portais"');
      expect(page.body).toContain("Como ligar");
      expect(page.body).toContain("Adicionar portal");
      // Antes de ligar, a tela diz o que um portal novo levaria (ADR-024 §4).
      expect(page.body).toContain("Um portal novo começa enviando 1 anúncio.");
      expect((await app.inject({ url: PORTAL_FEED_PATH })).statusCode).toBe(404);
      expect(
        (await app.inject({ url: `${PORTAL_FEED_PATH}?chave=${"A".repeat(43)}` })).statusCode,
      ).toBe(404);
    });

    it("gera o endereço, entrega o XML e mostra quando o feed foi lido", async () => {
      await seedListing();
      const url = await enable();
      expect(url.startsWith(`${TEST_BASE_URL}${PORTAL_FEED_PATH}?chave=`)).toBe(true);
      const [row] = await db.select().from(portalFeedKeys);
      expect(row?.createdByUserId).toBe(users.owner.id);
      // A chave não é guardada: o banco tem só o key_id, a entrada do HMAC.
      const key = new URL(url).searchParams.get("chave") ?? "";
      expect(JSON.stringify(row)).not.toContain(key);

      let page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toContain("Ligado · ainda não lido");

      const response = await read(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe("application/xml; charset=utf-8");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(await schemaErrors(response.body)).toEqual([]);

      const [after] = await db.select().from(portalFeedKeys);
      expect(after?.lastReadAt).toBeInstanceOf(Date);
      page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toContain("Ligado · lido há poucos minutos");
      expect(page.body).toContain("Última leitura em");
      // A chave nunca vai para o log, nem na leitura nem na tela.
      expect(log.join("")).not.toContain(key);
    });

    it("não leva dados de terceiros (teste-sentinela do ADR-011)", async () => {
      const { id, saleId } = await seedListing();
      await seedThirdPartyData(db, { propertyId: id, offerId: saleId }, "Sentinela174");
      const response = await read(await enable());
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("<Listing>");
      expectNoThirdPartyData(response.body, "Sentinela174");
    });

    it("dois portais leem endereços diferentes, e cada um registra a própria leitura", async () => {
      await seedListing();
      const first = await addPortal("Portal Um");
      const second = await addPortal("Portal Dois");
      expect(first.url).not.toBe(second.url);

      expect((await read(first.url)).statusCode).toBe(200);
      expect((await rowOf(first.id))?.lastReadAt).toBeInstanceOf(Date);
      expect((await rowOf(second.id))?.lastReadAt).toBeNull();
      const response = await read(second.url);
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("<Listing>");
      expect((await rowOf(second.id))?.lastReadAt).toBeInstanceOf(Date);

      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body.match(/data-portal="/g)).toHaveLength(2);
      expect(page.body).toContain("2 de 10 portais.");
    });

    it("trocar o endereço de um portal faz só o antigo dele responder 404", async () => {
      await seedListing();
      const portal = await addPortal("Portal Um");
      const other = await addPortal("Portal Dois");
      expect((await read(portal.url)).statusCode).toBe(200);

      const path = `/painel/portais/${portal.id}/chave`;
      const confirm = await browse(app, owner, { url: path });
      expect(confirm.statusCode).toBe(200);
      expect(confirm.body).toContain("Trocar o endereço de Portal Um?");
      const response = await post(owner, path);
      expect(response.headers.location).toBe("/painel/destinos?aviso=chave-trocada");
      const page = await browse(app, owner, { url: "/painel/destinos?aviso=chave-trocada" });
      expect(page.body).toContain("O endereço antigo deixou de funcionar");

      // O portal é o mesmo, e a tela mostra que ele ainda não leu o endereço novo.
      expect((await rowOf(portal.id))?.lastReadAt).toBeNull();
      expect(await db.select().from(portalFeedKeys)).toHaveLength(2);
      const renewed = await urlOf(portal.id);
      expect(renewed).not.toBe(portal.url);
      expect((await read(portal.url)).statusCode).toBe(404);
      expect((await read(renewed)).statusCode).toBe(200);
      expect((await read(other.url)).statusCode).toBe(200);
    });

    it("desligar um portal faz só o endereço dele responder 404", async () => {
      const portal = await addPortal("Portal Um");
      const other = await addPortal("Portal Dois");
      const path = `/painel/portais/${portal.id}/desligar`;
      const confirm = await browse(app, owner, { url: path });
      expect(confirm.body).toContain("Desligar o envio para Portal Um?");
      const response = await post(owner, path);
      expect(response.headers.location).toBe("/painel/destinos?aviso=desligado");
      expect((await read(portal.url)).statusCode).toBe(404);
      expect((await read(other.url)).statusCode).toBe(200);
      expect(await urlOf(other.id)).toBe(other.url);

      // Desligado, ele não volta por troca de endereço nem de nome.
      for (const action of ["desligar", "chave", "nome"]) {
        const again = await post(
          owner,
          `/painel/portais/${portal.id}/${action}`,
          action === "nome" ? { nome: "Outro" } : {},
        );
        expect(again.headers.location, action).toBe("/painel/destinos?aviso=nao-ligado");
      }
      expect((await browse(app, owner, { url: path })).headers.location).toBe(
        "/painel/destinos?aviso=nao-ligado",
      );
      expect((await read(portal.url)).statusCode).toBe(404);
      expect((await rowOf(portal.id))?.name).toBe("Portal Um");
    });

    it("muda o nome sem mudar o endereço e recusa nome vazio", async () => {
      const portal = await addPortal("Portal Um");
      const path = `/painel/portais/${portal.id}/nome`;
      // O mesmo nome também conta como salvo.
      for (const nome of ["Portal Um", "  Portal   <Novo> "]) {
        const renamed = await post(owner, path, { nome });
        expect(renamed.headers.location).toBe("/painel/destinos?aviso=renomeado");
      }
      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toContain("<b>Portal &lt;Novo></b>");
      expect(await urlOf(portal.id)).toBe(portal.url);

      const empty = await post(owner, path, { nome: "  " });
      expect(empty.headers.location).toBe("/painel/destinos?aviso=sem-nome");
      expect((await rowOf(portal.id))?.name).toBe("Portal <Novo>");
      const refused = await post(owner, "/painel/portais/adicionar", { nome: " " });
      expect(refused.statusCode).toBe(422);
      expect(refused.body).toContain("Dê um nome ao portal");
      expect(await db.select().from(portalFeedKeys)).toHaveLength(1);
    });

    it("recusa o 11º portal com uma mensagem clara e aceita depois de desligar um", async () => {
      const portals = [];
      for (let i = 1; i <= MAX_PORTALS; i++) portals.push(await addPortal(`Portal ${i}`));
      const eleventh = { nome: "Portal 11" };
      const refused = await post(owner, "/painel/portais/adicionar", eleventh);
      expect(refused.headers.location).toBe("/painel/destinos?aviso=limite-portais");
      const page = await browse(app, owner, { url: "/painel/destinos?aviso=limite-portais" });
      expect(page.body).toContain(
        "O portal não foi adicionado. Limite de 10 portais atingido. Desligue um para adicionar outro.",
      );
      expect(page.body).not.toContain("data-add-portal");
      expect(await db.select().from(portalFeedKeys)).toHaveLength(MAX_PORTALS);
      // Todos os endereços valem, do primeiro ao último.
      for (const portal of portals) expect((await read(portal.url)).statusCode).toBe(200);

      await post(owner, `/painel/portais/${portals[0]?.id}/desligar`);
      const added = await post(owner, "/painel/portais/adicionar", eleventh);
      expect(added.headers.location).toBe("/painel/destinos?aviso=adicionado");
    });

    it("as estatísticas indicam ao menos um portal ligado", async () => {
      expect((await loadFacts(db)).portals).toBe(false);
      const first = await addPortal("Portal Um");
      const second = await addPortal("Portal Dois");
      await post(owner, `/painel/portais/${first.id}/desligar`);
      expect((await loadFacts(db)).portals).toBe(true);
      await post(owner, `/painel/portais/${second.id}/desligar`);
      expect((await loadFacts(db)).portals).toBe(false);
    });

    it("pedidos ao mesmo tempo não passam do limite", async () => {
      const keys = createPortalKeys("segredo-ficticio-de-teste-com-32-caracteres", TEST_BASE_URL);
      const results = await Promise.all(
        Array.from({ length: MAX_PORTALS + 4 }, (_, i) =>
          keys.add(db, users.owner.id, `Portal ${i}`),
        ),
      );
      expect(results.filter((result) => result === "limit")).toHaveLength(4);
      expect(await keys.list(db)).toHaveLength(MAX_PORTALS);
    });

    it("recusa chave errada ou fora do formato com 404", async () => {
      const url = await enable();
      const key = new URL(url).searchParams.get("chave") ?? "";
      const wrong = `${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`;
      expect((await app.inject({ url: `${PORTAL_FEED_PATH}?chave=${wrong}` })).statusCode).toBe(
        404,
      );
      expect((await app.inject({ url: `${PORTAL_FEED_PATH}?chave=abc` })).statusCode).toBe(404);
      expect((await app.inject({ url: `${PORTAL_FEED_PATH}?chave=` })).statusCode).toBe(404);
      // Fora do formato da consulta: o mesmo 404, nunca o 400 da validação.
      const long = "A".repeat(101);
      expect((await app.inject({ url: `${PORTAL_FEED_PATH}?chave=${long}` })).statusCode).toBe(404);
      expect((await app.inject({ url: `${PORTAL_FEED_PATH}?foo=1` })).statusCode).toBe(404);
      // Um parâmetro a mais do portal (contra cache) não impede a leitura.
      expect((await app.inject({ url: `${url}&_=123` })).statusCode).toBe(200);
    });

    it("limita as leituras por chave", async () => {
      const url = await enable();
      for (let i = 0; i < PORTAL_FEED_RATE_LIMIT_PER_MINUTE; i++) {
        expect((await read(url)).statusCode).toBe(200);
      }
      expect((await read(url)).statusCode).toBe(429);
      // O limite é de cada endereço: o outro portal continua lendo.
      expect((await read((await addPortal("Portal Dois")).url)).statusCode).toBe(200);
    });
  });

  describe("migração do endereço único (#320)", () => {
    const secret = "segredo-ficticio-de-teste-com-32-caracteres";
    const table = "portal_feed_keys_0045";
    afterEach(() => db.execute(sql.raw(`DROP TABLE IF EXISTS ${table}`)));

    /** Comandos de uma migração, sobre a cópia da tabela. */
    async function statements(file: string): Promise<string[]> {
      const source = await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8");
      return source
        .split("--> statement-breakpoint")
        .filter((statement) => statement.includes("`portal_feed_keys`"))
        .map((statement) => statement.replaceAll("`portal_feed_keys`", `\`${table}\``));
    }

    it("o endereço ligado vira o primeiro portal e vale nos dois salts; os antigos não voltam", async () => {
      // A tabela como a 0026 a criou, com as linhas de um site já instalado.
      const [create] = await statements("0026_feed_dos_portais.sql");
      await db.execute(sql.raw((create ?? "").replace("`portal_feed_keys_id`", "`pk_0045`")));
      const [revoked, stale, current] = [randomUUID(), randomUUID(), randomUUID()];
      await db.execute(sql`
        INSERT INTO ${sql.raw(table)} (id, created_by_user_id, created_at, last_read_at, revoked_at)
        VALUES
          (${revoked}, ${users.owner.id}, '2026-11-01 10:00:00', NULL, '2026-11-02 10:00:00'),
          (${stale}, ${users.owner.id}, '2026-11-02 10:00:00', NULL, NULL),
          (${current}, ${users.owner.id}, '2026-11-03 10:00:00', '2026-12-01 08:00:00', NULL)
      `);
      for (const statement of await statements("0045_varios_portais.sql")) {
        await db.execute(sql.raw(statement));
      }
      await db.execute(
        sql.raw(
          `INSERT INTO portal_feed_keys (id, name, key_id, created_by_user_id, created_at, last_read_at, revoked_at)
           SELECT id, name, key_id, created_by_user_id, created_at, last_read_at, revoked_at FROM ${table}`,
        ),
      );

      const keys = createPortalKeys(secret, TEST_BASE_URL);
      const portals = await keys.list(db);
      expect(portals).toHaveLength(1);
      expect(portals[0]).toMatchObject({
        id: current,
        name: "Portais",
        lastReadAt: new Date("2026-12-01T08:00:00Z"),
      });
      // A chave de antes: o HMAC do id, com o salt atual e com o anterior à #327.
      const oldKey = (salt: string, id: string) =>
        createHmac("sha256", deriveKey(secret, "portal-feed-key", salt))
          .update(id)
          .digest("base64url");
      expect(new URL(portals[0]?.url ?? "").searchParams.get("chave")).toBe(
        oldKey(HKDF_SALT, current),
      );
      for (const salt of [HKDF_SALT, LEGACY_HKDF_SALT]) {
        expect(await keys.verify(db, oldKey(salt, current))).toBe(current);
        expect(await keys.verify(db, oldKey(salt, stale))).toBeNull();
        expect(await keys.verify(db, oldKey(salt, revoked))).toBeNull();
      }

      // Trocar o endereço corta os dois.
      expect(await keys.rotate(db, current, users.owner.id)).toBe(true);
      for (const salt of [HKDF_SALT, LEGACY_HKDF_SALT]) {
        expect(await keys.verify(db, oldKey(salt, current))).toBeNull();
      }
    });

    it("aceita a linha gravada por uma versão anterior, sem key_id", async () => {
      const id = randomUUID();
      await db.insert(portalFeedKeys).values({ id, createdAt: new Date() });
      const keys = createPortalKeys(secret, TEST_BASE_URL);
      const [portal] = await keys.list(db);
      expect(portal?.name).toBe("Portais");
      const key = new URL(portal?.url ?? "").searchParams.get("chave") ?? "";
      expect(await keys.verify(db, key)).toBe(id);
      expect((await rowOf(id))?.lastReadAt).toBeInstanceOf(Date);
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
      const assistant = await loginWithLink(app, mailer, users.assistant.email);
      const broker = await seedBroker(db);
      const portal = await addPortal("Portal Um");
      const brokerJar = await loginWithLink(app, mailer, broker.email);
      for (const jar of [assistant, brokerJar]) {
        expect((await browse(app, jar, { url: "/painel/destinos" })).statusCode).toBe(403);
        const added = await post(jar, "/painel/portais/adicionar", { nome: "Portal Dois" });
        expect(added.statusCode).toBe(403);
        for (const action of ["nome", "chave", "desligar"]) {
          const path = `/painel/portais/${portal.id}/${action}`;
          expect((await post(jar, path)).statusCode, action).toBe(403);
        }
        expect((await share(jar, [saleId], [])).statusCode).toBe(403);
        const screenUrl = `/painel/destinos/${portal.id}`;
        expect((await browse(app, jar, { url: screenUrl })).statusCode).toBe(403);
      }
      expect(await db.select().from(portalFeedKeys)).toHaveLength(1);
      expect((await read(portal.url)).statusCode).toBe(200);
      expect((await findProperty(db, id))?.offers[0]?.shareOnPortals).toBe(true);
    });

    it("recusa POST sem CSRF", async () => {
      const response = await browse(app, owner, {
        method: "POST",
        url: "/painel/portais/adicionar",
        form: { nome: "Portal Exemplo" },
      });
      expect(response.statusCode).toBe(403);
      expect(await db.select().from(portalFeedKeys)).toHaveLength(0);
    });

    it("fica no item de menu Portais e marketplaces, separado do Google", async () => {
      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toMatch(/href="\/painel\/destinos" aria-current="page"/);
      expect(page.body).toContain("Google e Agentes de IA");
      const google = await browse(app, owner, { url: "/painel/google" });
      expect(google.body).not.toContain('href="/painel/portais"');
    });
  });

  describe("tela Portais e marketplaces (#321)", () => {
    const SCREEN = "/painel/destinos";
    const screen = () => browse(app, owner, { url: SCREEN });
    /** Linha do estado de um destino: estado, última leitura, tipo e quantidade. */
    const stateOf = (body: string, attribute: string, id: string) =>
      body.split(`${attribute}="${id}"`)[1]?.split("data-destination-state")[1]?.slice(0, 500) ??
      "";
    const listingsOf = async (url: string) => (await read(url)).body.split("<Listing>").length - 1;

    afterEach(async () => {
      await db.delete(destinationOffers);
      await db.delete(marketplaceConnections);
    });

    async function connect(name: string) {
      const created = await createManualConnection(db, users.owner.id, name);
      if (created === "limit") throw new Error("limite");
      return created;
    }
    const offersOf = async (token: string) =>
      (await feed(token)).json<{ offers: unknown[] }>().offers.length;

    it("conta anúncios no portal e ofertas no marketplace, como cada feed entrega", async () => {
      // Venda e aluguel do mesmo imóvel: um anúncio no XML, duas ofertas no feed v2.
      await seedListing({}, { rent: true });
      await seedListing({ title: "Segundo apartamento perto da praia" }, { photos: 1 });
      const portal = await addPortal("Portal Um");
      const market = await connect("Marketplace Um");

      const page = await screen();
      const portalState = stateOf(page.body, "data-portal", portal.id);
      expect(portalState).toContain("Ligado · ainda não lido");
      expect(portalState).toContain("Portal · Envia 1 anúncio<");
      expect(await listingsOf(portal.url)).toBe(1);
      const marketState = stateOf(page.body, "data-connection", market.id);
      expect(marketState).toContain("Marketplace · Envia 3 ofertas");
      expect(await offersOf(market.token)).toBe(3);

      // Depois das leituras, a tela mostra quando foram.
      const after = await screen();
      expect(stateOf(after.body, "data-portal", portal.id)).toContain("lido há poucos minutos");
      expect(stateOf(after.body, "data-connection", market.id)).toContain("lido há poucos minutos");
    });

    it("a escolha de um destino muda só a quantidade dele", async () => {
      const { saleId } = await seedListing();
      const [first, second] = [await addPortal("Portal Um"), await addPortal("Portal Dois")];
      const market = await connect("Marketplace Um");
      await db
        .insert(destinationOffers)
        .values({ destinationId: first.id, offerId: saleId, shared: false, changedAt: new Date() });

      const page = await screen();
      expect(stateOf(page.body, "data-portal", first.id)).toContain("Envia 0 anúncios");
      expect(stateOf(page.body, "data-portal", second.id)).toContain("Envia 1 anúncio<");
      expect(stateOf(page.body, "data-connection", market.id)).toContain("Envia 1 oferta<");
      expect(await listingsOf(first.url)).toBe(0);
      expect(await listingsOf(second.url)).toBe(1);
    });

    it("sem o e-mail do site, o portal não envia nada e a tela diz por quê", async () => {
      await seedListing();
      const portal = await addPortal("Portal Um");
      await db.delete(appSettings).where(eq(appSettings.key, SITE_KEYS.email));

      const page = await screen();
      expect(stateOf(page.body, "data-portal", portal.id)).toContain("Envia 0 anúncios");
      expect(page.body).toContain("Sem ele, nenhum anúncio vai.");
    });

    it("os endereços antigos levam à tela nova, e a volta do marketplace é mantida", async () => {
      const cases = [
        ["/painel/marketplace", SCREEN],
        ["/painel/marketplace?voltou=1", `${SCREEN}?voltou=1`],
        ["/painel/portais", `${SCREEN}#portais`],
      ] as const;
      for (const [url, location] of cases) {
        const response = await browse(app, owner, { url });
        expect(response.statusCode, url).toBe(303);
        expect(response.headers.location, url).toBe(location);
      }
    });

    it("só o dono vê a tela; sem sessão, pede a entrada", async () => {
      const anonymous = await app.inject({ method: "GET", url: SCREEN });
      expect(anonymous.headers.location).toContain("/entrar");
      const assistant = await loginWithLink(app, mailer, users.assistant.email);
      const broker = await seedBroker(db);
      const brokerJar = await loginWithLink(app, mailer, broker.email);
      for (const jar of [assistant, brokerJar]) {
        for (const url of [SCREEN, "/painel/marketplace", "/painel/portais"]) {
          expect((await browse(app, jar, { url })).statusCode, url).toBe(403);
        }
      }
    });
  });

  describe("ofertas no feed", () => {
    it("valida no esquema com venda e aluguel e leva só o que o anúncio mostra", async () => {
      const { id, photoKeys } = await seedListing({}, { rent: true });
      const rentOnly = await seedListing(
        {
          type: "house",
          subtype: "sobrado",
          title: "Sobrado com quintal perto da praça",
          landArea: 300,
          locationPrecision: "point",
          postalCode: "45807000",
        },
        { photos: 6 },
      );
      // A casa só para alugar: tira a venda.
      await withdrawOffer(db, rentOnly.id, rentOnly.saleId);
      await addOffer(db, rentOnly.id, { purpose: "rent", priceCents: 190_000 });
      await publishOffer(db, rentOnly.id, await offerIdOf(rentOnly.id, "rent"));

      const xml = (await read(await enable())).body;
      expect(await schemaErrors(xml)).toEqual([]);
      expect(xml.match(/<Listing>/g)).toHaveLength(2);

      // Venda e aluguel do mesmo imóvel num Listing só.
      expect(xml).toContain(`<ListingID>${id}</ListingID>`);
      expect(xml).toContain("<TransactionType>Sale/Rent</TransactionType>");
      // R$ 520.000,50 → 520001: reais inteiros, meio para cima.
      expect(xml).toContain('<ListPrice currency="BRL">520001</ListPrice>');
      expect(xml).toContain('<RentalPrice currency="BRL" period="Monthly">2800</RentalPrice>');
      // Condomínio e IPTU do aluguel.
      expect(xml).toContain(
        '<PropertyAdministrationFee currency="BRL">650</PropertyAdministrationFee>',
      );
      expect(xml).toContain('<Iptu currency="BRL" period="Yearly">1440</Iptu>');
      // 92,5 m² → 93.
      expect(xml).toContain('<LivingArea unit="square metres">93</LivingArea>');
      expect(xml).toContain("<PropertyType>Residential / Apartment</PropertyType>");
      expect(xml).toContain("<Feature>Furnished</Feature>");
      expect(xml).toContain("<Feature>Pets Allowed</Feature>");
      expect(xml).toContain("<Warranty>SECURITY_DEPOSIT</Warranty>");
      expect(xml).toContain("<Warranty>INSURANCE_GUARANTEE</Warranty>");
      expect(xml).toContain("<PostalCode>45810-000</PostalCode>");
      expect(xml).toContain("<![CDATA[Bahia]]>");
      expect(xml).toContain('<State abbreviation="BA">');
      expect(xml).toContain(
        `<Item medium="image" primary="true">${TEST_BASE_URL}/fotos/${photoKeys[0]}</Item>`,
      );
      expect(xml).toContain("<Email>contato@imobiliaria.example.com</Email>");
      expect(xml).toContain("<Telephone>(73) 99999-0000</Telephone>");

      // A casa: só aluguel, subtipo sobrado, ponto autorizado.
      expect(xml).toContain(`<ListingID>${rentOnly.id}</ListingID>`);
      expect(xml).toContain("<TransactionType>For Rent</TransactionType>");
      expect(xml).toContain("<PropertyType>Residential / Sobrado</PropertyType>");
      expect(xml).toContain("<Latitude>-16.44321</Latitude>");

      // Nada além do que o anúncio mostra: a referência nunca vai; o ponto do
      // apartamento (precisão bairro) também não.
      expect(xml).not.toContain("Rua Escondida");
      expect(xml.match(/<Latitude>/g)).toHaveLength(1);
      // Condições sem equivalente não viram nada; nada do painel nem de pessoas.
      expect(xml).not.toContain("acceptsFinancing");
      expect(xml).not.toContain(users.owner.email);
      expect(xml).toContain('displayAddress="Neighborhood"');
      expect(xml).not.toMatch(/<Address>|<StreetNumber>/);
    });

    it("oferta indisponível, retirada ou desmarcada sai do feed na leitura seguinte", async () => {
      const { id, saleId, rentId } = await seedListing({}, { rent: true });
      const url = await enable();
      expect((await read(url)).body).toContain("<TransactionType>Sale/Rent</TransactionType>");

      await setOfferAvailability(db, id, saleId, false);
      let xml = (await read(url)).body;
      expect(xml).toContain("<TransactionType>For Rent</TransactionType>");
      expect(xml).not.toContain("<ListPrice");
      expect(await filtered("indisponivel")).toEqual([saleId]);
      expect((await screen()).body).toContain("Venda · Indisponível");

      const response = await share(owner, [rentId ?? ""], []);
      expect(response.headers.location).toBe(`/painel/destinos/${await portalId()}?aviso=salva`);
      xml = (await read(url)).body;
      expect(xml).not.toContain("<Listing>");
      expect(await schemaErrors(xml)).toEqual([]);
      expect(await filtered("fora")).toEqual([rentId]);

      await share(owner, [rentId ?? ""], [rentId ?? ""]);
      await setOfferAvailability(db, id, saleId, true);
      expect((await read(url)).body).toContain("Sale/Rent");
      await withdrawOffer(db, id, saleId);
      xml = (await read(url)).body;
      expect(xml).toContain("<TransactionType>For Rent</TransactionType>");
      expect((await screen()).body).toContain("Retirada do site");
    });

    it("a oferta de temporada publicada não muda o feed nem aparece na tela (#241)", async () => {
      const { id, saleId, rentId } = await seedListing({}, { rent: true });
      const url = await enable();
      const before = (await read(url)).body;
      expect(before).toContain("<TransactionType>Sale/Rent</TransactionType>");
      await addOffer(db, id, {
        purpose: "seasonal",
        priceCents: 50_000,
        terms: {
          condoFeeCents: null,
          iptuCents: null,
          iptuPeriod: "month",
          conditions: { ...noConditions(), acceptsPets: true },
          seasonal: { maxGuests: 6, minNights: 2, cleaningFeeCents: 15_000, rules: "" },
        },
      });
      const seasonalId = await offerIdOf(id, "seasonal");
      expect(await publishOffer(db, id, seasonalId)).toBe("changed");

      // Só a data de geração muda: a temporada não entra e não mexe no aluguel.
      const after = (await read(url)).body;
      const withoutDate = (xml: string) => xml.replace(/<PublishDate>[^<]*<\/PublishDate>/, "");
      expect(withoutDate(after)).toBe(withoutDate(before));
      expect(after).not.toContain('period="Daily"');
      expect(await schemaErrors(after)).toEqual([]);
      expect((await screen()).body).not.toContain(`data-offer="${seasonalId}"`);
      const main = await browse(app, owner, { url: "/painel/destinos" });
      expect(main.body).not.toContain(`data-offer="${seasonalId}"`);
      expect(await filtered("no-feed")).toEqual([saleId, rentId].sort());
    });

    it("oferta sem os campos exigidos mostra a pendência e não entra", async () => {
      const noPostalCode = await seedListing({ postalCode: null, title: "Apartamento novo ok" });
      const short = await seedListing(
        { title: "Casa", description: "Curta.", subtype: null, type: "commercial" },
        { photos: 2 },
      );
      const hidden = await seedListing({ locationPrecision: "city", title: "Terreno de esquina" });
      const url = await enable();
      const xml = (await read(url)).body;
      expect(xml).not.toContain("<Listing>");
      expect(await schemaErrors(xml)).toEqual([]);

      const page = await screen();
      expect(page.body).toContain("Com pendência (3)");
      expect(page.body).toContain("Falta o CEP");
      expect(page.body).toContain("Título com 10 a 100 caracteres (tem 4)");
      expect(page.body).toContain("Descrição com 50 a 3.000 caracteres (tem 6)");
      expect(page.body).toContain("Pelo menos 5 fotos (tem 2)");
      expect(page.body).toContain("Escolha o subtipo");
      expect(page.body).toContain("Mostre o bairro no anúncio");
      // Cada pendência leva à aba que a resolve.
      expect(page.body).toContain(`href="/painel/imoveis/${noPostalCode.id}/localizacao"`);
      expect(page.body).toContain(`href="/painel/imoveis/${hidden.id}/localizacao"`);
      expect(page.body).toContain(`href="/painel/imoveis/${short.id}/dados"`);
      expect(page.body).toContain(`href="/painel/imoveis/${short.id}/fotos"`);
      expect(await filtered("pendencia")).toHaveLength(3);
      expect(await filtered("no-feed")).toEqual([]);
    });

    it("foto PNG ou JPEG grande vai pela variante JPEG; grande demais vira pendência", async () => {
      const { id } = await seedListing({}, { photos: 4 });
      const [png] = await seedPhotos(id, 1, { format: "png" });
      const url = await enable();
      let xml = (await read(url)).body;
      expect(await schemaErrors(xml)).toEqual([]);
      const uuid = png?.slice(0, 36);
      expect(xml).toContain(`${TEST_BASE_URL}/fotos/${uuid}-1600.jpg`);
      expect(xml).not.toContain(`/fotos/${png}`);

      await seedPhotos(id, 1, { format: "webp", width: 8000, height: 6000 });
      xml = (await read(url)).body;
      expect(xml).not.toContain("<Listing>");
      expect((await screen()).body).toContain("Uma foto é grande demais");
    });

    it("sem o e-mail do site, nenhuma oferta entra e a tela avisa", async () => {
      await seedListing();
      await db.delete(appSettings).where(eq(appSettings.key, SITE_KEYS.email));
      const url = await enable();
      const xml = (await read(url)).body;
      expect(xml).not.toContain("<Listing>");
      const page = await screen();
      expect(page.body).toContain("Falta o e-mail do site");
      expect(page.body).toContain("Informar o e-mail");
      expect(page.body).toContain("Indo agora: <b>0 anúncios</b>");
    });

    it("oferta nova vai para os portais por padrão", async () => {
      const { saleId } = await seedListing();
      await enable();
      const [row] = await db.select().from(offers).where(eq(offers.id, saleId));
      expect(row?.shareOnPortals).toBe(true);
      expect(await filtered("no-feed")).toEqual([saleId]);
    });

    it("salva várias de uma vez e só muda as que estavam na tela", async () => {
      const first = await seedListing();
      const second = await seedListing();
      const later = await seedListing();
      await enable();
      await share(owner, [first.saleId, second.saleId], [later.saleId]);
      expect(await filtered("fora")).toEqual([first.saleId, second.saleId].sort());
      expect(await filtered("no-feed")).toEqual([later.saleId]);
      // Oferta fora da tela não volta só por vir marcada.
      await share(owner, [first.saleId], [first.saleId, second.saleId]);
      expect(await filtered("fora")).toEqual([second.saleId]);
    });
  });

  describe("CEP e subtipo no cadastro", () => {
    it("o formulário grava o CEP e o subtipo e recusa os inválidos", async () => {
      const city = await findCity(db, 2925303);
      const neighborhoodId = await seedNeighborhood(db, "Centro");
      const form = {
        type: "apartment",
        subtype: "penthouse",
        title: "Cobertura com vista",
        description: "",
        state: "BA",
        cityCode: "2925303",
        neighborhoodId,
        postalCode: "45810-000",
        locationPrecision: "neighborhood",
      };
      // Na conferência pura, sem o bairro lido do banco: só o município.
      const unit = { ...form, neighborhoodId: "", locationPrecision: "city" };
      const ok = parseProperty(unit, city);
      expect(ok.ok && ok.value.postalCode).toBe("45810000");
      expect(ok.ok && ok.value.subtype).toBe("penthouse");

      const bad = parseProperty({ ...unit, postalCode: "4581", subtype: "office" }, city);
      expect(bad.ok).toBe(false);
      if (!bad.ok) {
        expect(bad.errors.postalCode).toContain("8 números");
        expect(bad.errors.subtype).toContain("subtipo do tipo escolhido");
      }

      const propertyId = await createListingByPanel(app, owner, {
        ...form,
        purpose: "sale",
        price: "900.000",
      });
      const saved = await findProperty(db, propertyId);
      expect(saved?.postalCode).toBe("45810000");
      expect(saved?.subtype).toBe("penthouse");
      const location = await browse(app, owner, {
        url: `/painel/imoveis/${propertyId}/localizacao`,
      });
      expect(location.body).toContain('value="45810-000"');
      const edit = await browse(app, owner, { url: `/painel/imoveis/${propertyId}/dados` });
      expect(edit.body).toMatch(/<option value="penthouse" selected/);
    });

    it("o site mostra o CEP só a partir da referência", () => {
      const location = {
        city: "Porto Seguro",
        state: "BA",
        neighborhood: "Centro",
        reference: "Perto da praça",
        postalCode: "45810000",
        latitude: null,
        longitude: null,
      };
      expect(publicLocation({ ...location, locationPrecision: "city" }).postalCode).toBeUndefined();
      expect(
        publicLocation({ ...location, locationPrecision: "neighborhood" }).postalCode,
      ).toBeUndefined();
      expect(publicLocation({ ...location, locationPrecision: "reference" }).postalCode).toBe(
        "45810-000",
      );
    });
  });

  describe("regras", () => {
    it("lê o CEP com ou sem hífen e ponto", () => {
      expect(parsePostalCode("45810-000")).toBe("45810000");
      expect(parsePostalCode("45810000")).toBe("45810000");
      expect(parsePostalCode("45.810-000")).toBe("45810000");
      expect(parsePostalCode("4581-000")).toBeNull();
      expect(parsePostalCode("abcde-fgh")).toBeNull();
    });

    it("conta caracteres como o esquema e tira os proibidos no XML", () => {
      expect(charCount("Ação 🏠")).toBe(6);
      expect(xmlSafe("a\u0000b\u0008c\nd")).toBe("abc\nd");
    });

    it("diz há quanto tempo o feed foi lido", () => {
      const now = new Date("2026-12-03T12:00:00Z");
      const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
      expect(readAgo(null, now)).toBe("ainda não lido");
      expect(readAgo(ago(3), now)).toBe("lido há poucos minutos");
      expect(readAgo(ago(25), now)).toBe("lido há 25 min");
      expect(readAgo(ago(180), now)).toBe("lido há 3 h");
      expect(readAgo(ago(60 * 24), now)).toBe("lido há 1 dia");
      expect(readAgo(ago(60 * 72), now)).toBe("lido há 3 dias");
    });
  });
});
