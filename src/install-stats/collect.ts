import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { offers, portalFeedKeys, users } from "../db/schema.js";
import { activeConnection } from "../marketplace/credentials.js";
import { digestWeek } from "../pending/model.js";
import { INSTALLED_VERSION } from "../updates/releases.js";
import type { Consent } from "./consent.js";
import {
  type DatabaseEngine,
  INSTALL_STATS_VERSION,
  type InstallMethod,
  type InstallStats,
  offerRange,
} from "./contract.js";

/**
 * Monta o envio das estatísticas (ADR-014 §6) só com os campos da lista
 * fechada. Os números (ofertas, pessoas) viram faixa ou sim/não aqui: o valor
 * exato não sai desta função.
 */

/** X.Y.Z da versão instalada; uma versão fora do formato vai como 0.0.0. */
export function appVersion(version = INSTALLED_VERSION): string {
  return /^(\d{1,4}\.\d{1,4}\.\d{1,6})/.exec(version)?.[1] ?? "0.0.0";
}

/** MAJOR.MINOR de uma versão, ou 0.0 se ela não começar por números. */
export function majorMinor(version: string): string {
  const match = /(\d{1,4})\.(\d{1,4})/.exec(version);
  return match ? `${Number(match[1])}.${Number(match[2])}` : "0.0";
}

/** Banco e versão (MAJOR.MINOR) a partir de SELECT VERSION(). */
export function databaseInfo(raw: string): { engine: DatabaseEngine; version: string } {
  return { engine: /mariadb/i.test(raw) ? "mariadb" : "mysql", version: majorMinor(raw) };
}

/** Dados do site que viram campos do envio, lidos no momento do envio. */
export interface InstallationFacts {
  databaseVersion: string;
  publishedOffers: number;
  marketplace: boolean;
  portals: boolean;
  users: number;
}

export async function loadFacts(db: Database): Promise<InstallationFacts> {
  const [version, offerRows, connection, portalRows, userRows] = await Promise.all([
    db.execute(sql`SELECT VERSION() AS version`) as unknown as Promise<[{ version: string }[]]>,
    db
      .select({ total: count() })
      .from(offers)
      .where(and(eq(offers.status, "published"), eq(offers.available, true))),
    activeConnection(db),
    db.select({ total: count() }).from(portalFeedKeys).where(isNull(portalFeedKeys.revokedAt)),
    db.select({ total: count() }).from(users),
  ]);
  return {
    databaseVersion: String(version[0][0]?.version ?? ""),
    publishedOffers: offerRows[0]?.total ?? 0,
    marketplace: connection !== null,
    portals: (portalRows[0]?.total ?? 0) > 0,
    users: userRows[0]?.total ?? 0,
  };
}

/** Monta o envio a partir da escolha e dos fatos; puro, para os testes. */
export function buildStats(
  consent: Extract<Consent, { choice: "share" }>,
  facts: InstallationFacts,
  context: { now: Date; installMethod: InstallMethod; nodeVersion?: string; appVersion?: string },
): InstallStats {
  return {
    version: INSTALL_STATS_VERSION,
    installationId: consent.installationId,
    week: digestWeek(context.now),
    app: { version: context.appVersion ?? appVersion() },
    database: databaseInfo(facts.databaseVersion),
    node: { version: majorMinor(context.nodeVersion ?? process.versions.node) },
    installMethod: context.installMethod,
    publishedOffers: offerRange(facts.publishedOffers),
    features: {
      marketplace: facts.marketplace,
      portals: facts.portals,
      team: facts.users > 1,
    },
    uf: consent.uf,
  };
}
