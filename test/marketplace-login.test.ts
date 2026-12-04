import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MARKETPLACE_PROVIDER_ID } from "../src/auth/marketplace-login.js";
import { accounts, sessions } from "../src/db/schema.js";
import {
  browse,
  CookieJar,
  csrfToken,
  loginWithLink,
  loginWithPasskey,
  nextAddress,
  registerPasskey,
  SESSION_COOKIE,
  type SeededUsers,
  seedUsers,
} from "./auth-helpers.js";
import { closedPortUrl, FakeMarketplace, type MarketplaceUser } from "./fake-marketplace.js";
import { createTestApp, resetAuthData, TEST_BASE_URL } from "./helpers.js";

type TestApp = Awaited<ReturnType<typeof createTestApp>>["app"];

const GOOGLE_OWNER: MarketplaceUser = { sub: "google-dona-123", email: "dona.exemplo@gmail.test" };
const GOOGLE_OTHER: MarketplaceUser = { sub: "google-outra-456", email: "outra@gmail.test" };

/** Começa a entrada pelo marketplace num navegador novo e devolve o endereço de autorização. */
async function startLogin(app: TestApp, jar: CookieJar) {
  const csrf = await csrfToken(app, jar, "/entrar");
  return browse(app, jar, {
    method: "POST",
    url: "/entrar/marketplace",
    form: { _csrf: csrf },
    remoteAddress: nextAddress(),
  });
}

/**
 * Endereço de autorização da página de passagem (#37): resposta 200 com o
 * cabeçalho Refresh e o link, nunca um redirecionamento do formulário, que o
 * form-action da CSP conferiria também no salto do marketplace para o Google.
 */
function authorizationUrl(response: Awaited<ReturnType<typeof browse>>): string {
  expect(response.statusCode).toBe(200);
  expect(response.headers.location).toBeUndefined();
  const refresh = String(response.headers.refresh ?? "");
  expect(refresh.startsWith("0;url=")).toBe(true);
  const url = refresh.slice("0;url=".length);
  expect(response.body).toContain(`href="${url}"`);
  return url;
}

/** Entrada completa pelo marketplace: devolve o navegador e a resposta do retorno. */
async function loginWithMarketplace(app: TestApp, fake: FakeMarketplace, user: MarketplaceUser) {
  const jar = new CookieJar();
  const started = await startLogin(app, jar);
  const callback = await browse(app, jar, {
    url: fake.approve(authorizationUrl(started), user),
  });
  return { jar, callback };
}

/** Vínculo completo em Segurança, com a sessão do navegador. */
async function link(app: TestApp, fake: FakeMarketplace, jar: CookieJar, user: MarketplaceUser) {
  const csrf = await csrfToken(app, jar, "/painel/seguranca");
  const started = await browse(app, jar, {
    method: "POST",
    url: "/painel/seguranca/marketplace/vincular",
    form: { _csrf: csrf },
  });
  return browse(app, jar, { url: fake.approve(authorizationUrl(started), user) });
}

