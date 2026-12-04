import { verify } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { Value } from "typebox/value";
import type { Database } from "../db/client.js";
import { appSettings } from "../db/schema.js";
import { localDay } from "../stats/model.js";
import {
  MAX_FEED_BYTES,
  NEWS_FEED_MAJOR,
  NewsEnvelope,
  NewsFeedShell,
  NewsItem,
} from "./contract.js";
import { markdownLinks } from "./markdown.js";
import { pruneReads } from "./reads.js";
import {
  allowedLink,
  allowedLinkPrefixes,
  loadPublicKeys,
  NEWS_PUBLIC_KEYS,
  type NewsPublicKeys,
} from "./trust.js";

/**
 * Busca do feed de Novidades (ADR-014 §2 e §3, #204). A requisição não leva
 * nada do site: é um GET no endereço exato de NEWS_FEED_URL, sem querystring,
 * cookie, Authorization, Referer, cabeçalho condicional nem a versão no
 * User-Agent. Este módulo não lê dado do site nem o id das estatísticas
 * (#205); a segmentação fica em audience.ts.
 */

export const NEWS_FEED_KEY = "news.feed";
/** Tempo máximo de espera pela resposta. */
export const NEWS_FETCH_TIMEOUT_MS = 3000;
/** Nova tentativa depois de uma falha. */
export const NEWS_RETRY_MS = 60 * 60 * 1000;
/** Tolerância para um generatedAt no futuro (relógio da hospedagem atrasado). */
const FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/** Cabeçalhos da busca: só estes, iguais em toda instalação. */
export const NEWS_REQUEST_HEADERS = {
  accept: "application/json",
  "user-agent": "open-real-estate",
} as const;

/** Motivo do descarte, registrado no log sem o conteúdo do feed. */
export type FeedRejection =
  | "too-large"
  | "encoding"
  | "envelope"
  | "unknown-key"
  | "signature"
  | "payload"
  | "major"
  | "expired"
  | "future"
  | "older";

export class FeedRejected extends Error {
  constructor(readonly reason: FeedRejection) {
    super(`Feed de Novidades descartado: ${reason}.`);
    this.name = "FeedRejected";
  }
}

/** Feed aceito: assinatura, forma e datas conferidas; itens já filtrados. */
export interface VerifiedFeed {
  generatedAt: string;
  expiresAt: string;
  items: NewsItem[];
}

export interface VerifyOptions {
  keys: NewsPublicKeys;
  prefixes: readonly string[];
  now: Date;
  /** generatedAt do feed guardado: um feed mais antigo é recusado. */
  previousGeneratedAt?: string | undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: recusa caracteres de controle no título.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Confere um item já fora do envelope: o schema, a data e os links (o do item
 * e os do texto). Devolve o item só com os campos conhecidos (o público vai
 * inteiro, para um filtro desconhecido esconder o item), ou null.
 */
export function acceptItem(value: unknown, prefixes: readonly string[]): NewsItem | null {
  if (!Value.Check(NewsItem, value)) return null;
  const item = value as NewsItem;
  if (Number.isNaN(Date.parse(item.date))) return null;
  // Título em uma linha: ele também entra no texto do resumo semanal.
  if (CONTROL_CHARS.test(item.title)) return null;
  let link: string | undefined;
  if (item.link !== undefined) {
    const normalized = allowedLink(item.link, prefixes);
    if (!normalized) return null;
    link = normalized;
  }
  if (markdownLinks(item.body).some((target) => allowedLink(target, prefixes) === null)) {
    return null;
  }
  return {
    id: item.id,
    date: item.date,
    type: item.type,
    title: item.title,
    body: item.body,
    ...(link ? { link } : {}),
    ...(item.audience ? { audience: item.audience } : {}),
  };
}

/** Itens aceitos, sem repetir id (a marca de lida não diferencia maiúsculas). */
function acceptItems(
  values: unknown[],
  prefixes: readonly string[],
): {
  items: NewsItem[];
  dropped: number;
} {
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const value of values) {
    const item = acceptItem(value, prefixes);
    if (!item || seen.has(item.id.toLowerCase())) continue;
    seen.add(item.id.toLowerCase());
    items.push(item);
  }
  return { items, dropped: values.length - items.length };
}

