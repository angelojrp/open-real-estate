import { type Static, Type } from "typebox";
import { ROLES } from "../db/schema.js";

/**
 * Contrato do feed de Novidades (ADR-014 §3, §5 e §8, #204). Estes schemas são
 * a fonte única: a busca confere o feed por eles e o JSON Schema de
 * docs/api/news-feed/ sai daqui (npm run news:schema).
 *
 * O feed chega num envelope assinado: `payload` é o JSON do feed como texto, e
 * a assinatura Ed25519 vale para os bytes UTF-8 desse texto. A instalação
 * confere a assinatura antes do parse (src/news/fetch.ts).
 *
 * Versionamento: MAJOR.MINOR. Campo novo e opcional sobe o MINOR, e a
 * instalação ignora os campos que não conhece, exceto os filtros de público
 * (um filtro desconhecido esconde o item). Um MAJOR mais novo é recusado.
 */
export const NEWS_FEED_FORMAT = "ore-signed-json";
export const NEWS_FEED_VERSION = "1.0";
export const NEWS_FEED_MAJOR = 1;

/** Limites do conteúdo (ADR-014 §5). */
export const MAX_NEWS_ITEMS = 100;
export const MAX_TITLE_LENGTH = 120;
export const MAX_BODY_LENGTH = 4000;
export const MAX_LINK_LENGTH = 2000;
/** Tamanho máximo da resposta inteira (envelope com o payload). */
export const MAX_FEED_BYTES = 256 * 1024;

/** Tipos de item. `security` aparece numa faixa no painel até ser lido. */
export const NEWS_TYPES = ["security", "release", "tip", "marketplace", "community"] as const;
export type NewsType = (typeof NEWS_TYPES)[number];

export const NEWS_TYPE_LABELS: Record<NewsType, string> = {
  security: "Segurança",
  release: "Versão",
  tip: "Dica",
  marketplace: "Marketplace",
  community: "Comunidade",
};

/** Identificador do item: estável entre as publicações, usado na marca de lida. */
export const NEWS_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$";
/** Versão da aplicação nos filtros: X.Y.Z, sem "v". */
const APP_VERSION_PATTERN = "^\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}$";

const DateTime = (description: string) => Type.String({ format: "date-time", description });

/**
 * Filtros de público (ADR-014 §4). Filtros diferentes se somam; os valores de
 * um mesmo filtro são alternativas. Sem filtro, o item vale para todos.
 */
export const NewsAudience = Type.Object(
  {
    versions: Type.Optional(
      Type.Object(
        {
          min: Type.Optional(
            Type.String({
              pattern: APP_VERSION_PATTERN,
              description: "Versão mínima, inclusiva (X.Y.Z).",
            }),
          ),
          max: Type.Optional(
            Type.String({
              pattern: APP_VERSION_PATTERN,
              description: "Versão máxima, exclusiva (X.Y.Z).",
            }),
          ),
        },
        {
          additionalProperties: false,
          description: "Faixa da versão instalada.",
        },
      ),
    ),
    states: Type.Optional(
      Type.Array(Type.String({ pattern: "^[A-Z]{2}$", description: "Sigla da UF." }), {
        minItems: 1,
        maxItems: 27,
        description: "UFs dos municípios dos imóveis cadastrados.",
      }),
    ),
    cities: Type.Optional(
      Type.Array(
        Type.Integer({
          minimum: 1000000,
          maximum: 9999999,
          description: "Código IBGE do município (7 dígitos).",
        }),
        { minItems: 1, maxItems: 500, description: "Municípios dos imóveis cadastrados." },
      ),
    ),
    roles: Type.Optional(
      Type.Array(
        Type.Enum(ROLES, { description: "Papel no painel: owner, assistant ou broker." }),
        {
          minItems: 1,
          description: "Papel de quem abre o painel.",
        },
      ),
    ),
    marketplace: Type.Optional(
      Type.Boolean({ description: "true: só com conexão ativa ao marketplace; false: só sem." }),
    ),
  },
  {
    description:
      "Público do item. Um filtro que a instalação não conhece esconde o item (MINOR do contrato).",
  },
);

