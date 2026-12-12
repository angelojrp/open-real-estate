import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Database } from "../db/client.js";
import {
  FEED_RATE_LIMIT_PER_MINUTE,
  FEED_V2_DEFAULT_LIMIT,
  FEED_V2_LOOKUP_PATH,
  FEED_V2_MAX_CURSOR_LENGTH,
  FEED_V2_MAX_LIMIT,
  FEED_V2_MAX_LOOKUP_IDS,
  FEED_V2_PATH,
  FeedLookup,
  FeedPage,
  FeedV2Error,
  type FeedV2ErrorData,
} from "../marketplace/contract.js";
import { bearerToken, hashToken, verifyToken } from "../marketplace/credentials.js";
import { decodeCursor, encodeCursor } from "../marketplace/cursor.js";
import { loadFeedLookup, loadFeedPage } from "../marketplace/feed.js";
import { FEED_V2_ERROR_EXAMPLES } from "../marketplace/openapi.js";
import type { SiteSettings } from "../site/settings.js";

export interface MarketplaceFeedOptions {
  db: Database;
  site: SiteSettings;
  baseUrl: string;
  /** AUTH_SECRET, de que sai a chave que assina o cursor da paginação. */
  secret: string;
}

/**
 * Limite por credencial: a chave do balde é o hash da chave enviada, nunca a
 * chave em si; sem chave, o IP (calculado com TRUST_PROXY).
 *
 * O limite protege a montagem do feed, que só acontece com a chave válida.
 * Uma chave inventada custa uma consulta pelo hash (índice único), como
 * qualquer página pública, e cada uma cai num balde próprio. Não use o IP
 * para todas: sem TRUST_PROXY ele é o mesmo para todo mundo na hospedagem
 * compartilhada, e quem mandasse chaves erradas esgotaria o balde do
 * marketplace.
 */
function rateLimitKey(request: FastifyRequest): string {
  const token = bearerToken(request.headers.authorization);
  return token ? `feed:${hashToken(token)}` : `ip:${request.ip}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT = /^[1-9][0-9]{0,2}$/;
/** Formato do cursor no contrato (FeedCursor.pattern). */
const CURSOR = /^[A-Za-z0-9_-]+$/;

const INVALID_CURSOR_FORMAT: FeedV2ErrorData = {
  error: "invalid_request",
  error_description: `cursor precisa ser o nextCursor de uma página, como veio (base64url, até ${FEED_V2_MAX_CURSOR_LENGTH} caracteres).`,
};

/** limit da querystring: ausente vale o padrão; fora de 1 a 500 ou não inteiro, null. */
function parseLimit(value: unknown): number | null {
  if (value === undefined) return FEED_V2_DEFAULT_LIMIT;
  if (typeof value !== "string" || !LIMIT.test(value)) return null;
  const limit = Number(value);
  return limit <= FEED_V2_MAX_LIMIT ? limit : null;
}

/** ids da busca: de 1 a 100 UUIDs separados por vírgula (repetidos aceitos), ou null. */
function parseIds(value: unknown): string[] | null {
  if (typeof value !== "string" || value === "") return null;
  const ids = value.split(",");
  if (ids.length > FEED_V2_MAX_LOOKUP_IDS || !ids.every((id) => UUID.test(id))) return null;
  return ids;
}

/**
 * Feed v2 autenticado do marketplace (ADR-004, ADR-023, #373), com
 * "Authorization: Bearer <chave>":
 *
 * - GET /api/marketplace/v2/offers?limit=&cursor=: leitura completa, paginada
 *   por cursor em ordem crescente de id;
 * - GET /api/marketplace/v2/offers/lookup?ids=: busca por ids, com o mesmo filtro.
 *
 * O filtro é a seleção de ofertas da conexão dona da chave (ADR-024, #398).
 *
 * A chave é conferida antes de qualquer outra coisa: sem conexão ativa, com a
 * chave revogada ou desconhecida, responde 401, e o marketplace retira as
 * ofertas do site. Só depois o pedido é validado (400) e o banco consultado.
 * As duas rotas dividem o mesmo balde de 60 pedidos por minuto por chave.
 * Contrato em src/marketplace/contract.ts e docs/api/.
 */
export const marketplaceFeedRoutes: FastifyPluginAsyncTypebox<MarketplaceFeedOptions> = async (
  app,
  { db, site, baseUrl, secret },
) => {
  // Um limitador só para as duas rotas: um balde por chave, páginas e buscas somadas.
  const rateLimit = app.rateLimit({
    max: FEED_RATE_LIMIT_PER_MINUTE,
    timeWindow: "1 minute",
    keyGenerator: rateLimitKey,
  });

  /** Confere a chave e devolve o id da conexão dela; sem chave válida, já responde 401 (null). */
  async function authorize(request: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    // O feed muda a cada publicação: nenhum intermediário guarda a resposta.
    reply.header("cache-control", "no-store");
    const token = bearerToken(request.headers.authorization);
    const connectionId = token ? await verifyToken(db, token) : null;
    if (connectionId) return connectionId;
    reply
      .code(401)
      .header("www-authenticate", 'Bearer realm="marketplace", error="invalid_token"')
      .send({ error: "invalid_token" as const });
    return null;
  }

  const invalid = (reply: FastifyReply, body: FeedV2ErrorData) => reply.code(400).send(body);

  app.get(
    FEED_V2_PATH,
    {
      onRequest: rateLimit,
      schema: { response: { 200: FeedPage, 400: FeedV2Error, 401: FeedV2Error } },
    },
    async (request, reply) => {
      const connectionId = await authorize(request, reply);
      if (!connectionId) return reply;
      const query = request.query as Record<string, unknown>;
      const limit = parseLimit(query.limit);
      if (limit === null) return invalid(reply, FEED_V2_ERROR_EXAMPLES.invalidLimit);
      let afterId: string | undefined;
      if (query.cursor !== undefined) {
        const cursor = query.cursor;
        if (
          typeof cursor !== "string" ||
          cursor.length > FEED_V2_MAX_CURSOR_LENGTH ||
          !CURSOR.test(cursor)
        ) {
          return invalid(reply, INVALID_CURSOR_FORMAT);
        }
        const decoded = decodeCursor(secret, cursor);
        if (!decoded) return invalid(reply, FEED_V2_ERROR_EXAMPLES.invalidCursor);
        afterId = decoded;
      }
      const identity = await site.identity();
      const { body, lastId } = await loadFeedPage(db, connectionId, identity, baseUrl, {
        limit,
        afterId,
      });
      return reply.send({ ...body, nextCursor: lastId ? encodeCursor(secret, lastId) : null });
    },
  );

  app.get(
    FEED_V2_LOOKUP_PATH,
    {
      onRequest: rateLimit,
      schema: { response: { 200: FeedLookup, 400: FeedV2Error, 401: FeedV2Error } },
    },
    async (request, reply) => {
      const connectionId = await authorize(request, reply);
      if (!connectionId) return reply;
      const ids = parseIds((request.query as Record<string, unknown>).ids);
      if (!ids) return invalid(reply, FEED_V2_ERROR_EXAMPLES.invalidIds);
      return reply.send(
        await loadFeedLookup(db, connectionId, await site.identity(), baseUrl, ids),
      );
    },
  );
};
