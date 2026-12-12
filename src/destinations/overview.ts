import type { PortalOffer } from "../catalog/catalog.js";
import type { Database } from "../db/client.js";
import type { SiteIdentity } from "../site/settings.js";
import { type DestinationType, excludedOffers } from "./selection.js";
import { countSent, type OfferSituation, offerSituation } from "./situation.js";

/**
 * Visão comum dos destinos de divulgação (ADR-024 §1, #321), montada na leitura
 * a partir das conexões de marketplace e dos portais, sem tabela própria. Traz
 * só os destinos ligados: a conexão encerrada e o portal desligado não entram.
 * O MCP público e os agentes de IA não são destinos.
 */

/** Formato que o destino lê. Enquanto o VRSync for o único dos portais, ele é constante. */
export type DestinationFormat = "feed-v2" | "vrsync";

export interface Destination {
  /** Id da conexão de marketplace ou do portal. */
  id: string;
  type: DestinationType;
  name: string;
  format: DestinationFormat;
  /** Última leitura do feed com a chave atual, ou null se ainda não foi lido. */
  lastReadAt: Date | null;
  /** O que o feed leva agora: ofertas no feed v2, anúncios no VRSync. */
  sent: number;
}

export type DestinationSource = Pick<Destination, "id" | "name" | "lastReadAt">;

/**
 * Os destinos ligados, com a quantidade que cada feed leva. `offers` são as
 * ofertas que um feed pode levar (listPortalOffers sem portal: publicadas,
 * disponíveis e de venda ou aluguel).
 */
export async function listDestinations(
  db: Database,
  sources: { marketplaces: DestinationSource[]; portals: DestinationSource[] },
  { offers, identity, baseUrl }: { offers: PortalOffer[]; identity: SiteIdentity; baseUrl: string },
): Promise<Destination[]> {
  const excluded = await excludedOffers(
    db,
    [...sources.marketplaces, ...sources.portals].map((source) => source.id),
  );
  const selected = (id: string) => offers.filter((offer) => !excluded.get(id)?.has(offer.id));
  return [
    ...sources.marketplaces.map((source) => ({
      ...source,
      type: "marketplace" as const,
      format: "feed-v2" as const,
      sent: countSent("marketplace", selected(source.id), identity, baseUrl),
    })),
    ...sources.portals.map((source) => ({
      ...source,
      type: "portal" as const,
      format: "vrsync" as const,
      sent: countSent("portal", selected(source.id), identity, baseUrl),
    })),
  ];
}

/** Um destino ligado e a situação da oferta nele. */
export interface OfferDestination {
  id: string;
  type: DestinationType;
  name: string;
  situation: OfferSituation;
}

/**
 * Em quais destinos cada oferta está (#400), para a tela do imóvel. As ofertas
 * pedidas são as que os destinos conhecem (venda e aluguel); `published`, as
 * delas que um feed pode levar (listPortalOffers).
 */
export async function destinationsOfOffers(
  db: Database,
  sources: {
    marketplaces: Pick<Destination, "id" | "name">[];
    portals: Pick<Destination, "id" | "name">[];
  },
  offerIds: string[],
  { published, identity }: { published: PortalOffer[]; identity: SiteIdentity },
): Promise<Map<string, OfferDestination[]>> {
  const list = [
    ...sources.marketplaces.map(({ id, name }) => ({ id, name, type: "marketplace" as const })),
    ...sources.portals.map(({ id, name }) => ({ id, name, type: "portal" as const })),
  ];
  const excluded = await excludedOffers(
    db,
    list.map((destination) => destination.id),
  );
  const online = new Map(published.map((offer) => [offer.id, offer]));
  return new Map(
    offerIds.map((offerId) => [
      offerId,
      list.map((destination) => ({
        ...destination,
        situation: offerSituation(
          destination.type,
          !excluded.get(destination.id)?.has(offerId),
          online.get(offerId),
          identity,
        ),
      })),
    ]),
  );
}
