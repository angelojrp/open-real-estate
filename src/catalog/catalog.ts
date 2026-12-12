import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  like,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client.js";
import {
  cities,
  neighborhoods,
  offerAvailabilityChecks,
  offers,
  properties,
  propertyAttributes,
  propertyAttributeValues,
  states,
  teamMembers,
} from "../db/schema.js";
import { inSelection, type Selection } from "../destinations/selection.js";
import { listPublicTeam, type TeamMember, type Transaction } from "../site/team.js";
import { localDay } from "../stats/model.js";
import type {
  AttributeInput,
  AttributeValue,
  DetailsInput,
  NewAttributeInput,
  OfferInput,
  OfferTermsInput,
  PropertyInput,
} from "./forms.js";
import { type MediaLink, resolveMediaLink } from "./media-links.js";
import {
  type AttributeValueType,
  effectiveSubtype,
  type IptuPeriod,
  isSharedPurpose,
  type LocationData,
  type LocationPrecision,
  MAX_ATTRIBUTES_PER_TYPE,
  type MonthlyCosts,
  markedConditions,
  matchesLocality,
  monthlyCosts,
  noConditions,
  type OfferCondition,
  type OfferPurpose,
  type PropertySubtype,
  type PropertyType,
  type PublicLocation,
  precisionAllows,
  publicLocation,
  type SeasonalTerms,
  SHARED_PURPOSES,
} from "./model.js";
import { type Neighborhood, neighborhoodOfferFilter, neighborhoodsById } from "./neighborhoods.js";
import {
  type PortalPhotoFile,
  type PublicPhoto,
  portalPhotosByProperty,
  publicPhotosByProperty,
} from "./photos.js";
import type { City } from "./places.js";

/**
 * Consultas e gravações do catálogo. As rotas do painel e do site público só
 * falam com o banco por aqui, para que a regra "só ofertas publicadas aparecem
 * no site" fique num lugar só (listPublishedOffers).
 */

export type Property = typeof properties.$inferSelect;
export type Offer = typeof offers.$inferSelect;
export type PropertyWithOffers = Property & {
  offers: Offer[];
  /** Município da lista do IBGE (#163); null enquanto falta confirmar. */
  place: City | null;
  /** Bairro da lista do dono (#176); null sem bairro ou com o texto antigo. */
  area: Neighborhood | null;
};

/**
 * Localização completa do imóvel: o município da lista e a UF ou, enquanto
 * ele não foi confirmado, o texto antigo sem UF (#163).
 */
export function propertyLocation(property: PropertyWithOffers): LocationData {
  return {
    city: property.place?.name ?? property.city,
    state: property.place?.stateCode ?? null,
    neighborhood: property.area?.name ?? property.neighborhood,
    neighborhoodSlug: property.area?.slug ?? null,
    reference: property.reference,
    postalCode: property.postalCode,
    latitude: property.latitude,
    longitude: property.longitude,
    locationPrecision: property.locationPrecision,
  };
}

const citySelection = {
  ibgeCode: cities.ibgeCode,
  name: cities.name,
  stateCode: cities.stateCode,
};

/** Municípios pelo código, para montar os imóveis do painel. */
async function citiesByCode(db: Database, codes: (number | null)[]): Promise<Map<number, City>> {
  const wanted = [...new Set(codes.filter((code): code is number => code !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db.select(citySelection).from(cities).where(inArray(cities.ibgeCode, wanted));
  return new Map(rows.map((row) => [row.ibgeCode, row]));
}

export class DuplicatePurposeError extends Error {
  constructor() {
    super("O imóvel já tem uma oferta com essa finalidade.");
  }
}

function isDuplicateKey(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } }).cause ?? error;
  return (cause as { code?: string }).code === "ER_DUP_ENTRY";
}

/**
 * Colunas de custos, condições (#153) e hospedagem da temporada (#241); sem
 * `terms`, a oferta fica sem custos nem condições. Fora da temporada, a
 * hospedagem fica nula.
 */
function termsColumns(terms: OfferTermsInput | undefined) {
  const seasonal = terms?.seasonal ?? null;
  return {
    condoFeeCents: terms?.condoFeeCents ?? null,
    iptuCents: terms?.iptuCents ?? null,
    iptuPeriod: terms?.iptuPeriod ?? ("month" as const),
    ...(terms?.conditions ?? noConditions()),
    maxGuests: seasonal?.maxGuests ?? null,
    minNights: seasonal?.minNights ?? null,
    cleaningFeeCents: seasonal?.cleaningFeeCents ?? null,
    seasonalRules: seasonal?.rules ? seasonal.rules : null,
  };
}

