import { eq, notInArray } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { newsReads } from "../db/schema.js";

/**
 * Marcas de lida das Novidades, por pessoa (ADR-014 §4). Ficam só no banco da
 * instalação. Os ids são comparados sem diferença de maiúsculas, como na
 * colação do banco.
 */

/** Ids (em minúsculas) que a pessoa já leu. */
export async function readItemIds(db: Database, userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ itemId: newsReads.itemId })
    .from(newsReads)
    .where(eq(newsReads.userId, userId));
  return new Set(rows.map((row) => row.itemId.toLowerCase()));
}

/** Marca os itens como lidos pela pessoa; repetir não muda a data da primeira leitura. */
export async function markRead(
  db: Database,
  userId: string,
  itemIds: readonly string[],
  now = new Date(),
): Promise<void> {
  if (itemIds.length === 0) return;
  await db
    .insert(newsReads)
    .values(itemIds.map((itemId) => ({ userId, itemId, readAt: now })))
    .onDuplicateKeyUpdate({ set: { userId } });
}

/** Apaga as marcas de itens que saíram do feed. */
export async function pruneReads(db: Database, keepIds: readonly string[]): Promise<void> {
  if (keepIds.length === 0) {
    await db.delete(newsReads);
    return;
  }
  await db.delete(newsReads).where(notInArray(newsReads.itemId, [...keepIds]));
}
