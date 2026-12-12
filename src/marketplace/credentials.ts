import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { MySqlUpdateSetSource } from "drizzle-orm/mysql-core";
import type { Static } from "typebox";
import { encryptSecret } from "../auth/email-settings.js";
import type { Database } from "../db/client.js";
import { type MarketplaceConnectionKind, marketplaceConnections } from "../db/schema.js";
import {
  forgetSelection,
  keepsSelection,
  lockDestinations,
  recoverSelection,
  seedSelection,
} from "../destinations/selection.js";
import { type ClientRegion, MAX_MARKETPLACE_CONNECTIONS } from "./protocol.js";

/**
 * Conexões a marketplaces e a chave de somente leitura do feed de cada uma
 * (ADR-004, #27; ADR-019, #331).
 *
 * Cada conexão tem a própria chave. A instalação a gera, entrega uma única vez
 * (na tela, no copiar e colar, ou ao marketplace) e guarda só o SHA-256. A
 * chave tem 256 bits aleatórios, então um hash rápido basta: não há senha
 * fraca para proteger contra força bruta.
 *
 * - Até MAX_MARKETPLACE_CONNECTIONS ativas, contando as manuais e as migradas.
 * - No máximo uma por origem: ativar a chave de uma origem que já tem conexão
 *   troca a chave dela, e a anterior deixa de valer na mesma transação.
 * - Revogar uma conexão não afeta as outras.
 * - Cada conexão tem a própria seleção de ofertas (ADR-024, #398;
 *   src/destinations/selection.ts), ligada ao id dela: trocar a chave não a muda.
 */

/** Prefixo das chaves novas (ADR-019 §12): facilita reconhecê-las num vazamento. */
export const TOKEN_PREFIX = "imobiliaria_aberta_feed_";
/** Prefixo das chaves emitidas antes da #331, que continuam aceitas. */
export const LEGACY_TOKEN_PREFIX = "ore_feed_";
const TOKEN_BYTES = 32;
/** Caracteres do fim da chave mostrados na tela para o dono reconhecê-la. */
const HINT_LENGTH = 4;
/** Intervalo mínimo entre duas gravações de last_used_at, para não escrever a cada consulta. */
export const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;
/** Tamanho máximo do nome que o dono dá à conexão manual (o mesmo do client_name). */
export const MAX_CONNECTION_NAME_LENGTH = 100;