function offerRow(propertyId: string, offer: OfferInput, now: Date) {
  return {
    id: randomUUID(),
    propertyId,
    purpose: offer.purpose,
    priceCents: offer.priceCents,
    ...termsColumns(offer.terms),
    status: "draft" as const,
    publishedAt: null,
    available: true,
    availabilityCheckedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** Quem cadastra pelo painel (#139): o autor e, para o corretor, a pessoa da Equipe dele. */
export interface ListingAuthor {
  userId: string;
  /** Responsável inicial; o corretor vira o responsável pelo que cadastra. */
  responsibleMemberId?: string | null;
}

/**
 * Grava só o imóvel, sem oferta, dentro de uma transação. Sem oferta ele não
 * aparece no site: é o rascunho da captação (#210), à espera do preço.
 */
export async function insertProperty(
  tx: Transaction,
  property: PropertyInput,
  author: ListingAuthor | undefined,
  now: Date,
): Promise<string> {
  const id = randomUUID();
  await tx.insert(properties).values({
    id,
    ...property,
    createdByUserId: author?.userId ?? null,
    responsibleMemberId: author?.responsibleMemberId ?? null,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

/** Grava uma oferta em rascunho, dentro de uma transação. */
export async function insertOffer(
  tx: Transaction,
  propertyId: string,
  offer: OfferInput,
  now: Date,
): Promise<void> {
  await tx.insert(offers).values(offerRow(propertyId, offer, now));
}

/** Cria o imóvel com a primeira oferta, em rascunho. Retorna o id do imóvel. */
export async function createListing(
  db: Database,
  property: PropertyInput,
  offer: OfferInput,
  author?: ListingAuthor,
): Promise<string> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const id = await insertProperty(tx, property, author, now);
    await insertOffer(tx, id, offer, now);
    return id;
  });
}

/**
 * Atualiza só as colunas enviadas: cada aba da edição grava a sua parte (#251).
 * Retorna false se o imóvel não existir. Escolher um bairro da lista apaga o texto antigo; sem bairro escolhido, o texto antigo
 * fica, para linkLegacyNeighborhoods levá-lo à lista quando houver município.
 */
export async function updateProperty(
  db: Database,
  id: string,
  property: Partial<PropertyInput>,
): Promise<boolean> {
  const [result] = await db
    .update(properties)
    .set({
      ...property,
      ...(property.neighborhoodId ? { neighborhood: "" } : {}),
      updatedAt: new Date(),
    })
    .where(eq(properties.id, id));
  return result.affectedRows > 0;
}

export async function findProperty(db: Database, id: string): Promise<PropertyWithOffers | null> {
  const [property] = await db.select().from(properties).where(eq(properties.id, id)).limit(1);
  if (!property) return null;
  const list = await db
    .select()
    .from(offers)
    .where(eq(offers.propertyId, id))
    .orderBy(asc(offers.createdAt));
  const places = await citiesByCode(db, [property.cityCode]);
  const place = property.cityCode === null ? null : (places.get(property.cityCode) ?? null);
  const areas = await neighborhoodsById(db, [property.neighborhoodId]);
  const area = property.neighborhoodId ? (areas.get(property.neighborhoodId) ?? null) : null;
  return { ...property, offers: list, place, area };
}

/**
 * Imóveis do painel com as ofertas, do alterado mais recentemente ao mais
 * antigo. `scope` restringe aos imóveis que o ator mantém
 * (managedPropertiesFilter, src/catalog/access.ts).
 */
export async function listProperties(db: Database, scope?: SQL): Promise<PropertyWithOffers[]> {
  const list = await db.select().from(properties).where(scope).orderBy(desc(properties.updatedAt));
  if (list.length === 0) return [];
  // Toda oferta pertence a um imóvel: ler todas evita uma lista enorme de ids na consulta.
  // Com escopo, só as ofertas dos imóveis da lista.
  const allOffers = await db
    .select()
    .from(offers)
    .where(
      scope
        ? inArray(
            offers.propertyId,
            list.map((property) => property.id),
          )
        : undefined,
    )
    .orderBy(asc(offers.createdAt));
  const places = await citiesByCode(
    db,
    list.map((property) => property.cityCode),
  );
  const areas = await neighborhoodsById(
    db,
    list.map((property) => property.neighborhoodId),
  );
  return list.map((property) => ({
    ...property,
    offers: allOffers.filter((offer) => offer.propertyId === property.id),
    place: property.cityCode === null ? null : (places.get(property.cityCode) ?? null),
    area: property.neighborhoodId ? (areas.get(property.neighborhoodId) ?? null) : null,
  }));
}

/** Acrescenta uma oferta, em rascunho. Um imóvel tem no máximo uma oferta por finalidade. */
export async function addOffer(
  db: Database,
  propertyId: string,
  offer: OfferInput,
): Promise<"added" | "not-found"> {
  const now = new Date();
  try {
    return await db.transaction(async (tx) => {
      const [property] = await tx
        .select({ id: properties.id })
        .from(properties)
        .where(eq(properties.id, propertyId))
        .for("update");
      if (!property) return "not-found" as const;
      await tx.insert(offers).values(offerRow(propertyId, offer, now));
      await tx.update(properties).set({ updatedAt: now }).where(eq(properties.id, propertyId));
      return "added" as const;
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new DuplicatePurposeError();
    throw error;
  }
}

const offerOf = (propertyId: string, offerId: string) =>
  and(eq(offers.id, offerId), eq(offers.propertyId, propertyId));

/** A oferta do imóvel, ou null se não existir. */
export async function findOffer(
  db: Database,
  propertyId: string,
  offerId: string,
): Promise<Offer | null> {
  const [offer] = await db.select().from(offers).where(offerOf(propertyId, offerId)).limit(1);
  return offer ?? null;
}

async function touchProperty(db: Database, propertyId: string, now: Date) {
  await db.update(properties).set({ updatedAt: now }).where(eq(properties.id, propertyId));
}

/**
 * Grava o preço, os custos e as condições (#153) da oferta, publicada ou não
 * (aba Preço e condições). A finalidade não muda. Retorna false se ela não existir.
 */
export async function updateOffer(
  db: Database,
  propertyId: string,
  offerId: string,
  { priceCents, terms }: Pick<OfferInput, "priceCents" | "terms">,
): Promise<boolean> {
  const now = new Date();
  const [result] = await db
    .update(offers)
    .set({ priceCents, ...termsColumns(terms), updatedAt: now })
    .where(offerOf(propertyId, offerId));
  if (result.affectedRows === 0) return false;
  await touchProperty(db, propertyId, now);
  return true;
}

export type TransitionResult = "changed" | "unchanged" | "not-found";

/**
 * Oferta que pode ir ao site: a de temporada precisa do máximo de hóspedes
 * (#241). O rascunho do cadastro nasce sem ele, e a aba Preço e condições o
 * exige; a condição fica na gravação, para nenhum caminho publicar sem ele.
 */
const publishable = or(ne(offers.purpose, "seasonal"), isNotNull(offers.maxGuests));

/**
 * Publica a oferta (de rascunho ou retirada). Publicar de novo não muda a data.
 * Publicar uma oferta disponível vale como confirmação da disponibilidade e
 * grava a data da verificação (e o dia no histórico do relatório, #177); a
 * indisponível mantém a data que tinha. A oferta de temporada sem o máximo de
 * hóspedes não é publicada: devolve "incomplete" (#241).
 */
export async function publishOffer(
  db: Database,
  propertyId: string,
  offerId: string,
): Promise<TransitionResult | "incomplete"> {
  const now = new Date();
  const [result] = await db
    .update(offers)
    .set({
      status: "published",
      publishedAt: now,
      availabilityCheckedAt: sql`case when ${offers.available} then ${now} else ${offers.availabilityCheckedAt} end`,
      updatedAt: now,
    })
    .where(and(offerOf(propertyId, offerId), ne(offers.status, "published"), publishable));
  if (result.affectedRows > 0) {
    const [offer] = await db
      .select({ available: offers.available })
      .from(offers)
      .where(offerOf(propertyId, offerId))
      .limit(1);
    if (offer?.available) await recordAvailabilityCheck(db, offerId, now);
    await touchProperty(db, propertyId, now);
    return "changed";
  }
  const [offer] = await db
    .select({ status: offers.status })
    .from(offers)
    .where(offerOf(propertyId, offerId))
    .limit(1);
  if (!offer) return "not-found";
  // Não estava publicada e a gravação não pegou: falta o que publishable exige.
  return offer.status === "published" ? "unchanged" : "incomplete";
}

/** Retira a oferta publicada do site; ela continua no painel e pode voltar. */
export async function withdrawOffer(
  db: Database,
  propertyId: string,
  offerId: string,
): Promise<TransitionResult> {
  const now = new Date();
  const [result] = await db
    .update(offers)
    .set({ status: "withdrawn", updatedAt: now })
    .where(and(offerOf(propertyId, offerId), eq(offers.status, "published")));
  if (result.affectedRows > 0) {
    await touchProperty(db, propertyId, now);
    return "changed";
  }
  return (await offerExists(db, propertyId, offerId)) ? "unchanged" : "not-found";
}

/**
 * Registra a disponibilidade da oferta e a data da verificação. Confirmar de
 * novo atualiza a data: é o registro de que alguém conferiu. A confirmação
 * (disponível) também entra no histórico de dias do relatório ao proprietário.
 */
export async function setOfferAvailability(
  db: Database,
  propertyId: string,
  offerId: string,
  available: boolean,
): Promise<boolean> {
  const now = new Date();
  const [result] = await db
    .update(offers)
    .set({ available, availabilityCheckedAt: now, updatedAt: now })
    .where(offerOf(propertyId, offerId));
  if (result.affectedRows === 0) return false;
  if (available) await recordAvailabilityCheck(db, offerId, now);
  await touchProperty(db, propertyId, now);
  return true;
}

/**
 * Guarda o dia (de Brasília) em que a disponibilidade foi confirmada, para o
 * relatório ao proprietário (#177). Uma linha por oferta e dia: confirmar de
 * novo no mesmo dia não duplica.
 */
async function recordAvailabilityCheck(db: Database, offerId: string, at: Date): Promise<void> {
  await db
    .insert(offerAvailabilityChecks)
    .ignore()
    .values({ offerId, day: localDay(at) });
}

async function offerExists(db: Database, propertyId: string, offerId: string) {
  const [row] = await db
    .select({ id: offers.id })
    .from(offers)
    .where(offerOf(propertyId, offerId))
    .limit(1);
  return row !== undefined;
}

/** Campos de uma oferta que podem aparecer no site público. */
export interface PublicOffer {
  id: string;
  /** Imóvel da oferta: agrupa as ofertas na busca (#74) e leva à página do imóvel (#21). */
  propertyId: string;
  purpose: OfferPurpose;
  priceCents: number;
  publishedAt: Date | null;
  /** Última confirmação ou negação da disponibilidade (#75); null se nunca. */
  availabilityCheckedAt: Date | null;
  /** Mudança mais recente da oferta ou do imóvel (fotos e campos adicionais tocam o imóvel). */
  updatedAt: Date;
  /** Código do IBGE do município (#163); null no imóvel antigo ainda por confirmar. */
  cityCode: number | null;
  /** Precisão autorizada pelo corretor; `location` já vem cortada nela. */
  locationPrecision: LocationPrecision;
  /** Custos mensais e condições marcadas (#153); hospedagem da temporada (#241). */
  terms: PublicTerms;
  property: Pick<
    Property,
    | "type"
    | "title"
    | "description"
    | "bedrooms"
    | "bathrooms"
    | "parkingSpaces"
    | "builtArea"
    | "landArea"
    | "seoTitle"
    | "seoDescription"
  >;
  /** Links de vídeo e de tour 360° (#173), já conferidos; o site decide como mostrá-los. */
  media: { video: MediaLink | null; tour: MediaLink | null };
  /** Só o que o corretor autorizou mostrar (publicLocation). */
  location: PublicLocation;
  /** Campos adicionais do tipo do imóvel autorizados para o site e preenchidos. */
  attributes: PublicAttribute[];
  /** Galeria na ordem salva; a primeira é a foto principal. */
  photos: PublicPhoto[];
  /**
   * Corretor responsável (#71), só se estiver visível no site e com WhatsApp
   * válido. Sem ele, o anúncio usa o WhatsApp do site (offerWhatsapp).
   */
  responsible: TeamMember | undefined;
}

/**
 * Custos e condições de uma oferta prontos para o site (#153). `costs` é null
 * sem condomínio e sem IPTU (o anúncio omite o bloco); `conditions` traz só as
 * marcadas e válidas para a finalidade.
 */
export interface PublicTerms {
  costs: MonthlyCosts | null;
  /** IPTU como informado, no período do corretor; null se não informado (feed, #27). */
  iptu: { cents: number; period: IptuPeriod } | null;
  conditions: OfferCondition[];
  /** Hospedagem da oferta de temporada (#241); null nas outras finalidades. */
  seasonal: SeasonalTerms | null;
}

/** Campo adicional pronto para o site: nome, valor e unidade. */
export interface PublicAttribute {
  label: string;
  valueType: AttributeValueType;
  unit: string;
  value: string | number;
}

/** Filtros da busca pública; os ausentes não restringem. */
export interface PublicOfferFilters {
  purpose?: OfferPurpose;
  type?: PropertyType;
  /** Trecho do município, do bairro ou da referência públicos, sem diferença de acento ou maiúscula. */
  locality?: string;
  /** Só as ofertas de um imóvel (página do imóvel, #21). */
  propertyId?: string;
  /**
   * Só os imóveis do bairro com esse endereço (#176) e que mostram o bairro no
   * anúncio: o filtro vale depois do corte de precisão, como a localidade.
   */
  neighborhoodSlug?: string;
  /**
   * Só os imóveis de algum destes bairros (#235, escolha de mais de um), com a
   * mesma regra de `neighborhoodSlug`: vale depois do corte de precisão.
   */
  neighborhoodSlugs?: string[];
  /** Só os imóveis com ao menos este número de quartos; sem quartos informados, fora (#235). */
  minBedrooms?: number;
  /** Só os imóveis com ao menos este número de vagas; sem vagas informadas, fora (#235). */
  minParkingSpaces?: number;
  /** Só vendas que aceitam financiamento (#153). */
  acceptsFinancing?: boolean;
  /** Só aluguéis e temporadas que aceitam animais (#153, #241). */
  acceptsPets?: boolean;
  /** Só temporadas para ao menos este número de hóspedes (#241). */
  minGuests?: number;
  /** Preço até este valor, em centavos (busca "Preço até" e alerta, #175). */
  maxPriceCents?: number;
  /** Preço a partir deste valor, em centavos (busca "Preço a partir de", #235). */
  minPriceCents?: number;
  /**
   * Finalidade a que a faixa de preço se refere quando `purpose` não restringe
   * as linhas (listPublishedListings, que agrupa todas as ofertas do imóvel).
   * A faixa só compara a diária quando ela se refere à temporada; em qualquer
   * outra busca, a oferta de temporada fica fora da faixa (#241).
   */
  pricePurpose?: OfferPurpose;
  /** Só as ofertas publicadas depois deste momento (alerta de imóvel novo, #175). */
  publishedSince?: Date;
  /**
   * Só as ofertas da seleção de um destino de divulgação (ADR-024, #398): os
   * feeds do marketplace e dos portais. Deixa a temporada de fora (#241).
   */
  selection?: Selection;
  /** Só as ofertas liberadas para agentes de IA (ADR-018, #30). */
  agents?: boolean;
  /** Só esta oferta (consulta de um agente, #30). */
  offerId?: string;
  /** Só estas ofertas (busca por ids do feed v2, ADR-023, #373); lista vazia não traz nada. */
  offerIds?: string[];
  /** Só as ofertas com id maior que este (página do feed v2 por cursor, #373). */
  afterOfferId?: string;
  /**
   * Ordem crescente de id em vez da de publicação, para a paginação por cursor
   * do feed v2 (#373): o id não muda, então editar uma oferta não a move.
   */
  orderById?: boolean;
  /**
   * Quantas linhas ler, no máximo (página do feed v2, #373). Não combine com os
   * filtros aplicados depois do corte de precisão (localidade e bairros), que
   * podem descartar linhas já contadas.
   */
  limit?: number;
}

/**
 * Ofertas que o site público pode mostrar: só as publicadas e disponíveis, das mais recentes
 * às mais antigas. Devolve só campos públicos: a localização sai cortada na
 * precisão autorizada pelo corretor. Toda consulta pública do catálogo parte daqui.
 *
 * Os filtros se somam. Finalidade e tipo vão para a consulta; a localidade é
 * comparada depois do corte de precisão (matchesLocality), para que a busca
 * nunca encontre uma oferta por um bairro ou uma referência que o anúncio não mostra.
 */
export async function listPublishedOffers(
  db: Database,
  filters: PublicOfferFilters = {},
): Promise<PublicOffer[]> {
  const query = db
    .select({
      id: offers.id,
      propertyId: offers.propertyId,
      purpose: offers.purpose,
      priceCents: offers.priceCents,
      publishedAt: offers.publishedAt,
      availabilityCheckedAt: offers.availabilityCheckedAt,
      offerUpdatedAt: offers.updatedAt,
      propertyUpdatedAt: properties.updatedAt,
      cityCode: properties.cityCode,
      condoFeeCents: offers.condoFeeCents,
      iptuCents: offers.iptuCents,
      iptuPeriod: offers.iptuPeriod,
      acceptsFinancing: offers.acceptsFinancing,
      acceptsFgts: offers.acceptsFgts,
      acceptsExchange: offers.acceptsExchange,
      acceptsPets: offers.acceptsPets,
      furnished: offers.furnished,
      suretyInsurance: offers.suretyInsurance,
      securityDeposit: offers.securityDeposit,
      documentsOk: offers.documentsOk,
      maxGuests: offers.maxGuests,
      minNights: offers.minNights,
      cleaningFeeCents: offers.cleaningFeeCents,
      seasonalRules: offers.seasonalRules,
      type: properties.type,
      title: properties.title,
      description: properties.description,
      bedrooms: properties.bedrooms,
      bathrooms: properties.bathrooms,
      parkingSpaces: properties.parkingSpaces,
      builtArea: properties.builtArea,
      landArea: properties.landArea,
      videoUrl: properties.videoUrl,
      tourUrl: properties.tourUrl,
      seoTitle: properties.seoTitle,
      seoDescription: properties.seoDescription,
      // Lidos para o corte de precisão abaixo; o que não for autorizado não sai daqui.
      // O município da lista (#163) vale sobre o texto antigo, que só resta nos
      // imóveis ainda por confirmar.
      legacyCity: properties.city,
      cityName: cities.name,
      state: cities.stateCode,
      // Bairro da lista (#176) sobre o texto antigo, que só resta nos imóveis por ligar.
      legacyNeighborhood: properties.neighborhood,
      neighborhoodName: neighborhoods.name,
      neighborhoodSlug: neighborhoods.slug,
      reference: properties.reference,
      postalCode: properties.postalCode,
      latitude: properties.latitude,
      longitude: properties.longitude,
      locationPrecision: properties.locationPrecision,
      responsibleMemberId: properties.responsibleMemberId,
    })
    .from(offers)
    .innerJoin(properties, eq(offers.propertyId, properties.id))
    .leftJoin(cities, eq(properties.cityCode, cities.ibgeCode))
    .leftJoin(neighborhoods, eq(properties.neighborhoodId, neighborhoods.id))
    .where(
      and(
        eq(offers.status, "published"),
        eq(offers.available, true),
        filters.purpose ? eq(offers.purpose, filters.purpose) : undefined,
        filters.type ? eq(properties.type, filters.type) : undefined,
        filters.propertyId ? eq(properties.id, filters.propertyId) : undefined,
        filters.neighborhoodSlug ? eq(neighborhoods.slug, filters.neighborhoodSlug) : undefined,
        filters.neighborhoodSlugs
          ? inArray(neighborhoods.slug, filters.neighborhoodSlugs)
          : undefined,
        priceRange(filters),
        // Coluna nula (não informado) nunca satisfaz o mínimo: o imóvel fica de fora (#235).
        filters.minBedrooms !== undefined
          ? gte(properties.bedrooms, filters.minBedrooms)
          : undefined,
        filters.minParkingSpaces !== undefined
          ? gte(properties.parkingSpaces, filters.minParkingSpaces)
          : undefined,
        filters.publishedSince ? gt(offers.publishedAt, filters.publishedSince) : undefined,
        // Financiamento é condição de venda; animais, de aluguel (#153).
        filters.acceptsFinancing
          ? and(eq(offers.purpose, "sale"), eq(offers.acceptsFinancing, true))
          : undefined,
        filters.acceptsPets
          ? and(inArray(offers.purpose, ["rent", "seasonal"]), eq(offers.acceptsPets, true))
          : undefined,
        // Hóspedes só existem na temporada (#241).
        filters.minGuests !== undefined
          ? and(eq(offers.purpose, "seasonal"), gte(offers.maxGuests, filters.minGuests))
          : undefined,
        // Divulgação (#27): soma-se a publicada e disponível, nunca as substitui.
        filters.selection ? inSelection(filters.selection) : undefined,
        filters.agents ? eq(offers.shareWithAgents, true) : undefined,
        // Os feeds só conhecem venda e aluguel mensal (#241); os agentes recebem a
        // temporada com a unidade do preço desde o contrato 1.1 (#364).
        filters.selection ? inArray(offers.purpose, [...SHARED_PURPOSES]) : undefined,
        filters.offerId ? eq(offers.id, filters.offerId) : undefined,
        filters.offerIds
          ? filters.offerIds.length > 0
            ? inArray(offers.id, filters.offerIds)
            : sql`false`
          : undefined,
        filters.afterOfferId ? gt(offers.id, filters.afterOfferId) : undefined,
      ),
    )
    .orderBy(...(filters.orderById ? [asc(offers.id)] : [desc(offers.publishedAt), asc(offers.id)]))
    .$dynamic();
  const rows = await (filters.limit === undefined ? query : query.limit(filters.limit));
  const propertyIds = rows.map((row) => row.propertyId);
  const attributes = await publicAttributesOf(db, propertyIds);
  const photos = await publicPhotosByProperty(db, propertyIds);
  // Só pessoas visíveis no site: ocultar ou excluir devolve o anúncio ao WhatsApp do site.
  const team = rows.some((row) => row.responsibleMemberId) ? await listPublicTeam(db) : [];
  const members = new Map(team.map((member) => [member.id, member]));
  const list = rows.map(
    ({
      id,
      propertyId,
      purpose,
      priceCents,
      publishedAt,
      availabilityCheckedAt,
      offerUpdatedAt,
      propertyUpdatedAt,
      cityCode,
      condoFeeCents,
      iptuCents,
      iptuPeriod,
      acceptsFinancing,
      acceptsFgts,
      acceptsExchange,
      acceptsPets,
      furnished,
      suretyInsurance,
      securityDeposit,
      documentsOk,
      maxGuests,
      minNights,
      cleaningFeeCents,
      seasonalRules,
      legacyCity,
      cityName,
      state,
      legacyNeighborhood,
      neighborhoodName,
      neighborhoodSlug,
      reference,
      postalCode,
      latitude,
      longitude,
      locationPrecision,
      responsibleMemberId,
      videoUrl,
      tourUrl,
      ...property
    }) => ({
      id,
      propertyId,
      purpose,
      priceCents,
      publishedAt,
      availabilityCheckedAt,
      updatedAt: new Date(Math.max(offerUpdatedAt.getTime(), propertyUpdatedAt.getTime())),
      // O município sempre aparece (é a menor precisão), então o código também pode sair.
      cityCode: cityName === null ? null : cityCode,
      locationPrecision,
      terms: {
        costs: monthlyCosts({ purpose, priceCents, condoFeeCents, iptuCents, iptuPeriod }),
        iptu: iptuCents === null ? null : { cents: iptuCents, period: iptuPeriod },
        conditions: markedConditions(purpose, {
          acceptsFinancing,
          acceptsFgts,
          acceptsExchange,
          acceptsPets,
          furnished,
          suretyInsurance,
          securityDeposit,
          documentsOk,
        }),
        seasonal:
          purpose === "seasonal"
            ? { maxGuests, minNights, cleaningFeeCents, rules: seasonalRules ?? "" }
            : null,
      },
      property,
      media: {
        video: resolveMediaLink("video", videoUrl),
        tour: resolveMediaLink("tour", tourUrl),
      },
      location: publicLocation({
        city: cityName ?? legacyCity,
        state,
        neighborhood: neighborhoodName ?? legacyNeighborhood,
        neighborhoodSlug,
        reference,
        postalCode,
        latitude,
        longitude,
        locationPrecision,
      }),
      attributes: attributes.get(propertyId) ?? [],
      photos: photos.get(propertyId) ?? [],
      responsible: responsibleMemberId ? members.get(responsibleMemberId) : undefined,
    }),
  );
  const { locality, neighborhoodSlug, neighborhoodSlugs } = filters;
  return list.filter(
    (offer) =>
      (!locality || matchesLocality(offer.location, locality)) &&
      // O bairro só filtra quando o anúncio o mostra (publicLocation).
      (!neighborhoodSlug || offer.location.neighborhoodSlug === neighborhoodSlug) &&
      (!neighborhoodSlugs ||
        (offer.location.neighborhoodSlug !== undefined &&
          neighborhoodSlugs.includes(offer.location.neighborhoodSlug))),
  );
}

/**
 * Faixa de preço da busca (#175, #235). Ela compara a diária só quando se refere
 * à temporada (`purpose` ou `pricePurpose`); sem finalidade ou com venda ou
 * aluguel, a oferta de temporada fica fora da faixa, para a diária não se
 * misturar com o preço de venda ou o aluguel mensal (#241).
 */
function priceRange(filters: PublicOfferFilters): SQL | undefined {
  const { maxPriceCents, minPriceCents } = filters;
  if (maxPriceCents === undefined && minPriceCents === undefined) return undefined;
  const daily = (filters.purpose ?? filters.pricePurpose) === "seasonal";
  return and(
    maxPriceCents !== undefined ? lte(offers.priceCents, maxPriceCents) : undefined,
    minPriceCents !== undefined ? gte(offers.priceCents, minPriceCents) : undefined,
    daily ? undefined : ne(offers.purpose, "seasonal"),
  );
}

/**
 * Campos adicionais que o site pode mostrar: só os marcados como públicos, do
 * tipo atual do imóvel (o valor de um tipo antigo fica guardado, mas oculto) e
 * preenchidos. Ordem de criação dos campos.
 */
async function publicAttributesOf(
  db: Database,
  propertyIds: string[],
): Promise<Map<string, PublicAttribute[]>> {
  const result = new Map<string, PublicAttribute[]>();
  if (propertyIds.length === 0) return result;
  const rows = await db
    .select({
      propertyId: propertyAttributeValues.propertyId,
      label: propertyAttributes.label,
      valueType: propertyAttributes.valueType,
      unit: propertyAttributes.unit,
      textValue: propertyAttributeValues.textValue,
      numberValue: propertyAttributeValues.numberValue,
    })
    .from(propertyAttributeValues)
    .innerJoin(propertyAttributes, eq(propertyAttributeValues.attributeId, propertyAttributes.id))
    .innerJoin(properties, eq(propertyAttributeValues.propertyId, properties.id))
    .where(
      and(
        inArray(propertyAttributeValues.propertyId, [...new Set(propertyIds)]),
        eq(propertyAttributes.isPublic, true),
        eq(propertyAttributes.propertyType, properties.type),
      ),
    )
    .orderBy(asc(propertyAttributes.createdAt), asc(propertyAttributes.id));
  for (const row of rows) {
    const value = row.valueType === "number" ? row.numberValue : row.textValue;
    if (value === null) continue;
    const list = result.get(row.propertyId) ?? [];
    list.push({ label: row.label, valueType: row.valueType, unit: row.unit, value });
    result.set(row.propertyId, list);
  }
  return result;
}

// ── Feed dos portais (VRSync, #174) ──────────────────────────────────────────

/**
 * Oferta pública com o que só os portais recebem. Parte de listPublishedOffers,
 * com o mesmo corte; `portal` acrescenta o CEP (só quando o anúncio mostra o
 * bairro, nível exigido pelos portais), o subtipo em vigor, o nome da UF e os
 * arquivos das fotos.
 */
export interface PortalOffer extends PublicOffer {
  portal: {
    subtype: PropertySubtype | null;
    /** CEP em 8 dígitos; null sem CEP ou quando o anúncio não mostra o bairro. */
    postalCode: string | null;
    /** Nome da UF ("Bahia"); null no município ainda por confirmar. */
    stateName: string | null;
    photos: PortalPhotoFile[];
  };
}

/**
 * Ofertas publicadas e disponíveis para a tela e o feed dos portais (#174).
 * Com `portalId`, só as da seleção daquele portal (o feed); sem ele, todas (a
 * tela mostra as pendências antes de o dono marcar), ou só as de `offerIds`.
 */
export async function listPortalOffers(
  db: Database,
  { portalId, offerIds }: { portalId?: string; offerIds?: string[] } = {},
): Promise<PortalOffer[]> {
  // A temporada não vai aos portais (#241): nem ao feed, nem às pendências da tela.
  const list = (
    await listPublishedOffers(db, {
      ...(portalId ? { selection: { destinationId: portalId } } : {}),
      ...(offerIds ? { offerIds } : {}),
    })
  ).filter((offer) => isSharedPurpose(offer.purpose));
  const ids = [...new Set(list.map((offer) => offer.propertyId))];
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: properties.id,
      postalCode: properties.postalCode,
      subtype: properties.subtype,
      stateName: states.name,
    })
    .from(properties)
    .leftJoin(cities, eq(properties.cityCode, cities.ibgeCode))
    .leftJoin(states, eq(cities.stateCode, states.code))
    .where(inArray(properties.id, ids));
  const extra = new Map(rows.map((row) => [row.id, row]));
  const photos = await portalPhotosByProperty(db, ids);
  return list.map((offer) => {
    const row = extra.get(offer.propertyId);
    // O CEP acompanha o bairro: sem o bairro no anúncio, ele não sai daqui.
    const showsNeighborhood =
      precisionAllows(offer.locationPrecision, "neighborhood") && !!offer.location.neighborhood;
    return {
      ...offer,
      portal: {
        subtype: effectiveSubtype(offer.property.type, row?.subtype),
        postalCode: showsNeighborhood ? (row?.postalCode ?? null) : null,
        stateName: offer.location.state ? (row?.stateName ?? null) : null,
        photos: photos.get(offer.propertyId) ?? [],
      },
    };
  });
}

// ── Campos adicionais por tipo de imóvel (ADR-007) ───────────────────────────

export type Attribute = typeof propertyAttributes.$inferSelect;
/** Campo adicional com o valor preenchido no imóvel (null = em branco). */
export type AttributeWithValue = Attribute & { value: string | number | null };

export class DuplicateAttributeError extends Error {
  constructor() {
    super("Já existe um campo com esse nome para esse tipo de imóvel.");
  }
}

export class AttributeLimitError extends Error {
  constructor() {
    super(`Cada tipo de imóvel aceita até ${MAX_ATTRIBUTES_PER_TYPE} campos adicionais.`);
  }
}

/** Campos de todos os tipos, na ordem de criação. */
export async function listAttributes(db: Database): Promise<Attribute[]> {
  return db
    .select()
    .from(propertyAttributes)
    .orderBy(asc(propertyAttributes.createdAt), asc(propertyAttributes.id));
}

export async function findAttribute(db: Database, id: string): Promise<Attribute | null> {
  const [row] = await db
    .select()
    .from(propertyAttributes)
    .where(eq(propertyAttributes.id, id))
    .limit(1);
  return row ?? null;
}

/** Quantos imóveis preencheram cada campo: só campos sem valores podem ser excluídos. */
export async function countAttributeUsage(db: Database): Promise<Map<string, number>> {
  const rows = await db
    .select({ attributeId: propertyAttributeValues.attributeId, total: count() })
    .from(propertyAttributeValues)
    .groupBy(propertyAttributeValues.attributeId);
  return new Map(rows.map((row) => [row.attributeId, row.total]));
}

/** Cria um campo para um tipo de imóvel. Retorna o id. */
export async function createAttribute(db: Database, input: NewAttributeInput): Promise<string> {
  const now = new Date();
  const id = randomUUID();
  try {
    await db.transaction(async (tx) => {
      // Trava os campos do tipo para que dois cadastros simultâneos não passem do limite.
      const existing = await tx
        .select({ id: propertyAttributes.id })
        .from(propertyAttributes)
        .where(eq(propertyAttributes.propertyType, input.propertyType))
        .for("update");
      if (existing.length >= MAX_ATTRIBUTES_PER_TYPE) throw new AttributeLimitError();
      await tx.insert(propertyAttributes).values({ id, ...input, createdAt: now, updatedAt: now });
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new DuplicateAttributeError();
    throw error;
  }
  return id;
}

/**
 * Muda nome, unidade e exibição no site. Tipo e formato não mudam. O campo é
 * dado do imóvel no feed: a data de alteração dos imóveis que o preencheram
 * acompanha (#375).
 */
export async function updateAttribute(
  db: Database,
  id: string,
  input: AttributeInput,
): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const [result] = await tx
        .update(propertyAttributes)
        .set({ ...input, updatedAt: now })
        .where(eq(propertyAttributes.id, id));
      if (result.affectedRows === 0) return false;
      const filled = tx
        .select({ id: propertyAttributeValues.propertyId })
        .from(propertyAttributeValues)
        .where(eq(propertyAttributeValues.attributeId, id));
      await tx.update(properties).set({ updatedAt: now }).where(inArray(properties.id, filled));
      return true;
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new DuplicateAttributeError();
    throw error;
  }
}

function isReferenced(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } }).cause ?? error;
  const code = (cause as { code?: string }).code;
  return code === "ER_ROW_IS_REFERENCED_2" || code === "ER_ROW_IS_REFERENCED";
}

