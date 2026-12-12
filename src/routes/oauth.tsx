import { createHash } from "node:crypto";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { inArray } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { Auth } from "../auth/auth.js";
import { loadPanelContext, type PanelContext } from "../auth/fastify.js";
import { loginUrl } from "../auth/return-to.js";
import { listPublishedOffers } from "../catalog/catalog.js";
import { cityLabel } from "../catalog/places.js";
import type { Database } from "../db/client.js";
import { cities } from "../db/schema.js";
import { selectionForOrigin } from "../destinations/selection.js";
import {
  denyAuthorization,
  exchangeAuthorizationCode,
  findOpenAuthorization,
  installationMetadata,
  issueAuthorizationCode,
  issuerOf,
  openAuthorization,
  type PendingAuthorization,
  protectedResourceMetadata,
  revokeByMarketplace,
} from "../marketplace/authorization.js";
import {
  type AuthorizedClient,
  clientOrigin,
  clientRefusalMessage,
  type FetchClientDocument,
  grantedScope,
  loadClientMetadata,
} from "../marketplace/client-metadata.js";
import { listConnections } from "../marketplace/credentials.js";
import {
  AUTHORIZATION_SERVER_METADATA_PATH,
  AUTHORIZE_PATH,
  CONNECTION_TOKEN_PARAM,
  MAX_MARKETPLACE_CONNECTIONS,
  MAX_URL_LENGTH,
  PROTECTED_RESOURCE_METADATA_PATH,
  REVOKE_PATH,
  TOKEN_PATH,
  TOKEN_RATE_LIMIT_PER_MINUTE,
} from "../marketplace/protocol.js";
import type { SiteSettings } from "../site/settings.js";
import { sendExternalRedirect } from "../views/external-redirect.js";
import {
  AuthorizeErrorPage,
  ConsentPage,
  MARKETPLACE_RETURN,
} from "../views/marketplace-consent.js";

export interface OAuthRoutesOptions {
  db: Database;
  auth: Auth;
  site: SiteSettings;
  baseUrl: string;
  /** AUTH_SECRET: cifra o connection_token na conexão. */
  secret: string;
  /** Busca do documento do cliente (safeFetchJson com os limites da especificação). */
  fetchClientDocument: FetchClientDocument;
}

/**
 * Pedidos por minuto no /oauth/authorize, por sessão: cada pedido do dono pode
 * buscar um documento externo, e uma página maliciosa pode abrir vários.
 */
export const AUTHORIZE_RATE_LIMIT_PER_MINUTE = 30;

/**
 * Balde do limite do /oauth/authorize: o hash do cookie de sessão. Por sessão,
 * e não por IP: sem TRUST_PROXY, todos chegam com o mesmo IP na hospedagem
 * compartilhada. O limite roda depois do onRequest da rota (requireOwnerSession),
 * então o pedido sem sessão vai à entrada sem passar por ele (#350); o IP fica
 * só como reserva.
 */
function authorizeRateKey(request: FastifyRequest): string {
  const session = Object.entries(request.cookies ?? {}).find(([name]) =>
    name.endsWith("session_token"),
  )?.[1];
  return session
    ? `oauth-sessao:${createHash("sha256").update(session).digest("hex")}`
    : `oauth-ip:${request.ip}`;
}

/**
 * Balde do limite do /oauth/token e do /oauth/revoke: o hash do código (token)
 * ou da chave (revoke) enviados, nunca o valor em si; sem eles, o IP. Como no
 * feed (marketplace-feed.ts): sem TRUST_PROXY, todos chegam com o IP do proxy
 * da hospedagem, e quem mandasse pedidos inválidos esgotaria o balde do
 * marketplace legítimo, que perderia o código de 1 minuto (#350). O código e a
 * chave têm 256 bits, então um balde por valor não facilita adivinhá-los.
 * Roda no preValidation, com o corpo já lido.
 */
function credentialRateKey(field: "code" | "token") {
  return (request: FastifyRequest): string => {
    const value = single(formBody(request), field);
    return value === undefined || value === "repeated" || value === ""
      ? `oauth-ip:${request.ip}`
      : `oauth-${field}:${createHash("sha256").update(value).digest("hex")}`;
  };
}

