import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, count, eq, isNull, lt, or, sql } from "drizzle-orm";
import { acceptedKeys, deriveKey } from "../auth/derived-keys.js";
import type { Database } from "../db/client.js";
import { portalFeedKeys } from "../db/schema.js";
import { forgetSelection, lockDestinations, seedSelection } from "../destinations/selection.js";

/**
 * Portais e o endereço do feed VRSync de cada um (#174; ADR-024, #320), com a
 * autorização revogável do ADR-004: só quem tem um endereço com a chave lê o
 * feed. Cada portal tem o próprio endereço; trocar ou desligar um não afeta os
 * outros.
 *
 * Os portais só aceitam um endereço: não enviam cabeçalho de autorização. Por
 * isso a chave vai na querystring (que o log da aplicação descarta) e precisa
 * ser mostrada de novo ao dono a qualquer momento. Ela não é guardada: é o
 * HMAC-SHA256 do `key_id` aleatório do portal, com uma chave derivada do
 * AUTH_SECRET. Quem lê só o banco não monta o endereço; trocar o AUTH_SECRET
 * muda os endereços (a tela mostra os novos).
 *
 * Cada portal tem a própria seleção de ofertas (#398;
 * src/destinations/selection.ts): começa pelo ponto de partida e sai quando ele
 * é desligado. Trocar o endereço não a muda.
 */

/** Caminho do feed; a chave vai em `?chave=`. */
export const PORTAL_FEED_PATH = "/feed/vrsync.xml";
/** Leituras por minuto aceitas de uma mesma chave (ou de um IP, sem chave). */
export const PORTAL_FEED_RATE_LIMIT_PER_MINUTE = 60;
/** Intervalo mínimo entre duas gravações de last_read_at, para não escrever a cada leitura. */
export const LAST_READ_RESOLUTION_MS = 5 * 60 * 1000;
/** Portais ligados ao mesmo tempo, contados à parte das conexões de marketplace (ADR-024). */
export const MAX_PORTALS = 10;
/** Tamanho máximo do nome que o dono dá ao portal. */
export const MAX_PORTAL_NAME_LENGTH = 100;
/** Formato da chave: 32 bytes do HMAC em base64url. */
export const PORTAL_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// Finalidade fixa da derivação. Mudar a finalidade ou o salt muda todos os endereços:
// desde a #327 a tela mostra a chave do salt novo, e a leitura também aceita a do
// salt antigo, que os portais configurados antes continuam usando.
const HKDF_INFO = "portal-feed-key";

/** Portal ligado, como a tela do dono o mostra. */
export interface Portal {
  id: string;
  name: string;
  createdAt: Date;
  /** Última leitura do endereço atual: trocar o endereço a limpa. */
  lastReadAt: Date | null;
  /** Endereço completo, com a chave: só para a tela do dono. */
  url: string;
}

export interface PortalKeys {
  /** Portais ligados, do mais antigo para o mais novo. */
  list(db: Database): Promise<Portal[]>;
  /** Adiciona um portal com endereço próprio, ou devolve "limit" se já há MAX_PORTALS ligados. */
  add(db: Database, userId: string, name: string, now?: Date): Promise<Portal | "limit">;
  /** Muda só o nome. Devolve false se o portal não existe ou está desligado. */
  rename(db: Database, id: string, name: string): Promise<boolean>;
  /**
   * Troca o endereço de um portal: o anterior deixa de valer na hora. Devolve
   * false se o portal não existe ou está desligado.
   */
  rotate(db: Database, id: string, userId: string): Promise<boolean>;
  /**
   * Desliga um portal e apaga a seleção de ofertas dele. Devolve false se ele
   * não existe ou já estava desligado.
   */
  disable(db: Database, id: string, now?: Date): Promise<boolean>;
  /**
   * Confere a chave da leitura. Só a de um portal ligado passa: devolve o id
   * dele, cuja seleção de ofertas filtra o feed (#398), ou null. Registra a
   * leitura no last_read_at dele, no máximo a cada LAST_READ_RESOLUTION_MS.
   */
  verify(db: Database, key: string, now?: Date): Promise<string | null>;
}

/** O portal do id, se estiver ligado. */
const activePortal = (id: string) =>
  and(eq(portalFeedKeys.id, id), isNull(portalFeedKeys.revokedAt));