/** Filtros que esta versão sabe aplicar; qualquer outro esconde o item. */
export const KNOWN_AUDIENCE_FILTERS: ReadonlySet<string> = new Set(
  Object.keys(NewsAudience.properties),
);

export const NewsItem = Type.Object(
  {
    id: Type.String({ pattern: NEWS_ID_PATTERN, description: "Identificador estável do item." }),
    date: DateTime("Data de publicação (ISO 8601)."),
    type: Type.Enum(NEWS_TYPES, {
      description: "security, release, tip, marketplace ou community.",
    }),
    title: Type.String({
      minLength: 1,
      maxLength: MAX_TITLE_LENGTH,
      description: "Título em texto simples.",
    }),
    body: Type.String({
      minLength: 1,
      maxLength: MAX_BODY_LENGTH,
      description:
        "Texto em Markdown limitado: parágrafos, **negrito**, *itálico*, listas (- ou 1.) e [links](https://...).",
    }),
    link: Type.Optional(
      Type.String({
        maxLength: MAX_LINK_LENGTH,
        description: "Endereço https para saber mais, de um prefixo da lista permitida.",
      }),
    ),
    audience: Type.Optional(NewsAudience),
  },
  { description: "Novidade mostrada no painel." },
);

/**
 * Forma do feed conferida antes dos itens: qualquer falha aqui descarta o feed
 * inteiro. Cada item é conferido à parte (NewsItem), e o que não passa é
 * ignorado, para um tipo novo não derrubar os avisos das instalações antigas.
 */
export const NewsFeedShell = Type.Object({
  version: Type.String({ pattern: "^\\d{1,4}\\.\\d{1,4}$", description: "MAJOR.MINOR." }),
  generatedAt: DateTime("Quando o feed foi gerado."),
  expiresAt: DateTime("Depois desta data o feed não é aceito."),
  items: Type.Array(Type.Object({}), { maxItems: MAX_NEWS_ITEMS }),
});

export const NewsFeed = Type.Object(
  {
    version: Type.String({
      pattern: "^\\d{1,4}\\.\\d{1,4}$",
      description: `Versão do contrato, MAJOR.MINOR (atual: ${NEWS_FEED_VERSION}).`,
    }),
    generatedAt: DateTime("Quando o feed foi gerado. Feed mais antigo que o guardado é recusado."),
    expiresAt: DateTime("Depois desta data o feed não é aceito."),
    items: Type.Array(NewsItem, { maxItems: MAX_NEWS_ITEMS, description: "Até 100 itens." }),
  },
  { description: "Conteúdo de payload, depois de conferida a assinatura." },
);

export const NewsEnvelope = Type.Object(
  {
    format: Type.Literal(NEWS_FEED_FORMAT),
    keyId: Type.String({
      pattern: "^[A-Za-z0-9._-]{1,64}$",
      description: "Identificador da chave pública que confere a assinatura.",
    }),
    payload: Type.String({ description: "O feed (NewsFeed) em JSON, como texto." }),
    signature: Type.String({
      pattern: "^[A-Za-z0-9_-]{86}$",
      description: "Assinatura Ed25519 dos bytes UTF-8 de payload, em base64url sem preenchimento.",
    }),
  },
  { description: "Resposta de NEWS_FEED_URL." },
);

export type NewsAudience = Static<typeof NewsAudience>;
export type NewsItem = Static<typeof NewsItem>;
export type NewsFeed = Static<typeof NewsFeed>;
export type NewsEnvelope = Static<typeof NewsEnvelope>;

/** JSON Schema publicado em docs/api/news-feed/ (npm run news:schema). */
export function newsFeedJsonSchema() {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: `Feed de Novidades do Open Real Estate ${NEWS_FEED_VERSION}`,
    description:
      "Resposta de NEWS_FEED_URL (Envelope) e conteúdo de payload depois de conferida a assinatura (Feed). Gerado por npm run news:schema a partir de src/news/contract.ts.",
    $defs: { Envelope: NewsEnvelope, Feed: NewsFeed, Item: NewsItem, Audience: NewsAudience },
  };
}