describe("entrar com Google pela conta do marketplace", async () => {
  const fake = await FakeMarketplace.start();
  const { app, db, mailer } = await createTestApp({ MARKETPLACE_URL: fake.issuer });
  let users: SeededUsers;
  afterAll(async () => {
    await app.close();
    await fake.stop();
  });
  beforeEach(async () => {
    await resetAuthData(db);
    mailer.messages.length = 0;
    fake.tokenErrors.length = 0;
    users = await seedUsers(db);
  });

  it("publica o documento de metadados do cliente, que é o client_id", async () => {
    const response = await app.inject({ url: "/oauth/client-metadata.json" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      client_id: `${TEST_BASE_URL}/oauth/client-metadata.json`,
      redirect_uris: [
        `${TEST_BASE_URL}/api/auth/callback/marketplace`,
        `${TEST_BASE_URL}/painel/marketplace/retorno`,
      ],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  it("mostra a opção na entrada sem abrir o form-action para outra origem", async () => {
    const response = await app.inject({ url: "/entrar" });

    expect(response.body).toContain("Entrar com Google");
    expect(response.body).toContain('action="/entrar/marketplace"');
    expect(response.headers["content-security-policy"]).toContain("form-action 'self';");
  });

  it("o dono vincula a conta e passa a entrar com Google", async () => {
    const jar = await loginWithLink(app, mailer, users.owner.email);
    const page = await browse(app, jar, { url: "/painel/seguranca" });
    expect(page.body).toContain("Vincular conta do marketplace");

    const csrf = await csrfToken(app, jar, "/painel/seguranca");
    const started = await browse(app, jar, {
      method: "POST",
      url: "/painel/seguranca/marketplace/vincular",
      form: { _csrf: csrf },
    });
    // Autorização com cliente público, PKCE S256, state e nonce.
    const authorize = new URL(authorizationUrl(started));
    expect(authorize.origin + authorize.pathname).toBe(`${fake.issuer}/authorize`);
    expect(authorize.searchParams.get("client_id")).toBe(
      `${TEST_BASE_URL}/oauth/client-metadata.json`,
    );
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      `${TEST_BASE_URL}/api/auth/callback/marketplace`,
    );
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("state")).toBeTruthy();
    expect(authorize.searchParams.get("nonce")).toBeTruthy();
    expect(authorize.searchParams.get("scope")?.split(" ")).toEqual(
      expect.arrayContaining(["openid", "email"]),
    );

    const callback = await browse(app, jar, {
      url: fake.approve(authorize.toString(), GOOGLE_OWNER),
    });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe("/painel/seguranca?aviso=google-vinculado#google");
    expect(fake.tokenErrors).toEqual([]);

    const [row] = await db
      .select()
      .from(accounts)
      .where(eq(accounts.providerId, MARKETPLACE_PROVIDER_ID));
    expect(row).toMatchObject({ userId: users.owner.id, accountId: GOOGLE_OWNER.sub });
    // O access_token do marketplace não fica em claro no banco.
    expect(row?.accessToken).not.toBe(fake.accessTokens.at(-1));
    expect((await browse(app, jar, { url: "/painel/seguranca" })).body).toContain(
      "data-google-linked",
    );

    // Num navegador novo, sem passkey nem e-mail.
    const login = await loginWithMarketplace(app, fake, GOOGLE_OWNER);
    expect(login.callback.statusCode).toBe(302);
    expect(login.callback.headers.location).toBe("/painel");
    expect(login.jar.get(SESSION_COOKIE)).toBeTruthy();
    const panel = await browse(app, login.jar, { url: "/painel" });
    expect(panel.statusCode).toBe(200);
    expect(panel.body).toContain("Olá, Dona Exemplo");
    // Entrar pelo marketplace não muda o nome nem o e-mail do painel.
    const home = await browse(app, login.jar, { url: "/painel/seguranca" });
    expect(home.body).toContain(` · ${users.owner.email} · dono · `);
  });

  it("conta do marketplace sem vínculo não entra nem cria usuário", async () => {
    const { jar, callback } = await loginWithMarketplace(app, fake, GOOGLE_OTHER);

    expect(callback.headers.location).toBe("/entrar?error=signup_disabled");
    expect(jar.get(SESSION_COOKIE)).toBeUndefined();
    const page = await app.inject({ url: callback.headers.location as string });
    expect(page.body).toContain("não está vinculada a um acesso do painel");
    expect(await db.select().from(accounts)).toEqual([]);
  });

  it("não vincula pelo e-mail: a conta com o e-mail do dono só entra depois do vínculo", async () => {
    const sameEmail = { sub: "google-mesmo-email", email: users.owner.email };
    const { jar, callback } = await loginWithMarketplace(app, fake, sameEmail);

    expect(callback.headers.location).toBe("/entrar?error=account_not_linked");
    expect(jar.get(SESSION_COOKIE)).toBeUndefined();
    expect(await db.select().from(accounts)).toEqual([]);
  });

  it("desvincular remove esse caminho de acesso", async () => {
    const jar = await loginWithLink(app, mailer, users.owner.email);
    await link(app, fake, jar, GOOGLE_OWNER);

    const confirm = await browse(app, jar, { url: "/painel/seguranca/marketplace/desvincular" });
    expect(confirm.body).toContain("Desvincular a conta do marketplace?");
    const response = await browse(app, jar, {
      method: "POST",
      url: "/painel/seguranca/marketplace/desvincular",
      form: { _csrf: await csrfToken(app, jar, "/painel/seguranca") },
    });

    expect(response.headers.location).toBe("/painel/seguranca?aviso=google-desvinculado");
    expect(await db.select().from(accounts)).toEqual([]);
    const page = await browse(app, jar, { url: "/painel/seguranca" });
    expect(page.body).toContain("Vincular conta do marketplace");
    const { jar: other, callback } = await loginWithMarketplace(app, fake, GOOGLE_OWNER);
    expect(callback.headers.location).toBe("/entrar?error=signup_disabled");
    expect(other.get(SESSION_COOKIE)).toBeUndefined();
  });

  it("desvincular só mexe no vínculo da própria pessoa", async () => {
    const ownerJar = await loginWithLink(app, mailer, users.owner.email);
    await link(app, fake, ownerJar, GOOGLE_OWNER);
    const assistantJar = await loginWithLink(app, mailer, users.assistant.email);

    const response = await browse(app, assistantJar, {
      method: "POST",
      url: "/painel/seguranca/marketplace/desvincular",
      form: { _csrf: await csrfToken(app, assistantJar, "/painel/seguranca") },
    });

    expect(response.headers.location).toBe("/painel/seguranca?aviso=nao-encontrado");
    expect(await db.select().from(accounts)).toHaveLength(1);
  });

  it("recusa vincular a conta que já está vinculada a outro acesso", async () => {
    const ownerJar = await loginWithLink(app, mailer, users.owner.email);
    await link(app, fake, ownerJar, GOOGLE_OWNER);
    const assistantJar = await loginWithLink(app, mailer, users.assistant.email);

    const callback = await link(app, fake, assistantJar, GOOGLE_OWNER);

    expect(callback.headers.location).toBe(
      "/painel/seguranca?error=account_already_linked_to_different_user",
    );
    const page = await browse(app, assistantJar, { url: callback.headers.location as string });
    expect(page.body).toContain("já está vinculada a outro acesso do painel");
    const rows = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.providerId, MARKETPLACE_PROVIDER_ID)));
    expect(rows.map((row) => row.userId)).toEqual([users.owner.id]);
  });

  it("vincular exige CSRF e uma entrada de menos de 1 dia", async () => {
    const jar = await loginWithLink(app, mailer, users.owner.email);
    const noToken = await browse(app, jar, {
      method: "POST",
      url: "/painel/seguranca/marketplace/vincular",
      form: {},
    });
    expect(noToken.statusCode).toBe(403);

    await db
      .update(sessions)
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(sessions.userId, users.owner.id));
    const stale = await browse(app, jar, {
      method: "POST",
      url: "/painel/seguranca/marketplace/vincular",
      form: { _csrf: await csrfToken(app, jar, "/painel/seguranca") },
    });
    expect(stale.headers.location).toBe("/painel/seguranca?aviso=google-sessao-antiga");
  });

  it("entrar pelo marketplace exige CSRF", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/entrar/marketplace",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "",
    });

    expect(response.statusCode).toBe(403);
  });

  it("os endpoints OAuth do Better Auth ficam fora do roteador, menos o retorno", async () => {
    const jar = await loginWithLink(app, mailer, users.owner.email);
    for (const url of [
      "/api/auth/sign-in/social",
      "/api/auth/link-social",
      "/api/auth/unlink-account",
    ]) {
      const response = await browse(app, jar, {
        method: "POST",
        url,
        json: { provider: MARKETPLACE_PROVIDER_ID, accountId: "x" },
      });
      expect(response.statusCode, url).toBe(404);
    }
    for (const url of ["/api/auth/list-accounts", "/api/auth/get-access-token"]) {
      expect((await browse(app, jar, { url })).statusCode, url).toBe(404);
    }
  });

  it("retorno com state forjado não abre sessão", async () => {
    const jar = new CookieJar();
    const started = await startLogin(app, jar);
    const path = fake.approve(authorizationUrl(started), GOOGLE_OWNER);
    const forged = path.replace(/state=[^&]+/, "state=forjado");

    const response = await browse(app, jar, { url: forged });

    expect(response.headers.location).toBe(`${TEST_BASE_URL}/entrar?error=state_mismatch`);
    expect(jar.get(SESSION_COOKIE)).toBeUndefined();
  });
});