/**
 * Exclui um campo que nenhum imóvel preencheu. A chave estrangeira sem cascata
 * garante que um valor gravado ao mesmo tempo impeça a exclusão.
 */
export async function deleteAttribute(
  db: Database,
  id: string,
): Promise<"deleted" | "in-use" | "not-found"> {
  try {
    const [result] = await db.delete(propertyAttributes).where(eq(propertyAttributes.id, id));
    return result.affectedRows > 0 ? "deleted" : "not-found";
  } catch (error) {
    if (isReferenced(error)) return "in-use";
    throw error;
  }
}

/** Campos do tipo de imóvel, com o valor preenchido neste imóvel. */
export async function attributesOfProperty(
  db: Database,
  propertyId: string,
  propertyType: PropertyType,
): Promise<AttributeWithValue[]> {
  const rows = await db
    .select({
      attribute: propertyAttributes,
      textValue: propertyAttributeValues.textValue,
      numberValue: propertyAttributeValues.numberValue,
    })
    .from(propertyAttributes)
    .leftJoin(
      propertyAttributeValues,
      and(
        eq(propertyAttributeValues.attributeId, propertyAttributes.id),
        eq(propertyAttributeValues.propertyId, propertyId),
      ),
    )
    .where(eq(propertyAttributes.propertyType, propertyType))
    .orderBy(asc(propertyAttributes.createdAt), asc(propertyAttributes.id));
  return rows.map(({ attribute, textValue, numberValue }) => ({
    ...attribute,
    value: attribute.valueType === "number" ? numberValue : textValue,
  }));
}