/** Formato de uma chave válida: um dos prefixos e 43 caracteres base64url. */
const TOKEN_PATTERN = /^(?:imobiliaria_aberta_feed_|ore_feed_)[A-Za-z0-9_-]{43}$/;

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Origem (esquema, host e porta) de um endereço, ou null se ele não for um URL. */
export function originOf(url: string): string | null {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/** Conexão ativa mostrada ao dono; a chave em si nunca volta. */
export interface MarketplaceConnection {
  id: string;
  kind: MarketplaceConnectionKind;
  /** Nome dado pelo dono (manual) ou informado pelo marketplace (OAuth); null na migrada. */
  name: string | null;
  /** Origem do marketplace; null na manual e na migrada que era manual. */
  origin: string | null;
  clientId: string | null;
  tokenHint: string;
  /** Último status lido do marketplace (#332), ou null se nunca verificado. */
  status: string | null;
  statusMessage: string | null;
  statusCheckedAt: Date | null;
  /** Link "Concluir no marketplace" da última resposta; confira com safeActionUrl antes de mostrar. */
  statusActionUrl: string | null;
  /** Última tentativa de consulta, com ou sem sucesso; depois de statusCheckedAt, a consulta falhou. */
  statusAttemptedAt: Date | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  /** A conexão recebe aviso de mudança (#374): tem endereço de aviso. O endereço em si nunca sai daqui. */
  receivesNotice: boolean;
  /** Último aviso entregue com 2xx (#376). */
  noticeDeliveredAt: Date | null;
  /** Última falha de envio e o código curto dela; mostre por noticeFailureLabel, nunca cru. */
  noticeFailedAt: Date | null;
  noticeFailure: string | null;
  /** Há aviso a enviar (pendente ou em nova tentativa). */
  noticePending: boolean;
  /** Ao desligar, a escolha de ofertas fica guardada para a reconexão (keepsSelection, ADR-024 §5). */
  keepsSelection: boolean;
}

const connectionColumns = {
  id: marketplaceConnections.id,
  connectedVia: marketplaceConnections.connectedVia,
  name: marketplaceConnections.name,
  origin: marketplaceConnections.origin,
  clientId: marketplaceConnections.clientId,
  tokenHint: marketplaceConnections.tokenHint,
  status: marketplaceConnections.status,
  statusMessage: marketplaceConnections.statusMessage,
  statusCheckedAt: marketplaceConnections.statusCheckedAt,
  statusActionUrl: marketplaceConnections.statusActionUrl,
  statusAttemptedAt: marketplaceConnections.statusAttemptedAt,
  createdAt: marketplaceConnections.createdAt,
  lastUsedAt: marketplaceConnections.lastUsedAt,
  webhookEndpoint: marketplaceConnections.webhookEndpoint,
  noticeDueAt: marketplaceConnections.noticeDueAt,
  noticeDeliveredAt: marketplaceConnections.noticeDeliveredAt,
  noticeFailedAt: marketplaceConnections.noticeFailedAt,
  noticeFailure: marketplaceConnections.noticeFailure,
};

function toConnection({
  connectedVia,
  webhookEndpoint,
  noticeDueAt,
  ...row
}: Omit<MarketplaceConnection, "kind" | "receivesNotice" | "noticePending" | "keepsSelection"> & {
  connectedVia: MarketplaceConnectionKind | "redirect";
  webhookEndpoint: string | null;
  noticeDueAt: Date | null;
}): MarketplaceConnection {
  // Uma linha "redirect" ainda não convertida (adoptLegacyConnections) é migrada.
  return {
    ...row,
    kind: connectedVia === "redirect" ? "migrated" : connectedVia,
    receivesNotice: Boolean(webhookEndpoint),
    noticePending: Boolean(webhookEndpoint) && noticeDueAt !== null,
    keepsSelection: keepsSelection({ origin: row.origin, connectedVia }),
  };
}

/** Conexões ativas, da mais antiga para a mais nova. */
export async function listConnections(db: Database): Promise<MarketplaceConnection[]> {
  const rows = await db
    .select(connectionColumns)
    .from(marketplaceConnections)
    .where(isNull(marketplaceConnections.revokedAt))
    .orderBy(asc(marketplaceConnections.createdAt), asc(marketplaceConnections.id));
  return rows.map(toConnection);
}

/** Há pelo menos uma conexão ativa (estatísticas, Novidades, demandas). */
export async function hasActiveConnection(db: Database): Promise<boolean> {
  const [row] = await db
    .select({ id: marketplaceConnections.id })
    .from(marketplaceConnections)
    .where(isNull(marketplaceConnections.revokedAt))
    .limit(1);
  return row !== undefined;
}

/** Chave nova, ainda sem valer: só passa a valer por activateConnectionKey. */
export function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
}

/** Dados do documento do cliente guardados na conexão por OAuth (#323). */
export interface OAuthConnectionDetails {
  clientId: string;
  policyUri: string;
  region?: Static<typeof ClientRegion> | undefined;
  capabilities: readonly string[];
  statusEndpoint: string;
  /**
   * Endereço do aviso de mudança (ADR-023, #374), só quando o documento
   * declarou feed.notify; já conferido na origem do client_id.
   */
  webhookEndpoint?: string | null | undefined;
  /** connection_token em texto: só é guardado cifrado com o secret. */
  connectionToken: string;
  /** AUTH_SECRET, que cifra o connection_token. */
  secret: string;
}

/** A conexão cuja chave é ativada. */
export type ConnectionTarget =
  | { kind: "manual"; name: string }
  | { kind: "oauth"; name: string; origin: string; details: OAuthConnectionDetails };

/**
 * - `created`: conexão nova;
 * - `replaced`: a origem já tinha conexão, e a chave dela foi trocada;
 * - `limit`: já há MAX_MARKETPLACE_CONNECTIONS ativas e nada mudou.
 */
export type ActivationResult = { id: string; outcome: "created" | "replaced" } | "limit";