describe("entrar com Google sem o marketplace disponível", () => {
  let users: SeededUsers;

  it("com o marketplace fora do ar, a passkey e o link continuam funcionando", async () => {
    const { app, db, mailer } = await createTestApp({ MARKETPLACE_URL: await closedPortUrl() });
    try {
      await resetAuthData(db);
      users = await seedUsers(db);
      const jar = await loginWithLink(app, mailer, users.owner.email);
      const authenticator = await registerPasskey(app, jar);
      const passkeyJar = await loginWithPasskey(app, authenticator);
      expect((await browse(app, passkeyJar, { url: "/painel" })).statusCode).toBe(200);

      const started = await startLogin(app, new CookieJar());
      expect(started.headers.location).toBe("/entrar?error=marketplace_unavailable");
      const page = await app.inject({ url: started.headers.location as string });
      expect(page.body).toContain("O marketplace não respondeu");

      const security = await browse(app, jar, { url: "/painel/seguranca" });
      const linkStart = await browse(app, jar, {
        method: "POST",
        url: "/painel/seguranca/marketplace/vincular",
        form: { _csrf: await csrfToken(app, jar, "/painel/seguranca") },
      });
      expect(security.statusCode).toBe(200);
      expect(linkStart.headers.location).toBe("/painel/seguranca?aviso=google-indisponivel");
    } finally {
      await app.close();
    }
  }, 30_000);

  describe("marketplace que aceita a conexão e não responde", () => {
    let hanging: FakeMarketplace;
    beforeAll(async () => {
      hanging = await FakeMarketplace.start("hang");
    });
    afterAll(() => hanging.stop());

    it("não trava a entrada local", async () => {
      const { app, db, mailer } = await createTestApp({ MARKETPLACE_URL: hanging.issuer });
      try {
        await resetAuthData(db);
        users = await seedUsers(db);
        const started = Date.now();
        const jar = await loginWithLink(app, mailer, users.owner.email);
        expect((await browse(app, jar, { url: "/painel" })).statusCode).toBe(200);
        // O prazo do discovery na inicialização é de 3 s.
        expect(Date.now() - started).toBeLessThan(8000);
      } finally {
        await app.close();
      }
    }, 30_000);
  });

  it("sem MARKETPLACE_URL, a opção não aparece e as rotas não existem", async () => {
    const { app } = await createTestApp();
    try {
      const login = await app.inject({ url: "/entrar" });
      expect(login.body).not.toContain("Entrar com Google");
      expect(login.headers["content-security-policy"]).toContain("form-action 'self';");
      expect((await app.inject({ url: "/oauth/client-metadata.json" })).statusCode).toBe(404);
      const post = await app.inject({
        method: "POST",
        url: "/entrar/marketplace",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "",
      });
      expect(post.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
