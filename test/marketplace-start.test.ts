import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { eq, sql } from "drizzle-orm";
import * as client from "openid-client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { marketplaceConnections } from "../src/db/schema.js";
import { FEED_V2_PATH } from "../src/marketplace/contract.js";
import {
  adoptLegacyConnections,
  createManualConnection,
  hashToken,
  listConnections,
} from "../src/marketplace/credentials.js";
import {
  MARKETPLACE_DISCOVERY_PATH,
  MAX_MARKETPLACE_CONNECTIONS,
} from "../src/marketplace/protocol.js";
import { type ResolveAll, safeFetchJson } from "../src/net/safe-fetch.js";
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
import { createTestApp, resetAuthData, TEST_BASE_URL } from "./helpers.js";

/**
 * Início da conexão pelo painel (ADR-019 §4, #333): o dono informa o endereço
 * do marketplace, a instalação lê `/.well-known/imobiliaria-aberta` e o leva a
 * `connect_uri?site=<origem da instalação>`. O resto é o OAuth da #323.
 *
 * Os documentos do marketplace ficam num servidor local: os endereços https de
 * exemplo são levados a ele pelo próprio safeFetchJson, com localDoubles; os
 * demais passam pela busca de verdade, com um DNS que responde IP privado.
 */

type Response = Awaited<ReturnType<typeof browse>>;

const PANEL = "/painel/marketplace";
const SCREEN = "/painel/destinos";
const START = `${PANEL}/iniciar`;
const MARKETPLACE = "https://marketplace.exemplo.test";
const VITRINE = "https://vitrine.exemplo.test";
const DOUBLE_HOSTS = new Set([new URL(MARKETPLACE).host, new URL(VITRINE).host]);
const SECRET = "test-secret-0123456789abcdef0123456789";

const clientIdOf = (origin: string) => `${origin}/oauth/client.json`;
const redirectOf = (origin: string) => `${origin}/conexoes/retorno`;
const connectUriOf = (origin: string) => `${origin}/conectar`;
const connectionToken = () => `mkt_conexao_${randomBytes(24).toString("base64url")}`;
const legacyToken = () => `ore_feed_${randomBytes(32).toString("base64url")}`;

// ── Servidor do marketplace (só documentos) ─────────────────────────────────

interface Served {
  status?: number;
  headers?: Record<string, string>;
  body: string;
}
/** Documentos servidos, por host + caminho. */
const served = new Map<string, Served>();
let server: Server;
let local = "";
let hits: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(request.url ?? "");
    const doc = served.get((request.url ?? "").slice(1));
    if (!doc) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end("{}");
      return;
    }
    response.writeHead(doc.status ?? 200, { "content-type": "application/json", ...doc.headers });
    response.end(doc.body);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

const privateDns: ResolveAll = (_hostname, callback) => {
  callback(null, [{ address: "10.0.0.7", family: 4 }]);
};

const safeFetch: typeof safeFetchJson = (address, options) => {
  if (URL.canParse(address)) {
    const url = new URL(address);
    if (url.protocol === "https:" && DOUBLE_HOSTS.has(url.host)) {
      return safeFetchJson(`${local}/${url.host}${url.pathname}${url.search}`, {
        ...options,
        localDoubles: { allowHttp: true, allowPrivateAddresses: true },
      });
    }
  }
  return safeFetchJson(address, { ...options, localDoubles: { resolve: privateDns } });
};

function publish(
  origin: string,
  path: string,
  document: unknown,
  extra: Omit<Served, "body"> = {},
) {
  served.set(`${new URL(origin).host}${path}`, {
    ...extra,
    body: typeof document === "string" ? document : JSON.stringify(document),
  });
}

const discoveryDocument = (origin: string, overrides: Record<string, unknown> = {}) => ({
  client_id: clientIdOf(origin),
  connect_uri: connectUriOf(origin),
  protocol_versions: ["1"],
  ...overrides,
});

