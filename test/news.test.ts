import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createListing } from "../src/catalog/catalog.js";
import type { PropertyInput } from "../src/catalog/forms.js";
import { appSettings, marketplaceCredentials, newsReads, users } from "../src/db/schema.js";
import { createConnection } from "../src/marketplace/credentials.js";
import { matchesAudience, type NewsViewer } from "../src/news/audience.js";
import { NEWS_FEED_FORMAT, type NewsItem, newsFeedJsonSchema } from "../src/news/contract.js";
import {
  FeedRejected,
  NEWS_FEED_KEY,
  NEWS_REQUEST_HEADERS,
  NEWS_RETRY_MS,
  type VerifyOptions,
  verifyFeed,
} from "../src/news/fetch.js";
import { renderNewsMarkdown } from "../src/news/markdown.js";
import { allowedLink, allowedLinkPrefixes, loadPublicKeys } from "../src/news/trust.js";
import { digestMessage, sendWeeklyDigests } from "../src/pending/digest.js";
import { createSiteSettings } from "../src/site/settings.js";
import { INSTALLED_VERSION } from "../src/updates/releases.js";
import {
  browse,
  csrfFrom,
  loginWithLink,
  type SeededBroker,
  type SeededUsers,
  seedBroker,
  seedUsers,
} from "./auth-helpers.js";
import { createTestApp, resetAuthData, resetCatalogData, TEST_BASE_URL } from "./helpers.js";

const FEED_URL = "https://novidades.exemplo.test/v1/feed.json";
const PREFIXES = allowedLinkPrefixes(FEED_URL);
const KEY_ID = "teste-2026-12";

/** Par de chaves de teste, gerado na hora; a chave pública entra como em trust.ts. */
const pair = generateKeyPairSync("ed25519");
const KEYS = loadPublicKeys({
  [KEY_ID]: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
});
const otherPair = generateKeyPairSync("ed25519");

const NOW = new Date("2026-12-04T15:00:00Z");
const DAY = 86_400_000;

function item(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    date: "2026-12-03T12:00:00Z",
    type: "tip",
    title: `Dica ${id}`,
    body: "Texto da novidade.",
    ...extra,
  };
}

function payloadOf(items: unknown[], extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: "1.0",
    generatedAt: "2026-12-04T12:00:00Z",
    expiresAt: "2026-12-18T12:00:00Z",
    items,
    ...extra,
  });
}

function envelope(
  payload: string,
  { key = pair.privateKey, keyId = KEY_ID }: { key?: KeyObject; keyId?: string } = {},
) {
  return JSON.stringify({
    format: NEWS_FEED_FORMAT,
    keyId,
    payload,
    signature: sign(null, Buffer.from(payload, "utf8"), key).toString("base64url"),
  });
}

const verifyOptions: VerifyOptions = { keys: KEYS, prefixes: PREFIXES, now: NOW };

function rejection(text: string, options = verifyOptions): string | undefined {
  try {
    verifyFeed(text, options);
    return undefined;
  } catch (error) {
    return error instanceof FeedRejected ? error.reason : String(error);
  }
}

describe("contrato do feed de Novidades", () => {
  it("o JSON Schema de docs/api está em dia com o código (npm run news:schema)", () => {
    const published = readFileSync(
      new URL("../docs/api/news-feed/news-feed-v1.schema.json", import.meta.url),
      "utf8",
    );
    expect(JSON.parse(published)).toEqual(JSON.parse(JSON.stringify(newsFeedJsonSchema())));
  });
});

