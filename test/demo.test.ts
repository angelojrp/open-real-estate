import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { count, eq, getTableName, is, ne } from "drizzle-orm";
import { getTableConfig, MySqlTable } from "drizzle-orm/mysql-core";
import { Value } from "typebox/value";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../src/db/schema.js";
import {
  DEMO_CITY,
  DEMO_DIR,
  DEMO_MARKER,
  DEMO_STATE,
  DemoRefused,
  RESTORE_INTERVAL_MS,
  RESTORED_TABLES,
} from "../src/demo/restore.js";
import { ExportData, ExportManifest } from "../src/portability/format.js";
import { createPortalKeys } from "../src/portals/keys.js";
import {
  createTestApp,
  resetAuthData,
  resetCatalogData,
  seedThirdPartyData,
  TEST_BASE_URL,
} from "./helpers.js";

const {
  appSettings,
  cities,
  contacts,
  offers,
  portalFeedKeys,
  properties,
  propertyPhotos,
  states,
  users,
} = schema;

const manifest = JSON.parse(readFileSync(join(DEMO_DIR, "manifest.json"), "utf8"));
const data = JSON.parse(readFileSync(join(DEMO_DIR, "data.json"), "utf8")) as ExportData;

describe("pacote da demonstração (demo/)", () => {
  it("segue o formato de exportação, com as contagens certas", () => {
    expect([...Value.Errors(ExportManifest, manifest)]).toEqual([]);
    expect([...Value.Errors(ExportData, data)]).toEqual([]);
    expect(manifest.counts).toEqual({
      properties: data.properties.length,
      offers: data.properties.flatMap((property) => property.offers).length,
      photos: data.properties.flatMap((property) => property.photos).length,
      team: data.team.length,
      neighborhoods: data.neighborhoods.length,
      attributes: data.attributes.length,
      demands: 0,
    });
  });

  it("tem exatamente as fotos citadas, e todo anúncio tem foto", () => {
    const cited = data.properties.flatMap((property) => property.photos.map((photo) => photo.file));
    expect(readdirSync(join(DEMO_DIR, "media")).map((file) => `media/${file}`)).toEqual(
      [...cited].sort(),
    );
    expect(data.properties.every((property) => property.photos.length > 0)).toBe(true);
  });

  it("só usa a cidade fictícia, telefones de um DDD que não existe e e-mail reservado", () => {
    for (const property of data.properties) {
      expect(property.location).toMatchObject({
        cityCode: DEMO_CITY.ibgeCode,
        latitude: null,
        longitude: null,
        postalCode: null,
      });
      expect(property.description).toContain("Imóvel fictício · imagens geradas por IA.");
    }
    for (const phone of [data.site?.whatsapp, ...data.team.map((member) => member.whatsapp)]) {
      expect(phone).toMatch(/^5523/);
    }
    expect(data.site?.email).toMatch(/\.test$/);
    // Imagens da identidade ganhariam chave nova a cada restauração (ADR-017).
    const { logo, portrait, cover, aboutPhoto } = data.site ?? {};
    expect([logo, portrait, cover, aboutPhoto, ...data.team.map((m) => m.photo)]).toEqual(
      Array(4 + data.team.length).fill(null),
    );
  });
});

describe("tabelas restauradas", () => {
  it("toda tabela é apagada, cai em cascata ou fica de fora de propósito", () => {
    const kept = new Set(["app_settings", "states", "cities", "users"]);
    // search_alerts sai por deleteAllAlerts.
    const cleared = new Set<string>([
      "search_alerts",
      ...RESTORED_TABLES.map((t) => getTableName(t)),
    ]);
    const tables = (Object.values(schema) as unknown[]).filter((item) =>
      is(item, MySqlTable),
    ) as MySqlTable[];
    let grew = true;
    while (grew) {
      grew = false;
      for (const table of tables) {
        const name = getTableName(table);
        if (cleared.has(name)) continue;
        // Em cascata de uma tabela apagada ou de users, que está sempre vazia.
        const cascades = getTableConfig(table).foreignKeys.some((key) => {
          const parent = getTableName(key.reference().foreignTable);
          return key.onDelete === "cascade" && (cleared.has(parent) || parent === "users");
        });
        if (cascades) {
          cleared.add(name);
          grew = true;
        }
      }
    }
    const missing = tables
      .map(getTableName)
      .filter((name) => !cleared.has(name) && !kept.has(name));
    expect(missing).toEqual([]);
  });
});

