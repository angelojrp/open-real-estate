import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { appSettings } from "../db/schema.js";
import { UFS, type Uf } from "./contract.js";

/**
 * Escolha do dono sobre as estatísticas anônimas (ADR-014 §7, #205). Fica em
 * app_settings, fora da exportação: o site que recebe uma importação decide
 * por conta própria.
 *
 * Sem linha = sem resposta. "Agora não" e "sem resposta" valem o mesmo que
 * desligado: só `share` com um id permite o envio.
 */
export const CONSENT_KEY = "install_stats.consent";
/** Semana reivindicada e a última tentativa (src/install-stats/send.ts). */
export const SEND_KEY = "install_stats.send";
/** O JSON exato do último envio, com a data e o resultado. */
export const LAST_KEY = "install_stats.last";

export const STATS_KEYS = [CONSENT_KEY, SEND_KEY, LAST_KEY] as const;

export type Consent =
  | { choice: "share"; installationId: string; uf: Uf | null; answeredAt: string }
  | { choice: "declined"; answeredAt: string };

const UF_SET: ReadonlySet<string> = new Set(UFS);
export const isUf = (value: unknown): value is Uf => typeof value === "string" && UF_SET.has(value);

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Lê e confere a escolha; um valor fora da forma vale como sem resposta. */
export async function readConsent(db: Database): Promise<Consent | null> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, CONSENT_KEY));
  if (!row) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(row.value) as Record<string, unknown>;
  } catch {
    return null;
  }
  const answeredAt = typeof parsed.answeredAt === "string" ? parsed.answeredAt : "";
  if (parsed.choice === "declined") return { choice: "declined", answeredAt };
  if (
    parsed.choice === "share" &&
    typeof parsed.installationId === "string" &&
    UUID_V4.test(parsed.installationId)
  ) {
    return {
      choice: "share",
      installationId: parsed.installationId,
      uf: isUf(parsed.uf) ? parsed.uf : null,
      answeredAt,
    };
  }
  return null;
}

/** O envio está autorizado pelo dono. */
export const sharing = (
  consent: Consent | null,
): consent is Extract<Consent, { choice: "share" }> => consent?.choice === "share";

/**
 * Grava a escolha do dono. Ligar gera um id novo, a não ser que as estatísticas
 * já estivessem ligadas (só a UF mudou). Desligar apaga o id e, junto, o
 * registro do último envio e a semana reivindicada, que guardam o id antigo:
 * nenhum vestígio dele fica na instalação, e ligar de novo começa do zero.
 */
export async function saveConsent(
  db: Database,
  choice: { share: true; uf: Uf | null } | { share: false },
  now: Date,
): Promise<Consent> {
  const answeredAt = now.toISOString();
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, CONSENT_KEY))
      .for("update");
    let previousId: string | null = null;
    if (row) {
      try {
        const parsed = JSON.parse(row.value) as Record<string, unknown>;
        if (
          parsed.choice === "share" &&
          typeof parsed.installationId === "string" &&
          UUID_V4.test(parsed.installationId)
        ) {
          previousId = parsed.installationId;
        }
      } catch {
        // Valor fora da forma: tratado como sem resposta.
      }
    }
    const value: Consent = choice.share
      ? {
          choice: "share",
          installationId: previousId ?? randomUUID(),
          uf: choice.uf,
          answeredAt,
        }
      : { choice: "declined", answeredAt };
    const text = JSON.stringify(value);
    await tx
      .insert(appSettings)
      .values({ key: CONSENT_KEY, value: text })
      .onDuplicateKeyUpdate({ set: { value: text } });
    if (!choice.share) {
      await tx.delete(appSettings).where(inArray(appSettings.key, [SEND_KEY, LAST_KEY]));
    }
  });
  const saved = await readConsent(db);
  if (!saved) throw new Error("Escolha das estatísticas não foi gravada.");
  return saved;
}