describe("assinatura e conferência do feed", () => {
  it("aceita o feed assinado e devolve os itens", () => {
    const feed = verifyFeed(envelope(payloadOf([item("a"), item("b")])), verifyOptions);
    expect(feed.items.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(feed.generatedAt).toBe("2026-12-04T12:00:00.000Z");
    expect(feed.dropped).toBe(0);
  });

  it("descarta o feed inteiro sem assinatura válida", () => {
    const payload = payloadOf([item("a")]);
    const good = JSON.parse(envelope(payload));
    // Conteúdo trocado depois da assinatura.
    const tampered = JSON.stringify({ ...good, payload: payload.replace("Dica a", "Dica b") });
    expect(rejection(tampered)).toBe("signature");
    expect(rejection(envelope(payload, { key: otherPair.privateKey }))).toBe("signature");
    expect(rejection(envelope(payload, { keyId: "chave-desconhecida" }))).toBe("unknown-key");
    expect(rejection(JSON.stringify({ ...good, format: "outro" }))).toBe("envelope");
    expect(rejection(JSON.stringify({ ...good, signature: "curta" }))).toBe("envelope");
    expect(rejection("não é json")).toBe("envelope");
    expect(rejection(payload)).toBe("envelope");
    // Sem nenhuma chave configurada (o padrão de trust.ts), nada passa.
    expect(rejection(envelope(payload), { ...verifyOptions, keys: new Map() })).toBe("unknown-key");
  });

  it("recusa MAJOR mais novo, feed vencido, do futuro, mais antigo que o guardado ou mal formado", () => {
    const items = [item("a")];
    expect(rejection(envelope(payloadOf(items, { version: "2.0" })))).toBe("major");
    expect(rejection(envelope(payloadOf(items, { version: "1.7" })))).toBeUndefined();
    expect(rejection(envelope(payloadOf(items, { expiresAt: "2026-12-04T14:59:59Z" })))).toBe(
      "expired",
    );
    expect(rejection(envelope(payloadOf(items, { generatedAt: "2026-12-10T12:00:00Z" })))).toBe(
      "future",
    );
    expect(
      rejection(envelope(payloadOf(items)), {
        ...verifyOptions,
        previousGeneratedAt: "2026-12-04T13:00:00Z",
      }),
    ).toBe("older");
    expect(rejection(envelope(payloadOf(items, { generatedAt: "ontem" })))).toBe("payload");
    expect(rejection(envelope('{"version":"1.0"}'))).toBe("payload");
    expect(rejection(envelope("não é json"))).toBe("payload");
    const tooMany = Array.from({ length: 101 }, (_, index) => item(`i${index}`));
    expect(rejection(envelope(payloadOf(tooMany)))).toBe("payload");
  });

  it("descarta o item com link fora da lista permitida, tipo desconhecido ou campo inválido", () => {
    const feed = verifyFeed(
      envelope(
        payloadOf([
          item("ok", { link: "https://github.com/angelojrp/open-real-estate/releases" }),
          item("origem", { link: "https://novidades.exemplo.test/artigos/1" }),
          item("fora", { link: "https://golpe.exemplo.test/login" }),
          item("http", { link: "http://github.com/angelojrp/open-real-estate/" }),
          item("senha", { link: "https://u:p@github.com/angelojrp/open-real-estate/" }),
          item("texto", { body: "Veja [aqui](https://golpe.exemplo.test/login)." }),
          item("js", { body: "Veja [aqui](javascript:alert(1))." }),
          item("tipo", { type: "promo" }),
          item("titulo", { title: "x".repeat(121) }),
          item("linhas", { title: "Linha\nSubject: falso" }),
          item("ok"),
          { id: "sem-campos" },
        ]),
      ),
      verifyOptions,
    );
    expect(feed.items.map((entry) => entry.id)).toEqual(["ok", "origem"]);
    expect(feed.items[0]?.link).toBe("https://github.com/angelojrp/open-real-estate/releases");
    expect(feed.dropped).toBe(10);
  });

  it("só aceita links https com prefixo da lista, sem escapar dele", () => {
    const ok = "https://github.com/angelojrp/open-real-estate/issues/1";
    expect(allowedLink(ok, PREFIXES)).toBe(ok);
    expect(allowedLink("HTTPS://GITHUB.COM/angelojrp/open-real-estate/x", PREFIXES)).toBe(
      "https://github.com/angelojrp/open-real-estate/x",
    );
    for (const bad of [
      "https://github.com/angelojrp/open-real-estate-falso/x",
      "https://github.com/angelojrp/open-real-estate/../outro",
      "https://github.com/angelojrp/open-real-estate/%2e%2e/outro",
      "https://github.com.golpe.test/angelojrp/open-real-estate/",
      "https://novidades.exemplo.test.golpe.test/",
      "javascript:alert(1)",
      "//github.com/angelojrp/open-real-estate/",
    ]) {
      expect(allowedLink(bad, PREFIXES), bad).toBeNull();
    }
  });
});

describe("Markdown limitado", () => {
  const render = (text: string) => renderNewsMarkdown(text, PREFIXES);

  it("escapa tudo e só gera parágrafos, ênfase, listas e links", () => {
    expect(render("Olá **mundo** e *você*.\n\nSegundo parágrafo.")).toBe(
      "<p>Olá <strong>mundo</strong> e <em>você</em>.</p><p>Segundo parágrafo.</p>",
    );
    expect(render("- um\n- **dois**\n\n1. primeiro\n2. segundo")).toBe(
      "<ul><li>um</li><li><strong>dois</strong></li></ul><ol><li>primeiro</li><li>segundo</li></ol>",
    );
    expect(render("Leia [as notas](https://github.com/angelojrp/open-real-estate/releases).")).toBe(
      '<p>Leia <a href="https://github.com/angelojrp/open-real-estate/releases" rel="noopener noreferrer" target="_blank">as notas</a>.</p>',
    );
  });

  it("HTML, imagem, título e link fora da lista aparecem como texto", () => {
    const html = render(
      '<script>alert(1)</script> <img src=x onerror="a()">\n\n# Título\n\n![foto](https://github.com/angelojrp/open-real-estate/x.png) [golpe](https://golpe.exemplo.test/) [js](javascript:alert(1))',
    );
    expect(html).not.toMatch(/<(script|img|h1)/);
    expect(html).toContain("&lt;script>alert(1)&lt;/script>");
    expect(html).toContain("&lt;img src=x onerror=&#34;a()&#34;>");
    expect(html).toContain("<p># Título</p>");
    expect(html).toContain("[golpe](https://golpe.exemplo.test/)");
    expect(html).not.toContain('href="https://golpe');
    expect(html).not.toContain('href="javascript');
    // A imagem vira "!" seguido de um link permitido, nunca <img>.
    expect(html.match(/<a /g)).toHaveLength(1);
    // As únicas tags geradas são as permitidas.
    for (const tag of html.match(/<\/?([a-z0-9]+)/g) ?? []) {
      expect(["<p", "</p", "<a", "</a"]).toContain(tag);
    }
  });

  it("ênfase não abre tag sem fechar", () => {
    const html = render("*a **b* c** d* e** **f*");
    const open = (html.match(/<(strong|em)>/g) ?? []).length;
    const close = (html.match(/<\/(strong|em)>/g) ?? []).length;
    expect(open).toBe(close);
  });
});

describe("segmentação local", () => {
  const viewer: NewsViewer = {
    version: "1.4.2",
    states: new Set(["BA"]),
    cities: new Set([2925303]),
    marketplace: false,
    role: "owner",
  };
  const matches = (audience: Record<string, unknown>, who: Partial<NewsViewer> = {}) =>
    matchesAudience({ audience } as Pick<NewsItem, "audience">, { ...viewer, ...who });

  it("soma filtros diferentes e trata os valores de um filtro como alternativas", () => {
    expect(matchesAudience({}, viewer)).toBe(true);
    expect(matches({ states: ["SP", "BA"] })).toBe(true);
    expect(matches({ states: ["SP"] })).toBe(false);
    expect(matches({ cities: [3550308] })).toBe(false);
    expect(matches({ states: ["BA"], cities: [3550308] })).toBe(false);
    expect(matches({ roles: ["broker"] })).toBe(false);
    expect(matches({ roles: ["broker"] }, { role: "broker" })).toBe(true);
    expect(matches({ marketplace: true })).toBe(false);
    expect(matches({ marketplace: true }, { marketplace: true })).toBe(true);
    expect(matches({ marketplace: false })).toBe(true);
  });

  it("faixa de versão com mínima inclusiva e máxima exclusiva", () => {
    expect(matches({ versions: { min: "1.4.2" } })).toBe(true);
    expect(matches({ versions: { min: "1.4.3" } })).toBe(false);
    expect(matches({ versions: { max: "1.4.2" } })).toBe(false);
    expect(matches({ versions: { min: "1.0.0", max: "1.5.0" } })).toBe(true);
    expect(matches({ versions: { min: "1.0.0" } }, { version: "desconhecida" })).toBe(false);
  });

  it("filtro desconhecido esconde o item", () => {
    expect(matches({ plan: ["pro"] })).toBe(false);
    expect(matches({ states: ["BA"], futuro: true })).toBe(false);
  });
});

const PORTO_SEGURO = 2925303;
const property: PropertyInput = {
  type: "house",
  title: "Casa com quintal no Centro",
  description: "Casa fictícia para teste.",
  bedrooms: 3,
  bathrooms: 2,
  parkingSpaces: 1,
  builtArea: 120,
  landArea: 300,
  cityCode: PORTO_SEGURO,
  city: "",
  neighborhoodId: null,
  reference: "",
  latitude: null,
  longitude: null,
  locationPrecision: "neighborhood",
};

/** fetch falso: guarda cada pedido e responde o texto dado (ou falha). */
function fakeFeed(respond: () => string | Error) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const body = respond();
    if (body instanceof Error) throw body;
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fn, calls };
}

