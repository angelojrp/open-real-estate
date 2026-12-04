import type { Database } from "../db/client.js";
import type { Role } from "../db/schema.js";
import { type DayRange, localDay } from "../stats/model.js";
import { type InstallationProfile, loadInstallationProfile, matchesAudience } from "./audience.js";
import type { NewsItem } from "./contract.js";
import type { NewsFeedService } from "./fetch.js";
import { readItemIds } from "./reads.js";

/** Item mostrado a uma pessoa, com a marca de não lida. */
export interface NewsEntry extends NewsItem {
  unread: boolean;
}

/** Novidades de quem abre o painel, da mais nova para a mais antiga. */
export interface PanelNews {
  entries: NewsEntry[];
  unread: number;
  /** Avisos de segurança ainda não lidos: aparecem na faixa do Início. */
  security: NewsEntry[];
  /** Prefixos permitidos, para o renderizador do Markdown. */
  prefixes: readonly string[];
}

const byDateDesc = (a: NewsItem, b: NewsItem) => Date.parse(b.date) - Date.parse(a.date);

/** Itens do feed guardado que valem para o papel, com os dados da instalação. */
export function visibleItems(
  items: readonly NewsItem[],
  profile: InstallationProfile,
  role: Role,
): NewsItem[] {
  const viewer = { ...profile, role };
  return items.filter((item) => matchesAudience(item, viewer)).sort(byDateDesc);
}

/**
 * Novidades do painel para a pessoa; null com a busca desligada
 * (NEWS_FEED_URL vazio). Sem feed guardado, a lista vem vazia.
 */
export async function loadPanelNews(
  db: Database,
  news: NewsFeedService,
  user: { id: string; role: Role },
): Promise<PanelNews | null> {
  if (!news.enabled) return null;
  const feed = await news.current();
  if (!feed || feed.items.length === 0) {
    return { entries: [], unread: 0, security: [], prefixes: news.prefixes };
  }
  const [profile, read] = await Promise.all([
    loadInstallationProfile(db),
    readItemIds(db, user.id),
  ]);
  const entries = visibleItems(feed.items, profile, user.role).map((item) => ({
    ...item,
    unread: !read.has(item.id.toLowerCase()),
  }));
  return {
    entries,
    unread: entries.filter((entry) => entry.unread).length,
    security: entries.filter((entry) => entry.unread && entry.type === "security"),
    prefixes: news.prefixes,
  };
}

/**
 * Novidades da semana do resumo (#156): itens com data (dia de Brasília) dentro
 * da semana fechada, para o papel do destinatário.
 */
export function weekNews(
  items: readonly NewsItem[],
  profile: InstallationProfile,
  role: Role,
  range: DayRange,
): NewsItem[] {
  return visibleItems(items, profile, role).filter((item) => {
    const day = localDay(new Date(item.date));
    return day >= range.start && day <= range.end;
  });
}