/** Corpo máximo do /oauth/token e do /oauth/revoke. */
const FORM_BODY_LIMIT = 16 * 1024;
const MAX_STATE_LENGTH = 512;
const MAX_SCOPE_LENGTH = 200;
const MAX_CODE_LENGTH = 512;

/** code_challenge S256: SHA-256 em base64url, sem preenchimento (RFC 7636 §4.2). */
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** code_verifier (RFC 7636 §4.1). */
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** connection_token: b64token da RFC 6750 §2.1, de 32 a 512 caracteres. */
const CONNECTION_TOKEN = /^[A-Za-z0-9._~+/-]+=*$/;
/** state: caracteres visíveis e espaço (VSCHAR, RFC 6749 apêndice A.5). */
const STATE = /^[\x20-\x7e]+$/;

/** Valor único de um parâmetro: undefined se ausente, "repeated" se veio mais de uma vez. */
function single(params: unknown, name: string): string | undefined | "repeated" {
  const value = (params as Record<string, unknown> | null)?.[name];
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  return "repeated";
}

/** Corpo form-urlencoded, ou null (outro Content-Type). */
function formBody(request: FastifyRequest): Record<string, unknown> | null {
  const type = String(request.headers["content-type"] ?? "").toLowerCase();
  if (!type.startsWith("application/x-www-form-urlencoded")) return null;
  const body = request.body;
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

/** Erro do /oauth/token e do /oauth/revoke (RFC 6749 §5.2), sem guardar em cache. */
function oauthError(reply: FastifyReply, error: string, description?: string) {
  return reply
    .code(400)
    .header("cache-control", "no-store")
    .header("pragma", "no-cache")
    .type("application/json; charset=utf-8")
    .send(description ? { error, error_description: description } : { error });
}

/** Região de atuação em texto: UFs e até 5 municípios pelo nome. */
async function describeRegion(
  db: Database,
  region: AuthorizedClient["region"],
): Promise<string | null> {
  if (!region) return null;
  const parts: string[] = [];
  if (region.states?.length) parts.push(region.states.join(", "));
  const codes = region.cities ?? [];
  if (codes.length > 0) {
    const shown = codes.slice(0, 5);
    const rows = await db
      .select({ ibgeCode: cities.ibgeCode, name: cities.name, stateCode: cities.stateCode })
      .from(cities)
      .where(inArray(cities.ibgeCode, shown));
    const names = shown
      .map((code) => rows.find((row) => row.ibgeCode === code))
      .filter((row) => row !== undefined)
      .map(cityLabel);
    const rest = codes.length - names.length;
    const more = rest > 0 ? `${rest} ${rest === 1 ? "município" : "municípios"}` : "";
    parts.push(names.length > 0 ? [names.join(", "), more].filter(Boolean).join(" e mais ") : more);
  }
  const text = parts.filter(Boolean).join(" · ");
  return text === "" ? null : text;
}

/**
 * Servidor de autorização OAuth 2.0 da instalação (ADR-019, #323), com a
 * especificação em docs/api/marketplace/:
 *
 * - GET /.well-known/oauth-authorization-server (RFC 8414) e
 *   GET /.well-known/oauth-protected-resource (RFC 9728);
 * - GET /oauth/authorize: exige o dono logado (sem sessão, entra e volta;
 *   a equipe recebe uma recusa), confere o documento do cliente e mostra o
 *   consentimento; POST /oauth/authorize, com CSRF, decide;
 * - POST /oauth/token: troca o código pela chave do feed;
 * - POST /oauth/revoke (RFC 7009): o marketplace encerra a conexão.
 *
 * A volta ao marketplace usa a página de passagem (sendExternalRedirect), e
 * não um 303: o form-action 'self' da CSP vale para toda a cadeia de
 * redirecionamentos de um formulário (o consentimento, o link por e-mail).
 */
export const oauthRoutes: FastifyPluginAsyncTypebox<OAuthRoutesOptions> = async (
  app,
  { db, auth, site, baseUrl, secret, fetchClientDocument },
) => {
  const issuer = issuerOf(baseUrl);
  /** Dono conferido no onRequest das rotas do consentimento. */
  const owners = new WeakMap<FastifyRequest, PanelContext>();

  app.get(AUTHORIZATION_SERVER_METADATA_PATH, async (_request, reply) =>
    reply
      .header("cache-control", "public, max-age=300")
      .type("application/json; charset=utf-8")
      .send(installationMetadata(baseUrl)),
  );

  app.get(PROTECTED_RESOURCE_METADATA_PATH, async (_request, reply) =>
    reply
      .header("cache-control", "public, max-age=300")
      .type("application/json; charset=utf-8")
      .send(protectedResourceMetadata(baseUrl)),
  );

  const siteName = async () => (await site.identity()).name;

  async function refusal(
    reply: FastifyReply,
    status: number,
    title: string,
    text: string,
    detail?: string,
  ) {
    const html = await AuthorizeErrorPage({ siteName: await siteName(), title, text, detail });
    return reply
      .code(status)
      .header("cache-control", "no-store")
      .type("text/html; charset=utf-8")
      .send(html);
  }

  /** Leva o navegador ao redirect_uri já conferido, com iss (RFC 9207). */
  function backToClient(
    reply: FastifyReply,
    redirectUri: string,
    params: Record<string, string | undefined>,
  ) {
    const url = new URL(redirectUri);
    for (const [name, value] of Object.entries({ ...params, iss: issuer })) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    return sendExternalRedirect(
      reply.header("referrer-policy", "no-referrer"),
      url.href,
      MARKETPLACE_RETURN,
    );
  }

  /**
   * Sessão do dono antes de qualquer leitura do pedido: sem sessão, o GET leva
   * à entrada e volta; a equipe recebe uma recusa, sem voltar ao marketplace.
   */
  async function requireOwnerSession(request: FastifyRequest, reply: FastifyReply) {
    reply.header("cache-control", "no-store");
    const context = await loadPanelContext(auth, request, reply);
    if (!context) {
      if (request.method === "GET") return reply.redirect(loginUrl(request.url), 303);
      return reply.errorPage("session-ended");
    }
    if (context.user.role !== "owner") {
      return refusal(
        reply,
        403,
        "Só o dono do site autoriza marketplaces",
        "Peça ao dono do site para abrir este pedido de conexão.",
      );
    }
    owners.set(request, context);
  }

  async function renderConsent(
    request: FastifyRequest,
    reply: FastifyReply,
    pending: PendingAuthorization,
    status = 200,
  ) {
    const selection = await selectionForOrigin(db, pending.origin);
    const [connections, offers, region, name] = await Promise.all([
      listConnections(db),
      listPublishedOffers(db, { selection }),
      describeRegion(db, pending.client.region),
      siteName(),
    ]);
    const replacing = connections.some((item) => item.origin === pending.origin);
    const html = await ConsentPage({
      siteName: name,
      csrf: reply.generateCsrf(),
      requestId: pending.id,
      clientName: pending.client.name,
      origin: pending.origin,
      policyUri: pending.client.policyUri,
      region,
      offers: offers.length,
      recovering: "stored" in selection,
      replacing,
      atLimit: !replacing && connections.length >= MAX_MARKETPLACE_CONNECTIONS,
    });
    request.log.info({ origin: pending.origin }, "marketplace: consentimento aberto");
    return reply
      .code(status)
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .type("text/html; charset=utf-8")
      .send(html);
  }

  const authorizeLimit = {
    rateLimit: {
      max: AUTHORIZE_RATE_LIMIT_PER_MINUTE,
      timeWindow: "1 minute",
      keyGenerator: authorizeRateKey,
    },
  };

  // Pedido de autorização (navegador do dono).
  app.get(
    AUTHORIZE_PATH,
    { onRequest: requireOwnerSession, config: authorizeLimit },
    async (request, reply) => {
      const owner = owners.get(request);
      if (!owner) return reply.errorPage("session-ended");
      const query = request.query;
      const clientId = single(query, "client_id");
      const redirectUri = single(query, "redirect_uri");
      // Sem client_id e redirect_uri confiáveis, o erro fica na tela (RFC 6749 §4.1.2.1).
      if (
        clientId === undefined ||
        clientId === "repeated" ||
        redirectUri === undefined ||
        redirectUri === "repeated" ||
        redirectUri.length > MAX_URL_LENGTH
      ) {
        return refusal(
          reply,
          400,
          "Pedido de conexão incompleto",
          "O marketplace não informou quem é (client_id) ou para onde voltar (redirect_uri). Volte ao marketplace e comece de novo.",
        );
      }
      const checked = await loadClientMetadata(fetchClientDocument, clientId, redirectUri);
      if ("reason" in checked) {
        request.log.warn(
          { reason: checked.reason, code: "code" in checked ? checked.code : undefined },
          "marketplace: documento do cliente recusado",
        );
        return refusal(
          reply,
          400,
          "Não foi possível conectar o marketplace",
          clientRefusalMessage(checked),
          clientId.length <= MAX_URL_LENGTH ? clientId : undefined,
        );
      }

      // Daqui em diante, o erro volta ao marketplace, com state e iss.
      const state = single(query, "state");
      const echoState = state === "repeated" ? undefined : state;
      const fail = (error: string) => backToClient(reply, redirectUri, { error, state: echoState });
      const responseType = single(query, "response_type");
      if (responseType === undefined || responseType === "repeated") return fail("invalid_request");
      if (responseType !== "code") return fail("unsupported_response_type");
      const codeChallenge = single(query, "code_challenge");
      const method = single(query, "code_challenge_method");
      const scope = single(query, "scope");
      if (
        state === undefined ||
        state === "repeated" ||
        state.length > MAX_STATE_LENGTH ||
        !STATE.test(state) ||
        codeChallenge === undefined ||
        codeChallenge === "repeated" ||
        !CODE_CHALLENGE.test(codeChallenge) ||
        method !== "S256" ||
        scope === undefined ||
        scope === "repeated"
      ) {
        return fail("invalid_request");
      }
      const granted = scope.length <= MAX_SCOPE_LENGTH ? grantedScope(scope, checked.scope) : null;
      if (!granted) return fail("invalid_scope");

      const origin = clientOrigin(clientId) as string;
      const pending = await openAuthorization(
        db,
        owner.user.id,
        { clientId, origin, redirectUri, state, scope: granted, codeChallenge },
        checked.client,
      );
      if (pending === "busy") {
        request.log.warn("marketplace: autorizações pendentes no limite");
        return fail("temporarily_unavailable");
      }
      return renderConsent(request, reply, pending);
    },
  );

  const DecisionBody = Type.Object(
    {
      _csrf: Type.Optional(Type.String({ maxLength: 200 })),
      pedido: Type.String({ pattern: "^[0-9a-f-]{36}$" }),
      decisao: Type.Union([Type.Literal("autorizar"), Type.Literal("recusar")]),
    },
    { additionalProperties: false },
  );

  // Decisão do dono, com CSRF.
  app.post(
    AUTHORIZE_PATH,
    {
      schema: { body: DecisionBody },
      onRequest: requireOwnerSession,
      preValidation: app.csrfProtection,
      config: authorizeLimit,
    },
    async (request, reply) => {
      const owner = owners.get(request);
      if (!owner) return reply.errorPage("session-ended");
      const { pedido, decisao } = request.body;
      const pending = await findOpenAuthorization(db, owner.user.id, pedido);
      if (!pending) {
        return refusal(
          reply,
          400,
          "Este pedido de autorização venceu",
          "O pedido já foi respondido ou ficou aberto tempo demais. Volte ao marketplace e peça a conexão de novo.",
        );
      }
      if (decisao === "recusar") {
        await denyAuthorization(db, pending.id);
        request.log.info({ origin: pending.origin }, "marketplace: autorização recusada");
        return backToClient(reply, pending.redirectUri, {
          error: "access_denied",
          state: pending.state,
        });
      }
      const connections = await listConnections(db);
      const replacing = connections.some((item) => item.origin === pending.origin);
      if (!replacing && connections.length >= MAX_MARKETPLACE_CONNECTIONS) {
        return renderConsent(request, reply, pending, 409);
      }
      const code = await issueAuthorizationCode(db, pending.id);
      if (!code) {
        return refusal(
          reply,
          400,
          "Este pedido de autorização venceu",
          "O pedido já foi respondido ou ficou aberto tempo demais. Volte ao marketplace e peça a conexão de novo.",
        );
      }
      request.log.info({ origin: pending.origin }, "marketplace: autorização concedida");
      return backToClient(reply, pending.redirectUri, { code, state: pending.state });
    },
  );

  const credentialLimit = (field: "code" | "token") => ({
    rateLimit: {
      max: TOKEN_RATE_LIMIT_PER_MINUTE,
      timeWindow: "1 minute",
      hook: "preValidation" as const,
      keyGenerator: credentialRateKey(field),
    },
  });

  // Troca do código pela chave do feed (chamada direta do marketplace).
  app.post(
    TOKEN_PATH,
    { bodyLimit: FORM_BODY_LIMIT, config: credentialLimit("code") },
    async (request, reply) => {
      const form = formBody(request);
      if (!form)
        return oauthError(reply, "invalid_request", "Use application/x-www-form-urlencoded.");
      const grantType = single(form, "grant_type");
      if (grantType === undefined || grantType === "repeated") {
        return oauthError(reply, "invalid_request", "Informe grant_type uma vez.");
      }
      if (grantType !== "authorization_code") return oauthError(reply, "unsupported_grant_type");
      const fields: Record<string, string> = {};
      for (const name of [
        "code",
        "redirect_uri",
        "client_id",
        "code_verifier",
        CONNECTION_TOKEN_PARAM,
      ]) {
        const value = single(form, name);
        if (value === undefined || value === "repeated" || value === "") {
          return oauthError(reply, "invalid_request", `Informe ${name} uma vez.`);
        }
        fields[name] = value;
      }
      const { code = "", redirect_uri = "", client_id = "", code_verifier = "" } = fields;
      const connectionToken = fields[CONNECTION_TOKEN_PARAM] ?? "";
      if (!CODE_VERIFIER.test(code_verifier)) {
        return oauthError(reply, "invalid_request", "code_verifier fora do formato da RFC 7636.");
      }
      if (
        connectionToken.length < 32 ||
        connectionToken.length > 512 ||
        !CONNECTION_TOKEN.test(connectionToken)
      ) {
        return oauthError(
          reply,
          "invalid_request",
          "connection_token precisa ter de 32 a 512 caracteres no formato b64token.",
        );
      }
      if (code.length > MAX_CODE_LENGTH || client_id.length > MAX_URL_LENGTH) {
        return oauthError(reply, "invalid_grant", "Código vencido, já usado ou que não confere.");
      }
      const result = await exchangeAuthorizationCode(
        db,
        {
          code,
          clientId: client_id,
          redirectUri: redirect_uri,
          codeVerifier: code_verifier,
          connectionToken,
        },
        secret,
      );
      if (result === "reused") {
        request.log.warn(
          "marketplace: código de autorização reutilizado; chave emitida com ele revogada",
        );
        return oauthError(
          reply,
          "invalid_grant",
          "Código já usado. A chave emitida com ele foi revogada.",
        );
      }
      if (result === "limit") {
        request.log.warn("marketplace: limite de conexões atingido na troca do código");
        return oauthError(
          reply,
          "invalid_grant",
          `O site já tem ${MAX_MARKETPLACE_CONNECTIONS} conexões ligadas. Peça ao dono para desligar uma e autorizar de novo.`,
        );
      }
      if (result === "invalid-code") {
        return oauthError(reply, "invalid_grant", "Código vencido, já usado ou que não confere.");
      }
      request.log.info(
        { origin: result.origin, outcome: result.outcome },
        "marketplace: conexão ligada pelo OAuth",
      );
      return reply
        .header("cache-control", "no-store")
        .header("pragma", "no-cache")
        .type("application/json; charset=utf-8")
        .send({ access_token: result.token, token_type: "Bearer", scope: result.scope });
    },
  );

  // Revogação pelo marketplace (RFC 7009).
  app.post(
    REVOKE_PATH,
    { bodyLimit: FORM_BODY_LIMIT, config: credentialLimit("token") },
    async (request, reply) => {
      const form = formBody(request);
      if (!form)
        return oauthError(reply, "invalid_request", "Use application/x-www-form-urlencoded.");
      const token = single(form, "token");
      if (token === undefined || token === "repeated" || token === "") {
        return oauthError(reply, "invalid_request", "Informe token uma vez.");
      }
      const clientId = single(form, "client_id");
      const result = await revokeByMarketplace(
        db,
        token,
        clientId === "repeated" ? undefined : clientId,
      );
      if (result === "unauthorized-client") return oauthError(reply, "unauthorized_client");
      if (result === "revoked") request.log.info("marketplace: conexão encerrada pelo marketplace");
      return reply.code(200).header("cache-control", "no-store").send();
    },
  );
};
