import { createHash } from "node:crypto";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { Database } from "../db/client.js";
import {
  PORTAL_FEED_PATH,
  PORTAL_FEED_RATE_LIMIT_PER_MINUTE,
  type PortalKeys,
} from "../portals/keys.js";
import { loadVrsyncFeed } from "../portals/vrsync.js";
import type { SiteSettings } from "../site/settings.js";

export interface PortalFeedOptions {
  db: Database;
  site: SiteSettings;
  portals: PortalKeys;
  baseUrl: string;
}

const Query = Type.Object(
  { chave: Type.Optional(Type.String({ maxLength: 100 })) },
  { additionalProperties: false },
);

/**
 * Limite por chave: o balde usa o hash da chave enviada, nunca a chave em si;
 * sem chave, o IP (calculado com TRUST_PROXY). Como no feed do marketplace
 * (src/routes/marketplace-feed.ts), o limite protege a montagem do XML, que só
 * acontece com a chave certa; uma chave errada custa no máximo 20 HMACs (10
 * portais, dois salts).
 */
function rateLimitKey(request: FastifyRequest): string {
  const { chave } = request.query as { chave?: unknown };
  return typeof chave === "string" && chave !== ""
    ? `portal:${createHash("sha256").update(chave).digest("hex")}`
    : `ip:${request.ip}`;
}

/**
 * Feed VRSync dos portais (#174): GET /feed/vrsync.xml?chave=<chave>. Os
 * portais só aceitam um endereço, por isso a chave vai na querystring (o log
 * da aplicação a descarta). Cada portal ligado tem a própria chave (#320) e
 * recebe só as ofertas da seleção dele (#398). Sem portal ligado, com a chave
 * trocada ou errada, responde 404, como um endereço que não existe.
 */
export const portalFeedRoutes: FastifyPluginAsyncTypebox<PortalFeedOptions> = async (
  app,
  { db, site, portals, baseUrl },
) => {
  app.get(
    PORTAL_FEED_PATH,
    {
      schema: { querystring: Query },
      // Parâmetro a mais ou chave fora do formato: o mesmo 404 da chave errada.
      attachValidation: true,
      config: {
        rateLimit: {
          max: PORTAL_FEED_RATE_LIMIT_PER_MINUTE,
          timeWindow: "1 minute",
          keyGenerator: rateLimitKey,
        },
      },
    },
    async (request, reply) => {
      // O feed muda a cada publicação: nenhum intermediário guarda a resposta.
      reply.header("cache-control", "no-store");
      // A chave está no endereço: o feed não leva o endereço adiante.
      reply.header("referrer-policy", "no-referrer");
      reply.header("x-robots-tag", "noindex");
      const { chave } = request.query;
      const portalId = request.validationError || !chave ? null : await portals.verify(db, chave);
      if (!portalId) {
        return reply.code(404).type("text/plain; charset=utf-8").send("Não encontrado.");
      }
      const xml = await loadVrsyncFeed(db, portalId, await site.identity(), baseUrl);
      return reply.type("application/xml; charset=utf-8").send(xml);
    },
  );
};
