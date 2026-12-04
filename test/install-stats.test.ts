import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { Value } from "typebox/value";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createListing, findProperty, publishOffer } from "../src/catalog/catalog.js";
import type { PropertyInput } from "../src/catalog/forms.js";
import { loadConfig } from "../src/config.js";
import { appSettings } from "../src/db/schema.js";
import { appVersion, buildStats, databaseInfo, majorMinor } from "../src/install-stats/collect.js";
import {
  CONSENT_KEY,
  LAST_KEY,
  readConsent,
  SEND_KEY,
  STATS_KEYS,
} from "../src/install-stats/consent.js";
import {
  InstallStats,
  installStatsJsonSchema,
  offerRange,
  parseInstallMethod,
} from "../src/install-stats/contract.js";
import { STATS_REQUEST_HEADERS, STATS_RETRY_MS } from "../src/install-stats/send.js";
import {
  browse,
  CookieJar,
  csrfFrom,
  csrfToken,
  loginWithLink,
  nextAddress,
  type SeededUsers,
  seedUsers,
} from "./auth-helpers.js";
import {
  createTestApp,
  resetAuthData,
  resetCatalogData,
  TEST_BASE_URL,
  TEST_INSTALL_CODE,
} from "./helpers.js";

const STATS_URL = "https://estatisticas.exemplo.test/v1/install-stats";
/** Quarta-feira; a semana começa na segunda, 30/11. */
const NOW = new Date("2026-12-02T15:00:00Z");
const WEEK = "2026-11-30";
const DAY = 86_400_000;

const CLOSED_KEYS = [
  "app",
  "database",
  "features",
  "installMethod",
  "installationId",
  "node",
  "publishedOffers",
  "uf",
  "version",
  "week",
];

describe("contrato das estatísticas anônimas", () => {
  it("o JSON Schema de docs/api está em dia com o código (npm run install-stats:schema)", () => {
    const published = readFileSync(
      new URL("../docs/api/install-stats/install-stats-v1.schema.json", import.meta.url),
      "utf8",
    );
    expect(JSON.parse(published)).toEqual(JSON.parse(JSON.stringify(installStatsJsonSchema())));
  });

  it("INSTALL_METHOD fora da lista vira unknown, sem impedir a aplicação de iniciar", () => {
    expect(parseInstallMethod("automatic")).toBe("automatic");
    expect(parseInstallMethod(" Manual ")).toBe("manual");
    expect(parseInstallMethod("")).toBe("unknown");
    expect(parseInstallMethod("outro")).toBe("unknown");
    expect(parseInstallMethod(undefined)).toBe("unknown");
    const env = {
      DATABASE_URL: "mysql://u:p@127.0.0.1:3306/ore",
      BASE_URL: "https://imobiliaria-exemplo.test",
      AUTH_SECRET: "x".repeat(32),
    };
    for (const value of ["", "Manual", "qualquer"]) {
      expect(loadConfig({ ...env, INSTALL_METHOD: value }).INSTALL_METHOD).toBe(value);
    }
  });

  it("calcula faixas e versões sem números exatos", () => {
    expect([0, 1, 10, 11, 50, 51, 900].map(offerRange)).toEqual([
      "0",
      "1-10",
      "1-10",
      "11-50",
      "11-50",
      "51+",
      "51+",
    ]);
    expect(databaseInfo("11.4.2-MariaDB-ubu2404")).toEqual({ engine: "mariadb", version: "11.4" });
    expect(databaseInfo("8.0.36")).toEqual({ engine: "mysql", version: "8.0" });
    expect(majorMinor("22.11.0")).toBe("22.11");
    expect(appVersion("1.4.0")).toBe("1.4.0");
    expect(appVersion("1.4.0-beta.1")).toBe("1.4.0");
    expect(appVersion("desconhecida")).toBe("0.0.0");
  });

  it("monta só a lista fechada, e o schema recusa qualquer campo a mais", () => {
    const stats = buildStats(
      {
        choice: "share",
        installationId: "3f1c2a9e-7b4d-4e8a-9c0f-5a6b7c8d9e0f",
        uf: null,
        answeredAt: NOW.toISOString(),
      },
      {
        databaseVersion: "8.4.3",
        publishedOffers: 23,
        marketplace: true,
        portals: false,
        users: 3,
      },
      { now: NOW, installMethod: "manual", nodeVersion: "22.11.0", appVersion: "1.4.0" },
    );
    expect(stats).toEqual({
      version: "1.0",
      installationId: "3f1c2a9e-7b4d-4e8a-9c0f-5a6b7c8d9e0f",
      week: WEEK,
      app: { version: "1.4.0" },
      database: { engine: "mysql", version: "8.4" },
      node: { version: "22.11" },
      installMethod: "manual",
      publishedOffers: "11-50",
      features: { marketplace: true, portals: false, team: true },
      uf: null,
    });
    expect(Value.Check(InstallStats, stats)).toBe(true);
    expect(Value.Check(InstallStats, { ...stats, domain: "imobiliaria-exemplo.test" })).toBe(false);
    expect(Value.Check(InstallStats, { ...stats, app: { version: "1.4.0", name: "x" } })).toBe(
      false,
    );
    expect(Value.Check(InstallStats, { ...stats, publishedOffers: "23" })).toBe(false);
    expect(Value.Check(InstallStats, { ...stats, uf: "XX" })).toBe(false);
  });
});

