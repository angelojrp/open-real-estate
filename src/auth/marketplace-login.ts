import type { BetterAuthPlugin } from "better-auth";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { accounts } from "../db/schema.js";
import { connectReturnUrl } from "../marketplace/connect.js";

/**
 * "Entrar com Google" pela conta do marketplace (ADR-003 §6, issue #37).
 *
 * A instalação é cliente OpenID Connect do marketplace, que faz a ponte com o
 * Google. O fluxo é todo do plugin genericOAuth do Better Auth (PKCE, state,
 * nonce e conferência do id_token pelas chaves publicadas do marketplace); o
 * projeto só configura e liga as telas.
 */

/** Identificador do provedor no Better Auth e na tabela accounts. */
export const MARKETPLACE_PROVIDER_ID = "marketplace";

/**
 * Caminho do documento de metadados do cliente. A URL completa é o client_id:
 * o marketplace lê o documento e confere o endereço de retorno, sem cadastro
 * prévio nem segredo por instalação (OAuth Client ID Metadata Document).
 */
export const CLIENT_METADATA_PATH = "/oauth/client-metadata.json";

/** Escopos pedidos ao marketplace: o e-mail identifica a conta na tela. */
export const MARKETPLACE_SCOPES = ["openid", "email"];

/**
 * Prazo da busca do discovery na inicialização. Todas as entradas do painel
 * esperam a inicialização do Better Auth: sem prazo, um marketplace que não
 * responde travaria a passkey e o link por e-mail.
 */
export const DISCOVERY_STARTUP_TIMEOUT_MS = 3000;

/** Endereço do marketplace normalizado (sem barra no fim), ou null se desligado. */
export function marketplaceIssuer(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, "");
  return trimmed === "" ? null : trimmed;
}

export function clientMetadataUrl(baseUrl: string): string {
  return new URL(CLIENT_METADATA_PATH, baseUrl).toString();
}

export function marketplaceCallbackUrl(baseUrl: string, authBasePath: string): string {
  return new URL(`${authBasePath}/callback/${MARKETPLACE_PROVIDER_ID}`, baseUrl).toString();
}

/**
 * Documento de metadados do cliente, servido em CLIENT_METADATA_PATH. Lista os
 * dois retornos: a entrada com Google (#37) e a conexão do feed (#206).
 */
export function clientMetadata(baseUrl: string, authBasePath: string, siteName: string) {
  return {
    client_id: clientMetadataUrl(baseUrl),
    client_name: siteName,
    client_uri: new URL("/", baseUrl).toString(),
    redirect_uris: [marketplaceCallbackUrl(baseUrl, authBasePath), connectReturnUrl(baseUrl)],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: MARKETPLACE_SCOPES.join(" "),
  };
}

/** Plugin do Better Auth com o provedor do marketplace. */
export function marketplaceLoginPlugin(options: {
  issuer: string;
  baseUrl: string;
  startupTimeoutMs?: number;
}) {
  const config = {
    providerId: MARKETPLACE_PROVIDER_ID,
    name: "Marketplace",
    discoveryUrl: `${options.issuer}/.well-known/openid-configuration`,
    // Sem as chaves publicadas, o provedor não é registrado: nunca aceita id_token sem conferir.
    requireIdTokenVerification: true,
    clientId: clientMetadataUrl(options.baseUrl),
    tokenEndpointAuth: { method: "none" as const },
    pkce: true,
    scopes: MARKETPLACE_SCOPES,
    // A conta do marketplace não cria usuário: só entra quem a vinculou no painel.
    disableSignUp: true,
    disableImplicitSignUp: true,
    // O nome e o e-mail do usuário do painel não mudam pelo marketplace.
    overrideUserInfo: false,
  };
  return withStartupTimeout(
    genericOAuth({ config: [config] }),
    [config],
    options.startupTimeoutMs ?? DISCOVERY_STARTUP_TIMEOUT_MS,
  );
}

/**
 * Limita o tempo do init do genericOAuth. Vencido o prazo, o provedor fica na
 * lista de discovery pendente do próprio plugin, que o busca de novo (com prazo
 * de 10 s) só nas requisições que pedem o marketplace.
 */
function withStartupTimeout<P extends BetterAuthPlugin>(
  plugin: P,
  configs: { providerId: string }[],
  timeoutMs: number,
): P {
  const init = plugin.init;
  if (!init) return plugin;
  return {
    ...plugin,
    init: (async (ctx: Parameters<typeof init>[0]) => {
      let timer: NodeJS.Timeout | undefined;
      const pending = new Promise<Awaited<ReturnType<typeof init>>>((resolve) => {
        timer = setTimeout(() => {
          ctx.logger.warn("Marketplace sem resposta na inicialização; nova tentativa ao entrar.");
          resolve({
            context: {
              genericOAuthPendingDiscovery: new Map(configs.map((item) => [item.providerId, item])),
            },
          } as Awaited<ReturnType<typeof init>>);
        }, timeoutMs);
        timer.unref();
      });
      try {
        return await Promise.race([init(ctx), pending]);
      } finally {
        clearTimeout(timer);
      }
    }) as typeof init,
  };
}

/** Vínculo da pessoa com a conta do marketplace, ou null. */
export async function findMarketplaceAccount(db: Database, userId: string) {
  const [row] = await db
    .select({ id: accounts.id, createdAt: accounts.createdAt })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, MARKETPLACE_PROVIDER_ID)))
    .limit(1);
  return row ?? null;
}

/**
 * Desfaz o vínculo da pessoa: a conta do marketplace deixa de entrar no painel
 * na hora. Devolve false se não havia vínculo.
 */
export async function unlinkMarketplaceAccount(db: Database, userId: string): Promise<boolean> {
  const [result] = await db
    .delete(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, MARKETPLACE_PROVIDER_ID)));
  return result.affectedRows > 0;
}
