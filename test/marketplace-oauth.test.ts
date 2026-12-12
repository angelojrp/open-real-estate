import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import type { LightMyRequestResponse } from "fastify";
import * as client from "openid-client";
import { Value } from "typebox/value";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decryptSecret } from "../src/auth/email-settings.js";
import { safeReturnTo } from "../src/auth/return-to.js";
import { createListing, findProperty, publishOffer } from "../src/catalog/catalog.js";
import {
  destinationOffers,
  marketplaceAuthorizations,
  marketplaceConnections,
} from "../src/db/schema.js";
import { FEED_V2_PATH } from "../src/marketplace/contract.js";
import {
  createManualConnection,
  endConnectionByMarketplace,
  findActiveConnectionByToken,
  hashToken,
  listConnections,
  revokeConnection,
} from "../src/marketplace/credentials.js";
import {
  AUTHORIZATION_SERVER_METADATA_PATH,
  AUTHORIZE_PATH,
  InstallationMetadata,
  MAX_MARKETPLACE_CONNECTIONS,
  MAX_PENDING_AUTHORIZATIONS_PER_OWNER,
  PROTECTED_RESOURCE_METADATA_PATH,
  ProtectedResourceMetadata,
  REVOKE_PATH,
  TOKEN_PATH,
  TOKEN_RATE_LIMIT_PER_MINUTE,
  TokenResponse,
} from "../src/marketplace/protocol.js";
import { type ResolveAll, safeFetchJson } from "../src/net/safe-fetch.js";
import { saveStartingPoint } from "../src/routes/panel/sharing.js";
import {
  browse,
  CookieJar,
  csrfFrom,
  loginWithLink,
  nextAddress,
  type SeededUsers,
  seedUsers,
} from "./auth-helpers.js";
import { createTestApp, resetAuthData, resetCatalogData, TEST_BASE_URL } from "./helpers.js";

/**
 * Servidor de autorização OAuth 2.0 da instalação (ADR-019, #323). O
 * marketplace é um cliente feito com o openid-client (biblioteca comum de
 * cliente OAuth 2.0), que fala com a aplicação pelo app.inject. O documento
 * do cliente fica num servidor local: os endereços https de exemplo são
 * levados a ele pelo próprio safeFetchJson, com localDoubles; os demais
 * endereços passam pela busca de verdade, com um DNS que responde IP privado.
 */

const MARKETPLACE = "https://marketplace.exemplo.test";
const VITRINE = "https://vitrine.exemplo.test";
const DOUBLE_HOSTS = new Set([new URL(MARKETPLACE).host, new URL(VITRINE).host]);
const clientIdOf = (origin: string) => `${origin}/oauth/client.json`;
const redirectOf = (origin: string) => `${origin}/conexoes/retorno`;
/** Exemplo da RFC 7636: o code_challenge é o S256 do code_verifier. */
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const STATE = "estado-de-teste-0123456789";
const SECRET = "test-secret-0123456789abcdef0123456789";

const connectionToken = () => `mkt_conexao_${randomBytes(24).toString("base64url")}`;

// ── Servidor do marketplace (só o documento do cliente) ─────────────────────

interface Served {
  status?: number;
  headers?: Record<string, string>;
  body: string;
}
/** Documentos servidos, por host + caminho. */
const served = new Map<string, Served>();
let server: Server;
let local = "";
let hits = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    hits += 1;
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

/** Qualquer nome resolve para um IP da rede interna. */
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

function clientDocument(origin: string, overrides: Record<string, unknown> = {}) {
  return {
    client_id: clientIdOf(origin),
    client_name: origin === MARKETPLACE ? "Marketplace Exemplo" : "Vitrine Exemplo",
    client_uri: origin,
    policy_uri: `${origin}/privacidade`,
    logo_uri: `${origin}/logo.png`,
    redirect_uris: [redirectOf(origin)],
    scope: "feed.read",
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    imobiliaria_aberta: {
      protocol_versions: ["1"],
      capabilities: ["feed.read", "aviso.futuro"],
      connection_status_endpoint: `${origin}/api/conexoes/status`,
      region: { states: ["BA"], cities: [2927408] },
    },
    ...overrides,
  };
}

function publish(origin: string, document: unknown, extra: Omit<Served, "body"> = {}) {
  const url = new URL(clientIdOf(origin));
  served.set(`${url.host}${url.pathname}`, {
    ...extra,
    body: typeof document === "string" ? document : JSON.stringify(document),
  });
}