/**
 * Chaves dos portais a partir do AUTH_SECRET da instalação. `baseUrl` é o
 * endereço público do site, para montar o endereço que o dono cola no portal.
 */
export function createPortalKeys(secret: string, baseUrl: string): PortalKeys {
  const derived = acceptedKeys(secret, HKDF_INFO);
  const currentKey = deriveKey(secret, HKDF_INFO);
  const keyOf = (keyId: string, key: Buffer = currentKey) =>
    createHmac("sha256", key).update(keyId, "utf8").digest("base64url");
  const urlOf = (keyId: string) => {
    const url = new URL(PORTAL_FEED_PATH, baseUrl);
    url.searchParams.set("chave", keyOf(keyId));
    return url.href;
  };

  async function activeRows(db: Database) {
    const rows = await db
      .select({
        id: portalFeedKeys.id,
        name: portalFeedKeys.name,
        keyId: portalFeedKeys.keyId,
        createdAt: portalFeedKeys.createdAt,
        lastReadAt: portalFeedKeys.lastReadAt,
      })
      .from(portalFeedKeys)
      .where(isNull(portalFeedKeys.revokedAt))
      .orderBy(asc(portalFeedKeys.createdAt), asc(portalFeedKeys.id));
    // Sem key_id, a linha é de uma versão anterior à #320, que usava o id.
    return rows.map((row) => ({ ...row, keyId: row.keyId ?? row.id }));
  }

  return {
    async list(db) {
      return (await activeRows(db)).map(({ keyId, ...row }) => ({ ...row, url: urlOf(keyId) }));
    },

    async add(db, userId, name, now = new Date()) {
      return db.transaction(async (tx) => {
        // A trava vem antes de qualquer leitura: a contagem enxerga o que o
        // pedido anterior gravou.
        await lockDestinations(tx);
        const [active] = await tx
          .select({ total: count() })
          .from(portalFeedKeys)
          .where(isNull(portalFeedKeys.revokedAt));
        if ((active?.total ?? 0) >= MAX_PORTALS) return "limit";
        const id = randomUUID();
        const keyId = randomUUID();
        await tx
          .insert(portalFeedKeys)
          .values({ id, name, keyId, createdByUserId: userId, createdAt: now });
        await seedSelection(tx, id, "portal", now);
        return { id, name, createdAt: now, lastReadAt: null, url: urlOf(keyId) };
      });
    },

    async rename(db, id, name) {
      const [result] = await db.update(portalFeedKeys).set({ name }).where(activePortal(id));
      return result.affectedRows > 0;
    },

    async rotate(db, id, userId) {
      const [result] = await db
        .update(portalFeedKeys)
        .set({ keyId: randomUUID(), createdByUserId: userId, lastReadAt: null })
        .where(activePortal(id));
      return result.affectedRows > 0;
    },

    async disable(db, id, now = new Date()) {
      return db.transaction(async (tx) => {
        await lockDestinations(tx);
        const [result] = await tx
          .update(portalFeedKeys)
          .set({ revokedAt: now })
          .where(activePortal(id));
        if (result.affectedRows === 0) return false;
        await forgetSelection(tx, id);
        return true;
      });
    },

    async verify(db, key, now = new Date()) {
      if (!PORTAL_KEY_PATTERN.test(key)) return null;
      const given = Buffer.from(key);
      const row = (await activeRows(db)).find(({ keyId }) =>
        derived.some((derivedKey) => {
          const expected = Buffer.from(keyOf(keyId, derivedKey));
          return given.length === expected.length && timingSafeEqual(given, expected);
        }),
      );
      if (!row) return null;
      await db
        .update(portalFeedKeys)
        .set({ lastReadAt: now })
        .where(
          and(
            eq(portalFeedKeys.id, row.id),
            // Se o endereço foi trocado no meio da leitura, ela era do antigo.
            eq(sql`coalesce(${portalFeedKeys.keyId}, ${portalFeedKeys.id})`, row.keyId),
            or(
              isNull(portalFeedKeys.lastReadAt),
              lt(portalFeedKeys.lastReadAt, new Date(now.getTime() - LAST_READ_RESOLUTION_MS)),
            ),
          ),
        );
      return row.id;
    },
  };
}
