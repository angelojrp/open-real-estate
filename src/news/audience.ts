import { eq, isNotNull } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { cities, properties, type Role } from "../db/schema.js";
import { activeConnection } from "../marketplace/credentials.js";
import { compareVersions, INSTALLED_VERSION, parseVersion } from "../updates/releases.js";
import { KNOWN_AUDIENCE_FILTERS, type NewsAudience, type NewsItem } from "./contract.js";

/**
 * Segmentação local das Novidades (ADR-014 §4): a instalação decide o que
 * mostrar com os próprios dados, e nada disso sai dela. Este arquivo lê o
 * banco do site; a busca do feed (fetch.ts) não o importa.
 */

/** Dados da instalação usados nos filtros, iguais para todos que abrem o painel. */
export interface InstallationProfile {
  version: string;
  /** UFs dos municípios dos imóveis cadastrados. */
  states: ReadonlySet<string>;
  /** Municípios (código IBGE) dos imóveis cadastrados. */
  cities: ReadonlySet<number>;
  /** Há conexão ativa com o marketplace. */
  marketplace: boolean;
}

/** Quem vê: a instalação e o papel da pessoa. */
export interface NewsViewer extends InstallationProfile {
  role: Role;
}

export async function loadInstallationProfile(
  db: Database,
  version = INSTALLED_VERSION,
): Promise<InstallationProfile> {
  const [places, connection] = await Promise.all([
    db
      .selectDistinct({ cityCode: properties.cityCode, stateCode: cities.stateCode })
      .from(properties)
      .innerJoin(cities, eq(cities.ibgeCode, properties.cityCode))
      .where(isNotNull(properties.cityCode)),
    activeConnection(db),
  ]);
  return {
    version,
    states: new Set(places.map((place) => place.stateCode)),
    cities: new Set(places.flatMap((place) => (place.cityCode === null ? [] : [place.cityCode]))),
    marketplace: connection !== null,
  };
}

function versionMatches(range: NonNullable<NewsAudience["versions"]>, installed: string): boolean {
  const version = parseVersion(installed);
  if (!version) return false;
  const min = range.min === undefined ? null : parseVersion(range.min);
  const max = range.max === undefined ? null : parseVersion(range.max);
  if (min && compareVersions(version, min) < 0) return false;
  if (max && compareVersions(version, max) >= 0) return false;
  return true;
}

/**
 * O item vale para quem vê? Filtros diferentes se somam; os valores de um mesmo
 * filtro são alternativas. Um filtro desconhecido esconde o item: uma
 * instalação antiga que o ignorasse mostraria o item a quem não devia.
 */
export function matchesAudience(item: Pick<NewsItem, "audience">, viewer: NewsViewer): boolean {
  const audience = item.audience;
  if (!audience) return true;
  if (Object.keys(audience).some((key) => !KNOWN_AUDIENCE_FILTERS.has(key))) return false;
  if (audience.versions && !versionMatches(audience.versions, viewer.version)) return false;
  if (audience.states && !audience.states.some((state) => viewer.states.has(state))) return false;
  if (audience.cities && !audience.cities.some((city) => viewer.cities.has(city))) return false;
  if (audience.roles && !audience.roles.includes(viewer.role)) return false;
  if (audience.marketplace !== undefined && audience.marketplace !== viewer.marketplace) {
    return false;
  }
  return true;
}