const clientDocument = (origin: string) => ({
  client_id: clientIdOf(origin),
  client_name: "Marketplace Exemplo",
  client_uri: origin,
  policy_uri: `${origin}/privacidade`,
  redirect_uris: [redirectOf(origin)],
  scope: "feed.read",
  grant_types: ["authorization_code"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  imobiliaria_aberta: {
    protocol_versions: ["1"],
    capabilities: ["feed.read"],
    connection_status_endpoint: `${origin}/api/conexoes/status`,
  },
});

function publishMarketplace(origin: string) {
  publish(origin, MARKETPLACE_DISCOVERY_PATH, discoveryDocument(origin));
  publish(origin, "/oauth/client.json", clientDocument(origin));
}

/** Endereço da página de passagem (cabeçalho Refresh), nunca um redirecionamento do formulário. */
function passage(response: Response): URL {
  expect(response.statusCode).toBe(200);
  expect(response.headers.location).toBeUndefined();
  const refresh = String(response.headers.refresh ?? "");
  expect(refresh.startsWith("0;url=")).toBe(true);
  return new URL(refresh.slice("0;url=".length));
}

function notice(response: Response): string | null {
  expect(response.statusCode).toBe(303);
  return new URL(String(response.headers.location), TEST_BASE_URL).searchParams.get("aviso");
}

describe("início da conexão pelo painel (#333)", async () => {
  const logStream = new PassThrough();
  const log: string[] = [];
  logStream.on("data", (chunk) => log.push(String(chunk)));
  const { app, db, mailer } = await createTestApp({ LOG_LEVEL: "info" }, { safeFetch, logStream });
  let users: SeededUsers;
  let jar: CookieJar;
  afterAll(() => app.close());

  beforeEach(async () => {
    await db.delete(marketplaceConnections);
    await resetAuthData(db);
    served.clear();
    hits = [];
    log.length = 0;
    publishMarketplace(MARKETPLACE);
    publishMarketplace(VITRINE);
    users = await seedUsers(db);
    jar = await loginWithLink(app, mailer, users.owner.email);
  });

  /** O dono informa o endereço e clica em "Conectar ao marketplace". */
  async function start(address: string, who: CookieJar = jar): Promise<Response> {
    // O token vem de outra tela: no limite de conexões, a do marketplace não muda o formulário.
    const csrf = await csrfToken(app, who, "/painel/seguranca");
    return browse(app, who, {
      method: "POST",
      url: START,
      form: { _csrf: csrf, endereco: address },
    });
  }

  const feed = (token: string) =>
    app.inject({ url: FEED_V2_PATH, headers: { authorization: `Bearer ${token}` } });

  // ── Tela ──────────────────────────────────────────────────────────────────

  it("pede o endereço do marketplace e deixa a chave para copiar como alternativa", async () => {
    const page = await browse(app, jar, { url: SCREEN });

    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(`action="${START}"`);
    expect(page.body).toContain('name="endereco"');
    expect(page.body).toContain("Conectar ao marketplace");
    expect(page.body).toContain("quando e como elas aparecem é decisão");
    expect(page.body).toContain(`action="${PANEL}/conectar"`);
    expect(page.body).toContain("Gerar chave para copiar");
    expect(page.body).not.toContain("/autorizar");
    expect(page.body).not.toContain("Conectar de novo");
  });

  // ── Início ────────────────────────────────────────────────────────────────

  it("lê a descoberta e leva o dono a connect_uri?site=<origem da instalação>", async () => {
    const started = await start(MARKETPLACE);

    const url = passage(started);
    expect(`${url.origin}${url.pathname}`).toBe(connectUriOf(MARKETPLACE));
    expect([...url.searchParams.keys()]).toEqual(["site"]);
    expect(url.searchParams.get("site")).toBe(TEST_BASE_URL);
    expect(started.headers["cache-control"]).toBe("no-store");
    expect(hits).toEqual([`/${new URL(MARKETPLACE).host}${MARKETPLACE_DISCOVERY_PATH}`]);
    expect(started.body).toContain("data-external-continue");

    // Nada é gravado: quem decide é o marketplace e, depois, o consentimento.
    expect(await listConnections(db)).toEqual([]);
    expect(log.join("")).toContain("conexão iniciada pelo painel");
  });

  it("aceita o endereço sem https://, com caminho e com barra no fim", async () => {
    for (const typed of [
      "marketplace.exemplo.test",
      `  ${MARKETPLACE}/  `,
      `${MARKETPLACE}/qualquer/coisa?x=1`,
    ]) {
      const url = passage(await start(typed));
      expect(url.origin, typed).toBe(MARKETPLACE);
    }
  });

  it("mantém a querystring do connect_uri e acrescenta o site", async () => {
    publish(
      MARKETPLACE,
      MARKETPLACE_DISCOVERY_PATH,
      discoveryDocument(MARKETPLACE, { connect_uri: `${MARKETPLACE}/conectar?origem=painel` }),
    );

    const url = passage(await start(MARKETPLACE));

    expect(url.searchParams.get("origem")).toBe("painel");
    expect(url.searchParams.get("site")).toBe(TEST_BASE_URL);
  });

  it("ignora campos que não conhece no documento de descoberta", async () => {
    publish(
      MARKETPLACE,
      MARKETPLACE_DISCOVERY_PATH,
      discoveryDocument(MARKETPLACE, { campo_futuro: { a: 1 }, protocol_versions: ["1", "2"] }),
    );

    expect(passage(await start(MARKETPLACE)).origin).toBe(MARKETPLACE);
  });

  // ── Recusas ───────────────────────────────────────────────────────────────

  describe("recusa sem ir ao marketplace", () => {
    const cases: [string, () => string, string][] = [
      ["endereço vazio", () => "  ", "Informe o endereço do marketplace"],
      ["http", () => "http://marketplace.exemplo.test", "precisa usar HTTPS"],
      [
        "usuário e senha no endereço",
        () => "https://pessoa:senha@marketplace.exemplo.test",
        "Informe o endereço",
      ],
      ["endereço malformado", () => "https://", "Informe o endereço"],
    ];
    for (const [name, address, message] of cases) {
      it(name, async () => {
        const response = await start(address());

        expect(response.statusCode).toBe(422);
        expect(response.headers.refresh).toBeUndefined();
        expect(response.body).toContain(message);
        expect(response.body).toContain('aria-invalid="true"');
        expect(await listConnections(db)).toEqual([]);
      });
    }

    it("endereço da rede interna: a busca não sai", async () => {
      const response = await start("https://painel-interno.exemplo.test");

      expect(response.statusCode).toBe(422);
      expect(response.body).toContain("rede interna");
      expect(hits).toEqual([]);
    });

    it("documento inexistente no marketplace (404)", async () => {
      served.delete(`${new URL(MARKETPLACE).host}${MARKETPLACE_DISCOVERY_PATH}`);

      const response = await start(MARKETPLACE);

      expect(response.statusCode).toBe(422);
      expect(response.body).toContain("respondeu com um erro");
    });

    it("redirecionamento do documento não é seguido", async () => {
      publish(MARKETPLACE, MARKETPLACE_DISCOVERY_PATH, "{}", {
        status: 302,
        headers: { location: "https://outro.exemplo.test/descoberta" },
      });

      const response = await start(MARKETPLACE);

      expect(response.statusCode).toBe(422);
      expect(response.body).toContain("não segue redirecionamentos");
    });

    it("documento que não é JSON", async () => {
      publish(MARKETPLACE, MARKETPLACE_DISCOVERY_PATH, "<html>", {});

      const response = await start(MARKETPLACE);

      expect(response.statusCode).toBe(422);
      expect(response.body).toContain("não é um JSON válido");
    });

    it("documento fora do esquema", async () => {
      publish(MARKETPLACE, MARKETPLACE_DISCOVERY_PATH, { client_id: clientIdOf(MARKETPLACE) });

      const response = await start(MARKETPLACE);

      expect(response.statusCode).toBe(422);
      expect(response.body).toContain("não publica o documento de descoberta esperado");
    });

    it("versão 1 ausente", async () => {
      publish(
        MARKETPLACE,
        MARKETPLACE_DISCOVERY_PATH,
        discoveryDocument(MARKETPLACE, { protocol_versions: ["2"] }),
      );

      const response = await start(MARKETPLACE);

      expect(response.statusCode).toBe(422);
      expect(response.body).toContain("não implementa a versão 1");
    });

    it("connect_uri ou client_id fora da origem do documento", async () => {
      for (const overrides of [
        { connect_uri: `${VITRINE}/conectar` },
        { client_id: clientIdOf(VITRINE) },
      ]) {
        publish(MARKETPLACE, MARKETPLACE_DISCOVERY_PATH, discoveryDocument(MARKETPLACE, overrides));

        const response = await start(MARKETPLACE);

        expect(response.statusCode, JSON.stringify(overrides)).toBe(422);
        expect(response.headers.refresh).toBeUndefined();
        expect(response.body).toContain("fora da origem dele");
      }
    });

    it("connect_uri que não é https", async () => {
      publish(
        MARKETPLACE,
        MARKETPLACE_DISCOVERY_PATH,
        discoveryDocument(MARKETPLACE, { connect_uri: "http://marketplace.exemplo.test/conectar" }),
      );

      const response = await start(MARKETPLACE);

      expect(response.statusCode).toBe(422);
      expect(response.headers.refresh).toBeUndefined();
      expect(response.body).toContain("não publica o documento de descoberta esperado");
    });

    it("o endereço digitado volta escapado, sem sair do atributo", async () => {
      const response = await start('https://"><script>alert(1)</script>.exemplo.test');

      expect(response.statusCode).toBe(422);
      expect(response.body).not.toContain('value="https://">');
      expect(response.body).toContain('value="https://&#34;>');
    });
  });

  // ── Limite ────────────────────────────────────────────────────────────────

  it("no limite, só um marketplace já conectado pode ser reconectado", async () => {
    await createManualConnection(db, users.owner.id, "Portal 1");
    for (let i = 2; i < MAX_MARKETPLACE_CONNECTIONS; i++) {
      await createManualConnection(db, users.owner.id, `Portal ${i}`);
    }
    // A décima conexão é da origem do marketplace (a migrada que ganhou origem).
    await db.insert(marketplaceConnections).values({
      id: randomUUID(),
      tokenHash: hashToken(legacyToken()),
      tokenHint: "abcd",
      createdByUserId: users.owner.id,
      connectedVia: "migrated",
      origin: MARKETPLACE,
      createdAt: new Date(),
    });
    expect(await listConnections(db)).toHaveLength(MAX_MARKETPLACE_CONNECTIONS);

    const page = await browse(app, jar, { url: SCREEN });
    expect(page.body).toContain("Limite de 10 conexões atingido");
    expect(page.body).toContain(`action="${START}"`);
    expect(page.body).not.toContain(`action="${PANEL}/conectar"`);

    // Reconectar a origem que já tem conexão segue; outra origem, não.
    expect(passage(await start(MARKETPLACE)).origin).toBe(MARKETPLACE);
    expect(notice(await start(VITRINE))).toBe("limite");
  });

  // ── Quem pode ─────────────────────────────────────────────────────────────

  it("só o dono começa: o assistente e o corretor são recusados sem buscar o documento", async () => {
    const broker = await seedBroker(db);

    for (const email of [users.assistant.email, broker.email]) {
      const other = await loginWithLink(app, mailer, email);
      const post = await start(MARKETPLACE, other);
      expect(post.statusCode).toBe(403);
    }
    expect(hits).toEqual([]);
  });

  it("exige a sessão e o token CSRF", async () => {
    const anonymous = await app.inject({
      method: "POST",
      url: START,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ endereco: MARKETPLACE }).toString(),
    });
    expect([301, 302, 303, 401, 403]).toContain(anonymous.statusCode);
    expect(anonymous.headers.refresh).toBeUndefined();

    const noToken = await browse(app, jar, {
      method: "POST",
      url: START,
      form: { endereco: MARKETPLACE },
    });
    expect(noToken.statusCode).toBe(403);
    expect(noToken.headers.refresh).toBeUndefined();
    expect(hits).toEqual([]);
  });

  // ── Fluxo completo, com um cliente OAuth comum ────────────────────────────

  const injectFetch: client.CustomFetch = async (url, options) => {
    const target = new URL(url);
    if (target.origin !== TEST_BASE_URL) throw new Error(`fora da instalação: ${url}`);
    const { body } = options;
    let payload: string | undefined;
    if (body instanceof URLSearchParams) payload = body.toString();
    else if (typeof body === "string") payload = body;
    else if (body !== null && body !== undefined) throw new Error("corpo inesperado");
    const response = await app.inject({
      method: options.method as "GET" | "POST",
      url: `${target.pathname}${target.search}`,
      headers: options.headers,
      remoteAddress: "203.0.113.77",
      ...(payload === undefined ? {} : { payload }),
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      if (value === undefined) continue;
      for (const item of Array.isArray(value) ? value : [String(value)]) headers.append(name, item);
    }
    return new Response(response.rawPayload.length > 0 ? response.rawPayload : null, {
      status: response.statusCode,
      headers,
    });
  };

  /**
   * O que o marketplace faz ao receber o dono em connect_uri?site=...: lê a
   * instalação (RFC 8414) e pede a autorização com o openid-client. Depois o
   * dono consente na instalação, e o marketplace troca o código pela chave.
   */
  async function marketplaceConnects(
    origin: string,
    connectAddress: URL,
    sent = connectionToken(),
  ) {
    const site = connectAddress.searchParams.get("site") ?? "";
    expect(site).toBe(TEST_BASE_URL);
    const config = await client.discovery(
      new URL(site),
      clientIdOf(origin),
      undefined,
      client.None(),
      {
        algorithm: "oauth2",
        [client.customFetch]: injectFetch,
      },
    );
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const authorization = client.buildAuthorizationUrl(config, {
      redirect_uri: redirectOf(origin),
      scope: "feed.read",
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
    });
    const consent = await browse(app, jar, {
      url: `${authorization.pathname}${authorization.search}`,
    });
    expect(consent.statusCode).toBe(200);
    const pedido = /name="pedido" value="([^"]+)"/.exec(consent.body)?.[1] ?? "";
    const decision = await browse(app, jar, {
      method: "POST",
      url: "/oauth/authorize",
      form: { _csrf: csrfFrom(consent.body), pedido, decisao: "autorizar" },
    });
    const callback = passage(decision);
    return client.authorizationCodeGrant(
      config,
      callback,
      { pkceCodeVerifier: verifier, expectedState: state },
      { connection_token: sent },
    );
  }

  it("o dono começa pelo painel, chega ao marketplace e conclui a conexão pelo OAuth", async () => {
    const started = await start(MARKETPLACE);
    const tokens = await marketplaceConnects(MARKETPLACE, passage(started));

    expect(tokens.access_token).toMatch(/^imobiliaria_aberta_feed_[A-Za-z0-9_-]{43}$/);
    expect((await feed(tokens.access_token)).statusCode).toBe(200);
    const [connection] = await listConnections(db);
    expect(connection).toMatchObject({
      kind: "oauth",
      origin: MARKETPLACE,
      clientId: clientIdOf(MARKETPLACE),
    });
    const page = await browse(app, jar, { url: SCREEN });
    expect(page.body).toContain("Marketplace Exemplo");
    expect(page.body).not.toContain(tokens.access_token);
  });

  // ── Conexão migrada da #206 ───────────────────────────────────────────────

  /** Linha como a versão anterior gravava a conexão por redirecionamento. */
  async function insertRedirectConnection(token: string) {
    await db.execute(sql`
      INSERT INTO marketplace_credentials
        (id, token_hash, token_hint, created_by_user_id, connected_via, created_at)
      VALUES
        (${randomUUID()}, ${hashToken(token)}, ${token.slice(-4)}, ${users.owner.id}, 'redirect', ${new Date()})
    `);
  }

  it("a conexão migrada continua lendo o feed e a tela sugere reconectar pelo marketplace", async () => {
    const old = legacyToken();
    await insertRedirectConnection(old);
    await adoptLegacyConnections(db, MARKETPLACE);

    expect((await feed(old)).statusCode).toBe(200);
    const page = await browse(app, jar, { url: SCREEN });
    expect(page.body).toContain("Ligado · ");
    expect(page.body).toContain("data-reconnect-hint");
    expect(page.body).toContain("acompanhar aqui o status da aprovação");
    expect(page.body).toContain("Reconectar pelo marketplace");
    expect(page.body).toContain(`<input type="hidden" name="endereco" value="${MARKETPLACE}"`);
    expect(page.body).not.toContain("Verificar agora");
  });

  it("reconectar leva ao marketplace e a aprovação troca a chave migrada pela do OAuth", async () => {
    const old = legacyToken();
    await insertRedirectConnection(old);
    await adoptLegacyConnections(db, MARKETPLACE);

    // O botão da linha envia a origem da conexão como endereço.
    const started = await start(MARKETPLACE);
    // Nada muda antes de o dono aprovar.
    expect((await feed(old)).statusCode).toBe(200);
    const tokens = await marketplaceConnects(MARKETPLACE, passage(started));

    // Uma conexão por origem: a mesma linha, agora por OAuth, com status.
    const rows = await db.select().from(marketplaceConnections);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.connectedVia).toBe("oauth");
    expect(rows[0]?.clientId).toBe(clientIdOf(MARKETPLACE));
    expect((await feed(old)).statusCode).toBe(401);
    expect((await feed(tokens.access_token)).statusCode).toBe(200);
    const page = await browse(app, jar, { url: SCREEN });
    expect(page.body).not.toContain("data-reconnect-hint");
    expect(page.body).toContain("Verificar agora");
  });

  it("a migrada sem origem (chave copiada) sugere conectar pelo endereço, sem botão", async () => {
    const old = legacyToken();
    await db.execute(sql`
      INSERT INTO marketplace_credentials
        (id, token_hash, token_hint, created_by_user_id, connected_via, created_at)
      VALUES
        (${randomUUID()}, ${hashToken(old)}, ${old.slice(-4)}, ${users.owner.id}, 'manual', ${new Date()})
    `);
    await adoptLegacyConnections(db, null);

    const page = await browse(app, jar, { url: SCREEN });

    expect(page.body).toContain("data-reconnect-hint");
    expect(page.body).toContain("Conecte pelo endereço do marketplace");
    expect(page.body).not.toContain("Reconectar pelo marketplace");
    expect((await feed(old)).statusCode).toBe(200);
  });

  // ── Fluxo da #206 retirado ────────────────────────────────────────────────

  it("as rotas do fluxo invertido não existem mais", async () => {
    const csrf = await csrfToken(app, jar, SCREEN);
    const post = await browse(app, jar, {
      method: "POST",
      url: `${PANEL}/autorizar`,
      form: { _csrf: csrf },
    });
    expect(post.statusCode).toBe(404);
    const back = await browse(app, jar, { url: `${PANEL}/retorno?code=x&state=y` });
    expect(back.statusCode).toBe(404);
    const [tables] = (await db.execute(sql`
      SELECT TABLE_NAME AS name FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'marketplace_connection_requests'
    `)) as unknown as [{ name: string }[]];
    expect(tables).toEqual([]);
  });

  it("o documento do cliente não existe sem a entrada com Google, e a conexão não depende dele", async () => {
    expect((await app.inject({ url: "/oauth/client-metadata.json" })).statusCode).toBe(404);
    // A conexão usa o documento do marketplace e o servidor de autorização da instalação.
    expect(passage(await start(MARKETPLACE)).origin).toBe(MARKETPLACE);
  });

  it("o banco só guarda a conexão depois do consentimento, nunca no início", async () => {
    await start(MARKETPLACE);
    await start(MARKETPLACE);
    expect(
      await db
        .select()
        .from(marketplaceConnections)
        .where(eq(marketplaceConnections.origin, MARKETPLACE)),
    ).toEqual([]);
    expect(SECRET).toBeTruthy();
  });
});

describe("MARKETPLACE_URL não é marketplace (#333)", async () => {
  const { app, db, mailer } = await createTestApp(
    { MARKETPLACE_URL: "https://login-antigo.exemplo.test" },
    { safeFetch },
  );
  afterAll(() => app.close());

  it("com a variável preenchida, a tela é a mesma e nenhuma rota do fluxo antigo volta", async () => {
    await resetAuthData(db);
    const users = await seedUsers(db);
    const jar = await loginWithLink(app, mailer, users.owner.email);

    const page = await browse(app, jar, { url: SCREEN });

    expect(page.body).toContain(`action="${START}"`);
    expect(page.body).not.toContain("/autorizar");
    expect(page.body).not.toContain("login-antigo.exemplo.test");
    const csrf = await csrfToken(app, jar, SCREEN);
    const post = await browse(app, jar, {
      method: "POST",
      url: `${PANEL}/autorizar`,
      form: { _csrf: csrf },
    });
    expect(post.statusCode).toBe(404);
  });
});
