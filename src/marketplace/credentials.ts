import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { marketplaceCredentials, offers } from "../db/schema.js";

/**
 * Credencial de somente leitura do feed do marketplace (ADR-004, #27).
 *
 * A instalação gera a chave quando o dono pede, mostra-a uma única vez e guarda
 * só o SHA-256. A chave tem 256 bits aleatórios, então um hash rápido basta: não
 * há senha fraca para proteger contra força bruta. Há no máximo uma chave ativa.
 */

/** Prefixo da chave: facilita reconhecê-la num vazamento (busca em código e logs). */
export const TOKEN_PREFIX = "ore_feed_";
const TOKEN_BYTES = 32;
/** Caracteres do fim da chave mostrados na tela para o dono reconhecê-la. */
const HINT_LENGTH = 4;
/** Intervalo mínimo entre duas gravações de last_used_at, para não escrever a cada consulta. */
export const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;

/** Formato de uma chave válida: prefixo e 43 caracteres base64url. */
const TOKEN_PATTERN = /^ore_feed_[A-Za-z0-9_-]{43}$/;

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Situação da conexão mostrada ao dono; a chave em si nunca volta. */
export interface MarketplaceConnection {
  id: string;
  tokenHint: string;
  /** "manual": o dono copiou a chave; "redirect": a instalação a entregou (#206). */
  connectedVia: "manual" | "redirect";
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** Conexão ativa, ou null quando o marketplace não está conectado. */
export async function activeConnection(db: Database): Promise<MarketplaceConnection | null> {
  const [row] = await db
    .select({
      id: marketplaceCredentials.id,
      tokenHint: marketplaceCredentials.tokenHint,
      connectedVia: marketplaceCredentials.connectedVia,
      createdAt: marketplaceCredentials.createdAt,
      lastUsedAt: marketplaceCredentials.lastUsedAt,
    })
    .from(marketplaceCredentials)
    .where(isNull(marketplaceCredentials.revokedAt))
    .orderBy(desc(marketplaceCredentials.createdAt))
    .limit(1);
  return row ?? null;
}

/** Chave nova, ainda sem valer: só passa a valer por activateToken. */
export function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
}

/**
 * Liga a conexão com o dono copiando a chave (#27): gera uma chave nova e
 * revoga a anterior, na mesma transação. Devolve a chave em texto, que só
 * existe nesta resposta.
 */
export async function createConnection(
  db: Database,
  userId: string,
  now = new Date(),
): Promise<string> {
  const token = generateToken();
  await activateToken(db, token, userId, "manual", now);
  return token;
}

/**
 * Faz da chave a única ativa: revoga a anterior e guarda o hash da nova, na
 * mesma transação. Na conexão por redirecionamento (#206), só depois que o
 * marketplace confirmou o recebimento.
 */
export async function activateToken(
  db: Database,
  token: string,
  userId: string,
  connectedVia: MarketplaceConnection["connectedVia"],
  now = new Date(),
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(marketplaceCredentials)
      .set({ revokedAt: now })
      .where(isNull(marketplaceCredentials.revokedAt));
    await tx.insert(marketplaceCredentials).values({
      id: randomUUID(),
      tokenHash: hashToken(token),
      tokenHint: token.slice(-HINT_LENGTH),
      createdByUserId: userId,
      connectedVia,
      createdAt: now,
    });
  });
}

/** Desliga a conexão: a chave ativa deixa de valer na hora. Devolve false se não havia. */
export async function revokeConnection(db: Database, now = new Date()): Promise<boolean> {
  const [result] = await db
    .update(marketplaceCredentials)
    .set({ revokedAt: now })
    .where(isNull(marketplaceCredentials.revokedAt));
  return result.affectedRows > 0;
}

/**
 * Confere a chave enviada pelo marketplace. Só uma chave ativa passa; a
 * revogada, a desconhecida e a fora do formato são recusadas igualmente.
 * Registra a consulta em last_used_at, no máximo a cada LAST_USED_RESOLUTION_MS.
 */
export async function verifyToken(db: Database, token: string, now = new Date()): Promise<boolean> {
  if (!TOKEN_PATTERN.test(token)) return false;
  const hash = hashToken(token);
  const [row] = await db
    .select({ id: marketplaceCredentials.id })
    .from(marketplaceCredentials)
    .where(
      and(eq(marketplaceCredentials.tokenHash, hash), isNull(marketplaceCredentials.revokedAt)),
    )
    .limit(1);
  if (!row) return false;
  await db
    .update(marketplaceCredentials)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(marketplaceCredentials.id, row.id),
        or(
          isNull(marketplaceCredentials.lastUsedAt),
          lt(marketplaceCredentials.lastUsedAt, new Date(now.getTime() - LAST_USED_RESOLUTION_MS)),
        ),
      ),
    );
  return true;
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

/** Marca ou desmarca uma oferta para o feed. Devolve false se a oferta não existe. */
export async function setOfferSharing(
  db: Database,
  offerId: string,
  share: boolean,
): Promise<boolean> {
  const [found] = await db.select({ id: offers.id }).from(offers).where(eq(offers.id, offerId));
  if (!found) return false;
  // Sem tocar updated_at: divulgar é uma escolha do dono, não uma mudança do anúncio.
  await db.update(offers).set({ shareOnMarketplace: share }).where(eq(offers.id, offerId));
  return true;
}