describe("site de demonstração", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let now: Date;

  beforeEach(async () => {
    now = new Date("2027-03-01T12:00:00Z");
    ctx = await createTestApp({ DEMO_MODE: "true" }, { demo: { clock: () => now } });
    await resetAuthData(ctx.db);
    await resetCatalogData(ctx.db);
  });

  afterEach(async () => {
    await ctx.app.demo?.idle();
    await resetAuthData(ctx.db);
    await resetCatalogData(ctx.db);
    await ctx.app.close();
  });

  // As outras suítes contam só as UFs e os municípios do IBGE.
  afterAll(async () => {
    const { app, db } = await createTestApp();
    await db.delete(cities).where(eq(cities.ibgeCode, DEMO_CITY.ibgeCode));
    await db.delete(states).where(eq(states.code, DEMO_STATE.code));
    await app.close();
  });

  const start = async () => ctx.app.demo?.start();
  const total = async (table: typeof properties | typeof contacts | typeof users) =>
    (await ctx.db.select({ total: count() }).from(table))[0]?.total;

  it("mostra o catálogo, a busca, o anúncio com fotos e o aviso de dados fictícios", async () => {
    await start();
    const home = await ctx.app.inject("/");
    expect(home.statusCode).toBe(200);
    expect(home.headers["x-robots-tag"]).toBe("noindex");
    expect(home.body).toContain("Site de demonstração.");
    // São 12 imóveis por página: o catálogo inteiro cabe em duas.
    const catalog = home.body + (await ctx.app.inject("/?pagina=2")).body;
    for (const property of data.properties) expect(catalog).toContain(property.title);

    const search = await ctx.app.inject("/?finalidade=rent&tipo=commercial");
    expect(search.body).toContain("Loja térrea de 40 m²");
    expect(search.body).not.toContain("Terreno plano de 360 m²");

    const [property] = data.properties;
    const listing = await ctx.app.inject(`/imoveis/${property?.id}`);
    expect(listing.statusCode).toBe(200);
    expect(listing.body).toContain("Cidade Exemplo");
    const photo = property?.photos[0]?.file.replace("media/", "/fotos/") ?? "";
    expect((await ctx.app.inject(photo)).headers["content-type"]).toBe("image/webp");

    for (const path of ["/bairros", "/sobre", "/equipe", "/contato", "/demonstracao"]) {
      expect((await ctx.app.inject(path)).statusCode, path).toBe(200);
    }
  });

  it("nenhum link abre conversa, ligação ou e-mail com os contatos fictícios", async () => {
    await start();
    const listing = `/imoveis/${data.properties[0]?.id}`;
    for (const path of ["/", listing, "/contato", "/equipe", "/privacidade", "/sobre"]) {
      const { body } = await ctx.app.inject(path);
      expect(body, path).not.toMatch(/href="(https:\/\/wa\.me\/\d|tel:|mailto:)/);
      expect(body, path).toContain('href="/demonstracao"');
    }
    // Compartilhar o anúncio continua funcionando.
    expect((await ctx.app.inject(listing)).body).toContain("https://wa.me/?text=");
  });

  it("fecha o painel, a entrada, o instalador e o clique no WhatsApp", async () => {
    await start();
    const offer = data.properties[0]?.offers[0]?.id;
    for (const path of [
      "/painel",
      "/painel/imoveis",
      "/%70ainel",
      "/entrar",
      "/instalar",
      "/instalar/email",
      "/api/auth/get-session",
      `/whatsapp/${offer}`,
    ]) {
      const response = await ctx.app.inject(path);
      expect(response.statusCode, path).toBe(303);
      expect(response.headers.location, path).toBe("/demonstracao");
    }
  });

  it("não grava nem envia nada que o visitante preencher no site público", async () => {
    await start();
    const contactsBefore = await total(contacts);
    for (const url of [
      `/imoveis/${data.properties[0]?.id}/pedido`,
      "/alertas",
      "/instalar",
      "/entrar/link",
      "/api/auth/sign-in/magic-link",
      "/nao-existe",
    ]) {
      const response = await ctx.app.inject({
        method: "POST",
        url,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "name=Pessoa+Exemplo&phone=11987654321",
      });
      expect(response.headers.location, url).toBe("/demonstracao");
    }
    // Só os contatos e as contas fictícias da restauração (src/demo/sample.ts).
    expect(await total(contacts)).toBe(contactsBefore);
    expect(await total(users)).toBe(3);
    expect(ctx.mailer.messages).toEqual([]);
  });

  it("restaura a cada 2 horas, no acesso, sem trocar as fotos", async () => {
    await start();
    const keys = async () =>
      (await ctx.db.select({ key: propertyPhotos.storageKey }).from(propertyPhotos))
        .map((photo) => photo.key)
        .sort();
    const before = await keys();
    expect(before).toHaveLength(64);
    const visit = async () => {
      await ctx.app.inject("/healthz");
      await ctx.app.demo?.idle();
    };
    const contactsBefore = await total(contacts);
    // A casa de praia não tem proprietário nos exemplos do painel.
    const beach = data.properties.find((item) => item.title.startsWith("Casa de praia"));
    const ids = { propertyId: beach?.id ?? "", offerId: beach?.offers[0]?.id ?? "" };
    await seedThirdPartyData(ctx.db, ids, "SENTINELA");
    await ctx.db.delete(properties).where(ne(properties.id, ids.propertyId));

    now = new Date(now.getTime() + RESTORE_INTERVAL_MS - 1);
    await visit();
    expect(await total(properties)).toBe(1);
    // Um processo que acorda no intervalo também não restaura de novo.
    await start();
    expect(await total(properties)).toBe(1);

    now = new Date(now.getTime() + 1);
    await visit();
    expect(await total(properties)).toBe(16);
    expect(await keys()).toEqual(before);
    expect(await total(contacts)).toBe(contactsBefore);
  });

  it("a restauração apaga os portais, e o endereço deles deixa de valer (#320)", async () => {
    await start();
    const keys = createPortalKeys("segredo-ficticio-de-teste-com-32-caracteres", TEST_BASE_URL);
    for (const name of ["Portal Um", "Portal Dois"]) {
      await ctx.db
        .insert(portalFeedKeys)
        .values({ id: randomUUID(), name, keyId: randomUUID(), createdAt: now });
    }
    const [portal] = await keys.list(ctx.db);
    const key = new URL(portal?.url ?? "").searchParams.get("chave") ?? "";
    expect(await keys.verify(ctx.db, key)).toBe(portal?.id);

    now = new Date(now.getTime() + RESTORE_INTERVAL_MS);
    await ctx.app.inject("/healthz");
    await ctx.app.demo?.idle();
    expect(await ctx.db.select().from(portalFeedKeys)).toEqual([]);
    expect(await keys.verify(ctx.db, key)).toBeNull();
  });

  it("restaura na inicialização quando a versão ou o pacote muda", async () => {
    await start();
    await ctx.db.delete(properties);
    await ctx.db
      .update(appSettings)
      .set({ value: JSON.stringify({ at: now.getTime(), fingerprint: "versao-anterior" }) })
      .where(eq(appSettings.key, DEMO_MARKER));
    await start();
    expect(await total(properties)).toBe(16);
  });

  it("conta as datas dos anúncios a partir da restauração", async () => {
    await start();
    const rows = await ctx.db.select({ at: offers.availabilityCheckedAt }).from(offers);
    for (const { at } of rows) {
      const days = (now.getTime() - (at?.getTime() ?? 0)) / 86_400_000;
      expect(days).toBeGreaterThan(0);
      expect(days).toBeLessThan(4);
    }
  });

  it("recusa o banco de um site de verdade, sem apagar nada", async () => {
    await ctx.db.insert(appSettings).values({ key: "site.name", value: "Imobiliária Real" });
    await expect(start()).rejects.toThrow(DemoRefused);
    expect(await ctx.db.select().from(appSettings)).toHaveLength(1);

    // Mesmo com a marca da demonstração, uma conta no banco impede a restauração.
    await resetAuthData(ctx.db);
    await start();
    await ctx.db.insert(users).values({
      id: "00000000-0000-4000-8000-000000000001",
      name: "Pessoa Exemplo",
      email: "dono@exemplo.test",
      emailVerified: true,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    });
    now = new Date(now.getTime() + RESTORE_INTERVAL_MS);
    await expect(start()).rejects.toThrow(DemoRefused);
    expect(await total(properties)).toBe(16);
  });
});

describe("site normal", () => {
  it("não tem o aviso, a página nem o bloqueio da demonstração", async () => {
    const { app } = await createTestApp();
    expect(app.demo).toBeNull();
    const home = await app.inject("/");
    expect(home.body).not.toContain("Site de demonstração");
    expect(home.headers["x-robots-tag"]).toBeUndefined();
    expect((await app.inject("/demonstracao")).statusCode).toBe(404);
    expect((await app.inject("/entrar")).headers.location).not.toBe("/demonstracao");
    await app.close();
  });
});