/** Servidor falso das estatísticas: registra as chamadas e responde como pedido. */
function fakeStats() {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  let respond: () => Response | Error = () => new Response(null, { status: 204 });
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const result = respond();
    if (result instanceof Error) throw result;
    return result;
  }) as typeof fetch;
  return {
    fn,
    calls,
    respondWith(next: () => Response | Error) {
      respond = next;
    },
  };
}

const property: PropertyInput = {
  type: "house",
  title: "Casa com quintal no Centro",
  description: "Casa fictícia para teste.",
  bedrooms: 3,
  bathrooms: 2,
  parkingSpaces: 1,
  builtArea: 120,
  landArea: 300,
  cityCode: 2925303,
  city: "",
  neighborhoodId: null,
  reference: "",
  latitude: null,
  longitude: null,
  locationPrecision: "neighborhood",
};

describe("estatísticas anônimas na instalação", async () => {
  let clock = NOW;
  const server = fakeStats();
  const { app, db, mailer } = await createTestApp(
    { STATS_URL, INSTALL_METHOD: "guided" },
    { fetch: server.fn, installStats: { clock: () => clock } },
  );
  let seeded: SeededUsers;
  afterAll(() => app.close());

  beforeEach(async () => {
    await resetCatalogData(db);
    await resetAuthData(db);
    seeded = await seedUsers(db);
    clock = NOW;
    server.calls.length = 0;
    server.respondWith(() => new Response(null, { status: 204 }));
    mailer.messages.length = 0;
    app.installStats.invalidate();
  });

  /** Requisição ao site público, com a espera do envio disparado depois da resposta. */
  async function visit(url = "/") {
    const response = await app.inject({ url });
    await app.installStats.idle();
    return response;
  }

  async function ownerJar() {
    const jar = await loginWithLink(app, mailer, seeded.owner.email);
    await app.installStats.idle();
    return jar;
  }

  async function choose(jar: CookieJar, form: Record<string, string>, from = "/painel") {
    const csrf = csrfFrom((await browse(app, jar, { url: from })).body);
    const response = await browse(app, jar, {
      method: "POST",
      url: "/painel/estatisticas-anonimas/escolha",
      form: { _csrf: csrf, ...form },
    });
    await app.installStats.idle();
    return response;
  }

  it("sem a escolha Informar, nenhuma requisição de estatística sai da instalação", async () => {
    // Sem resposta: páginas públicas, painel e uma rodada direta.
    const jar = await ownerJar();
    await visit("/");
    await browse(app, jar, { url: "/painel" });
    await app.installStats.run();
    expect(server.calls).toHaveLength(0);

    // "Agora não".
    const response = await choose(jar, { escolha: "agora-nao", voltar: "inicio" });
    expect(response.headers.location).toBe("/painel?aviso=estatisticas-recusadas");
    clock = new Date(NOW.getTime() + 8 * DAY);
    app.installStats.invalidate();
    await visit("/");
    await app.installStats.run();
    expect(server.calls).toHaveLength(0);
    expect(await app.installStats.preview()).toBeNull();
  });

  it("mostra o aviso único no Início só ao dono, e depois de respondido ele não volta", async () => {
    const jar = await ownerJar();
    const home = await browse(app, jar, { url: "/painel" });
    expect(home.body).toContain("data-stats-notice");
    // Sem opção pré-marcada: dois botões, e a caixa da UF desmarcada.
    expect(home.body).toContain('name="escolha" value="informar"');
    expect(home.body).toContain('name="escolha" value="agora-nao"');
    expect(home.body).not.toMatch(/name="informarUf" value="1" checked/);

    const assistant = await loginWithLink(app, mailer, seeded.assistant.email);
    const other = await browse(app, assistant, { url: "/painel" });
    expect(other.body).not.toContain("data-stats-notice");
    // A escolha é só do dono.
    const csrf = csrfFrom(other.body);
    const denied = await browse(app, assistant, {
      method: "POST",
      url: "/painel/estatisticas-anonimas/escolha",
      form: { _csrf: csrf, escolha: "informar" },
    });
    expect(denied.statusCode).toBe(403);
    expect(
      (await browse(app, assistant, { url: "/painel/estatisticas-anonimas" })).statusCode,
    ).toBe(403);
    expect(await readConsent(db)).toBeNull();

    await choose(jar, { escolha: "agora-nao", voltar: "inicio" });
    const after = await browse(app, jar, { url: "/painel?aviso=estatisticas-recusadas" });
    expect(after.body).not.toContain("data-stats-notice");
    expect(after.body).toContain("nada é enviado");
  });

  it("envia uma vez por semana só os campos da lista, igual ao que o painel mostra", async () => {
    // Uma oferta no ar e um rascunho: só a publicada conta, e vai como faixa.
    const published = await createListing(db, property, {
      purpose: "sale",
      priceCents: 45_000_000,
    });
    const offer = (await findProperty(db, published))?.offers[0];
    if (!offer) throw new Error("Imóvel sem oferta.");
    await publishOffer(db, published, offer.id);
    await createListing(db, property, { purpose: "rent", priceCents: 250_000 });
    const jar = await ownerJar();
    const response = await choose(jar, { escolha: "informar", voltar: "inicio" });
    expect(response.headers.location).toBe("/painel?aviso=estatisticas-ligadas");
    // A própria resposta da escolha já dispara o envio da semana.
    expect(server.calls).toHaveLength(1);

    const [call] = server.calls;
    expect(call?.url).toBe(STATS_URL);
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.headers).toEqual(STATS_REQUEST_HEADERS);
    expect(call?.init?.headers).toEqual({
      "content-type": "application/json",
      "user-agent": "open-real-estate",
    });
    expect(call?.init?.redirect).toBe("error");
    expect(call?.init?.credentials).toBe("omit");
    const body = String(call?.init?.body);
    const sent = JSON.parse(body) as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(CLOSED_KEYS);
    const consent = await readConsent(db);
    expect(consent?.choice).toBe("share");
    expect(sent).toMatchObject({
      version: "1.0",
      installationId: consent?.choice === "share" ? consent.installationId : "",
      week: WEEK,
      installMethod: "guided",
      publishedOffers: "1-10",
      features: { marketplace: false, portals: false, team: true },
      uf: null,
    });
    // Nada que identifique o site ou as pessoas.
    for (const secret of [
      TEST_BASE_URL,
      "imobiliaria-exemplo",
      seeded.owner.email,
      "Dona Exemplo",
      "Porto Seguro",
      "2925303",
    ]) {
      expect(body).not.toContain(secret);
    }

    // "Ver o que é enviado" mostra exatamente o texto enviado.
    const page = await browse(app, jar, { url: "/painel/estatisticas-anonimas" });
    expect(page.statusCode).toBe(200);
    const shown = page.body.match(/data-stats-body="([^"]*)"/)?.[1] ?? "";
    const decoded = shown
      .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
      .replaceAll("&quot;", '"')
      .replaceAll("&amp;", "&");
    expect(decoded).toBe(body);
    expect(page.body).toContain("recebido pelo projeto");
    expect(page.body).toContain("data-stats-preview");

    // Mesma semana: nada de novo, mesmo com outros acessos.
    clock = new Date(NOW.getTime() + 2 * DAY);
    app.installStats.invalidate();
    await visit("/");
    expect(server.calls).toHaveLength(1);
    // Semana seguinte: novo envio no primeiro acesso, com o mesmo id.
    clock = new Date(NOW.getTime() + 5 * DAY);
    await visit("/");
    expect(server.calls).toHaveLength(2);
    const next = JSON.parse(String(server.calls[1]?.init?.body)) as Record<string, unknown>;
    expect(next.week).toBe("2026-12-07");
    expect(next.installationId).toBe(sent.installationId);
  });

  it("dois envios ao mesmo tempo disputam a semana, e só um sai", async () => {
    const jar = await ownerJar();
    server.respondWith(() => new Error("fora do ar"));
    await choose(jar, { escolha: "informar" });
    server.calls.length = 0;
    server.respondWith(() => new Response(null, { status: 204 }));
    clock = new Date(NOW.getTime() + STATS_RETRY_MS);
    await Promise.all([app.installStats.run(), app.installStats.run(), app.installStats.run()]);
    expect(server.calls).toHaveLength(1);
  });

  it("com o serviço fora do ar ou recusando, o site funciona e tenta de novo depois de 1 hora", async () => {
    const jar = await ownerJar();
    server.respondWith(() => new Error("fora do ar"));
    await choose(jar, { escolha: "informar" });
    expect(server.calls).toHaveLength(1);
    const home = await visit("/");
    expect(home.statusCode).toBe(200);
    expect(server.calls).toHaveLength(1);
    const page = await browse(app, jar, { url: "/painel/estatisticas-anonimas" });
    expect(page.body).toContain("sem resposta do serviço");

    server.respondWith(() => new Response('{"comando":"x"}', { status: 500 }));
    clock = new Date(NOW.getTime() + STATS_RETRY_MS - 1000);
    app.installStats.invalidate();
    await visit("/");
    expect(server.calls).toHaveLength(1);
    clock = new Date(NOW.getTime() + STATS_RETRY_MS);
    app.installStats.invalidate();
    expect((await visit("/")).statusCode).toBe(200);
    expect(server.calls).toHaveLength(2);
    const failed = await browse(app, jar, { url: "/painel/estatisticas-anonimas" });
    expect(failed.body).toContain("recusado pelo serviço (status 500)");

    server.respondWith(() => new Response(null, { status: 204 }));
    clock = new Date(NOW.getTime() + 2 * STATS_RETRY_MS);
    app.installStats.invalidate();
    await visit("/");
    expect(server.calls).toHaveLength(3);
  });

  it("desligar interrompe o envio na hora, apaga o id e ligar de novo gera outro", async () => {
    const jar = await ownerJar();
    await choose(jar, { escolha: "informar" }, "/painel/estatisticas-anonimas");
    const first = await readConsent(db);
    expect(server.calls).toHaveLength(1);

    const off = await choose(jar, { escolha: "agora-nao" }, "/painel/estatisticas-anonimas");
    expect(off.headers.location).toBe("/painel/estatisticas-anonimas?aviso=desligadas");
    expect((await readConsent(db))?.choice).toBe("declined");
    const rows = await db
      .select({ key: appSettings.key, value: appSettings.value })
      .from(appSettings)
      .where(inArray(appSettings.key, [...STATS_KEYS]));
    expect(rows.map((row) => row.key)).toEqual([CONSENT_KEY]);
    const firstId = first?.choice === "share" ? first.installationId : "?";
    expect(JSON.stringify(rows)).not.toContain(firstId);

    clock = new Date(NOW.getTime() + 8 * DAY);
    await visit("/");
    expect(server.calls).toHaveLength(1);

    await choose(jar, { escolha: "informar" }, "/painel/estatisticas-anonimas");
    const second = await readConsent(db);
    expect(second?.choice).toBe("share");
    expect(second?.choice === "share" ? second.installationId : firstId).not.toBe(firstId);
    expect(server.calls).toHaveLength(2);
    expect(JSON.parse(String(server.calls[1]?.init?.body)).installationId).not.toBe(firstId);
  });

  it("a UF só vai com a caixa marcada e uma UF válida", async () => {
    const jar = await ownerJar();
    const missing = await choose(
      jar,
      { escolha: "informar", informarUf: "1", uf: "" },
      "/painel/estatisticas-anonimas",
    );
    expect(missing.statusCode).toBe(400);
    expect(missing.body).toContain("Escolha a UF");
    expect(await readConsent(db)).toBeNull();
    // UF escolhida sem marcar a caixa: não vai.
    await choose(jar, { escolha: "informar", uf: "BA" }, "/painel/estatisticas-anonimas");
    expect(JSON.parse(String(server.calls[0]?.init?.body)).uf).toBeNull();

    // Mudar só a UF mantém o id.
    const before = await readConsent(db);
    await choose(
      jar,
      { escolha: "informar", informarUf: "1", uf: "BA" },
      "/painel/estatisticas-anonimas",
    );
    const after = await readConsent(db);
    expect(after).toMatchObject({ choice: "share", uf: "BA" });
    expect(after?.choice === "share" && before?.choice === "share").toBe(true);
    if (after?.choice === "share" && before?.choice === "share") {
      expect(after.installationId).toBe(before.installationId);
    }
    expect((await app.installStats.preview())?.uf).toBe("BA");
  });

  it("o /instalar termina com a escolha, sem opção pré-marcada", async () => {
    await resetAuthData(db);
    const jar = new CookieJar();
    const csrf = await csrfToken(app, jar, "/instalar");
    const installed = await browse(app, jar, {
      method: "POST",
      url: "/instalar",
      form: {
        _csrf: csrf,
        code: TEST_INSTALL_CODE,
        name: "Dona Exemplo",
        email: "dona@imobiliaria-exemplo.test",
        siteName: "Imobiliária Exemplo",
        city: "Cidade Exemplo",
        color: "#8B1E3F",
      },
      remoteAddress: nextAddress(),
    });
    expect(installed.statusCode).toBe(200);
    // O e-mail de envio leva ao passo das estatísticas, e não direto ao painel.
    const emailStep = await browse(app, jar, { url: "/instalar/email" });
    expect(emailStep.body).toContain('href="/instalar/estatisticas"');

    const step = await browse(app, jar, { url: "/instalar/estatisticas" });
    expect(step.statusCode).toBe(200);
    expect(step.body).toContain("Estatísticas anônimas (opcional)");
    expect(step.body).toContain("data-stats-fields");
    expect(step.body).toContain('name="escolha" value="informar"');
    expect(step.body).toContain('name="escolha" value="agora-nao"');
    expect(step.body).not.toMatch(/checked/);
    await app.installStats.idle();
    expect(server.calls).toHaveLength(0);

    // Sem o token CSRF, nada muda.
    const forged = await browse(app, jar, {
      method: "POST",
      url: "/instalar/estatisticas",
      form: { escolha: "informar" },
    });
    expect(forged.statusCode).toBe(403);
    expect(await readConsent(db)).toBeNull();

    const chosen = await browse(app, jar, {
      method: "POST",
      url: "/instalar/estatisticas",
      form: { _csrf: csrfFrom(step.body), escolha: "agora-nao" },
    });
    expect(chosen.statusCode).toBe(303);
    expect(chosen.headers.location).toBe("/painel?aviso=estatisticas-recusadas");
    expect((await readConsent(db))?.choice).toBe("declined");
    // Respondido, o passo não volta.
    const again = await browse(app, jar, { url: "/instalar/estatisticas" });
    expect(again.headers.location).toBe("/painel");
    await app.installStats.idle();
    expect(server.calls).toHaveLength(0);

    // Sem sessão de dono, o passo não abre.
    const anonymous = await app.inject({ url: "/instalar/estatisticas" });
    expect(anonymous.statusCode).toBe(303);
  });
});

