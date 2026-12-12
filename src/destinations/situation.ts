import type { PortalOffer } from "../catalog/catalog.js";
import { countVrsyncListings, offerIssues, siteIssues } from "../portals/vrsync.js";
import type { SiteIdentity } from "../site/settings.js";
import type { DestinationType } from "./selection.js";

/**
 * Situação de uma oferta num destino e a contagem pelo formato dele (ADR-024
 * §7, #400). O feed-v2 não tem pendência: as do VRSync só valem nos portais.
 */

/**
 * - `sent`: vai no feed;
 * - `excluded`: o dono a tirou deste destino;
 * - `offline`: escolhida, mas fora do site (rascunho, retirada ou indisponível);
 * - `pending`: escolhida e no site, mas com pendência do formato.
 */
export type OfferSituation = "sent" | "excluded" | "offline" | "pending";

/**
 * As situações se excluem, na ordem acima. `published` é a oferta como o feed
 * a leria (listPortalOffers), ou undefined se ela não está no site.
 */
export function offerSituation(
  type: DestinationType,
  selected: boolean,
  published: PortalOffer | undefined,
  identity: SiteIdentity,
): OfferSituation {
  if (!selected) return "excluded";
  if (!published) return "offline";
  const pending =
    type === "portal" && (siteIssues(identity).length > 0 || offerIssues(published).length > 0);
  return pending ? "pending" : "sent";
}

/**
 * Quanto o feed do destino leva com estas ofertas, todas publicadas e da
 * seleção dele: anúncios no VRSync, pelo mesmo cálculo do XML, e ofertas no
 * feed-v2.
 */
export function countSent(
  type: DestinationType,
  offers: PortalOffer[],
  identity: SiteIdentity,
  baseUrl: string,
): number {
  return type === "portal" ? countVrsyncListings(offers, identity, baseUrl) : offers.length;
}

/** "1 anúncio" ou "3 ofertas": a unidade que o destino cobra ou mostra. */
export function countLabel(type: DestinationType, total: number): string {
  const unit = type === "portal" ? "anúncio" : "oferta";
  return `${total} ${total === 1 ? unit : `${unit}s`}`;
}