/** Feed de teste com itens para públicos diferentes. */
const SEGMENTED = [
  item("para-todos", { title: "Dica para todos", date: "2026-12-03T12:00:00Z" }),
  item("bahia", { title: "Comunicado da Bahia", audience: { states: ["BA"] } }),
  item("sao-paulo", { title: "Comunicado de São Paulo", audience: { states: ["SP"] } }),
  item("porto-seguro", { title: "Aviso de Porto Seguro", audience: { cities: [PORTO_SEGURO] } }),
  item("corretores", { title: "Dica para corretores", audience: { roles: ["broker"] } }),
  item("donos", { title: "Dica para o dono", audience: { roles: ["owner"] } }),
  item("conectados", { title: "Novidade do marketplace", audience: { marketplace: true } }),
  item("versao-antiga", {
    title: "Só para versões antigas",
    audience: { versions: { max: "0.0.1" } },
  }),
  item("filtro-novo", { title: "Filtro que esta versão não conhece", audience: { plano: "x" } }),
  item("seguranca", {
    type: "security",
    title: "Falha corrigida na versão nova",
    body: "Atualize **hoje**. <b>sem html</b>",
    date: "2026-12-04T10:00:00Z",
    link: "https://github.com/angelojrp/open-real-estate/security",
  }),
];

