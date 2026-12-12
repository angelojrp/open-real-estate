import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { marketplaceConnections } from "../src/db/schema.js";
import { FEED_V2_PATH } from "../src/marketplace/contract.js";
import {
  activateConnectionKey,
  type ConnectionTarget,
  createManualConnection,
  generateToken,
  listConnections,
  type OAuthConnectionDetails,
} from "../src/marketplace/credentials.js";
import {
  ageLabel,
  listEndedConnections,
  refreshConnectionStatus,
  STATUS_CHECK_INTERVAL_MS,
  STATUS_RETURN_INTERVAL_MS,
  safeActionUrl,
} from "../src/marketplace/status.js";
import { type ResolveAll, safeFetchJson } from "../src/net/safe-fetch.js";
import {
  browse,
  type CookieJar,
  csrfFrom,
  loginWithLink,
  type SeededUsers,
  seedUsers,
} from "./auth-helpers.js";
import { createTestApp, resetAuthData } from "./helpers.js";

/**
 * Status da aprovação do marketplace (ADR-019, #332). O marketplace é um
 * servidor local que responde no endpoint de status; os endereços https de
 * exemplo são levados a ele pelo próprio safeFetchJson, com localDoubles. Os
 * demais endereços passam pela busca de verdade, com DNS que responde IP privado.
 */

const MARKETPLACE = "https://marketplace.exemplo.test";
const VITRINE = "https://vitrine.exemplo.test";
const DOUBLE_HOSTS = new Set([new URL(MARKETPLACE).host, new URL(VITRINE).host]);
const STATUS_PATH = "/api/conexoes/status";
const PANEL = "/painel/marketplace";
const SCREEN = "/painel/destinos";

interface Served {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}
/** Resposta do endpoint de status, por host. */
const served = new Map<string, Served>();
/** O que o marketplace recebeu: cabeçalhos e caminho de cada consulta. */
const received: { host: string; path: string; authorization?: string; cookie?: string }[] = [];
let server: Server;
let local = "";

