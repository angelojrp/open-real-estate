import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq, lt } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { marketplaceConnectionRequests } from "../db/schema.js";
import { FEED_PATH } from "./contract.js";

/**
 * Conexão com o marketplace por redirecionamento (ADR-004, #206).
 *
 * É o caminho inverso do OAuth comum: aqui a instalação concede acesso. O dono
 * vai ao marketplace, entra e aprova; o marketplace o devolve à instalação com
 * um código de uso único e curta duração; a instalação troca o código pela
 * entrega da chave do feed, numa chamada direta ao marketplace. A chave nunca
 * aparece na tela nem na URL, e a instalação guarda só o hash, como no copiar
 * e colar (#27).
 *
 * - O `state`, guardado como hash e ligado ao dono que começou, impede que a
 *   instalação seja ligada à conta de outra pessoa no marketplace.
 * - O PKCE (S256) impede que um código interceptado entregue ao marketplace a
 *   chave de outro site em nome do dono.
 * - O marketplace confere o `redirect_uri` pelo documento de metadados do
 *   cliente (o `client_id`, o mesmo da #37), o uso único e a validade do código.
 */

/** Retorno do marketplace no painel; entra no documento de metadados do cliente. */
export const CONNECT_RETURN_PATH = "/painel/marketplace/retorno";
/** Prazo para o dono aprovar no marketplace e voltar. */
export const CONNECT_REQUEST_TTL_MS = 10 * 60 * 1000;
/** Prazo da leitura do documento de descoberta do marketplace. */
export const DISCOVERY_TIMEOUT_MS = 3000;
/** Prazo da entrega da chave ao marketplace. */
export const DELIVERY_TIMEOUT_MS = 10_000;

/** Campos de extensão do documento de descoberta do marketplace (OpenID Connect). */
export const AUTHORIZATION_ENDPOINT_FIELD = "feed_authorization_endpoint";
export const CREDENTIAL_ENDPOINT_FIELD = "feed_credential_endpoint";

export interface ConnectEndpoints {
  /** Onde o dono entra e aprova (navegador). */
  authorization: string;
  /** Onde a instalação entrega a chave em troca do código (chamada direta). */
  credential: string;
}

/**
 * - `unsupported`: o marketplace respondeu, mas não oferece a conexão por
 *   redirecionamento (o dono usa a chave para copiar);
 * - `unavailable`: o marketplace não respondeu ou respondeu com erro.
 */
export type DiscoveryResult = ConnectEndpoints | "unsupported" | "unavailable";

const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** Endereço da mesma origem do marketplace, ou null. Nada sai para outra origem. */
function sameOrigin(value: unknown, issuer: string): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.origin === new URL(issuer).origin ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Lê os endereços da conexão no documento de descoberta do marketplace
 * (`/.well-known/openid-configuration`, o mesmo da entrada com Google).
 * Não segue redirecionamentos e espera no máximo DISCOVERY_TIMEOUT_MS.
 */
export async function discoverConnectEndpoints(
  issuer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DiscoveryResult> {
  let document: unknown;
  try {
    const response = await fetchImpl(`${issuer}/.well-known/openid-configuration`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (!response.ok) return "unavailable";
    document = await response.json();
  } catch {
    return "unavailable";
  }
  if (typeof document !== "object" || document === null) return "unavailable";
  const fields = document as Record<string, unknown>;
  const authorization = sameOrigin(fields[AUTHORIZATION_ENDPOINT_FIELD], issuer);
  const credential = sameOrigin(fields[CREDENTIAL_ENDPOINT_FIELD], issuer);
  if (!authorization || !credential) return "unsupported";
  return { authorization, credential };
}

/** Endereços da instalação que o marketplace conhece pelo pedido. */
export interface InstallationUrls {
  /** client_id: o documento de metadados do cliente (#37). */
  clientId: string;
  baseUrl: string;
}

export function connectReturnUrl(baseUrl: string): string {
  return new URL(CONNECT_RETURN_PATH, baseUrl).href;
}

/**
 * Começa um pedido de conexão: grava o hash do state e o code_verifier,
 * ligados ao dono, e devolve o endereço de autorização no marketplace.
 * Aproveita para apagar os pedidos vencidos.
 */
export async function startConnectionRequest(
  db: Database,
  userId: string,
  endpoints: ConnectEndpoints,
  installation: InstallationUrls,
  now = new Date(),
): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  await db
    .delete(marketplaceConnectionRequests)
    .where(lt(marketplaceConnectionRequests.expiresAt, now));
  await db.insert(marketplaceConnectionRequests).values({
    id: randomUUID(),
    stateHash: sha256Hex(state),
    codeVerifier,
    userId,
    createdAt: now,
    expiresAt: new Date(now.getTime() + CONNECT_REQUEST_TTL_MS),
  });
  const url = new URL(endpoints.authorization);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", installation.clientId);
  url.searchParams.set("redirect_uri", connectReturnUrl(installation.baseUrl));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.href;
}

/**
 * Consome o pedido do state recebido no retorno. Uso único: a linha é apagada
 * na primeira leitura (o DELETE decide, se duas chegarem juntas).
 *
 * - `invalid`: state desconhecido, já usado ou de outra pessoa;
 * - `expired`: o dono demorou mais que CONNECT_REQUEST_TTL_MS.
 */
export async function consumeConnectionRequest(
  db: Database,
  userId: string,
  state: string,
  now = new Date(),
): Promise<{ codeVerifier: string } | "invalid" | "expired"> {
  const [row] = await db
    .select()
    .from(marketplaceConnectionRequests)
    .where(eq(marketplaceConnectionRequests.stateHash, sha256Hex(state)))
    .limit(1);
  if (!row || row.userId !== userId) return "invalid";
  const [result] = await db
    .delete(marketplaceConnectionRequests)
    .where(eq(marketplaceConnectionRequests.id, row.id));
  if (result.affectedRows === 0) return "invalid";
  if (row.expiresAt.getTime() <= now.getTime()) return "expired";
  return { codeVerifier: row.codeVerifier };
}

/**
 * - `ok`: o marketplace aceitou o código e guardou a chave;
 * - `refused`: o marketplace recusou o código (reutilizado, vencido, PKCE ou
 *   endereço de retorno diferentes);
 * - `unavailable`: sem resposta, erro do servidor ou redirecionamento.
 */
export type DeliveryResult = "ok" | "refused" | "unavailable";

/**
 * Troca o código pela entrega da chave ao marketplace: POST form-urlencoded,
 * como o token endpoint do OAuth. Não segue redirecionamentos, para a chave
 * nunca ir a outro endereço, e espera no máximo DELIVERY_TIMEOUT_MS.
 */
export async function deliverCredential(
  endpoint: string,
  params: {
    code: string;
    codeVerifier: string;
    token: string;
    installation: InstallationUrls;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<DeliveryResult> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    code_verifier: params.codeVerifier,
    client_id: params.installation.clientId,
    redirect_uri: connectReturnUrl(params.installation.baseUrl),
    feed_url: new URL(FEED_PATH, params.installation.baseUrl).href,
    feed_token: params.token,
  });
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    // A resposta não traz nada de que a instalação precise; o corpo é descartado.
    await response.body?.cancel();
    if (response.ok) return "ok";
    const refused = response.status >= 400 && response.status < 500 && response.status !== 429;
    return refused ? "refused" : "unavailable";
  } catch {
    return "unavailable";
  }
}