/**
 * Grava a aba Dados (#251): os dados do imóvel e os campos adicionais, juntos.
 * Nos campos, null apaga o valor, e só entram os do tipo do imóvel. Retorna
 * false se o imóvel não existir.
 */
export async function updateDetails(
  db: Database,
  propertyId: string,
  details: DetailsInput,
  values: Map<string, AttributeValue>,
): Promise<boolean> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [result] = await tx
      .update(properties)
      .set({ ...details, updatedAt: now })
      .where(eq(properties.id, propertyId));
    if (result.affectedRows === 0) return false;
    const ids = [...values.keys()];
    const allowed =
      ids.length === 0
        ? []
        : await tx
            .select({ id: propertyAttributes.id, valueType: propertyAttributes.valueType })
            .from(propertyAttributes)
            .where(
              and(
                inArray(propertyAttributes.id, ids),
                eq(propertyAttributes.propertyType, details.type),
              ),
            );
    for (const attribute of allowed) {
      const value = values.get(attribute.id) ?? null;
      const where = and(
        eq(propertyAttributeValues.propertyId, propertyId),
        eq(propertyAttributeValues.attributeId, attribute.id),
      );
      if (value === null) {
        await tx.delete(propertyAttributeValues).where(where);
        continue;
      }
      const row = {
        textValue: "text" in value && attribute.valueType === "text" ? value.text : null,
        numberValue: "number" in value && attribute.valueType === "number" ? value.number : null,
        updatedAt: now,
      };
      if (row.textValue === null && row.numberValue === null) continue;
      await tx
        .insert(propertyAttributeValues)
        .values({ propertyId, attributeId: attribute.id, ...row })
        .onDuplicateKeyUpdate({ set: row });
    }
    return true;
  });
}

