import { and, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { decryptSecret } from "../auth/email-settings.js";
import type { Database } from "../db/client.js";
import { marketplaceConnections } from "../db/schema.js";
import { SafeFetchError, type safeFetchJson } from "../net/safe-fetch.js";
import { originOf } from "./credentials.js";
import { type ConnectionStatus, readConnectionStatus } from "./protocol.js";

/**
 * Status da aprovação do marketplace (ADR-019, #332).
 *
 * O dono consente na instalação e a chave vale desde então; o marketplace
 * aprova do lado dele e informa o andamento no `connection_status_endpoint`
 * do documento do cliente. Sem tarefa em segundo plano, a instalação consulta
 * quando o dono abre a tela Portais e marketplaces (no máximo a cada 5 minutos por
 * conexão), quando ele volta do marketplace e quando pede "Verificar agora".
 *
 * - `pending`, `approved` e `suspended`: só mostram o andamento; a chave continua valendo.
 * - `rejected` e `ended`: a chave é revogada na mesma gravação.
 * - Qualquer falha (rede, `401`, corpo fora do esquema, status desconhecido):
 *   a conexão não muda, e a tela diz que não foi possível verificar.
 *
 * O `connection_token` só existe em texto dentro de refreshConnectionStatus,
 * o tempo de uma chamada: nunca vai para a tela nem para o log.
 */

/** Intervalo mínimo entre duas consultas automáticas da mesma conexão. */
export const STATUS_CHECK_INTERVAL_MS = 5 * 60 * 1000;
/** Intervalo mínimo da consulta pedida pelo retorno do marketplace (`?voltou=1`). */
export const STATUS_RETURN_INTERVAL_MS = 30 * 1000;
/** Prazo e tamanho da resposta do endpoint de status (especificação, "Limites e erros"). */
export const STATUS_TIMEOUT_MS = 5000;
export const STATUS_MAX_BYTES = 16 * 1024;

/** Valores de `status` que a instalação mostra. */
export type ConnectionStatusValue = ConnectionStatus["status"];

/** Status em que a instalação revoga a chave. */
const ENDING_STATUSES = ["rejected", "ended"] as const satisfies readonly ConnectionStatusValue[];
export const isEndingStatus = (status: string | null): boolean =>
  (ENDING_STATUSES as readonly (string | null)[]).includes(status);

/**
 * Busca o documento de status: GET com `Authorization: Bearer <connection_token>`,
 * sem cookie e sem seguir redirecionamentos. Em produção, safeFetchJson com os
 * limites acima; os testes passam um que leva o endereço a um dublê local.
 */
export type FetchConnectionStatus = (url: string, connectionToken: string) => Promise<unknown>;

/**
 * Consulta de status sobre safeFetchJson: mesmas proteções de rede da
 * descoberta (só https, IP público conferido depois do DNS, sem
 * redirecionamento), com o prazo e o tamanho da especificação.
 */
export function statusFetcher(
  safeFetch: typeof safeFetchJson,
  production: boolean,
): FetchConnectionStatus {
  return (url, connectionToken) =>
    safeFetch(url, {
      production,
      timeoutMs: STATUS_TIMEOUT_MS,
      maxBytes: STATUS_MAX_BYTES,
      headers: { authorization: `Bearer ${connectionToken}` },
    });
}

export interface StatusDeps {
  db: Database;
  /** AUTH_SECRET, que decifra o connection_token. */
  secret: string;
  fetchStatus: FetchConnectionStatus;
  log?: { info(message: string): void; warn(message: string): void };
}

/**
 * - `checked`: o marketplace respondeu e o status foi gravado (`revoked` quando a chave foi revogada);
 * - `failed`: a consulta não deu certo; a conexão não mudou;
 * - `skipped`: não era hora, a conexão não tem status a consultar ou já mudou.
 */
export type RefreshOutcome = "checked" | "revoked" | "failed" | "skipped";

/**
 * Consulta o status de uma conexão por OAuth e grava o resultado.
 *
 * A tentativa é reservada antes da chamada, num UPDATE condicional: duas
 * telas abertas ao mesmo tempo, ou um marketplace fora do ar, não geram mais
 * de uma consulta por intervalo. `minAgeMs` é o intervalo desde a última
 * tentativa (0 no "Verificar agora").
 *
 * O resultado só é gravado se a conexão ainda tem o mesmo `connection_token`
 * cifrado: uma nova autorização no meio da consulta troca a chave e o token, e
 * um `rejected` da autorização antiga não pode revogar a chave nova.
 */
export async function refreshConnectionStatus(
  deps: StatusDeps,
  id: string,
  { minAgeMs = STATUS_CHECK_INTERVAL_MS, now = new Date() } = {},
): Promise<RefreshOutcome> {
  const { db, secret, fetchStatus, log } = deps;
  const [claim] = await db
    .update(marketplaceConnections)
    .set({ statusAttemptedAt: now })
    .where(
      and(
        eq(marketplaceConnections.id, id),
        eq(marketplaceConnections.connectedVia, "oauth"),
        isNull(marketplaceConnections.revokedAt),
        isNotNull(marketplaceConnections.statusEndpoint),
        isNotNull(marketplaceConnections.connectionToken),
        or(
          isNull(marketplaceConnections.statusAttemptedAt),
          lte(marketplaceConnections.statusAttemptedAt, new Date(now.getTime() - minAgeMs)),
        ),
      ),
    );
  if (claim.affectedRows === 0) return "skipped";

  const [row] = await db
    .select({
      origin: marketplaceConnections.origin,
      clientId: marketplaceConnections.clientId,
      statusEndpoint: marketplaceConnections.statusEndpoint,
      connectionToken: marketplaceConnections.connectionToken,
    })
    .from(marketplaceConnections)
    .where(eq(marketplaceConnections.id, id))
    .limit(1);
  if (!row?.statusEndpoint || !row.connectionToken || !row.origin || !row.clientId) {
    return "skipped";
  }
  const origin = row.origin;
  const sealed = row.connectionToken;
  // O endereço vem do documento do cliente, já conferido no consentimento; a
  // origem é conferida de novo porque o token vai nele.
  if (originOf(row.statusEndpoint) !== origin || !row.statusEndpoint.startsWith("https:")) {
    log?.warn(`marketplace: endereço de status fora da origem (${origin})`);
    return "failed";
  }
  const connectionToken = decryptSecret(sealed, secret);
  if (connectionToken === null) {
    log?.warn(`marketplace: connection_token ilegível (${origin})`);
    return "failed";
  }

  let status: ConnectionStatus | null;
  try {
    status = readConnectionStatus(
      await fetchStatus(row.statusEndpoint, connectionToken),
      row.clientId,
    );
  } catch (error) {
    // Só o código do erro: a mensagem bruta pode trazer o endereço.
    const code = error instanceof SafeFetchError ? error.code : "erro";
    log?.warn(`marketplace: consulta de status falhou (${origin}: ${code})`);
    return "failed";
  }
  if (status === null) {
    log?.warn(`marketplace: resposta de status fora do esquema (${origin})`);
    return "failed";
  }

  const revoke = isEndingStatus(status.status);
  const updatedAt = new Date(status.updated_at);
  const [result] = await db
    .update(marketplaceConnections)
    .set({
      status: status.status,
      statusMessage: status.message ?? null,
      statusActionUrl: status.action_url ?? null,
      statusUpdatedAt: Number.isNaN(updatedAt.getTime()) ? null : updatedAt,
      statusCheckedAt: now,
      // Recusada ou encerrada, a conexão não usa mais o connection_token (#383).
      // A seleção de ofertas dela fica guardada: a conexão por OAuth tem origem (#398).
      ...(revoke ? { revokedAt: now, connectionToken: null } : {}),
    })
    .where(
      and(
        eq(marketplaceConnections.id, id),
        eq(marketplaceConnections.connectionToken, sealed),
        isNull(marketplaceConnections.revokedAt),
      ),
    );
  if (result.affectedRows === 0) return "skipped";
  if (revoke) {
    log?.info(`marketplace: conexão com ${origin} revogada (${status.status})`);
    return "revoked";
  }
  return "checked";
}

/**
 * Consulta, em paralelo, as conexões por OAuth que passaram do intervalo.
 * Cada uma espera no máximo STATUS_TIMEOUT_MS; uma que falha não afeta as outras.
 */
export async function refreshDueStatuses(
  deps: StatusDeps,
  connections: readonly { id: string; kind: string }[],
  options: { minAgeMs?: number; now?: Date } = {},
): Promise<void> {
  await Promise.all(
    connections
      .filter((connection) => connection.kind === "oauth")
      .map((connection) =>
        refreshConnectionStatus(deps, connection.id, options).catch((error: unknown) => {
          deps.log?.warn(
            `marketplace: consulta de status interrompida (${error instanceof Error ? error.name : "erro"})`,
          );
          return "failed" as const;
        }),
      ),
  );
}

/** Conexão que o marketplace recusou ou encerrou: a chave foi revogada. */
export interface EndedConnection {
  id: string;
  name: string | null;
  origin: string | null;
  status: "rejected" | "ended";
  message: string | null;
  endedAt: Date;
}

/**
 * Conexões revogadas por `rejected` ou `ended` (pela consulta ou pela
 * revogação do marketplace), para o dono ver o motivo. Só a mais recente de
 * cada origem, e nenhuma cuja origem já tenha uma conexão ativa de novo.
 */
export async function listEndedConnections(db: Database): Promise<EndedConnection[]> {
  const rows = await db
    .select({
      id: marketplaceConnections.id,
      name: marketplaceConnections.name,
      origin: marketplaceConnections.origin,
      status: marketplaceConnections.status,
      message: marketplaceConnections.statusMessage,
      revokedAt: marketplaceConnections.revokedAt,
    })
    .from(marketplaceConnections)
    .where(
      and(
        isNotNull(marketplaceConnections.revokedAt),
        inArray(marketplaceConnections.status, [...ENDING_STATUSES]),
      ),
    );
  const active = await db
    .select({ origin: marketplaceConnections.origin })
    .from(marketplaceConnections)
    .where(isNull(marketplaceConnections.revokedAt));
  const activeOrigins = new Set(active.map((row) => row.origin));
  const latest = new Map<string, EndedConnection>();
  const ended: EndedConnection[] = [];
  for (const row of rows.sort(
    (a, b) => (b.revokedAt?.getTime() ?? 0) - (a.revokedAt?.getTime() ?? 0),
  )) {
    if (!row.revokedAt || (row.status !== "rejected" && row.status !== "ended")) continue;
    if (row.origin !== null && activeOrigins.has(row.origin)) continue;
    const entry: EndedConnection = {
      id: row.id,
      name: row.name,
      origin: row.origin,
      status: row.status,
      message: row.message,
      endedAt: row.revokedAt,
    };
    if (row.origin === null) {
      ended.push(entry);
    } else if (!latest.has(row.origin)) {
      latest.set(row.origin, entry);
      ended.push(entry);
    }
  }
  return ended;
}

/**
 * Tira da lista uma conexão recusada ou encerrada: limpa o status, que é o que
 * a mostra. A linha fica, porque guarda a seleção de ofertas para uma
 * reconexão da mesma origem (ADR-024, #398). Só muda linha já revogada por
 * `rejected` ou `ended`; a conexão ativa nunca é afetada.
 */
export async function dismissEndedConnection(db: Database, id: string): Promise<boolean> {
  const [result] = await db
    .update(marketplaceConnections)
    .set({ status: null })
    .where(
      and(
        eq(marketplaceConnections.id, id),
        isNotNull(marketplaceConnections.revokedAt),
        inArray(marketplaceConnections.status, [...ENDING_STATUSES]),
      ),
    );
  return result.affectedRows > 0;
}

/** "há 5 min", "há 3 h", "há 2 dias": o tempo desde a leitura, para a tela. */
export function ageLabel(since: Date, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  if (minutes < 1) return "agora há pouco";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return `há ${days} ${days === 1 ? "dia" : "dias"}`;
}

/** Endereço do link do marketplace, só se for `https` e da origem do `client_id`; senão, null. */
export function safeActionUrl(value: string | null, clientId: string | null): string | null {
  if (!value || !clientId) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === new URL(clientId).origin ? url.href : null;
  } catch {
    return null;
  }
}