/**
 * Faz da chave a chave da conexão. Com origem, troca a chave da conexão ativa
 * da mesma origem, se houver, na mesma transação: a anterior deixa de valer
 * quando a nova passa a valer. Sem origem (manual), cria sempre uma conexão.
 *
 * A conexão criada recebe a seleção de ofertas na mesma transação: a que o
 * marketplace tinha, se a origem já esteve conectada, ou o ponto de partida.
 *
 * A transação começa por lockDestinations, antes de qualquer leitura, para que
 * duas ativações ao mesmo tempo não passem do limite nem criem duas conexões
 * da mesma origem.
 */
export async function activateConnectionKey(
  db: Database,
  token: string,
  target: ConnectionTarget,
  userId: string,
  now = new Date(),
): Promise<ActivationResult> {
  const origin = target.kind === "manual" ? null : target.origin;
  return db.transaction(async (tx) => {
    await lockDestinations(tx);
    const active = await tx
      .select({ id: marketplaceConnections.id, origin: marketplaceConnections.origin })
      .from(marketplaceConnections)
      .where(isNull(marketplaceConnections.revokedAt));
    const existing = origin === null ? undefined : active.find((row) => row.origin === origin);
    if (!existing && active.length >= MAX_MARKETPLACE_CONNECTIONS) return "limit";

    const id = existing?.id ?? randomUUID();
    const oauth = target.kind === "oauth" ? target.details : null;
    const values = {
      tokenHash: hashToken(token),
      tokenHint: token.slice(-HINT_LENGTH),
      createdByUserId: userId,
      connectedVia: target.kind,
      name: target.name,
      origin,
      clientId: oauth?.clientId ?? null,
      policyUri: oauth?.policyUri ?? null,
      region: oauth?.region ? JSON.stringify(oauth.region) : null,
      capabilities: oauth ? JSON.stringify(oauth.capabilities) : null,
      statusEndpoint: oauth?.statusEndpoint ?? null,
      connectionToken: oauth ? encryptSecret(oauth.connectionToken, oauth.secret) : null,
      // Autorização nova: o status anterior não vale mais até a próxima consulta (#332).
      status: null,
      statusMessage: null,
      statusCheckedAt: null,
      statusActionUrl: null,
      statusUpdatedAt: null,
      statusAttemptedAt: null,
      // Aviso de mudança (#374): o consentimento novo recomeça a pendência e a
      // marca d'água. O marketplace lê o feed completo ao conectar, e a próxima
      // gravação no painel avisa o que mudar daqui em diante.
      webhookEndpoint: oauth?.webhookEndpoint ?? null,
      noticeDueAt: null,
      noticePendingSince: null,
      noticeChangedAt: null,
      noticeWatermark: oauth?.webhookEndpoint ? now : null,
      noticeAttempts: 0,
      noticeClaim: null,
      noticeClaimedUntil: null,
      noticeDeliveredAt: null,
      noticeFailedAt: null,
      noticeFailure: null,
      noticeResetAt: null,
      noticeAdvertiserAt: null,
      noticeRevokeAt: null,
    };
    if (existing) {
      await tx.update(marketplaceConnections).set(values).where(eq(marketplaceConnections.id, id));
      return { id, outcome: "replaced" as const };
    }
    await tx.insert(marketplaceConnections).values({ id, ...values, createdAt: now });
    if (origin === null || !(await recoverSelection(tx, id, origin, now))) {
      await seedSelection(tx, id, "marketplace", now);
    }
    return { id, outcome: "created" as const };
  });
}

/**
 * Cria uma conexão manual, com o nome que o dono deu (#27, ADR-019 §10).
 * Devolve a chave em texto, que só existe nesta resposta, ou "limit".
 */
export async function createManualConnection(
  db: Database,
  userId: string,
  name: string,
  now = new Date(),
): Promise<{ id: string; token: string } | "limit"> {
  const token = generateToken();
  const result = await activateConnectionKey(db, token, { kind: "manual", name }, userId, now);
  return result === "limit" ? "limit" : { id: result.id, token };
}

/**
 * Desliga a conexão ativa da condição. A seleção de ofertas da que tem origem
 * fica guardada para a reconexão; a da que não tem sai na mesma transação.
 * refreshConnectionStatus (status.ts) também desliga, sem passar por aqui: só
 * trata conexão por OAuth, que sempre tem origem.
 */
