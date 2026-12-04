import { createPublicKey, type KeyObject } from "node:crypto";

/**
 * Âncoras de confiança do feed de Novidades (ADR-014 §3 e §5). Ficam no código,
 * não em variável de ambiente: mudar uma delas é uma versão nova da aplicação,
 * revisada como as outras. Um fork que aponta NEWS_FEED_URL para o próprio
 * serviço troca as duas.
 */

/**
 * Chaves públicas Ed25519 aceitas, por keyId: a chave em DER SPKI, em base64
 * (o miolo de um arquivo PEM "PUBLIC KEY"). No máximo duas ao mesmo tempo, para
 * trocar de chave sem parar o feed.
 *
 * Vazia enquanto o serviço do projeto não estiver no ar: sem chave, qualquer
 * feed é descartado. A versão que ligar o serviço acrescenta a chave aqui e o
 * novo padrão de NEWS_FEED_URL. Como gerar o par e assinar:
 * docs/api/news-feed/README.md.
 */
export const NEWS_PUBLIC_KEYS: Readonly<Record<string, string>> = {};

/** Máximo de chaves aceitas ao mesmo tempo (rotação). */
export const MAX_PUBLIC_KEYS = 2;

/**
 * Páginas do projeto para onde os links das Novidades podem levar, além da
 * origem de NEWS_FEED_URL. Cada prefixo termina em "/", para
 * ".../open-real-estate-outro" não passar por ".../open-real-estate".
 */
export const PROJECT_LINK_PREFIXES: readonly string[] = [
  "https://github.com/angelojrp/open-real-estate/",
  "https://angelojrp.github.io/open-real-estate/",
];

export type NewsPublicKeys = ReadonlyMap<string, KeyObject>;

/** Converte as chaves em base64 em objetos do node:crypto; recusa o que não é Ed25519. */
export function loadPublicKeys(keys: Readonly<Record<string, string>>): NewsPublicKeys {
  const entries = Object.entries(keys);
  if (entries.length > MAX_PUBLIC_KEYS) {
    throw new Error(`No máximo ${MAX_PUBLIC_KEYS} chaves públicas do feed de Novidades.`);
  }
  const map = new Map<string, KeyObject>();
  for (const [keyId, base64] of entries) {
    const key = createPublicKey({
      key: Buffer.from(base64, "base64"),
      format: "der",
      type: "spki",
    });
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error(`A chave ${keyId} do feed de Novidades não é Ed25519.`);
    }
    map.set(keyId, key);
  }
  return map;
}

/** Prefixos permitidos: a origem do feed e as páginas do projeto. */
export function allowedLinkPrefixes(feedUrl: string): string[] {
  const prefixes = [...PROJECT_LINK_PREFIXES];
  try {
    const url = new URL(feedUrl);
    if (url.protocol === "https:") prefixes.unshift(`${url.origin}/`);
  } catch {
    // Sem feed configurado: só as páginas do projeto.
  }
  return prefixes;
}

/**
 * Endereço normalizado se for https, sem usuário e senha, e começar por um
 * prefixo permitido; senão null. A comparação usa o href normalizado, então
 * "HTTPS://GitHub.com/..." e "%2e%2e" não escapam do prefixo.
 */
export function allowedLink(value: string, prefixes: readonly string[]): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  const href = url.href;
  return prefixes.some((prefix) => href.startsWith(prefix)) ? href : null;
}