/**
 * WhatsApp do anúncio (#71): o do corretor responsável, se houver um visível no
 * site, ou o do site. Undefined se nenhum dos dois existir.
 */
export function offerWhatsapp(
  offer: Pick<PublicOffer, "responsible">,
  siteWhatsapp: string | undefined,
): string | undefined {
  return offer.responsible?.whatsapp || siteWhatsapp;
}

/**
 * Define (ou tira, com null) o corretor responsável pelo imóvel. Devolve
 * "not-found" se o imóvel não existir e "invalid-member" se a pessoa não for
 * da equipe.
 */
export async function setResponsibleMember(
  db: Database,
  propertyId: string,
  memberId: string | null,
): Promise<"saved" | "not-found" | "invalid-member"> {
  if (memberId) {
    const [member] = await db
      .select({ id: teamMembers.id })
      .from(teamMembers)
      .where(eq(teamMembers.id, memberId))
      .limit(1);
    if (!member) return "invalid-member";
  }
  const [result] = await db
    .update(properties)
    .set({ responsibleMemberId: memberId, updatedAt: new Date() })
    .where(eq(properties.id, propertyId));
  return result.affectedRows > 0 ? "saved" : "not-found";
}

/** Oferta dentro de um imóvel do site: finalidade e preço. */
export type PublicOfferSummary = Pick<
  PublicOffer,
  "id" | "purpose" | "priceCents" | "publishedAt" | "terms"