/**
 * Confere o texto da resposta. A assinatura Ed25519 é conferida sobre os bytes
 * UTF-8 de payload **antes** do parse do conteúdo. Qualquer falha descarta o
 * feed inteiro (FeedRejected); um item fora do schema ou com link fora da
 * lista permitida é descartado sozinho.
 */
export function verifyFeed(
  text: string,
  options: VerifyOptions,
): VerifiedFeed & { dropped: number } {
  const envelope = parseJson(text);
  if (!Value.Check(NewsEnvelope, envelope)) throw new FeedRejected("envelope");
  const key = options.keys.get(envelope.keyId);
  if (!key) throw new FeedRejected("unknown-key");
  const signature = Buffer.from(envelope.signature, "base64url");
  if (!verify(null, Buffer.from(envelope.payload, "utf8"), key, signature)) {
    throw new FeedRejected("signature");
  }

  const feed = parseJson(envelope.payload);
  if (!Value.Check(NewsFeedShell, feed)) throw new FeedRejected("payload");
  if (Number(feed.version.split(".")[0]) > NEWS_FEED_MAJOR) throw new FeedRejected("major");
  const generatedAt = Date.parse(feed.generatedAt);
  const expiresAt = Date.parse(feed.expiresAt);
  if (Number.isNaN(generatedAt) || Number.isNaN(expiresAt)) throw new FeedRejected("payload");
  const now = options.now.getTime();
  if (expiresAt <= now) throw new FeedRejected("expired");
  if (generatedAt > now + FUTURE_TOLERANCE_MS) throw new FeedRejected("future");
  const previous = options.previousGeneratedAt ? Date.parse(options.previousGeneratedAt) : NaN;
  if (!Number.isNaN(previous) && generatedAt < previous) throw new FeedRejected("older");

  const { items, dropped } = acceptItems(feed.items, options.prefixes);
  return {
    generatedAt: new Date(generatedAt).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    items,
    dropped,
  };
}

/** Lê o corpo até o limite; recusa o que passar dele ou não for UTF-8 válido. */
async function readLimited(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_FEED_BYTES) throw new FeedRejected("too-large");
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FEED_BYTES) {
      await reader.cancel();
      throw new FeedRejected("too-large");
    }
    chunks.push(value);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new FeedRejected("encoding");
  }
}

/** Resultado guardado em app_settings: o último feed válido e a última busca. */
interface StoredNews {
  /** Última busca, com ou sem sucesso. */
  checkedAt: string;
  ok: boolean;
  feed: VerifiedFeed | null;
}

export interface NewsFeedOptions {
  db: Database;
  /** NEWS_FEED_URL; vazio desliga a busca e as Novidades. */
  url: string;
  log: FastifyBaseLogger;
  /** Chaves públicas aceitas; por padrão, as de trust.ts. Os testes passam um par próprio. */
  keys?: NewsPublicKeys;
  fetch?: typeof fetch;
  now?: () => Date;
}

export interface NewsFeedService {
  /** NEWS_FEED_URL definido. */
  readonly enabled: boolean;
  /** Prefixos permitidos nos links (a origem do feed e as páginas do projeto). */
  readonly prefixes: readonly string[];
  /** Feed guardado, revalidado; null sem feed ou com a busca desligada. */
  current(): Promise<VerifiedFeed | null>;
  /** Busca o feed se o guardado venceu (um por dia de Brasília; 1 hora depois de uma falha). */
  refresh(): Promise<void>;
  /** Dispara refresh sem esperar, depois da resposta do painel. */
  trigger(): void;
  /** Espera a busca em andamento (fechamento da aplicação e testes). */
  idle(): Promise<void>;
}

