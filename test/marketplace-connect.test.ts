import { createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import { eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { marketplaceConnectionRequests, marketplaceCredentials } from "../src/db/schema.js";
import { FEED_PATH } from "../src/marketplace/contract.js";
import { hashToken } from "../src/marketplace/credentials.js";
import { INSTALLED_VERSION } from "../src/updates/releases.js";
import {
  browse,
  type CookieJar,
  csrfToken,
  loginWithLink,
  type SeededUsers,
  seedBroker,
  seedUsers,
} from "./auth-helpers.js";
import { closedPortUrl, FakeMarketplace } from "./fake-marketplace.js";
import { createTestApp, resetAuthData, TEST_BASE_URL } from "./helpers.js";

type TestApp = Awaited<ReturnType<typeof createTestApp>>["app"];
type Response = Awaited<ReturnType<typeof browse>>;

const PANEL = "/painel/marketplace";

/** Endereço da página de passagem (cabeçalho Refresh), nunca um redirecionamento do formulário. */
function authorizationUrl(response: Response): string {
  expect(response.statusCode).toBe(200);
  expect(response.headers.location).toBeUndefined();
  const refresh = String(response.headers.refresh ?? "");
  expect(refresh.startsWith("0;url=")).toBe(true);
  return refresh.slice("0;url=".length);
}

/** O dono clica em "Conectar ao marketplace". */
async function startConnect(app: TestApp, jar: CookieJar): Promise<Response> {
  const csrf = await csrfToken(app, jar, PANEL);
  return browse(app, jar, { method: "POST", url: `${PANEL}/autorizar`, form: { _csrf: csrf } });
}

function notice(response: Response): string | null {
  expect(response.statusCode).toBe(303);
  return new URL(String(response.headers.location), TEST_BASE_URL).searchParams.get("aviso");
}

async function feedStatus(app: TestApp, token: string): Promise<number> {
  const response = await app.inject({
    url: FEED_PATH,
    headers: { authorization: `Bearer ${token}` },
  });
  return response.statusCode;
}

describe("conexão com o marketplace por redirecionamento", async () => {
  const logStream = new PassThrough();
  const log: string[] = [];
  logStream.on("data", (chunk) => log.push(String(chunk)));
  const fake = await FakeMarketplace.start();
  const { app, db, mailer } = await createTestApp(
    { MARKETPLACE_URL: fake.issuer, LOG_LEVEL: "info" },
    { logStream },
  );
  let users: SeededUsers;
  let jar: CookieJar;

  afterAll(async () => {
    await app.close();
    await fake.stop();
  });

  beforeEach(async () => {
    await db.delete(marketplaceCredentials);
    await db.delete(marketplaceConnectionRequests);
    await resetAuthData(db);
    mailer.messages.length = 0;
    fake.feedCredentials.length = 0;
    fake.feedErrors.length = 0;
    fake.feedRequests.length = 0;
    log.length = 0;
    users = await seedUsers(db);
    jar = await loginWithLink(app, mailer, users.owner.email);
  });

  /** Conexão completa: o dono aprova no marketplace e volta. */
  async function connect(): Promise<{ back: string; returned: Response }> {
    const started = await startConnect(app, jar);
    const back = fake.approveFeed(authorizationUrl(started));
    const returned = await browse(app, jar, { url: back });
    return { back, returned };
  }

  it("mostra o botão que leva ao marketplace e a chave para copiar como alternativa", async () => {
    const page = await browse(app, jar, { url: PANEL });

    expect(page.body).toContain(`action="${PANEL}/autorizar"`);
    expect(page.body).toContain("Conectar ao marketplace");
    expect(page.body).toContain(`action="${PANEL}/conectar"`);
    expect(page.body).toContain("Gerar chave para copiar");
    expect(page.body).toContain("quando e como elas aparecem é decisão");
  });

  it("leva o dono ao marketplace com state, PKCE S256 e o retorno do documento de metadados", async () => {
    const started = await startConnect(app, jar);
    const url = new URL(authorizationUrl(started));

    expect(`${url.origin}${url.pathname}`).toBe(`${fake.issuer}/feed/authorize`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe(`${TEST_BASE_URL}/oauth/client-metadata.json`);
    expect(url.searchParams.get("redirect_uri")).toBe(`${TEST_BASE_URL}${PANEL}/retorno`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const state = url.searchParams.get("state") ?? "";
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.headers["cache-control"]).toBe("no-store");

    // O banco guarda o hash do state, nunca o state.
    const [row] = await db.select().from(marketplaceConnectionRequests);
    expect(row?.userId).toBe(users.owner.id);
    expect(row?.stateHash).toBe(createHash("sha256").update(state).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(state);

    // O documento de metadados lista o retorno da conexão.
    const metadata = await app.inject({ url: "/oauth/client-metadata.json" });
    expect(metadata.json().redirect_uris).toContain(`${TEST_BASE_URL}${PANEL}/retorno`);
  });

  it("conecta sem mostrar a chave: o marketplace a recebe direto e a instalação guarda só o hash", async () => {
    const { back, returned } = await connect();

    expect(notice(returned)).toBe("conectada");
    expect(fake.feedErrors).toEqual([]);
    expect(fake.feedCredentials).toHaveLength(1);
    const delivered = fake.feedCredentials[0];
    if (!delivered) throw new Error("Sem chave entregue.");
    expect(delivered.feedUrl).toBe(`${TEST_BASE_URL}${FEED_PATH}`);
    expect(delivered.feedToken).toMatch(/^ore_feed_[A-Za-z0-9_-]{43}$/);
    expect(fake.feedRequests[0]?.contentType).toBe("application/x-www-form-urlencoded");

    // A chave não volta ao navegador nem vai para a URL, o banco ou o log.
    const page = await browse(app, jar, { url: `${PANEL}?aviso=conectada` });
    for (const text of [returned.body, String(returned.headers.location), back, page.body]) {
      expect(text).not.toContain(delivered.feedToken);
    }
    const rows = await db.select().from(marketplaceCredentials);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(hashToken(delivered.feedToken));
    expect(rows[0]?.connectedVia).toBe("redirect");
    expect(JSON.stringify(rows)).not.toContain(delivered.feedToken);
    const code = new URL(back, TEST_BASE_URL).searchParams.get("code") ?? "";
    const state = new URL(back, TEST_BASE_URL).searchParams.get("state") ?? "";
    const logged = log.join("");
    expect(logged).toContain("conexão ligada por redirecionamento");
    for (const secret of [delivered.feedToken, code, state]) expect(logged).not.toContain(secret);

    // O pedido foi consumido, e o painel mostra a conexão.
    expect(await db.select().from(marketplaceConnectionRequests)).toEqual([]);
    expect(page.body).toContain("Conectado");
    expect(page.body).toContain("aprovado no marketplace");
    expect(page.body).toContain("feed ainda não lido");
    expect(page.body).toContain("Conectar de novo");

    // O marketplace lê o feed com a chave, que traz a versão da instalação.
    const feed = await app.inject({
      url: FEED_PATH,
      headers: { authorization: `Bearer ${delivered.feedToken}` },
    });
    expect(feed.statusCode).toBe(200);
    expect(feed.json().installationVersion).toBe(INSTALLED_VERSION);
    const after = await browse(app, jar, { url: PANEL });
    expect(after.body).toContain("última leitura do feed em");
  });

  it("recusa o retorno repetido: o state é de uso único", async () => {
    const { back } = await connect();
    const requests = fake.feedRequests.length;

    const replay = await browse(app, jar, { url: back });

    expect(notice(replay)).toBe("conexao-invalida");
    expect(fake.feedRequests).toHaveLength(requests);
    expect(await db.select().from(marketplaceCredentials)).toHaveLength(1);
  });

  it("um código reutilizado é recusado pelo marketplace e não troca a conexão", async () => {
    const { back } = await connect();
    const first = fake.feedCredentials[0]?.feedToken ?? "";
    const oldCode = new URL(back, TEST_BASE_URL).searchParams.get("code") ?? "";

    // Pedido novo e válido, mas com o código já usado.
    const started = await startConnect(app, jar);
    const state = new URL(authorizationUrl(started)).searchParams.get("state") ?? "";
    const returned = await browse(app, jar, {
      url: `${PANEL}/retorno?code=${oldCode}&state=${state}&iss=${encodeURIComponent(fake.issuer)}`,
    });

    expect(notice(returned)).toBe("conexao-recusada");
    expect(fake.feedErrors).toEqual(["código desconhecido ou já usado"]);
    const active = await db
      .select()
      .from(marketplaceCredentials)
      .where(isNull(marketplaceCredentials.revokedAt));
    expect(active).toHaveLength(1);
    expect(active[0]?.tokenHash).toBe(hashToken(first));
    expect(await feedStatus(app, first)).toBe(200);
  });

  it("um código vencido no marketplace é recusado e nada é ligado", async () => {
    const started = await startConnect(app, jar);
    const back = fake.approveFeed(authorizationUrl(started));
    fake.expireFeedCodes();

    const returned = await browse(app, jar, { url: back });

    expect(notice(returned)).toBe("conexao-recusada");
    expect(fake.feedErrors).toEqual(["código vencido"]);
    expect(await db.select().from(marketplaceCredentials)).toEqual([]);
  });

  it("um pedido vencido na instalação é recusado sem chamar o marketplace", async () => {
    const started = await startConnect(app, jar);
    const back = fake.approveFeed(authorizationUrl(started));
    await db
      .update(marketplaceConnectionRequests)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(marketplaceConnectionRequests.userId, users.owner.id));

    const returned = await browse(app, jar, { url: back });

    expect(notice(returned)).toBe("conexao-vencida");
    expect(fake.feedRequests).toEqual([]);
    expect(await db.select().from(marketplaceCredentials)).toEqual([]);
  });

  it("recusa o state diferente, sem state ou com outro emissor", async () => {
    const started = await startConnect(app, jar);
    const back = new URL(fake.approveFeed(authorizationUrl(started)), TEST_BASE_URL);
    const code = back.searchParams.get("code") ?? "";

    const otherState = await browse(app, jar, {
      url: `${PANEL}/retorno?code=${code}&state=outro-state-qualquer`,
    });
    const noState = await browse(app, jar, { url: `${PANEL}/retorno?code=${code}` });
    expect(notice(otherState)).toBe("conexao-invalida");
    expect(notice(noState)).toBe("conexao-invalida");

    back.searchParams.set("iss", "https://outro-marketplace.test");
    const otherIssuer = await browse(app, jar, { url: `${back.pathname}${back.search}` });
    expect(notice(otherIssuer)).toBe("conexao-invalida");

    expect(fake.feedRequests).toEqual([]);
    expect(await db.select().from(marketplaceCredentials)).toEqual([]);
  });

  it("aceita o iss do emissor com a barra no fim (RFC 9207)", async () => {
    const started = await startConnect(app, jar);
    const back = new URL(fake.approveFeed(authorizationUrl(started)), TEST_BASE_URL);
    back.searchParams.set("iss", `${fake.issuer.replace(/\/+$/, "")}/`);
    const returned = await browse(app, jar, { url: `${back.pathname}${back.search}` });
    expect(notice(returned)).toBe("conectada");
    expect(fake.feedCredentials).toHaveLength(1);
  });

  it("a recusa no marketplace não muda nada", async () => {
    const started = await startConnect(app, jar);
    const returned = await browse(app, jar, { url: fake.denyFeed(authorizationUrl(started)) });

    expect(notice(returned)).toBe("conexao-cancelada");
    expect(fake.feedRequests).toEqual([]);
    expect(await db.select().from(marketplaceConnectionRequests)).toEqual([]);
  });

  it("conectar de novo troca a chave, e revogar a invalida na hora", async () => {
    await connect();
    const first = fake.feedCredentials[0]?.feedToken ?? "";
    await connect();
    const second = fake.feedCredentials[1]?.feedToken ?? "";

    expect(second).not.toBe(first);
    expect(await feedStatus(app, first)).toBe(401);
    expect(await feedStatus(app, second)).toBe(200);

    const csrf = await csrfToken(app, jar, PANEL);
    const revoked = await browse(app, jar, {
      method: "POST",
      url: `${PANEL}/desligar`,
      form: { _csrf: csrf },
    });
    expect(notice(revoked)).toBe("desligada");
    expect(await feedStatus(app, second)).toBe(401);
  });

  it("só o dono conecta: o assistente e o corretor são recusados", async () => {
    const started = await startConnect(app, jar);
    const back = fake.approveFeed(authorizationUrl(started));
    const broker = await seedBroker(db);

    for (const email of [users.assistant.email, broker.email]) {
      const other = await loginWithLink(app, mailer, email);
      const csrf = await csrfToken(app, other, "/painel");
      const post = await browse(app, other, {
        method: "POST",
        url: `${PANEL}/autorizar`,
        form: { _csrf: csrf },
      });
      expect(post.statusCode).toBe(403);
      const returned = await browse(app, other, { url: back });
      expect(returned.statusCode).toBe(403);
    }
    expect(fake.feedRequests).toEqual([]);

    // Sem sessão, o retorno vai para a entrada.
    const anonymous = await app.inject({ url: back });
    expect(anonymous.statusCode).toBe(303);
    expect(anonymous.headers.location).toBe("/entrar");
  });
});

describe("conexão com marketplace sem redirecionamento ou fora do ar", async () => {
  const fake = await FakeMarketplace.start("ok", { feedConnection: false });
  const legacy = await createTestApp({ MARKETPLACE_URL: fake.issuer });
  const down = await createTestApp({ MARKETPLACE_URL: await closedPortUrl() });
  const plain = await createTestApp();

  afterAll(async () => {
    await Promise.all([legacy.app.close(), down.app.close(), plain.app.close()]);
    await fake.stop();
  });

  beforeEach(async () => {
    await legacy.db.delete(marketplaceCredentials);
    await legacy.db.delete(marketplaceConnectionRequests);
    await resetAuthData(legacy.db);
  });

  it("sem os endereços na descoberta, avisa e a chave para copiar continua valendo", async () => {
    const users = await seedUsers(legacy.db);
    const jar = await loginWithLink(legacy.app, legacy.mailer, users.owner.email);

    const started = await startConnect(legacy.app, jar);
    expect(notice(started)).toBe("sem-redirecionamento");
    expect(await legacy.db.select().from(marketplaceConnectionRequests)).toEqual([]);

    const csrf = await csrfToken(legacy.app, jar, PANEL);
    const manual = await browse(legacy.app, jar, {
      method: "POST",
      url: `${PANEL}/conectar`,
      form: { _csrf: csrf },
    });
    expect(manual.statusCode).toBe(200);
    const token = manual.body.match(/value="(ore_feed_[A-Za-z0-9_-]{43})"/)?.[1] ?? "";
    expect(await feedStatus(legacy.app, token)).toBe(200);
    const [row] = await legacy.db.select().from(marketplaceCredentials);
    expect(row?.connectedVia).toBe("manual");
  });

  it("com o marketplace fora do ar, avisa sem mudar nada", async () => {
    const users = await seedUsers(down.db);
    const jar = await loginWithLink(down.app, down.mailer, users.owner.email);

    const started = await startConnect(down.app, jar);

    expect(notice(started)).toBe("marketplace-indisponivel");
    expect(await down.db.select().from(marketplaceConnectionRequests)).toEqual([]);
  });

  it("sem MARKETPLACE_URL, só existe a chave para copiar", async () => {
    const users = await seedUsers(plain.db);
    const jar = await loginWithLink(plain.app, plain.mailer, users.owner.email);

    const page = await browse(plain.app, jar, { url: PANEL });
    expect(page.body).not.toContain(`${PANEL}/autorizar`);
    expect(page.body).toContain(`action="${PANEL}/conectar"`);

    const csrf = await csrfToken(plain.app, jar, PANEL);
    const post = await browse(plain.app, jar, {
      method: "POST",
      url: `${PANEL}/autorizar`,
      form: { _csrf: csrf },
    });
    expect(post.statusCode).toBe(404);
    const back = await browse(plain.app, jar, { url: `${PANEL}/retorno?code=x&state=y` });
    expect(back.statusCode).toBe(404);
  });
});