const readExample = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../docs/api/marketplace/examples/${name}.json`, import.meta.url), "utf8"),
  );

describe("servidor de autorização dos marketplaces (#323)", async () => {
  const logs: string[] = [];
  const logStream = new Writable({
    write(chunk, _encoding, done) {
      logs.push(String(chunk));
      done();
    },
  });
  const { app, db, mailer } = await createTestApp({ LOG_LEVEL: "info" }, { safeFetch, logStream });
  afterAll(() => app.close());

  let users: SeededUsers;
  let owner: CookieJar;
  /** IP do marketplace, novo a cada teste: o limite do /oauth/token é por IP. */
  let marketplaceIp = "";
  let ipCounter = 0;

  beforeEach(async () => {
    await db.delete(marketplaceAuthorizations);
    await db.delete(marketplaceConnections);
    await resetAuthData(db);
    users = await seedUsers(db);
    owner = await loginWithLink(app, mailer, users.owner.email);
    ipCounter += 1;
    marketplaceIp = `203.0.113.${ipCounter % 250}`;
    served.clear();
    publish(MARKETPLACE, clientDocument(MARKETPLACE));
    publish(VITRINE, clientDocument(VITRINE));
  });

  // ── Marketplace com o openid-client ───────────────────────────────────────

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
      remoteAddress: marketplaceIp,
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

  async function marketplaceClient(origin: string) {
    const config = await client.discovery(
      new URL(TEST_BASE_URL),
      clientIdOf(origin),
      undefined,
      client.None(),
      { algorithm: "oauth2", [client.customFetch]: injectFetch },
    );
    return { origin, config };
  }
  type Marketplace = Awaited<ReturnType<typeof marketplaceClient>>;

  /** Página de passagem: o endereço do marketplace no Refresh. */
  function passage(response: LightMyRequestResponse): URL {
    const match = /^0;url=(.+)$/.exec(String(response.headers.refresh ?? ""));
    if (!match?.[1]) throw new Error(`sem página de passagem: ${response.statusCode}`);
    return new URL(match[1]);
  }

  async function decide(jar: CookieJar, html: string, decisao: "autorizar" | "recusar") {
    const pedido = /name="pedido" value="([^"]+)"/.exec(html)?.[1];
    if (!pedido) throw new Error("consentimento sem pedido");
    return browse(app, jar, {
      method: "POST",
      url: AUTHORIZE_PATH,
      form: { _csrf: csrfFrom(html), pedido, decisao },
    });
  }

  /** O dono abre o pedido no navegador e autoriza; devolve o retorno ao marketplace. */
  async function approve(jar: CookieJar, authorizationUrl: URL) {
    expect(authorizationUrl.origin).toBe(TEST_BASE_URL);
    const consent = await browse(app, jar, {
      url: `${authorizationUrl.pathname}${authorizationUrl.search}`,
    });
    expect(consent.statusCode).toBe(200);
    const decision = await decide(jar, consent.body, "autorizar");
    return { consent, callback: passage(decision) };
  }

  /** Conexão completa pelo openid-client: autorização, consentimento e troca do código. */
  async function connect(marketplace: Marketplace, token = connectionToken()) {
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const url = client.buildAuthorizationUrl(marketplace.config, {
      redirect_uri: redirectOf(marketplace.origin),
      scope: "feed.read",
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
    });
    const { consent, callback } = await approve(owner, url);
    const tokens = await client.authorizationCodeGrant(
      marketplace.config,
      callback,
      { pkceCodeVerifier: verifier, expectedState: state },
      { connection_token: token },
    );
    return { tokens, consent, callback };
  }

  const feed = (token: string) =>
    app.inject({ url: FEED_V2_PATH, headers: { authorization: `Bearer ${token}` } });

  // ── Pedido montado à mão ───────────────────────────────────────────────────

  function authorizeQuery(overrides: Record<string, string | undefined> = {}) {
    const params: Record<string, string | undefined> = {
      response_type: "code",
      client_id: clientIdOf(MARKETPLACE),
      redirect_uri: redirectOf(MARKETPLACE),
      scope: "feed.read",
      state: STATE,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      ...overrides,
    };
    const search = new URLSearchParams(
      Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    return `${AUTHORIZE_PATH}?${search}`;
  }

  /** Código emitido pelo consentimento do dono, para o pedido montado à mão. */
  async function codeFor(query = authorizeQuery()) {
    const consent = await browse(app, owner, { url: query });
    expect(consent.statusCode).toBe(200);
    const back = passage(await decide(owner, consent.body, "autorizar"));
    const code = back.searchParams.get("code");
    if (!code) throw new Error("retorno sem código");
    return code;
  }

  function tokenRequest(form: Record<string, string>, ip = marketplaceIp) {
    return app.inject({
      method: "POST",
      url: TOKEN_PATH,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(form).toString(),
      remoteAddress: ip,
    });
  }

  const exchange = (code: string, overrides: Record<string, string> = {}, ip = marketplaceIp) =>
    tokenRequest(
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectOf(MARKETPLACE),
        client_id: clientIdOf(MARKETPLACE),
        code_verifier: VERIFIER,
        connection_token: connectionToken(),
        ...overrides,
      },
      ip,
    );

  function revokeRequest(form: Record<string, string>, ip = marketplaceIp) {
    return app.inject({
      method: "POST",
      url: REVOKE_PATH,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(form).toString(),
      remoteAddress: ip,
    });
  }

  const authorizationRows = () => db.select().from(marketplaceAuthorizations);

  // ── Metadados ─────────────────────────────────────────────────────────────

  describe("metadados", () => {
    it("publica os metadados RFC 8414 iguais ao exemplo da especificação", async () => {
      const response = await app.inject({ url: AUTHORIZATION_SERVER_METADATA_PATH });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toMatch(/^application\/json/);
      const body = response.json();
      expect(Value.Check(InstallationMetadata, body)).toBe(true);
      expect(body).toEqual(readExample("installation-metadata"));
    });

    it("publica os metadados do recurso (RFC 9728) iguais ao exemplo", async () => {
      const response = await app.inject({ url: PROTECTED_RESOURCE_METADATA_PATH });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(Value.Check(ProtectedResourceMetadata, body)).toBe(true);
      expect(body).toEqual(readExample("protected-resource"));
    });
  });

  // ── Fluxo completo com a biblioteca ───────────────────────────────────────

  describe("cliente comum de OAuth 2.0", () => {
    it("conecta, lê o feed e encerra a conexão pela revogação", async () => {
      const before = logs.length;
      const marketplace = await marketplaceClient(MARKETPLACE);
      expect(marketplace.config.serverMetadata().issuer).toBe(TEST_BASE_URL);
      const extension = marketplace.config.serverMetadata().imobiliaria_aberta as {
        protocol_versions: string[];
        feed_endpoint: string;
      };
      expect(extension.protocol_versions).toContain("1");

      const sent = connectionToken();
      const { tokens, consent, callback } = await connect(marketplace, sent);
      expect(callback.origin + callback.pathname).toBe(redirectOf(MARKETPLACE));
      expect(callback.searchParams.get("iss")).toBe(TEST_BASE_URL);
      expect(consent.body).not.toContain("data-consent-replace");
      expect(tokens.access_token).toMatch(/^imobiliaria_aberta_feed_[A-Za-z0-9_-]{43}$/);
      expect(tokens.scope).toBe("feed.read");
      expect(tokens.refresh_token).toBeUndefined();
      expect(tokens.expires_in).toBeUndefined();

      const read = await client.fetchProtectedResource(
        marketplace.config,
        tokens.access_token,
        new URL(extension.feed_endpoint),
        "GET",
      );
      expect(read.status).toBe(200);
      expect(((await read.json()) as { offers: unknown[] }).offers).toEqual([]);

      const [connection] = await listConnections(db);
      expect(connection).toMatchObject({
        kind: "oauth",
        name: "Marketplace Exemplo",
        origin: MARKETPLACE,
        clientId: clientIdOf(MARKETPLACE),
        tokenHint: tokens.access_token.slice(-4),
      });
      const [row] = await db.select().from(marketplaceConnections);
      expect(row?.createdByUserId).toBe(users.owner.id);
      expect(decryptSecret(row?.connectionToken ?? "", SECRET)).toBe(sent);
      expect(row?.connectionToken).not.toContain(sent);
      expect(row?.policyUri).toBe(`${MARKETPLACE}/privacidade`);
      expect(row?.statusEndpoint).toBe(`${MARKETPLACE}/api/conexoes/status`);
      expect(JSON.parse(row?.capabilities ?? "[]")).toEqual(["feed.read"]);
      expect(JSON.parse(row?.region ?? "{}")).toEqual({ states: ["BA"], cities: [2927408] });

      await client.tokenRevocation(marketplace.config, tokens.access_token);
      expect((await feed(tokens.access_token)).statusCode).toBe(401);
      expect(await listConnections(db)).toEqual([]);
      const [ended] = await db.select().from(marketplaceConnections);
      expect(ended?.status).toBe("ended");
      expect(ended?.revokedAt).toBeInstanceOf(Date);

      // Nada do que é segredo foi para o log.
      const written = logs.slice(before).join("\n");
      expect(written).toContain("marketplace: conexão ligada pelo OAuth");
      for (const secret of [
        tokens.access_token,
        sent,
        callback.searchParams.get("code") ?? "",
        callback.searchParams.get("state") ?? "",
      ]) {
        expect(written).not.toContain(secret);
      }
    });

    it("a resposta do token segue o esquema publicado e não é guardada em cache", async () => {
      const response = await exchange(await codeFor());
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      const body = response.json();
      expect(Value.Check(TokenResponse, body)).toBe(true);
      expect(Object.keys(body).sort()).toEqual(["access_token", "scope", "token_type"]);
      expect(body.token_type).toBe("Bearer");
    });

    it("dois marketplaces se conectam e convivem, cada um com a própria chave", async () => {
      const first = await connect(await marketplaceClient(MARKETPLACE));
      const second = await connect(await marketplaceClient(VITRINE));
      const connections = await listConnections(db);
      expect(connections.map((item) => [item.origin, item.name])).toEqual([
        [MARKETPLACE, "Marketplace Exemplo"],
        [VITRINE, "Vitrine Exemplo"],
      ]);
      expect((await feed(first.tokens.access_token)).statusCode).toBe(200);
      expect((await feed(second.tokens.access_token)).statusCode).toBe(200);

      const response = await revokeRequest({
        token: first.tokens.access_token,
        client_id: clientIdOf(MARKETPLACE),
      });
      expect(response.statusCode).toBe(200);
      expect((await feed(first.tokens.access_token)).statusCode).toBe(401);
      expect((await feed(second.tokens.access_token)).statusCode).toBe(200);
    });

    it("autorizar de novo o mesmo marketplace troca a chave sem criar outra conexão", async () => {
      const marketplace = await marketplaceClient(MARKETPLACE);
      const first = await connect(marketplace);
      const [before] = await listConnections(db);
      const newer = connectionToken();
      const second = await connect(marketplace, newer);
      expect(second.consent.body).toContain("data-consent-replace");
      const connections = await listConnections(db);
      expect(connections).toHaveLength(1);
      expect(connections[0]?.id).toBe(before?.id);
      expect((await feed(first.tokens.access_token)).statusCode).toBe(401);
      expect((await feed(second.tokens.access_token)).statusCode).toBe(200);
      const [row] = await db.select().from(marketplaceConnections);
      expect(decryptSecret(row?.connectionToken ?? "", SECRET)).toBe(newer);
    });
  });

  // ── Sessão e papel ────────────────────────────────────────────────────────

  describe("quem autoriza", () => {
    it("sem sessão, entra pelo link por e-mail e volta ao pedido", async () => {
      const browser = new CookieJar();
      const query = authorizeQuery();
      const first = await browse(app, browser, { url: query });
      expect(first.statusCode).toBe(303);
      const login = new URL(String(first.headers.location), TEST_BASE_URL);
      expect(login.pathname).toBe("/entrar");
      expect(login.searchParams.get("voltar")).toBe(query);
      expect(safeReturnTo(query)).toBe(query);
      expect(await authorizationRows()).toEqual([]);

      const page = await browse(app, browser, { url: `${login.pathname}${login.search}` });
      await browse(app, browser, {
        method: "POST",
        url: "/entrar/link",
        form: { _csrf: csrfFrom(page.body), email: users.owner.email, voltar: query },
        remoteAddress: nextAddress(),
      });
      const link = mailer.lastLinkTo(users.owner.email);
      expect(link?.searchParams.get("voltar")).toBe(query);
      const verify = new URLSearchParams({
        token: link?.searchParams.get("token") ?? "",
        callbackURL: query,
        errorCallbackURL: "/entrar",
      });
      const verified = await browse(app, browser, {
        url: `/api/auth/magic-link/verify?${verify}`,
        remoteAddress: nextAddress(),
      });
      expect(verified.statusCode).toBe(302);
      const back = new URL(String(verified.headers.location), TEST_BASE_URL);
      expect(`${back.pathname}${back.search}`).toBe(query);

      const consent = await browse(app, browser, { url: query });
      expect(consent.statusCode).toBe(200);
      expect(consent.body).toContain("data-consent");
    });

    it("a equipe recebe uma recusa, e o pedido não volta ao marketplace", async () => {
      const assistant = await loginWithLink(app, mailer, users.assistant.email);
      hits = 0;
      const response = await browse(app, assistant, { url: authorizeQuery() });
      expect(response.statusCode).toBe(403);
      expect(response.body).toContain("Só o dono do site autoriza marketplaces");
      expect(response.headers.refresh).toBeUndefined();
      expect(hits).toBe(0);
      expect(await authorizationRows()).toEqual([]);
    });

    it("a decisão exige o token CSRF", async () => {
      const consent = await browse(app, owner, { url: authorizeQuery() });
      const pedido = /name="pedido" value="([^"]+)"/.exec(consent.body)?.[1] ?? "";
      const response = await browse(app, owner, {
        method: "POST",
        url: AUTHORIZE_PATH,
        form: { pedido, decisao: "autorizar" },
      });
      expect(response.statusCode).toBe(403);
      expect(response.headers["content-type"]).toMatch(/^text\/html/);
      expect(response.headers.refresh).toBeUndefined();
      const [row] = await authorizationRows();
      expect(row?.codeHash).toBeNull();
    });
  });

  // ── Tela de consentimento ─────────────────────────────────────────────────

  describe("tela de consentimento", () => {
    it("mostra a origem em destaque, o nome marcado e não pode ser embutida", async () => {
      publish(
        MARKETPLACE,
        clientDocument(MARKETPLACE, { client_name: 'Marketplace <img src=x onerror="alert(1)">' }),
      );
      const response = await browse(app, owner, { url: authorizeQuery() });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(response.headers["x-frame-options"]).toBe("DENY");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      const body = response.body;
      expect(body).toMatch(/<h1 data-consent-origin>marketplace\.exemplo\.test<\/h1>/);
      expect(body).toContain("Marketplace &lt;img src=x onerror=&#34;alert(1)&#34;");
      expect(body).not.toContain("<img src=x");
      expect(body).toContain("(nome informado pelo marketplace)");
      expect(body).toContain("BA · Salvador – BA");
      expect(body).toContain(`href="${MARKETPLACE}/privacidade"`);
      expect(body).toContain("Nenhuma oferta marcada para divulgação");
      expect(body).toContain('value="autorizar"');
    });

    it("conta as ofertas que o marketplace vai receber (#398)", async () => {
      const ids: string[] = [];
      for (const title of ["Casa um", "Casa dois", "Casa três"]) {
        const id = await createListing(
          db,
          {
            type: "house",
            title,
            description: "Quintal amplo, a duas quadras do mar.",
            bedrooms: 3,
            bathrooms: 2,
            parkingSpaces: 1,
            builtArea: 120,
            landArea: 360,
            cityCode: 2925303,
            city: "",
            neighborhoodId: null,
            reference: "",
            latitude: null,
            longitude: null,
            locationPrecision: "city",
          },
          { purpose: "sale", priceCents: 45_000_000 },
        );
        const offerId = (await findProperty(db, id))?.offers[0]?.id ?? "";
        await publishOffer(db, id, offerId);
        ids.push(offerId);
      }
      const [first = "", second = "", third = ""] = ids;
      const recovered = "A escolha de ofertas que você tinha feito para ele volta a valer.";
      try {
        // Marketplace novo: o ponto de partida.
        await saveStartingPoint(db, "marketplace", [first], []);
        const marketplace = await marketplaceClient(MARKETPLACE);
        const fresh = await connect(marketplace);
        expect(fresh.consent.body).toContain("2 ofertas marcadas para divulgação estão no site");
        expect(fresh.consent.body).not.toContain(recovered);
        expect((await feed(fresh.tokens.access_token)).json().offers).toHaveLength(2);

        // Ligado, com a própria escolha: a seleção dele, e não o ponto de partida.
        const [connection] = await listConnections(db);
        if (!connection) throw new Error("sem conexão");
        await db.insert(destinationOffers).values({
          destinationId: connection.id,
          offerId: second,
          shared: false,
          changedAt: new Date(),
        });
        const again = await connect(marketplace);
        expect(again.consent.body).toContain("1 oferta marcada para divulgação está no site");
        expect(again.consent.body).not.toContain(recovered);

        // Desligado: a seleção que a reconexão recupera.
        await revokeConnection(db, connection.id);
        const back = await connect(marketplace);
        expect(back.consent.body).toContain("1 oferta marcada para divulgação está no site");
        expect(back.consent.body).toContain(recovered);
        const body = (await feed(back.tokens.access_token)).json() as { offers: { id: string }[] };
        expect(body.offers.map((offer) => offer.id)).toEqual([third]);

        // Outro marketplace começa pelo ponto de partida.
        const other = await browse(app, owner, {
          url: authorizeQuery({
            client_id: clientIdOf(VITRINE),
            redirect_uri: redirectOf(VITRINE),
          }),
        });
        expect(other.body).toContain("2 ofertas marcadas para divulgação estão no site");
      } finally {
        await resetCatalogData(db);
      }
    });

    it("recusar volta ao marketplace com access_denied, state e iss", async () => {
      const consent = await browse(app, owner, { url: authorizeQuery() });
      const back = passage(await decide(owner, consent.body, "recusar"));
      expect(back.origin + back.pathname).toBe(redirectOf(MARKETPLACE));
      expect(Object.fromEntries(back.searchParams)).toEqual({
        error: "access_denied",
        state: STATE,
        iss: TEST_BASE_URL,
      });
      expect(await authorizationRows()).toEqual([]);
      expect(await listConnections(db)).toEqual([]);
    });

    it("o pedido já respondido não emite outro código", async () => {
      const consent = await browse(app, owner, { url: authorizeQuery() });
      passage(await decide(owner, consent.body, "autorizar"));
      const again = await decide(owner, consent.body, "autorizar");
      expect(again.statusCode).toBe(400);
      expect(again.body).toContain("Este pedido de autorização venceu");
      expect(again.headers.refresh).toBeUndefined();
    });

    it(`no limite de ${MAX_MARKETPLACE_CONNECTIONS} conexões, uma origem nova só pode ser recusada`, async () => {
      for (let index = 0; index < MAX_MARKETPLACE_CONNECTIONS; index += 1) {
        await createManualConnection(db, users.owner.id, `Portal ${index}`);
      }
      const consent = await browse(app, owner, { url: authorizeQuery() });
      expect(consent.statusCode).toBe(200);
      expect(consent.body).toContain("data-consent-limit");
      expect(consent.body).not.toContain('value="autorizar"');
      const forced = await decide(owner, consent.body, "autorizar");
      expect(forced.statusCode).toBe(409);
      expect(forced.body).toContain("data-consent-limit");
      expect(forced.headers.refresh).toBeUndefined();
      const [row] = await authorizationRows();
      expect(row?.codeHash).toBeNull();
    });

    it("no limite, o marketplace já conectado ainda troca a chave", async () => {
      const marketplace = await marketplaceClient(MARKETPLACE);
      const first = await connect(marketplace);
      for (let index = 1; index < MAX_MARKETPLACE_CONNECTIONS; index += 1) {
        await createManualConnection(db, users.owner.id, `Portal ${index}`);
      }
      const second = await connect(marketplace);
      expect(second.consent.body).not.toContain("data-consent-limit");
      expect(await listConnections(db)).toHaveLength(MAX_MARKETPLACE_CONNECTIONS);
      expect((await feed(first.tokens.access_token)).statusCode).toBe(401);
      expect((await feed(second.tokens.access_token)).statusCode).toBe(200);
    });

    it(`até ${MAX_PENDING_AUTHORIZATIONS_PER_OWNER} autorizações pendentes; recarregar não conta`, async () => {
      for (let index = 0; index < MAX_PENDING_AUTHORIZATIONS_PER_OWNER; index += 1) {
        const query = authorizeQuery({ state: `estado-pendente-${index}` });
        expect((await browse(app, owner, { url: query })).statusCode).toBe(200);
        expect((await browse(app, owner, { url: query })).statusCode).toBe(200);
      }
      expect(await authorizationRows()).toHaveLength(MAX_PENDING_AUTHORIZATIONS_PER_OWNER);
      const busy = await browse(app, owner, { url: authorizeQuery({ state: "mais-um" }) });
      const back = passage(busy);
      expect(Object.fromEntries(back.searchParams)).toEqual({
        error: "temporarily_unavailable",
        state: "mais-um",
        iss: TEST_BASE_URL,
      });
    });

    it("pedidos pendentes de outra origem não bloqueiam o marketplace (#350)", async () => {
      // Uma página maliciosa abre o limite de pedidos com o documento de outro cliente.
      for (let index = 0; index < MAX_PENDING_AUTHORIZATIONS_PER_OWNER; index += 1) {
        const query = authorizeQuery({
          client_id: clientIdOf(VITRINE),
          redirect_uri: redirectOf(VITRINE),
          state: `estado-da-vitrine-${index}`,
        });
        expect((await browse(app, owner, { url: query })).statusCode).toBe(200);
      }
      const marketplace = await marketplaceClient(MARKETPLACE);
      const { tokens } = await connect(marketplace);
      expect((await feed(tokens.access_token)).statusCode).toBe(200);
    });
  });

  // ── Recusas na tela, sem voltar ao marketplace ────────────────────────────

  describe("documento do cliente recusado com mensagem clara", () => {
    async function expectRefused(query: string, message: string) {
      const response = await browse(app, owner, { url: query });
      expect(response.statusCode).toBe(400);
      expect(response.headers.refresh).toBeUndefined();
      expect(response.headers.location).toBeUndefined();
      expect(response.body).toContain("data-authorize-error");
      expect(response.body).toContain(message);
      expect(response.body).toContain("Nada foi enviado ao marketplace.");
      expect(await authorizationRows()).toEqual([]);
    }

    it("client_id sem HTTPS", async () => {
      hits = 0;
      await expectRefused(
        authorizeQuery({ client_id: "http://marketplace.exemplo.test/oauth/client.json" }),
        "precisa ser um endereço HTTPS",
      );
      expect(hits).toBe(0);
    });

    it("client_id em endereço privado, escrito como IP ou resolvido pelo DNS", async () => {
      await expectRefused(
        authorizeQuery({ client_id: "https://10.0.0.5/oauth/client.json" }),
        "aponta para uma rede interna",
      );
      await expectRefused(
        authorizeQuery({ client_id: "https://interno.exemplo.test/oauth/client.json" }),
        "aponta para uma rede interna",
      );
    });

    it("documento com redirecionamento", async () => {
      publish(MARKETPLACE, "{}", {
        status: 302,
        headers: { location: `${VITRINE}/oauth/client.json` },
      });
      await expectRefused(authorizeQuery(), "não segue redirecionamentos");
    });

    it("documento inválido: JSON quebrado, outro tipo, grande demais ou fora do esquema", async () => {
      publish(MARKETPLACE, "{nao é json");
      await expectRefused(authorizeQuery(), "não é um JSON válido");
      publish(MARKETPLACE, JSON.stringify(clientDocument(MARKETPLACE)), {
        headers: { "content-type": "text/html" },
      });
      await expectRefused(authorizeQuery(), "não devolveu um documento JSON");
      publish(MARKETPLACE, clientDocument(MARKETPLACE, { padding: "x".repeat(17 * 1024) }));
      await expectRefused(authorizeQuery(), "grande demais");
      const { client_name: _name, ...withoutName } = clientDocument(MARKETPLACE);
      publish(MARKETPLACE, withoutName);
      await expectRefused(authorizeQuery(), "não segue a especificação");
      served.clear();
      await expectRefused(authorizeQuery(), "respondeu com um erro");
    });

    it("documento de outra versão, de outro endereço, com segredo ou fora da origem", async () => {
      const base = clientDocument(MARKETPLACE);
      publish(MARKETPLACE, {
        ...base,
        imobiliaria_aberta: { ...base.imobiliaria_aberta, protocol_versions: ["2"] },
      });
      await expectRefused(authorizeQuery(), "versão 1 do protocolo");
      publish(MARKETPLACE, { ...base, client_id: `${MARKETPLACE}/outro.json` });
      await expectRefused(authorizeQuery(), "client_id diferente");
      publish(MARKETPLACE, { ...base, client_secret: "segredo" });
      await expectRefused(authorizeQuery(), "clientes públicos");
      publish(MARKETPLACE, {
        ...base,
        redirect_uris: [redirectOf(MARKETPLACE), `${VITRINE}/retorno`],
      });
      await expectRefused(authorizeQuery(), "fora da origem");
      publish(MARKETPLACE, {
        ...base,
        imobiliaria_aberta: {
          ...base.imobiliaria_aberta,
          connection_status_endpoint: `${VITRINE}/status`,
        },
      });
      await expectRefused(authorizeQuery(), "fora da origem");
    });

    it("redirect_uri fora do documento", async () => {
      await expectRefused(
        authorizeQuery({ redirect_uri: `${MARKETPLACE}/outro-retorno` }),
        "O endereço de retorno pedido não está entre os declarados",
      );
      await expectRefused(
        authorizeQuery({ redirect_uri: `${redirectOf(MARKETPLACE)}/` }),
        "O endereço de retorno pedido não está entre os declarados",
      );
    });

    it("pedido sem client_id ou com redirect_uri repetido", async () => {
      await expectRefused(authorizeQuery({ client_id: undefined }), "Pedido de conexão incompleto");
      await expectRefused(
        `${authorizeQuery()}&redirect_uri=${encodeURIComponent(`${VITRINE}/x`)}`,
        "Pedido de conexão incompleto",
      );
    });
  });

  // ── Erros que voltam ao marketplace ───────────────────────────────────────

  describe("erros do pedido devolvidos ao marketplace", () => {
    it.each([
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ response_type: undefined }, "invalid_request"],
      [{ code_challenge: undefined }, "invalid_request"],
      [{ code_challenge: "curto" }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge_method: undefined }, "invalid_request"],
      [{ scope: undefined }, "invalid_request"],
      [{ scope: "feed.read feed.write" }, "invalid_scope"],
      [{ scope: "openid" }, "invalid_scope"],
    ])("%j → %s", async (overrides, error) => {
      const response = await browse(app, owner, { url: authorizeQuery(overrides) });
      const back = passage(response);
      expect(back.origin + back.pathname).toBe(redirectOf(MARKETPLACE));
      expect(Object.fromEntries(back.searchParams)).toEqual({
        error,
        state: STATE,
        iss: TEST_BASE_URL,
      });
      expect(await authorizationRows()).toEqual([]);
    });

    it("sem state, o erro volta sem state", async () => {
      const back = passage(await browse(app, owner, { url: authorizeQuery({ state: undefined }) }));
      expect(Object.fromEntries(back.searchParams)).toEqual({
        error: "invalid_request",
        iss: TEST_BASE_URL,
      });
    });
  });

  // ── Token ─────────────────────────────────────────────────────────────────

  describe("/oauth/token", () => {
    it("código reutilizado é recusado e revoga a chave emitida com ele", async () => {
      const code = await codeFor();
      const first = await exchange(code);
      expect(first.statusCode).toBe(200);
      const token = first.json().access_token as string;
      expect((await feed(token)).statusCode).toBe(200);

      const again = await exchange(code);
      expect(again.statusCode).toBe(400);
      expect(again.json().error).toBe("invalid_grant");
      expect((await feed(token)).statusCode).toBe(401);
      expect(await listConnections(db)).toEqual([]);
      // A conexão revogada pelo reuso não guarda o connection_token (#383).
      const rows = await db.select().from(marketplaceConnections);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.revokedAt).toBeInstanceOf(Date);
      expect(rows[0]?.connectionToken).toBeNull();
    });

    it("o reuso de um código antigo não derruba a chave de uma autorização posterior", async () => {
      const oldCode = await codeFor();
      expect((await exchange(oldCode)).statusCode).toBe(200);
      const newer = await exchange(await codeFor(authorizeQuery({ state: "segunda-vez" })));
      const token = newer.json().access_token as string;
      expect((await exchange(oldCode)).json().error).toBe("invalid_grant");
      expect((await feed(token)).statusCode).toBe(200);
    });

    it("código vencido é recusado", async () => {
      const code = await codeFor();
      await db.update(marketplaceAuthorizations).set({ expiresAt: new Date(Date.now() - 1000) });
      const response = await exchange(code);
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe("invalid_grant");
      expect(await listConnections(db)).toEqual([]);
    });

    it("code_verifier errado é recusado sem gastar o código", async () => {
      const code = await codeFor();
      const wrong = await exchange(code, { code_verifier: "x".repeat(43) });
      expect(wrong.statusCode).toBe(400);
      expect(wrong.json().error).toBe("invalid_grant");
      expect((await exchange(code)).statusCode).toBe(200);
    });

    it("redirect_uri ou client_id diferentes do pedido são recusados", async () => {
      const code = await codeFor();
      for (const overrides of [
        { redirect_uri: `${MARKETPLACE}/outro-retorno` },
        { client_id: clientIdOf(VITRINE) },
        { code: `${code}x` },
      ]) {
        const response = await exchange(code, overrides);
        expect(response.statusCode).toBe(400);
        expect(response.json().error).toBe("invalid_grant");
      }
      expect(await listConnections(db)).toEqual([]);
    });

    it("pedido malformado recebe invalid_request ou unsupported_grant_type", async () => {
      const code = await codeFor();
      const base = {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectOf(MARKETPLACE),
        client_id: clientIdOf(MARKETPLACE),
        code_verifier: VERIFIER,
        connection_token: connectionToken(),
      };
      const { connection_token: _token, ...withoutConnection } = base;
      const cases: [Record<string, string>, string][] = [
        [withoutConnection, "invalid_request"],
        [{ ...base, connection_token: "curto" }, "invalid_request"],
        [{ ...base, connection_token: `${"a".repeat(40)} espaço` }, "invalid_request"],
        [{ ...base, code_verifier: "curto" }, "invalid_request"],
        [{ ...base, grant_type: "refresh_token" }, "unsupported_grant_type"],
      ];
      for (const [form, error] of cases) {
        const response = await tokenRequest(form, nextAddress());
        expect(response.statusCode).toBe(400);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json().error).toBe(error);
      }
      const json = await app.inject({
        method: "POST",
        url: TOKEN_PATH,
        headers: { "content-type": "application/json" },
        payload: JSON.stringify(base),
        remoteAddress: nextAddress(),
      });
      expect(json.statusCode).toBe(400);
      expect(json.json().error).toBe("invalid_request");
      // Nenhuma recusa gastou o código.
      expect((await exchange(code)).statusCode).toBe(200);
    });

    it(`limita a ${TOKEN_RATE_LIMIT_PER_MINUTE} tentativas por minuto com o mesmo código`, async () => {
      const code = await codeFor();
      for (let index = 0; index < TOKEN_RATE_LIMIT_PER_MINUTE; index += 1) {
        const wrong = await exchange(code, { code_verifier: "x".repeat(43) });
        expect(wrong.statusCode).toBe(400);
      }
      const limited = await exchange(code);
      expect(limited.statusCode).toBe(429);
      expect(limited.headers["retry-after"]).toBeDefined();
    });

    it("pedidos de outros clientes atrás do mesmo proxy não esgotam o limite do marketplace (#350)", async () => {
      // Sem TRUST_PROXY, todos chegam com o IP do proxy da hospedagem.
      const proxy = "192.0.2.77";
      for (let index = 0; index < TOKEN_RATE_LIMIT_PER_MINUTE * 2; index += 1) {
        await tokenRequest({ grant_type: "x" }, proxy);
        await exchange(randomBytes(32).toString("base64url"), {}, proxy);
      }
      const code = await codeFor();
      expect((await exchange(code, {}, proxy)).statusCode).toBe(200);
    });
  });

  // ── Revogação ─────────────────────────────────────────────────────────────

  describe("/oauth/revoke", () => {
    it("chave desconhecida responde 200 sem corpo", async () => {
      const response = await revokeRequest({
        token: `imobiliaria_aberta_feed_${randomBytes(32).toString("base64url")}`,
        client_id: clientIdOf(MARKETPLACE),
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe("");
    });

    it("client_id de outra origem recebe unauthorized_client, e a chave continua", async () => {
      const token = (await exchange(await codeFor())).json().access_token as string;
      const response = await revokeRequest({ token, client_id: clientIdOf(VITRINE) });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "unauthorized_client" });
      const missing = await revokeRequest({ token });
      expect(missing.json()).toEqual({ error: "unauthorized_client" });
      expect((await feed(token)).statusCode).toBe(200);
    });

    it("a conexão por OAuth revogada fica encerrada e sem o connection_token (#383)", async () => {
      const token = (await exchange(await codeFor())).json().access_token as string;
      const response = await revokeRequest({ token, client_id: clientIdOf(MARKETPLACE) });
      expect(response.statusCode).toBe(200);
      expect((await feed(token)).statusCode).toBe(401);
      const [row] = await db.select().from(marketplaceConnections);
      expect(row?.revokedAt).toBeInstanceOf(Date);
      expect(row?.status).toBe("ended");
      expect(row?.connectionToken).toBeNull();
    });

    it("a chave de conexão manual é revogada sem client_id", async () => {
      const manual = await createManualConnection(db, users.owner.id, "Portal Exemplo");
      if (manual === "limit") throw new Error("limite");
      const response = await revokeRequest({ token: manual.token });
      expect(response.statusCode).toBe(200);
      expect((await feed(manual.token)).statusCode).toBe(401);
    });

    it("a chave antiga não encerra a conexão que trocou de chave numa reconexão (#360)", async () => {
      const old = (await exchange(await codeFor())).json().access_token as string;
      // Primeira etapa da revogação com a chave antiga: a busca pela conexão.
      const found = await findActiveConnectionByToken(db, old);
      if (!found) throw new Error("conexão não encontrada");
      // Reconexão da mesma origem entre a busca e o encerramento: a linha é
      // reaproveitada com a chave nova.
      const renewed = (await exchange(await codeFor())).json().access_token as string;
      expect((await findActiveConnectionByToken(db, renewed))?.id).toBe(found.id);
      // Segunda etapa: o encerramento com o hash da chave enviada não muda nada.
      expect(await endConnectionByMarketplace(db, found.id, hashToken(old))).toBe(false);
      const [row] = await db
        .select()
        .from(marketplaceConnections)
        .where(eq(marketplaceConnections.id, found.id));
      expect(row?.revokedAt).toBeNull();
      expect(row?.status).not.toBe("ended");
      expect((await feed(renewed)).statusCode).toBe(200);
      // Pelo /oauth/revoke, a chave antiga também não derruba a nova.
      const response = await revokeRequest({ token: old, client_id: clientIdOf(MARKETPLACE) });
      expect(response.statusCode).toBe(200);
      expect((await feed(renewed)).statusCode).toBe(200);
    });

    it("sem token, invalid_request", async () => {
      const response = await revokeRequest({ client_id: clientIdOf(MARKETPLACE) });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe("invalid_request");
    });

    it("pedidos de outros clientes atrás do mesmo proxy não impedem a revogação (#350)", async () => {
      const token = (await exchange(await codeFor())).json().access_token as string;
      const proxy = "192.0.2.78";
      for (let index = 0; index < TOKEN_RATE_LIMIT_PER_MINUTE * 2; index += 1) {
        await revokeRequest({}, proxy);
        await revokeRequest(
          { token: `imobiliaria_aberta_feed_${randomBytes(32).toString("base64url")}` },
          proxy,
        );
      }
      const response = await revokeRequest({ token, client_id: clientIdOf(MARKETPLACE) }, proxy);
      expect(response.statusCode).toBe(200);
      expect((await feed(token)).statusCode).toBe(401);
    });

    it(`limita a ${TOKEN_RATE_LIMIT_PER_MINUTE} pedidos por minuto com a mesma chave`, async () => {
      const token = `imobiliaria_aberta_feed_${randomBytes(32).toString("base64url")}`;
      for (let index = 0; index < TOKEN_RATE_LIMIT_PER_MINUTE; index += 1) {
        expect((await revokeRequest({ token }, nextAddress())).statusCode).toBe(200);
      }
      expect((await revokeRequest({ token }, nextAddress())).statusCode).toBe(429);
    });
  });

  it("o dono sem sessão vai à entrada mesmo depois de muitos pedidos do mesmo IP (#350)", async () => {
    const stranger = new CookieJar();
    for (let index = 0; index < 40; index += 1) {
      const response = await browse(app, stranger, {
        url: authorizeQuery({ state: `estranho-${index}` }),
        remoteAddress: "192.0.2.79",
      });
      expect(response.statusCode).toBe(303);
    }
    const first = await browse(app, new CookieJar(), {
      url: authorizeQuery(),
      remoteAddress: "192.0.2.79",
    });
    expect(first.statusCode).toBe(303);
    expect(new URL(String(first.headers.location), TEST_BASE_URL).pathname).toBe("/entrar");
  });

  it("a autorização vencida não vale e sai da tabela depois do prazo de guarda", async () => {
    await browse(app, owner, { url: authorizeQuery() });
    await db
      .update(marketplaceAuthorizations)
      .set({ expiresAt: new Date(Date.now() - 60 * 60 * 1000) })
      .where(eq(marketplaceAuthorizations.userId, users.owner.id));
    await browse(app, owner, { url: authorizeQuery({ state: "outro-pedido" }) });
    const rows = await authorizationRows();
    expect(rows.map((row) => row.state)).toEqual(["outro-pedido"]);
  });
});