export function createNewsFeed(options: NewsFeedOptions): NewsFeedService {
  const {
    db,
    url,
    log,
    keys = loadPublicKeys(NEWS_PUBLIC_KEYS),
    fetch: fetchFn = fetch,
    now = () => new Date(),
  } = options;
  const enabled = url !== "";
  const prefixes = allowedLinkPrefixes(url);
  // Uma busca por vez por processo; a data da última busca fica no banco.
  let running: Promise<void> | null = null;

  async function readStored(): Promise<StoredNews | undefined> {
    const [row] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, NEWS_FEED_KEY));
    if (!row) return undefined;
    const parsed = parseJson(row.value) as Partial<StoredNews> | undefined;
    if (!parsed || typeof parsed.checkedAt !== "string") return undefined;
    const feed = parsed.feed;
    // Revalida o que está no banco antes de virar texto e link no painel.
    const valid =
      feed &&
      typeof feed.generatedAt === "string" &&
      typeof feed.expiresAt === "string" &&
      Array.isArray(feed.items)
        ? {
            generatedAt: feed.generatedAt,
            expiresAt: feed.expiresAt,
            items: acceptItems(feed.items, prefixes).items,
          }
        : null;
    return { checkedAt: parsed.checkedAt, ok: parsed.ok === true, feed: valid };
  }

  function isStale(stored: StoredNews | undefined, at: Date): boolean {
    if (!stored) return true;
    const checkedAt = new Date(stored.checkedAt);
    const age = at.getTime() - checkedAt.getTime();
    if (!Number.isFinite(age) || age < 0) return true;
    if (!stored.ok) return age >= NEWS_RETRY_MS;
    return localDay(checkedAt) !== localDay(at);
  }

  async function download(previous: StoredNews | undefined, at: Date): Promise<VerifiedFeed> {
    const response = await fetchFn(url, {
      method: "GET",
      headers: NEWS_REQUEST_HEADERS,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: AbortSignal.timeout(NEWS_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Feed de Novidades respondeu ${response.status}.`);
    }
    const text = await readLimited(response);
    const { dropped, ...feed } = verifyFeed(text, {
      keys,
      prefixes,
      now: at,
      previousGeneratedAt: previous?.feed?.generatedAt,
    });
    if (dropped > 0) log.warn({ dropped }, "Novidades: itens descartados do feed");
    return feed;
  }

  async function store(value: StoredNews): Promise<void> {
    const text = JSON.stringify(value);
    await db
      .insert(appSettings)
      .values({ key: NEWS_FEED_KEY, value: text })
      .onDuplicateKeyUpdate({ set: { value: text } });
  }

  async function refresh(): Promise<void> {
    if (!enabled) return;
    const at = now();
    const previous = await readStored();
    if (!isStale(previous, at)) return;
    let feed: VerifiedFeed;
    try {
      feed = await download(previous, at);
      await store({ checkedAt: at.toISOString(), ok: true, feed });
    } catch (error) {
      // Só o motivo vai ao log, nunca o conteúdo do feed.
      const reason =
        error instanceof FeedRejected ? error.reason : ((error as { name?: string }).name ?? "");
      log.warn({ reason }, "Novidades: busca do feed falhou; o feed guardado continua valendo");
      await store({ checkedAt: at.toISOString(), ok: false, feed: previous?.feed ?? null });
      return;
    }
    // Fora do try: uma falha aqui não pode trocar o feed novo, já guardado, pelo anterior.
    try {
      await pruneReads(
        db,
        feed.items.map((item) => item.id),
      );
    } catch (error) {
      log.warn(
        { error: (error as { name?: string }).name },
        "Novidades: falha ao limpar as marcas de lida",
      );
    }
  }

  return {
    enabled,
    prefixes,
    async current() {
      if (!enabled) return null;
      const feed = (await readStored())?.feed ?? null;
      // Feed vencido não vale, nem o guardado depois de buscas que falharam (contrato: expiresAt).
      if (feed && !(Date.parse(feed.expiresAt) > now().getTime())) return null;
      return feed;
    },
    refresh,
    trigger() {
      if (!enabled || running) return;
      running = refresh()
        .catch((error: unknown) => {
          const { name } = error as { name?: string };
          log.warn({ error: name }, "Novidades: falha ao guardar o feed");
        })
        .finally(() => {
          running = null;
        });
    },
    async idle() {
      await running;
    },
  };
}