describe("Novidades no painel", async () => {
  let response: () => string | Error = () => envelope(payloadOf(SEGMENTED));
  let clock = NOW;
  const feed = fakeFeed(() => response());
  const { app, db, mailer } = await createTestApp(
    { NEWS_FEED_URL: FEED_URL },
    { fetch: feed.fn, news: { keys: KEYS, clock: () => clock } },
  );
  let seeded: SeededUsers;
  let broker: SeededBroker;
  afterAll(() => app.close());

  beforeEach(async () => {
    await resetCatalogData(db);
    await db.delete(marketplaceCredentials);
    await resetAuthData(db);
    seeded = await seedUsers(db);
    broker = await seedBroker(db);
    await createListing(db, property, { purpose: "sale", priceCents: 45_000_000 });
    response = () => envelope(payloadOf(SEGMENTED));
    clock = NOW;
    feed.calls.length = 0;
    mailer.messages.length = 0;
  });

  /** Abre o painel e espera a busca disparada depois da resposta. */
  async function openPanel(jar: Awaited<ReturnType<typeof loginWithLink>>, url = "/painel") {
    const page = await browse(app, jar, { url });
    await app.newsFeed.idle();
    return page;
  }

  it("o primeiro acesso busca o feed depois da resposta, sem nenhum dado do site", async () => {
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    const first = await openPanel(owner);
    expect(first.statusCode).toBe(200);
    // A página não esperou a rede: o feed aparece no acesso seguinte.
    expect(first.body).toContain("Nenhuma novidade do projeto por enquanto.");
    expect(feed.calls).toHaveLength(1);

    const [call] = feed.calls;
    expect(call?.url).toBe(FEED_URL);
    expect(call?.init?.method).toBe("GET");
    expect(call?.init?.headers).toEqual(NEWS_REQUEST_HEADERS);
    expect(call?.init?.headers).toEqual({
      accept: "application/json",
      "user-agent": "open-real-estate",
    });
    expect(call?.init?.redirect).toBe("error");
    expect(call?.init?.credentials).toBe("omit");
    expect(call?.init?.body).toBeUndefined();
    const sent = JSON.stringify(call);
    for (const leak of [
      "cookie",
      "authorization",
      "referer",
      "if-none-match",
      "if-modified-since",
      INSTALLED_VERSION,
      "imobiliaria-exemplo",
      seeded.owner.id,
      "2925303",
    ]) {
      expect(sent.toLowerCase()).not.toContain(leak.toLowerCase());
    }

    const home = await openPanel(owner);
    expect(home.body).toContain("data-news-card");
    // Mesmo dia: não busca de novo.
    expect(feed.calls).toHaveLength(1);
  });

  it("mostra só os itens cujos filtros combinam com a instalação e com o papel", async () => {
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    await openPanel(owner);
    const page = await openPanel(owner, "/painel/novidades");
    expect(page.statusCode).toBe(200);
    const shown = [...page.body.matchAll(/<article[^>]*data-news-item="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(shown.sort()).toEqual(
      ["bahia", "donos", "para-todos", "porto-seguro", "seguranca"].sort(),
    );
    // Texto escapado, Markdown limitado e link com rel.
    expect(page.body).toContain("Atualize <strong>hoje</strong>. &lt;b>sem html&lt;/b>");
    expect(page.body).toContain(
      'href="https://github.com/angelojrp/open-real-estate/security" rel="noopener noreferrer"',
    );

    const brokerJar = await loginWithLink(app, mailer, broker.email);
    const brokerPage = await openPanel(brokerJar, "/painel/novidades");
    expect(brokerPage.body).toContain('data-news-item="corretores"');
    expect(brokerPage.body).not.toContain('data-news-item="donos"');

    // Com o marketplace conectado, o item dele aparece.
    await createConnection(db, seeded.owner.id);
    const connected = await openPanel(owner, "/painel/novidades");
    expect(connected.body).toContain('data-news-item="conectados"');
  });

  it("aviso de segurança fica na faixa até ser lido; abrir a página marca como lidas", async () => {
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    await openPanel(owner);
    const home = await openPanel(owner);
    expect(home.body).toContain("data-news-security");
    expect(home.body).toContain("Falha corrigida na versão nova");
    expect(home.body).toContain("5 novas");

    const read = await browse(app, owner, {
      method: "POST",
      url: "/painel/novidades/lida",
      form: { _csrf: csrfFrom(home.body), id: "seguranca" },
    });
    expect(read.statusCode).toBe(303);
    const after = await openPanel(owner);
    expect(after.body).not.toContain("data-news-security");
    expect(after.body).toContain("4 novas");

    // A marca é por pessoa: o assistente ainda vê a faixa.
    const assistant = await loginWithLink(app, mailer, seeded.assistant.email);
    expect((await openPanel(assistant)).body).toContain("data-news-security");

    // A página mostra as não lidas uma vez e as marca.
    const list = await openPanel(owner, "/painel/novidades");
    expect(list.body).toContain("data-news-unread");
    const again = await openPanel(owner, "/painel/novidades");
    expect(again.body).not.toContain("data-news-unread");
    const ownerHome = await openPanel(owner);
    expect(ownerHome.body).not.toMatch(/\d+ novas?</);

    // Sem CSRF, a marca é recusada.
    const noCsrf = await browse(app, owner, {
      method: "POST",
      url: "/painel/novidades/lida",
      form: { id: "seguranca" },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("feed com assinatura inválida não aparece e não apaga o guardado", async () => {
    response = () =>
      envelope(payloadOf([item("falso", { title: "Aviso falso" })]), {
        key: otherPair.privateKey,
      });
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    await openPanel(owner);
    const page = await openPanel(owner, "/painel/novidades");
    expect(page.body).not.toContain("Aviso falso");
    expect(page.body).toContain("data-news-empty");

    // Um feed bom guardado continua valendo quando o seguinte é inválido.
    clock = new Date(NOW.getTime() + 2 * NEWS_RETRY_MS);
    response = () => envelope(payloadOf(SEGMENTED));
    await openPanel(owner);
    clock = new Date(NOW.getTime() + DAY);
    response = () =>
      envelope(payloadOf([item("falso", { title: "Aviso falso" })]), {
        key: otherPair.privateKey,
      });
    await app.newsFeed.refresh();
    const kept = await openPanel(owner, "/painel/novidades");
    expect(kept.body).toContain("Dica para todos");
    expect(kept.body).not.toContain("Aviso falso");
  });

  it("com o servidor fora do ar, o painel funciona e tenta de novo depois de uma hora", async () => {
    response = () => new TypeError("fetch failed");
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    const home = await openPanel(owner);
    expect(home.statusCode).toBe(200);
    expect((await openPanel(owner)).statusCode).toBe(200);
    expect(feed.calls).toHaveLength(1);
    const [stored] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, NEWS_FEED_KEY));
    expect(JSON.parse(stored?.value ?? "{}")).toMatchObject({ ok: false, feed: null });

    clock = new Date(NOW.getTime() + NEWS_RETRY_MS - 1000);
    await app.newsFeed.refresh();
    expect(feed.calls).toHaveLength(1);
    clock = new Date(NOW.getTime() + NEWS_RETRY_MS);
    response = () => envelope(payloadOf(SEGMENTED));
    await app.newsFeed.refresh();
    expect(feed.calls).toHaveLength(2);
    expect((await openPanel(owner)).body).toContain("Dica para todos");
  });

  it("resposta acima de 256 KiB é descartada sem ler o resto", async () => {
    response = () => envelope(payloadOf([item("a", { body: "x".repeat(3000) })])).padEnd(300_000);
    await app.newsFeed.refresh();
    const [stored] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, NEWS_FEED_KEY));
    expect(JSON.parse(stored?.value ?? "{}")).toMatchObject({ ok: false, feed: null });
  });

  it("um feed novo apaga as marcas de itens que saíram dele", async () => {
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    await openPanel(owner);
    await openPanel(owner, "/painel/novidades");
    expect((await db.select().from(newsReads)).length).toBeGreaterThan(1);
    clock = new Date(NOW.getTime() + DAY);
    response = () =>
      envelope(payloadOf([item("para-todos")], { generatedAt: "2026-12-05T12:00:00Z" }));
    await app.newsFeed.refresh();
    const marks = await db.select({ itemId: newsReads.itemId }).from(newsReads);
    expect(marks.map((mark) => mark.itemId)).toEqual(["para-todos"]);
  });

  it("guarda um feed válido acima de 64 KiB (app_settings em MEDIUMTEXT)", async () => {
    const items = Array.from({ length: 20 }, (_, index) =>
      item(`grande-${index}`, { title: `Aviso grande ${index}`, body: "x".repeat(4000) }),
    );
    const text = envelope(payloadOf(items));
    expect(text.length).toBeGreaterThan(65_535);
    response = () => text;
    await app.newsFeed.refresh();
    const [stored] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, NEWS_FEED_KEY));
    const value = JSON.parse(stored?.value ?? "{}");
    expect(value.ok).toBe(true);
    expect(value.feed.items).toHaveLength(20);
  });

  it("um feed guardado vencido deixa de aparecer, mesmo com as buscas falhando", async () => {
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    await openPanel(owner);
    expect((await openPanel(owner)).body).toContain("Dica para todos");
    // O serviço sai do ar e o feed guardado passa do expiresAt (2026-12-18T12:00:00Z).
    response = () => new TypeError("fetch failed");
    clock = new Date("2026-12-18T12:00:01Z");
    await app.newsFeed.refresh();
    expect(feed.calls).toHaveLength(2);
    const page = await openPanel(owner, "/painel/novidades");
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain("Dica para todos");
    expect(page.body).not.toContain("Falha corrigida na versão nova");
  });

  it("uma falha ao limpar as marcas de lida não troca o feed novo pelo anterior", async () => {
    await app.newsFeed.refresh();
    clock = new Date(NOW.getTime() + DAY);
    response = () =>
      envelope(payloadOf([item("so-o-novo")], { generatedAt: "2026-12-05T12:00:00Z" }));
    // news_reads indisponível: a limpeza falha depois de o feed novo ser guardado.
    await db.execute(sql`RENAME TABLE news_reads TO news_reads_fora`);
    try {
      await app.newsFeed.refresh();
    } finally {
      await db.execute(sql`RENAME TABLE news_reads_fora TO news_reads`);
    }
    const [stored] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, NEWS_FEED_KEY));
    const value = JSON.parse(stored?.value ?? "{}");
    expect(value.ok).toBe(true);
    expect(value.feed.items.map((entry: { id: string }) => entry.id)).toEqual(["so-o-novo"]);
  });

  it("o resumo semanal lista as Novidades da semana, para o papel de cada um", async () => {
    // Segunda, 07/12/2026: a semana fechada vai de 30/11 a 06/12.
    const monday = new Date("2026-12-07T12:00:00Z");
    clock = new Date("2026-12-05T12:00:00Z");
    response = () =>
      envelope(
        payloadOf(
          [
            ...SEGMENTED,
            item("semana-passada", { title: "Fora da semana", date: "2026-11-20T12:00:00Z" }),
          ],
          { generatedAt: "2026-12-05T11:00:00Z" },
        ),
      );
    await app.newsFeed.refresh();
    await db.update(users).set({ createdAt: new Date("2026-01-05T12:00:00Z") });
    const result = await sendWeeklyDigests(
      {
        db,
        mailer,
        site: createSiteSettings(db, "Open Real Estate"),
        baseUrl: TEST_BASE_URL,
        log: app.log,
        news: app.newsFeed,
      },
      monday,
    );
    expect(result.sent).toBe(1);
    const [message] = mailer.messages;
    expect(message?.to).toBe(seeded.owner.email);
    expect(message?.text).toContain("Novidades do projeto na semana (5):");
    expect(message?.text).toContain("- Segurança: Falha corrigida na versão nova");
    expect(message?.text).toContain("- Dica: Comunicado da Bahia");
    expect(message?.text).not.toContain("Dica para corretores");
    expect(message?.text).not.toContain("Fora da semana");
    expect(message?.text).toContain(`${TEST_BASE_URL}/painel/novidades`);
  });
});

