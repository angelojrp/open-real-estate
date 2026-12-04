import { listPublishedOffers, offerWhatsapp, type PublicOffer } from "../catalog/catalog.js";
import type { Database } from "../db/client.js";
import type { SiteIdentity } from "../site/settings.js";
import { INSTALLED_VERSION, parseVersion } from "../updates/releases.js";
import { FEED_VERSION, type FeedData, type FeedOfferData } from "./contract.js";

/**
 * Monta o feed do marketplace (ADR-004, #27) a partir de listPublishedOffers com
 * o filtro de divulgação: só ofertas publicadas, disponíveis e marcadas, com a
 * localização já cortada por publicLocation e só os campos públicos. Nada aqui
 * lê o banco por outro caminho, para o feed nunca mostrar mais do que o site.
 */
export async function loadFeed(
  db: Database,
  identity: SiteIdentity,
  baseUrl: string,
  now = new Date(),
): Promise<FeedData> {
  const offers = await listPublishedOffers(db, { marketplace: true });
  return buildFeed(offers, identity, baseUrl, now);
}

export function buildFeed(
  offers: PublicOffer[],
  identity: SiteIdentity,
  baseUrl: string,
  now: Date,
): FeedData {
  return {
    version: FEED_VERSION,
    generatedAt: now.toISOString(),
    installationVersion: parseVersion(INSTALLED_VERSION) ? INSTALLED_VERSION : null,
    advertiser: {
      name: identity.name,
      url: new URL("/", baseUrl).href,
      creci: identity.creci ?? null,
      whatsapp: identity.whatsapp ?? null,
      email: identity.email ?? null,
    },
    offers: offers.map((offer) => feedOffer(offer, baseUrl)),
  };
}

const coordinate = (value: string | undefined) => (value === undefined ? null : Number(value));

export function feedOffer(offer: PublicOffer, baseUrl: string): FeedOfferData {
  const { property, location, terms, responsible } = offer;
  const page = new URL(`/imoveis/${offer.propertyId}`, baseUrl);
  page.searchParams.set("finalidade", offer.purpose);
  return {
    id: offer.id,
    propertyId: offer.propertyId,
    url: page.href,
    purpose: offer.purpose,
    priceCents: offer.priceCents,
    currency: "BRL",
    condoFeeCents: terms.costs?.condoFeeCents ?? null,
    iptu: terms.iptu ? { amountCents: terms.iptu.cents, period: terms.iptu.period } : null,
    conditions: terms.conditions,
    property: {
      type: property.type,
      title: property.title,
      description: property.description,
      bedrooms: property.bedrooms,
      bathrooms: property.bathrooms,
      parkingSpaces: property.parkingSpaces,
      builtArea: property.builtArea,
      landArea: property.landArea,
    },
    location: {
      precision: offer.locationPrecision,
      cityCode: offer.cityCode,
      city: location.city,
      state: location.state ?? null,
      neighborhood: location.neighborhood ?? null,
      reference: location.reference ?? null,
      latitude: coordinate(location.point?.latitude),
      longitude: coordinate(location.point?.longitude),
    },
    photos: offer.photos.map((photo, index) => ({
      url: new URL(photo.url, baseUrl).href,
      position: index + 1,
      width: photo.width,
      height: photo.height,
    })),
    attributes: offer.attributes.map((attribute) => ({
      label: attribute.label,
      value: attribute.value,
      unit: attribute.unit || null,
    })),
    // Mesmo corretor que o anúncio mostra (offerWhatsapp): só a pessoa visível no site.
    responsible:
      responsible && offerWhatsapp(offer, undefined)
        ? {
            name: responsible.name,
            creci: responsible.creci || null,
            whatsapp: responsible.whatsapp,
          }
        : null,
    // Oferta publicada sempre tem a data; o recuo só protege o contrato.
    publishedAt: (offer.publishedAt ?? offer.updatedAt).toISOString(),
    availabilityCheckedAt: offer.availabilityCheckedAt?.toISOString() ?? null,
    updatedAt: offer.updatedAt.toISOString(),
  };
}