async function revokeWhere(
  db: Database,
  condition: SQL,
  values: MySqlUpdateSetSource<typeof marketplaceConnections>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockDestinations(tx);
    const active = and(condition, isNull(marketplaceConnections.revokedAt));
    const [row] = await tx
      .select({
        id: marketplaceConnections.id,
        origin: marketplaceConnections.origin,
        connectedVia: marketplaceConnections.connectedVia,
      })
      .from(marketplaceConnections)
      .where(active)
      .limit(1);
    if (!row) return false;
    const [result] = await tx.update(marketplaceConnections).set(values).where(active);
    if (result.affectedRows === 0) return false;
    if (!keepsSelection(row)) await forgetSelection(tx, row.id);
    return true;
  });
}

/**
 * Desliga uma conexão: só a chave dela deixa de valer, na hora. Devolve false
 * se a conexão não existe ou já estava desligada.
 *
 * A conexão com aviso de mudança (#375) fica com o connection.revoked
 * pendente: o despachante (src/marketplace/notices.ts) o envia depois da
 * resposta, uma vez, e só então apaga o connection_token. Sem aviso, o token
 * sai aqui mesmo.
 */
export async function revokeConnection(
  db: Database,
  id: string,
  now = new Date(),
): Promise<boolean> {
  const { connectedVia, webhookEndpoint, connectionToken } = marketplaceConnections;
  const notifies = sql`${connectedVia} = 'oauth' and ${webhookEndpoint} is not null and ${connectionToken} is not null`;
  // A mesma condição nas duas colunas: com o token mantido, ela continua
  // verdadeira, então o resultado não depende da ordem das atribuições.
  return revokeWhere(db, eq(marketplaceConnections.id, id), {
    connectionToken: sql`case when ${notifies} then ${connectionToken} else null end`,
    noticeRevokeAt: sql`case when ${notifies} then ${now} else null end`,
    revokedAt: now,
  });
}

/** Conexão ativa dona de uma chave, para a revogação pelo marketplace (#323). */
export interface ConnectionOfToken {
  id: string;
  kind: MarketplaceConnectionKind;
  origin: string | null;
}

/**
 * Conexão ativa da chave, ou undefined (chave fora do formato, desconhecida
 * ou revogada). Não grava last_used_at: não é uma leitura do feed.
 */
export async function findActiveConnectionByToken(
  db: Database,
  token: string,
): Promise<ConnectionOfToken | undefined> {
  if (!TOKEN_PATTERN.test(token)) return undefined;
  const [row] = await db
    .select({
      id: marketplaceConnections.id,
      connectedVia: marketplaceConnections.connectedVia,
      origin: marketplaceConnections.origin,
    })
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.tokenHash, hashToken(token)),
        isNull(marketplaceConnections.revokedAt),
      ),
    )
    .limit(1);
  if (!row) return undefined;
  const kind = row.connectedVia === "redirect" ? "migrated" : row.connectedVia;
  return { id: row.id, kind, origin: row.origin };
}

/**
 * Revogação pelo marketplace (RFC 7009, #323): a chave deixa de valer e a
 * conexão fica como encerrada por ele ("ended"). Devolve false se ela já
 * estava desligada ou se trocou de chave depois da busca (#360): uma
 * reconexão da mesma origem reaproveita a linha, e a revogação feita com a
 * chave antiga não pode encerrar a conexão com a chave nova.
 */
export async function endConnectionByMarketplace(
  db: Database,
  id: string,
  tokenHash: string,
  now = new Date(),
): Promise<boolean> {
  return revokeWhere(
    db,
    sql`${marketplaceConnections.id} = ${id} and ${marketplaceConnections.tokenHash} = ${tokenHash}`,
    // A conexão encerrada não usa mais o connection_token (#383).
    { revokedAt: now, status: "ended", statusMessage: null, connectionToken: null },
  );
}

/**
 * Revoga a conexão cuja chave ativa tem este SHA-256, se houver: usada quando
 * um código de autorização é reutilizado (#323). Uma conexão que já trocou de
 * chave depois não é afetada.
 */