describe("Novidades desligadas", async () => {
  const feed = fakeFeed(() => envelope(payloadOf([item("a")])));
  const { app, db, mailer } = await createTestApp(
    { NEWS_FEED_URL: "" },
    { fetch: feed.fn, news: { keys: KEYS } },
  );
  afterAll(() => app.close());

  it("com NEWS_FEED_URL vazio, o painel funciona sem Novidades e nada é buscado", async () => {
    await resetCatalogData(db);
    await resetAuthData(db);
    const seeded = await seedUsers(db);
    const owner = await loginWithLink(app, mailer, seeded.owner.email);
    const home = await browse(app, owner, { url: "/painel" });
    await app.newsFeed.idle();
    expect(home.statusCode).toBe(200);
    expect(home.body).not.toContain("data-news-card");
    const page = await browse(app, owner, { url: "/painel/novidades" });
    expect(page.statusCode).toBe(303);
    expect(feed.calls).toHaveLength(0);
  });

  it("o texto do resumo sem Novidades fica como antes", () => {
    const message = digestMessage({
      name: "Dona Exemplo",
      siteName: "Imobiliária Exemplo",
      baseUrl: TEST_BASE_URL,
      range: { start: "2026-11-30", end: "2026-12-06" },
      totals: { views: 0, whatsappClicks: 0 },
      previous: { views: 0, whatsappClicks: 0 },
      groups: [],
      newContacts: 0,
      authorizations: [],
    });
    expect(message.text).not.toContain("Novidades");
  });
});