>;

/**
 * Imóvel do site público (#74): aparece uma vez, com todas as ofertas
 * publicadas e disponíveis. `featured` é a oferta em destaque (a da finalidade
 * filtrada, ou a publicada mais recente); `offers` começa por ela.
 */
export interface PublicListing
  extends Omit<PublicOffer, "id" | "purpose" | "priceCents" | "publishedAt" | "terms"> {
  id: string;
  offers: PublicOfferSummary[];
  featured: PublicOfferSummary;
  /** Publicação mais recente entre as ofertas, para a ordem da busca. */
  publishedAt: Date | null;
}

/** Agrupa ofertas (já na ordem das mais recentes) por imóvel, destacando a finalidade pedida. */
export function groupListings(list: PublicOffer[], purpose?: OfferPurpose): PublicListing[] {
  const byProperty = new Map<string, PublicOffer[]>();
  for (const offer of list) {
    const group = byProperty.get(offer.propertyId) ?? [];
    group.push(offer);
    byProperty.set(offer.propertyId, group);
  }
  const listings: PublicListing[] = [];
  for (const group of byProperty.values()) {
    const featured = purpose ? group.find((offer) => offer.purpose === purpose) : group[0];
    if (!featured) continue;
    const {
      id: _id,
      purpose: _purpose,
      priceCents: _price,
      terms: _terms,
      publishedAt,
      propertyId,
      ...rest
    } = featured;
    const summary = (offer: PublicOffer): PublicOfferSummary => ({
      id: offer.id,
      purpose: offer.purpose,
      priceCents: offer.priceCents,
      publishedAt: offer.publishedAt,
      terms: offer.terms,
    });
    listings.push({
      ...rest,
      propertyId,
      id: propertyId,
      featured: summary(featured),
      offers: [featured, ...group.filter((offer) => offer !== featured)].map(summary),
      publishedAt: group[0]?.publishedAt ?? publishedAt,
    });
  }
  return listings;
}