beforeAll(async () => {
  server = createServer((request, response) => {
    const [, host = "", ...rest] = (request.url ?? "").split("/");
    received.push({
      host,
      path: `/${rest.join("/")}`,
      ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      ...(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
    });
    const doc = served.get(host);
    if (!doc) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end("{}");
      return;
    }
    response.writeHead(doc.status ?? 200, { "content-type": "application/json", ...doc.headers });
    response.end(doc.body ?? "{}");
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

const hostOf = (origin: string) => new URL(origin).host;
const statusBody = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    status: "approved",
    updated_at: "2026-12-09T15:30:00Z",
    ...overrides,
  });
/** Publica a resposta do status de um marketplace. */
const publish = (origin: string, served_: Served) => served.set(hostOf(origin), served_);
const calls = (origin = MARKETPLACE) => received.filter((call) => call.host === hostOf(origin));

describe("status da aprovação do marketplace (#332)", async () => {
  const logs: string[] = [];
  const logStream = new Writable({
    write(chunk, _encoding, done) {
      logs.push(String(chunk));
      done();
    },
  });
  const { app, db, mailer, config } = await createTestApp(
    { LOG_LEVEL: "info" },
    { safeFetch, logStream },
  );
  afterAll(() => app.close());

  let users: SeededUsers;
  let owner: CookieJar;
  let connectionToken = "";

  const connectionTokenOf = () => `mkt_conexao_${randomBytes(24).toString("base64url")}`;

  function oauthTarget(origin: string, token: string): ConnectionTarget {
    const details: OAuthConnectionDetails = {
      clientId: `${origin}/oauth/cliente.json`,
      policyUri: `${origin}/privacidade`,
      capabilities: ["feed.read"],
      statusEndpoint: `${origin}${STATUS_PATH}`,
      connectionToken: token,
      secret: config.AUTH_SECRET,
    };
    return { kind: "oauth", name: "Marketplace Exemplo", origin, details };
  }

  /** Conexão por OAuth ativa; devolve a chave do feed e o id. */
  async function connect(origin = MARKETPLACE, token = connectionTokenOf()) {
    const key = generateToken();
    const result = await activateConnectionKey(db, key, oauthTarget(origin, token), users.owner.id);
    if (result === "limit") throw new Error("limite");
    return { key, id: result.id, token };
  }

  const feed = (key: string) =>
    app.inject({ url: FEED_V2_PATH, headers: { authorization: `Bearer ${key}` } });
  const row = async (id: string) => {
    const [found] = await db
      .select()
      .from(marketplaceConnections)
      .where(eq(marketplaceConnections.id, id));
    if (!found) throw new Error("conexão sumiu");
    return found;
  };
  /** Abre uma tela, seguindo o redirecionamento do caminho antigo. */
  const open = async (url = SCREEN) => {
    const response = await browse(app, owner, { url });
    const { location } = response.headers;
    return response.statusCode === 303 && location?.startsWith(SCREEN)
      ? browse(app, owner, { url: location })
      : response;
  };
  /** POST com o token CSRF de uma tela que não consulta o status (abrir o Marketplace consultaria). */
  async function post(url: string, as: CookieJar = owner) {
    const page = await browse(app, as, { url: "/painel/seguranca" });
    return browse(app, as, { method: "POST", url, form: { _csrf: csrfFrom(page.body) } });
  }
  /** Volta o relógio da última tentativa, como se ela tivesse sido há `ms`. */
  async function ageAttempt(id: string, ms: number) {
    const past = new Date(Date.now() - ms);
    await db
      .update(marketplaceConnections)
      .set({ statusAttemptedAt: past })
      .where(eq(marketplaceConnections.id, id));
  }

  beforeEach(async () => {
    await db.delete(marketplaceConnections);
    await resetAuthData(db);
    users = await seedUsers(db);
    owner = await loginWithLink(app, mailer, users.owner.email);
    served.clear();
    received.length = 0;
    logs.length = 0;
    connectionToken = connectionTokenOf();
  });

  describe("o que a tela mostra de cada status", () => {
    it("pending: aguardando aprovação, com a mensagem e o link para concluir", async () => {
      const { key, id, token } = await connect(MARKETPLACE, connectionToken);
      publish(MARKETPLACE, {
        body: statusBody({
          status: "pending",
          message: "Período de teste de 30 dias. Conclua o cadastro do anunciante.",
          action_url: `${MARKETPLACE}/conexoes/c-1029/concluir`,
        }),
      });

      const page = await open();

      expect(page.statusCode).toBe(200);
      expect(page.body).toContain("Aguardando aprovação");
      expect(page.body).toContain("Período de teste de 30 dias. Conclua o cadastro do anunciante.");
      expect(page.body).toMatch(
        /<a [^>]*href="https:\/\/marketplace\.exemplo\.test\/conexoes\/c-1029\/concluir"[^>]*>\s*Concluir no marketplace/,
      );
      expect(page.body).toContain('rel="noopener noreferrer"');
      // A consulta vai com o connection_token, sem cookie, e a chave segue valendo.
      expect(calls()).toEqual([
        { host: hostOf(MARKETPLACE), path: STATUS_PATH, authorization: `Bearer ${token}` },
      ]);
      expect((await feed(key)).statusCode).toBe(200);
      const saved = await row(id);
      expect(saved).toMatchObject({ status: "pending", revokedAt: null });
      expect(saved.statusCheckedAt).toBeInstanceOf(Date);
      expect(saved.statusUpdatedAt?.toISOString()).toBe("2026-12-09T15:30:00.000Z");
    });

    it("approved: aprovado, com a idade da leitura e a mensagem, sem link", async () => {
      await connect();
      publish(MARKETPLACE, {
        body: statusBody({
          message: "Ofertas aprovadas.",
          action_url: `${MARKETPLACE}/conexoes/c-1029`,
        }),
      });

      const page = await open();

      expect(page.body).toContain("Aprovado · verificado agora há pouco");
      expect(page.body).toContain("Ofertas aprovadas.");
      expect(page.body).not.toContain("Concluir no marketplace");
      expect(page.body).not.toContain("data-status-link");
    });

    it("suspended: suspenso, com a mensagem e o link, e a chave continua valendo", async () => {
      const { key } = await connect();
      publish(MARKETPLACE, {
        body: statusBody({
          status: "suspended",
          message: "Plano vencido.",
          action_url: `${MARKETPLACE}/plano`,
        }),
      });

      const page = await open();

      expect(page.body).toContain("Suspenso pelo marketplace");
      expect(page.body).toContain("Plano vencido.");
      expect(page.body).toContain('href="https://marketplace.exemplo.test/plano"');
      expect((await feed(key)).statusCode).toBe(200);
    });

    it("rejected: mostra Recusado com a mensagem e revoga a chave, e o feed passa a dar 401", async () => {
      const { key, id } = await connect();
      const manual = await createManualConnection(db, users.owner.id, "Portal Exemplo");
      if (manual === "limit") throw new Error("limite");
      publish(MARKETPLACE, {
        body: statusBody({ status: "rejected", message: "Cadastro de anunciante incompleto." }),
      });
      expect((await feed(key)).statusCode).toBe(200);

      const page = await open();

      expect((await feed(key)).statusCode).toBe(401);
      expect((await row(id)).revokedAt).toBeInstanceOf(Date);
      // A conexão recusada não usa mais o connection_token (#383).
      expect((await row(id)).connectionToken).toBeNull();
      expect(page.body).toContain("Recusado");
      expect(page.body).toContain("Cadastro de anunciante incompleto.");
      expect(page.body).toContain("a chave foi revogada");
      // Não é mais uma conexão ativa, e as outras não mudam.
      expect((await listConnections(db)).map((item) => item.id)).toEqual([manual.id]);
      expect((await feed(manual.token)).statusCode).toBe(200);
      expect(page.body).toContain(`data-ended-connection="${id}"`);
      expect(page.body).not.toContain(`data-connection="${id}"`);
    });

    it("ended: mostra Encerrado com a mensagem e revoga a chave", async () => {
      const { key, id } = await connect();
      publish(MARKETPLACE, {
        body: statusBody({ status: "ended", message: "Conta do anunciante encerrada." }),
      });

      const page = await open();

      expect(page.body).toContain("Encerrado");
      expect(page.body).toContain("Conta do anunciante encerrada.");
      expect((await feed(key)).statusCode).toBe(401);
      expect((await row(id)).connectionToken).toBeNull();
    });

    it("rejected com action_url inválido ainda revoga a chave, sem mostrar o link", async () => {
      const { key, id } = await connect();
      // A revogação apaga o connection_token (#383): cada volta reativa a conexão com ele.
      const { connectionToken: sealed } = await row(id);
      const reactivate = () =>
        db
          .update(marketplaceConnections)
          .set({ revokedAt: null, statusAttemptedAt: null, connectionToken: sealed });
      for (const action_url of [
        "http://marketplace.exemplo.test/x",
        "https://outro.exemplo.test/x",
        "javascript:alert(1)",
      ]) {
        publish(MARKETPLACE, {
          body: statusBody({ status: "rejected", message: "Recusado.", action_url }),
        });
        await reactivate();

        const page = await open();

        expect((await feed(key)).statusCode, action_url).toBe(401);
        expect(page.body).toContain("Recusado");
        expect(page.body).not.toContain("outro.exemplo.test");
        expect(page.body).not.toContain("javascript:");
        await reactivate();
      }
    });

    it("pending com action_url inválido mostra o status e a mensagem, sem o link", async () => {
      await connect();
      publish(MARKETPLACE, {
        body: statusBody({
          status: "pending",
          message: "Falta um passo.",
          action_url: "https://outro.exemplo.test/concluir",
        }),
      });

      const page = await open();

      expect(page.body).toContain("Aguardando aprovação");
      expect(page.body).toContain("Falta um passo.");
      expect(page.body).not.toContain("outro.exemplo.test");
      expect(page.body).not.toContain("data-status-link");
    });

    it("a mensagem aparece como texto: HTML e Markdown ficam como escritos", async () => {
      await connect();
      const message = '<script>alert("x")</script> **negrito** <a href="https://x.test">link</a>';
      publish(MARKETPLACE, { body: statusBody({ status: "pending", message }) });

      const page = await open();

      expect(page.body).not.toContain("<script>alert");
      expect(page.body).toContain("&lt;script>alert(&#34;x&#34;)&lt;/script>");
      expect(page.body).toContain("**negrito**");
      expect(page.body).not.toContain('<a href="https://x.test">');
    });
  });

  describe("falha na consulta", () => {
    const failures: [string, Served][] = [
      ["401", { status: 401, body: '{"error":"invalid_token"}' }],
      ["404", { status: 404 }],
      ["500", { status: 500, body: "{}" }],
      ["redirecionamento", { status: 302, headers: { location: `${MARKETPLACE}/outro` } }],
      [
        "tipo de conteúdo que não é JSON",
        { headers: { "content-type": "text/html" }, body: "<p>" },
      ],
      ["corpo que não é JSON", { body: "não é json" }],
      ["corpo fora do esquema", { body: JSON.stringify({ status: "approved" }) }],
      ["status desconhecido", { body: statusBody({ status: "banido" }) }],
      ["data inválida", { body: statusBody({ updated_at: "ontem" }) }],
      ["mensagem acima de 500 caracteres", { body: statusBody({ message: "x".repeat(501) }) }],
      ["corpo acima de 16 KiB", { body: statusBody({ extra: "x".repeat(17 * 1024) }) }],
    ];

    it.each(failures)(
      "%s: não muda a conexão e a tela diz que não foi possível verificar",
      async (_name, response) => {
        const { key, id } = await connect();
        publish(MARKETPLACE, response);

        const page = await open();

        expect(page.statusCode).toBe(200);
        expect(page.body).toContain("Não foi possível verificar");
        expect(page.body).toContain("Nenhuma verificação foi concluída ainda");
        const saved = await row(id);
        expect(saved).toMatchObject({
          status: null,
          statusMessage: null,
          statusCheckedAt: null,
          revokedAt: null,
        });
        expect(saved.statusAttemptedAt).toBeInstanceOf(Date);
        expect((await feed(key)).statusCode).toBe(200);
      },
    );

    it("depois de uma leitura boa, a falha mantém o status e mostra a data da última verificação", async () => {
      const { key, id } = await connect();
      publish(MARKETPLACE, { body: statusBody({ status: "pending", message: "Em análise." }) });
      await open();
      const checked = (await row(id)).statusCheckedAt;
      expect(checked).toBeInstanceOf(Date);

      publish(MARKETPLACE, { status: 401 });
      await ageAttempt(id, STATUS_CHECK_INTERVAL_MS + 1000);
      const page = await open();

      expect(page.body).toContain("Não foi possível verificar");
      expect(page.body).toMatch(/Última verificação em \d{2}\/\d{2}\/\d{2,4}/);
      expect(page.body).not.toContain("Aguardando aprovação");
      expect(await row(id)).toMatchObject({
        status: "pending",
        statusMessage: "Em análise.",
        statusCheckedAt: checked,
        revokedAt: null,
      });
      expect((await feed(key)).statusCode).toBe(200);
    });

    it("um status de rejected numa resposta fora do esquema não revoga a chave", async () => {
      const { key } = await connect();
      publish(MARKETPLACE, { body: JSON.stringify({ status: "rejected" }) });

      await open();

      expect((await feed(key)).statusCode).toBe(200);
    });

    it("marketplace fora do ar: uma tentativa por intervalo, sem repetir a cada abertura", async () => {
      const { id } = await connect();
      publish(MARKETPLACE, { status: 500 });

      await open();
      await open();
      await open();

      expect(calls()).toHaveLength(1);
      await ageAttempt(id, STATUS_CHECK_INTERVAL_MS + 1000);
      await open();
      expect(calls()).toHaveLength(2);
    });

    it("endereço de status que resolve para rede interna não é consultado", async () => {
      // Fora dos hosts de dublê, o DNS responde 10.0.0.7: a busca recusa antes de conectar.
      const { id } = await connect("https://interno.exemplo.test");

      const page = await open();

      expect(page.body).toContain("Não foi possível verificar");
      expect(received).toHaveLength(0);
      expect((await row(id)).revokedAt).toBeNull();
    });

    it("endereço de status fora da origem da conexão não é consultado, e o token não sai", async () => {
      const { id } = await connect();
      await db
        .update(marketplaceConnections)
        .set({ statusEndpoint: `${VITRINE}${STATUS_PATH}` })
        .where(eq(marketplaceConnections.id, id));
      publish(VITRINE, { body: statusBody() });

      const page = await open();

      expect(page.body).toContain("Não foi possível verificar");
      expect(received).toHaveLength(0);
    });

    it("endereço de status sem https não é consultado", async () => {
      const { id } = await connect();
      await db
        .update(marketplaceConnections)
        .set({ statusEndpoint: `http://${hostOf(MARKETPLACE)}${STATUS_PATH}` })
        .where(eq(marketplaceConnections.id, id));
      publish(MARKETPLACE, { body: statusBody() });

      await open();

      expect(received).toHaveLength(0);
    });

    it("connection_token ilegível (AUTH_SECRET trocado) é falha, sem consulta", async () => {
      const { id } = await connect();
      await db
        .update(marketplaceConnections)
        .set({ connectionToken: "v1.invalido.invalido.invalido" })
        .where(eq(marketplaceConnections.id, id));
      publish(MARKETPLACE, { body: statusBody() });

      const page = await open();

      expect(page.body).toContain("Não foi possível verificar");
      expect(received).toHaveLength(0);
    });
  });

  describe("quando a instalação consulta", () => {
    it("ao abrir a tela, no máximo a cada 5 minutos por conexão", async () => {
      const { id } = await connect();
      publish(MARKETPLACE, { body: statusBody() });

      await open();
      await open();
      expect(calls()).toHaveLength(1);

      await ageAttempt(id, STATUS_CHECK_INTERVAL_MS - 10_000);
      await open();
      expect(calls()).toHaveLength(1);

      await ageAttempt(id, STATUS_CHECK_INTERVAL_MS + 1000);
      await open();
      expect(calls()).toHaveLength(2);
    });

    it("cada conexão tem o próprio intervalo, e a falha de uma não afeta a outra", async () => {
      const a = await connect(MARKETPLACE);
      const b = await connect(VITRINE);
      publish(MARKETPLACE, { body: statusBody({ status: "pending", message: "Em análise." }) });
      publish(VITRINE, { status: 500 });

      const page = await open();

      expect(page.body).toContain("Aguardando aprovação");
      expect(page.body).toContain("Não foi possível verificar");
      expect(await row(a.id)).toMatchObject({ status: "pending" });
      expect(await row(b.id)).toMatchObject({ status: null, revokedAt: null });
      // Cada consulta leva o connection_token da própria conexão.
      expect(calls(MARKETPLACE)[0]?.authorization).toBe(`Bearer ${a.token}`);
      expect(calls(VITRINE)[0]?.authorization).toBe(`Bearer ${b.token}`);
    });

    it("conexão manual ou migrada não é consultada e continua como Ligado", async () => {
      const manual = await createManualConnection(db, users.owner.id, "Portal Exemplo");
      if (manual === "limit") throw new Error("limite");

      const page = await open();

      expect(page.body).toContain("Ligado · ");
      expect(page.body).not.toContain("Verificar agora");
      expect(received).toHaveLength(0);
    });

    it("voltar do marketplace (?voltou=1) consulta de novo, com piso de 30 segundos", async () => {
      const { id } = await connect();
      publish(MARKETPLACE, { body: statusBody({ status: "pending", message: "Em análise." }) });
      await open();
      expect(calls()).toHaveLength(1);

      publish(MARKETPLACE, { body: statusBody({ message: "Aprovada agora." }) });
      await open(`${PANEL}?voltou=1`);
      expect(calls()).toHaveLength(1);

      await ageAttempt(id, STATUS_RETURN_INTERVAL_MS + 1000);
      const page = await open(`${PANEL}?voltou=1`);
      expect(calls()).toHaveLength(2);
      expect(page.body).toContain("Aprovado");
      expect(page.body).toContain("Aprovada agora.");
    });

    it("Verificar agora consulta sem esperar o intervalo e leva de volta à tela", async () => {
      const { id } = await connect();
      publish(MARKETPLACE, { body: statusBody({ status: "pending", message: "Em análise." }) });
      await open();
      publish(MARKETPLACE, { body: statusBody({ message: "Aprovada." }) });
      await ageAttempt(id, 1000);

      const verified = await post(`${PANEL}/conexoes/${id}/verificar`);

      expect(verified.statusCode).toBe(303);
      expect(verified.headers.location).toBe(`/painel/destinos?aviso=verificada`);
      expect(calls()).toHaveLength(2);
      expect(await row(id)).toMatchObject({ status: "approved", statusMessage: "Aprovada." });
      const page = await open(verified.headers.location as string);
      expect(page.body).toContain("Status verificado no marketplace.");
      expect(page.body).toContain("Aprovado");
    });

    it("Verificar agora com falha avisa e não muda a conexão", async () => {
      const { key, id } = await connect();
      publish(MARKETPLACE, { status: 401 });

      const verified = await post(`${PANEL}/conexoes/${id}/verificar`);

      expect(verified.headers.location).toBe(`/painel/destinos?aviso=verificacao-falhou`);
      const page = await open(verified.headers.location as string);
      expect(page.body).toContain("Não foi possível verificar o status no marketplace agora");
      expect((await feed(key)).statusCode).toBe(200);
    });

    it("Verificar agora com rejected revoga e avisa", async () => {
      const { key, id } = await connect();
      publish(MARKETPLACE, { body: statusBody({ status: "rejected", message: "Não atende." }) });

      const verified = await post(`${PANEL}/conexoes/${id}/verificar`);

      expect(verified.headers.location).toBe(`/painel/destinos?aviso=verificada-revogada`);
      expect((await feed(key)).statusCode).toBe(401);
    });

    it("Verificar agora só vale para conexão ativa por OAuth, do dono, com CSRF", async () => {
      const { id } = await connect();
      const manual = await createManualConnection(db, users.owner.id, "Portal Exemplo");
      if (manual === "limit") throw new Error("limite");
      publish(MARKETPLACE, { body: statusBody() });

      const ofManual = await post(`${PANEL}/conexoes/${manual.id}/verificar`);
      expect(ofManual.headers.location).toBe(`/painel/destinos?aviso=sem-status`);
      const unknown = await post(
        `${PANEL}/conexoes/00000000-0000-4000-8000-000000000000/verificar`,
      );
      expect(unknown.headers.location).toBe(`/painel/destinos?aviso=nao-conectada`);
      expect(received).toHaveLength(0);

      const noCsrf = await browse(app, owner, {
        method: "POST",
        url: `${PANEL}/conexoes/${id}/verificar`,
        form: {},
      });
      expect(noCsrf.statusCode).toBe(403);

      const assistant = await loginWithLink(app, mailer, users.assistant.email);
      const denied = await post(`${PANEL}/conexoes/${id}/verificar`, assistant);
      expect(denied.statusCode).toBe(403);
      expect(received).toHaveLength(0);
    });
  });

  describe("trocar a chave", () => {
    it("uma nova autorização zera o status e a chave nova vale", async () => {
      const first = await connect(MARKETPLACE, connectionTokenOf());
      publish(MARKETPLACE, { body: statusBody({ status: "pending", message: "Em análise." }) });
      await open();
      expect((await row(first.id)).status).toBe("pending");

      const second = await connect(MARKETPLACE, connectionTokenOf());

      expect(second.id).toBe(first.id);
      expect((await feed(first.key)).statusCode).toBe(401);
      expect((await feed(second.key)).statusCode).toBe(200);
      expect(await row(first.id)).toMatchObject({
        status: null,
        statusMessage: null,
        statusActionUrl: null,
        statusUpdatedAt: null,
        statusCheckedAt: null,
        statusAttemptedAt: null,
      });
      // A consulta seguinte usa o connection_token novo.
      publish(MARKETPLACE, { body: statusBody() });
      received.length = 0;
      await open();
      expect(calls()[0]?.authorization).toBe(`Bearer ${second.token}`);
    });

    it("um rejected da autorização antiga, que chega depois da troca, não revoga a chave nova", async () => {
      const first = await connect(MARKETPLACE, connectionTokenOf());
      let replaced: Awaited<ReturnType<typeof connect>> | undefined;
      const outcome = await refreshConnectionStatus(
        {
          db,
          secret: config.AUTH_SECRET,
          // O marketplace responde "rejected" enquanto o dono autoriza de novo.
          fetchStatus: async () => {
            replaced = await connect(MARKETPLACE, connectionTokenOf());
            return { status: "rejected", updated_at: "2026-12-09T15:30:00Z" };
          },
        },
        first.id,
      );

      expect(outcome).toBe("skipped");
      if (!replaced) throw new Error("a troca não aconteceu");
      expect((await feed(replaced.key)).statusCode).toBe(200);
      expect(await row(first.id)).toMatchObject({ status: null, revokedAt: null });
    });

    it("duas consultas ao mesmo tempo viram uma só", async () => {
      const { id } = await connect();
      let count = 0;
      const deps = {
        db,
        secret: config.AUTH_SECRET,
        fetchStatus: async () => {
          count += 1;
          await new Promise((done) => setTimeout(done, 50));
          return { status: "approved", updated_at: "2026-12-09T15:30:00Z" };
        },
      };

      const outcomes = await Promise.all([
        refreshConnectionStatus(deps, id),
        refreshConnectionStatus(deps, id),
        refreshConnectionStatus(deps, id),
      ]);

      expect(count).toBe(1);
      expect(outcomes.filter((outcome) => outcome === "checked")).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome === "skipped")).toHaveLength(2);
    });
  });

  describe("conexões recusadas ou encerradas", () => {
    it("ficam na tela até o dono retirar da lista, e Conectar de novo volta ao normal", async () => {
      const { id } = await connect();
      publish(MARKETPLACE, {
        body: statusBody({ status: "ended", message: "Encerrado por mim." }),
      });
      await open();
      expect(await listEndedConnections(db)).toMatchObject([{ id, status: "ended" }]);
      expect((await open()).body).toContain("Encerrado por mim.");

      const dismissed = await post(`${PANEL}/conexoes/${id}/dispensar`);

      expect(dismissed.headers.location).toBe(`/painel/destinos?aviso=dispensada`);
      expect(await listEndedConnections(db)).toEqual([]);
      expect((await open()).body).not.toContain("Encerrado por mim.");
      // A linha fica: ela guarda a seleção de ofertas para a reconexão (#398).
      expect(await row(id)).toMatchObject({ status: null, origin: MARKETPLACE });
    });

    it("uma nova conexão da mesma origem tira a antiga da lista, e a ativa nunca é apagada", async () => {
      const first = await connect();
      publish(MARKETPLACE, { body: statusBody({ status: "rejected", message: "Antiga." }) });
      await open();
      expect(await listEndedConnections(db)).toHaveLength(1);

      const second = await connect();
      expect(second.id).not.toBe(first.id);
      expect(await listEndedConnections(db)).toEqual([]);

      const refused = await post(`${PANEL}/conexoes/${second.id}/dispensar`);
      expect(refused.statusCode).toBe(303);
      expect((await row(second.id)).revokedAt).toBeNull();
      expect((await feed(second.key)).statusCode).toBe(200);
    });

    it("a revogação pelo marketplace (RFC 7009) também aparece como Encerrado", async () => {
      const { key, id } = await connect();
      const revoked = await app.inject({
        method: "POST",
        url: "/oauth/revoke",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({
          token: key,
          client_id: `${MARKETPLACE}/oauth/cliente.json`,
        }).toString(),
        remoteAddress: "203.0.113.77",
      });
      expect(revoked.statusCode).toBe(200);

      const page = await open();

      expect(page.body).toContain("Encerrado");
      expect(received).toHaveLength(0);
      // A conexão encerrada pelo marketplace não guarda o connection_token (#383).
      expect((await row(id)).revokedAt).toBeInstanceOf(Date);
      expect((await row(id)).connectionToken).toBeNull();
    });
  });

  describe("segredos", () => {
    it("o connection_token e a chave nunca vão para a tela, o link ou o log", async () => {
      const { key, id, token } = await connect();
      publish(MARKETPLACE, {
        body: statusBody({
          status: "pending",
          message: "Em análise.",
          action_url: `${MARKETPLACE}/c`,
        }),
      });
      const pages = [await open()];
      publish(MARKETPLACE, { status: 401 });
      await ageAttempt(id, STATUS_CHECK_INTERVAL_MS + 1000);
      pages.push(await open());
      pages.push(await open(`${PANEL}/conexoes/${id}/desligar`));
      publish(MARKETPLACE, { body: statusBody({ status: "rejected" }) });
      pages.push(await post(`${PANEL}/conexoes/${id}/verificar`));
      pages.push(await open());

      for (const page of pages) {
        expect(page.body).not.toContain(token);
        expect(page.body).not.toContain(key);
        expect(page.headers.location ?? "").not.toContain(token);
      }
      // O rejected do fim revoga a conexão e apaga o connection_token (#383).
      expect((await row(id)).connectionToken).toBeNull();
      const log = logs.join("");
      expect(log).not.toContain(token);
      expect(log).not.toContain(key);
      expect(log).not.toContain("Bearer");
      // O log diz o que houve, com a origem.
      expect(log).toContain("marketplace.exemplo.test");
    });
  });
});