export async function revokeConnectionByTokenHash(
  db: Database,
  tokenHash: string,
  now = new Date(),
): Promise<boolean> {
  return revokeWhere(db, eq(marketplaceConnections.tokenHash, tokenHash), {
    revokedAt: now,
    connectionToken: null,
  });
}

/**
 * Apaga o connection_token das conexões já revogadas que não têm mais o
 * connection.revoked a enviar (#383). Cobre as linhas revogadas antes de cada
 * caminho de revogação passar a apagar o token. Roda na inicialização, depois
 * das migrações; rodar de novo não muda nada. A conexão desligada pelo dono
 * com notice_revoke_at pendente fica com o token até a tentativa do despachante.
 */
export async function purgeRevokedConnectionTokens(db: Database): Promise<number> {
  const [result] = await db
    .update(marketplaceConnections)
    .set({ connectionToken: null })
    .where(
      and(
        isNotNull(marketplaceConnections.revokedAt),
        isNull(marketplaceConnections.noticeRevokeAt),
        isNotNull(marketplaceConnections.connectionToken),
      ),
    );
  return result.affectedRows;
}

/**
 * Converte as conexões de antes da #331 em conexões migradas (ADR-019 §9),
 * sem ação do dono. Roda na inicialização, depois das migrações, e rodar de
 * novo não muda nada:
 *
 * - a conexão por redirecionamento (#206, retirada na #333) recebe a origem de
 *   legacyMarketplaceUrl (MARKETPLACE_URL ou, vazia, IDENTITY_PROVIDER_URL:
 *   veja runMigrations). Sem endereço, a linha fica como "redirect" até uma
 *   inicialização com ele (#350): convertida sem origem, ela não ganharia mais
 *   o "Reconectar pelo marketplace", e a reconexão criaria uma segunda conexão.
 *   Enquanto isso, a tela já a mostra como migrada e a chave lê o feed;
 * - a manual sem nome (a chave copiada da #27) fica sem origem.
 *
 * Linhas gravadas por uma versão anterior, se o site voltou a ela e depois
 * atualizou de novo, também são convertidas. A chave não muda e continua
 * lendo o feed.
 */
export async function adoptLegacyConnections(
  db: Database,
  legacyMarketplaceUrl: string | null,
): Promise<void> {
  const origin = legacyMarketplaceUrl ? originOf(legacyMarketplaceUrl) : null;
  if (origin) {
    await db
      .update(marketplaceConnections)
      .set({ connectedVia: "migrated", origin })
      .where(eq(marketplaceConnections.connectedVia, "redirect"));
  }
  await db
    .update(marketplaceConnections)
    .set({ connectedVia: "migrated" })
    .where(
      and(eq(marketplaceConnections.connectedVia, "manual"), isNull(marketplaceConnections.name)),
    );
}

/**
 * Confere a chave enviada pelo marketplace. Passa a chave ativa de qualquer
 * conexão; a revogada, a desconhecida e a fora do formato são recusadas
 * igualmente. Devolve o id da conexão dona da chave, cuja seleção de ofertas
 * filtra o feed (#398), ou null. Registra a consulta em last_used_at da conexão,
 * no máximo a cada LAST_USED_RESOLUTION_MS.
 */
export async function verifyToken(
  db: Database,
  token: string,
  now = new Date(),
): Promise<string | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const hash = hashToken(token);
  const [row] = await db
    .select({ id: marketplaceConnections.id })
    .from(marketplaceConnections)
    .where(
      and(eq(marketplaceConnections.tokenHash, hash), isNull(marketplaceConnections.revokedAt)),
    )
    .limit(1);
  if (!row) return null;
  await db
    .update(marketplaceConnections)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(marketplaceConnections.id, row.id),
        or(
          isNull(marketplaceConnections.lastUsedAt),
          lt(marketplaceConnections.lastUsedAt, new Date(now.getTime() - LAST_USED_RESOLUTION_MS)),
        ),
      ),
    );
  return row.id;
}

/**
 * Lê a chave do cabeçalho Authorization ("Bearer <chave>"). A chave nunca é
 * aceita pela URL, que pode ir parar em logs e no histórico.
 */
export function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header);
  return match?.[1];
}