describe("estatísticas anônimas com STATS_URL vazio", async () => {
  const server = fakeStats();
  const { app, db, mailer } = await createTestApp(
    {},
    { fetch: server.fn, installStats: { clock: () => NOW } },
  );
  afterAll(() => app.close());

  it("não pergunta, não envia e o painel diz que o envio está desligado", async () => {
    await resetAuthData(db);
    const seeded = await seedUsers(db);
    const jar = await loginWithLink(app, mailer, seeded.owner.email);
    const home = await browse(app, jar, { url: "/painel" });
    expect(home.body).not.toContain("data-stats-notice");
    expect((await browse(app, jar, { url: "/instalar/estatisticas" })).headers.location).toBe(
      "/painel",
    );

    const page = await browse(app, jar, { url: "/painel/estatisticas-anonimas" });
    expect(page.body).toContain("data-stats-disabled");
    const csrf = csrfFrom(page.body);
    await browse(app, jar, {
      method: "POST",
      url: "/painel/estatisticas-anonimas/escolha",
      form: { _csrf: csrf, escolha: "informar" },
    });
    await app.inject({ url: "/" });
    await app.installStats.run();
    await app.installStats.idle();
    expect(server.calls).toHaveLength(0);
    const rows = await db.select().from(appSettings).where(eq(appSettings.key, SEND_KEY));
    expect(rows).toHaveLength(0);
    expect(await db.select().from(appSettings).where(eq(appSettings.key, LAST_KEY))).toHaveLength(
      0,
    );
  });
});