describe("funções do status", () => {
  it("ageLabel diz há quanto tempo foi a leitura", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const ago = (ms: number) => new Date(now.getTime() - ms);
    expect(ageLabel(ago(10_000), now)).toBe("agora há pouco");
    expect(ageLabel(ago(5 * 60_000), now)).toBe("há 5 min");
    expect(ageLabel(ago(3 * 3_600_000 + 20 * 60_000), now)).toBe("há 3 h");
    expect(ageLabel(ago(24 * 3_600_000), now)).toBe("há 1 dia");
    expect(ageLabel(ago(50 * 3_600_000), now)).toBe("há 2 dias");
    expect(ageLabel(new Date(now.getTime() + 60_000), now)).toBe("agora há pouco");
  });

  it("safeActionUrl só aceita https na origem do client_id", () => {
    const clientId = `${MARKETPLACE}/oauth/cliente.json`;
    expect(safeActionUrl(`${MARKETPLACE}/c/1`, clientId)).toBe(`${MARKETPLACE}/c/1`);
    for (const value of [
      "http://marketplace.exemplo.test/c",
      "https://outro.exemplo.test/c",
      "https://marketplace.exemplo.test:8443/c",
      "javascript:alert(1)",
      "não é endereço",
      "",
      null,
    ]) {
      expect(safeActionUrl(value, clientId), String(value)).toBeNull();
    }
    expect(safeActionUrl(`${MARKETPLACE}/c`, null)).toBeNull();
  });
});