/** Ordem da busca pública (#235): `recent` é a padrão. */
export type ListingSort = "recent" | "price-asc" | "price-desc";

/**
 * Imóveis que o site público pode mostrar (#74): cada um uma vez, com todas as
 * ofertas publicadas e disponíveis. O filtro de finalidade encontra o imóvel se
 * alguma oferta combinar e destaca o preço dela; tipo e localidade como em
 * listPublishedOffers. Ordem padrão: publicação mais recente primeiro, com os
 * anúncios sem foto depois dos que têm (#274). Com `sort` por preço (#235), vale o
 * preço da oferta em destaque (`featured`), do menor ao maior ou o contrário, e o
 * mais recente desempata; a foto não conta. A diária da temporada (#241) não se
 * compara com venda nem com aluguel mensal: sem finalidade, os imóveis com a
 * temporada em destaque vêm depois dos demais, na mesma ordem de preço.
 */
export async function listPublishedListings(
  db: Database,
  filters: PublicOfferFilters = {},
  sort: ListingSort = "recent",
): Promise<PublicListing[]> {
  const { purpose, ...rest } = filters;
  const found = await listPublishedOffers(db, purpose ? { ...rest, pricePurpose: purpose } : rest);
  const listings = groupListings(found, purpose);
  if (sort !== "recent") {
    const sign = sort === "price-asc" ? 1 : -1;
    const daily = (listing: PublicListing) => (listing.featured.purpose === "seasonal" ? 1 : 0);
    // `sort` é estável: o empate fica na ordem das mais recentes que groupListings já traz.
    return [...listings].sort(
      (a, b) => daily(a) - daily(b) || sign * (a.featured.priceCents - b.featured.priceCents),
    );
  }
  const hasPhoto = (listing: PublicListing) => listing.photos.length > 0;
  return [...listings.filter(hasPhoto), ...listings.filter((listing) => !hasPhoto(listing))];
}

/**
 * Imóvel para a página pública (#21): o imóvel com as ofertas publicadas e
 * disponíveis, ou "gone" se ele existe mas nenhuma está no ar, ou null se não
 * existe.
 */
export async function findPublicListing(
  db: Database,
  propertyId: string,
  purpose?: OfferPurpose,
): Promise<PublicListing | "gone" | null> {
  const [listing] = groupListings(await listPublishedOffers(db, { propertyId }));
  if (listing) {
    if (!purpose) return listing;
    // Quem chega da busca com uma finalidade vê essa oferta em destaque.
    return groupListings(await listPublishedOffers(db, { propertyId }), purpose)[0] ?? listing;
  }
  const [row] = await db
    .select({ id: properties.id })
    .from(properties)
    .where(eq(properties.id, propertyId))
    .limit(1);
  return row ? "gone" : null;
}

/**
 * Imóvel do link curto `/i/<código>` (#172): o código é o começo do id (o
 * "Cód." do anúncio). Só acha imóvel com oferta que já foi publicada, no ar ou
 * não: o link de um anúncio vendido leva à página do imóvel, que responde 410
 * com os outros imóveis. Rascunho nunca publicado não é achado, para o link
 * não revelar o id dele. Se dois ids começarem igual, vale a publicação mais
 * recente. Recebe o código já conferido (8 dígitos hexadecimais).
 */
export async function findShortLinkProperty(db: Database, code: string): Promise<string | null> {
  const [row] = await db
    .select({ id: properties.id })
    .from(properties)
    .innerJoin(offers, eq(offers.propertyId, properties.id))
    .where(and(like(properties.id, `${code.toLowerCase()}-%`), isNotNull(offers.publishedAt)))
    .orderBy(desc(offers.publishedAt))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Imóvel no mapa do site (#152): o endereço depende só do id, e a data da
 * última alteração é a mais recente entre o imóvel (que também muda com as
 * fotos) e as ofertas no ar.
 */
export interface SitemapListing {
  id: string;
  updatedAt: Date;
  /** Finalidades com oferta publicada e disponível, para as buscas do mapa. */
  purposes: OfferPurpose[];
}

/**
 * Imóveis que entram no mapa do site: os mesmos que o site público mostra, com
 * oferta publicada e disponível. Oferta indisponível, retirada ou em rascunho
 * não conta; o imóvel sem nenhuma oferta no ar fica de fora.
 */
export async function listSitemapListings(db: Database): Promise<SitemapListing[]> {
  const rows = await db
    .select({
      id: properties.id,
      purpose: offers.purpose,
      propertyUpdatedAt: properties.updatedAt,
      offerUpdatedAt: offers.updatedAt,
    })
    .from(offers)
    .innerJoin(properties, eq(offers.propertyId, properties.id))
    .where(and(eq(offers.status, "published"), eq(offers.available, true)))
    .orderBy(desc(properties.updatedAt), asc(properties.id));
  const byId = new Map<string, SitemapListing>();
  for (const row of rows) {
    const updatedAt = new Date(
      Math.max(row.offerUpdatedAt.getTime(), row.propertyUpdatedAt.getTime()),
    );
    const entry = byId.get(row.id);
    if (!entry) {
      byId.set(row.id, { id: row.id, updatedAt, purposes: [row.purpose] });
      continue;
    }
    if (updatedAt > entry.updatedAt) entry.updatedAt = updatedAt;
    entry.purposes.push(row.purpose);
  }
  return [...byId.values()];
}

// ── Páginas de bairro (#176) ──────────────────────────────────────────────────

/** Bairro com página pública: o que a lista, o menu e o mapa do site mostram. */
export interface PublicNeighborhood {
  id: string;
  name: string;
  slug: string;
  description: string;
  /** Município do bairro ("Porto Seguro" e "BA"). */
  city: City;
  /** Imóveis no ar no bairro (cada um conta uma vez, mesmo com venda e aluguel). */
  listings: number;
  /** Ofertas no ar por finalidade: "8 à venda · 3 para alugar · 2 para temporada". */
  purposes: Record<OfferPurpose, number>;
  /** Alteração mais recente entre o bairro, os imóveis e as ofertas no ar, para o mapa. */
  updatedAt: Date;
}

const collator = new Intl.Collator("pt-BR");

/**
 * Bairros com pelo menos uma oferta que conta para as páginas de bairro, por
 * nome. Bairro sem oferta no ar não tem página e não aparece aqui. Com `slug`,
 * só o bairro desse endereço.
 */
export async function listPublicNeighborhoods(
  db: Database,
  slug?: string,
): Promise<PublicNeighborhood[]> {
  const rows = await db
    .select({
      id: neighborhoods.id,
      name: neighborhoods.name,
      slug: neighborhoods.slug,
      description: neighborhoods.description,
      neighborhoodUpdatedAt: neighborhoods.updatedAt,
      cityCode: cities.ibgeCode,
      cityName: cities.name,
      stateCode: cities.stateCode,
      propertyId: properties.id,
      purpose: offers.purpose,
      propertyUpdatedAt: properties.updatedAt,
      offerUpdatedAt: offers.updatedAt,
    })
    .from(offers)
    .innerJoin(properties, eq(offers.propertyId, properties.id))
    .innerJoin(neighborhoods, eq(properties.neighborhoodId, neighborhoods.id))
    .innerJoin(cities, eq(neighborhoods.cityCode, cities.ibgeCode))
    .where(and(neighborhoodOfferFilter, slug ? eq(neighborhoods.slug, slug) : undefined));
  const byId = new Map<string, PublicNeighborhood & { propertyIds: Set<string> }>();
  for (const row of rows) {
    let item = byId.get(row.id);
    if (!item) {
      item = {
        id: row.id,
        name: row.name,
        slug: row.slug,
        description: row.description,
        city: { ibgeCode: row.cityCode, name: row.cityName, stateCode: row.stateCode },
        listings: 0,
        purposes: { sale: 0, rent: 0, seasonal: 0 },
        updatedAt: row.neighborhoodUpdatedAt,
        propertyIds: new Set(),
      };
      byId.set(row.id, item);
    }
    item.propertyIds.add(row.propertyId);
    item.listings = item.propertyIds.size;
    item.purposes[row.purpose] += 1;
    for (const date of [row.propertyUpdatedAt, row.offerUpdatedAt]) {
      if (date > item.updatedAt) item.updatedAt = date;
    }
  }
  return [...byId.values()]
    .map(({ propertyIds: _ids, ...item }) => item)
    .sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.city.name, b.city.name));
}

/** Bairro com página pública pelo endereço, ou undefined (sem oferta no ar ou inexistente). */
export async function findPublicNeighborhood(
  db: Database,
  slug: string,
): Promise<PublicNeighborhood | undefined> {
  const [item] = await listPublicNeighborhoods(db, slug);
  return item;
}

/** Nomes dos bairros da lista pelos endereços (#235, vários bairros na busca); o que não existe fica de fora. */
export async function neighborhoodNamesBySlugs(
  db: Database,
  slugs: string[],
): Promise<Map<string, string>> {
  if (slugs.length === 0) return new Map();
  const rows = await db
    .select({ slug: neighborhoods.slug, name: neighborhoods.name })
    .from(neighborhoods)
    .where(inArray(neighborhoods.slug, slugs));
  return new Map(rows.map((row) => [row.slug, row.name]));
}

/**
 * Nome do bairro da lista pelo endereço, para o título da busca filtrada
 * (bairro=<slug>). O nome da lista não é dado reservado; os imóveis, sim, e
 * a busca só os mostra pelo corte de listPublishedOffers.
 */
export async function neighborhoodNameBySlug(
  db: Database,
  slug: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ name: neighborhoods.name })
    .from(neighborhoods)
    .where(eq(neighborhoods.slug, slug))
    .limit(1);
  return row?.name;
}
