import { listPortalOffers, type PortalOffer } from "../catalog/catalog.js";
import { formatPostalCode, type OfferCondition, type PropertySubtype } from "../catalog/model.js";
import type { PortalPhotoFile } from "../catalog/photos.js";
import { publicPhotoUrl } from "../catalog/photos.js";
import type { Database } from "../db/client.js";
import { PHOTO_VARIANTS, VARIANT_MAX_PIXELS, variantKey } from "../media/variants.js";
import { formatWhatsapp, type SiteIdentity } from "../site/settings.js";

/**
 * Feed VRSync para os portais (#174). Regras de conteúdo e porquê no
 * mapeamento VRSync e RESO (docs/research/vrsync-reso-mapping.md) e no
 * ADR-004. O esquema que o feed segue está em docs/api/vrsync/.
 *
 * - Um `Listing` por imóvel (ListingID = id do imóvel), com as ofertas
 *   enviadas e sem pendência: só venda, só aluguel ou as duas.
 * - As pendências saem de uma função só (`offerIssues`), usada pela tela e
 *   pelo feed: o que a tela mostra como "No feed" é o que o XML leva.
 * - Nada de proprietário, interessados, campos internos ou localização acima
 *   do que o anúncio mostra; o CEP é a exceção documentada, e só vai com o bairro.
 */

export const VRSYNC_NAMESPACE = "http://www.vivareal.com/schemas/1.0/VRSync";
const SCHEMA_LOCATION = `${VRSYNC_NAMESPACE} http://xml.vivareal.com/vrsync.xsd`;
const PROVIDER = "Imobiliária Aberta";

/** Limites do VRSync, em caracteres. */
export const VRSYNC_TITLE = { min: 10, max: 100 } as const;
export const VRSYNC_DESCRIPTION = { min: 50, max: 3000 } as const;
/** Fotos: pelo menos 5, só JPG, até 7 MB cada. */
export const VRSYNC_MIN_PHOTOS = 5;
export const VRSYNC_MAX_PHOTO_BYTES = 7_000_000;
/** Variante JPEG enviada quando a original não serve (PNG, WebP ou JPEG grande). */
const PORTAL_PHOTO_VARIANT = "1600";

/** Classificação do VRSync de cada subtipo, e o que o portal exige nela. */
interface VrsyncKind {
  /** Valor de `PropertyType`; o `UsageType` é o prefixo. */
  propertyType: string;
  bedrooms: boolean;
  bathrooms: boolean;
  /** Área do terreno (LotArea) em vez da área útil (LivingArea). */
  lotArea: boolean;
}

const kind = (propertyType: string, bedrooms: boolean, bathrooms: boolean, lotArea = false) => ({
  propertyType,
  bedrooms,
  bathrooms,
  lotArea,
});

/**
 * Subtipo → classificação do VRSync, conforme as tabelas de quartos, banheiros
 * e área da documentação pública (lida em 2026-12-03).
 */
export const VRSYNC_KINDS: Record<PropertySubtype, VrsyncKind> = {
  house: kind("Residential / Home", true, true),
  sobrado: kind("Residential / Sobrado", true, true),
  condo_house: kind("Residential / Condo", true, true),
  village_house: kind("Residential / Village House", true, true),
  apartment: kind("Residential / Apartment", true, true),
  penthouse: kind("Residential / Penthouse", true, true),
  // Kitnet: o portal assume 0 quarto; studio exige o campo, que pode ser 0.
  kitnet: kind("Residential / Kitnet", false, true),
  studio: kind("Residential / Studio", false, false),
  flat: kind("Residential / Flat", true, true),
  loft: kind("Residential / Loft", true, true),
  residential_lot: kind("Residential / Land Lot", false, false, true),
  commercial_lot: kind("Commercial / Land Lot", false, false, true),
  office: kind("Commercial / Office", false, true),
  store: kind("Commercial / Business", false, false),
  warehouse: kind("Commercial / Industrial", false, false, true),
  clinic: kind("Commercial / Consultorio", false, true),
  commercial_building: kind("Commercial / Edificio Comercial", false, false),
  farm: kind("Residential / Farm Ranch", true, true, true),
};

/** Condições do aluguel com equivalente no VRSync; as demais não têm (mapeamento #26). */
const FEATURES: Partial<Record<OfferCondition, string>> = {
  furnished: "Furnished",
  acceptsPets: "Pets Allowed",
};
const WARRANTIES: Partial<Record<OfferCondition, string>> = {
  securityDeposit: "SECURITY_DEPOSIT",
  suretyInsurance: "INSURANCE_GUARANTEE",
};

// ── Texto ────────────────────────────────────────────────────────────────────

/** Tira os caracteres que o XML 1.0 não aceita (controle e substitutos soltos). */
export function xmlSafe(value: string): string {
  return value.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: são justamente os proibidos no XML.
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "",
  );
}

/** Tamanho em caracteres, como o esquema conta (pontos de código, não UTF-16). */
export const charCount = (value: string) => [...xmlSafe(value)].length;

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};
const xmlEscape = (value: string) => xmlSafe(value).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/** Texto livre em CDATA, como a documentação recomenda para acentos. */
const cdata = (value: string) =>
  `<![CDATA[${xmlSafe(value).replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;

// ── Pendências ───────────────────────────────────────────────────────────────

/** Uma pendência: o que falta para a oferta entrar no feed, em linguagem do painel. */
export interface PortalIssue {
  code:
    | "neighborhood"
    | "city"
    | "postal-code"
    | "subtype"
    | "title"
    | "description"
    | "photos"
    | "photo-size"
    | "living-area"
    | "lot-area"
    | "bedrooms"
    | "bathrooms";
  message: string;
}

/** Foto que o portal aceita: a original JPEG até 7 MB ou a variante JPEG; null se nenhuma. */
export function portalPhotoKey(photo: PortalPhotoFile): string | null {
  if (photo.format === "jpeg" && photo.byteSize <= VRSYNC_MAX_PHOTO_BYTES) return photo.storageKey;
  // Acima do limite de pixels, a variante não é gerada e a rota cai na original.
  if (photo.width * photo.height > VARIANT_MAX_PIXELS) return null;
  const spec = PHOTO_VARIANTS[PORTAL_PHOTO_VARIANT];
  return variantKey(photo.storageKey, PORTAL_PHOTO_VARIANT, spec, photo.format);
}

/**
 * Pendências da oferta para os portais: tudo o que o VRSync exige e o anúncio
 * do site não. Vazia = a oferta entra no feed (se estiver marcada).
 */
export function offerIssues(offer: PortalOffer): PortalIssue[] {
  const issues: PortalIssue[] = [];
  const { property, location, portal } = offer;
  const add = (code: PortalIssue["code"], message: string) => issues.push({ code, message });

  if (!location.state || !portal.stateName) {
    add("city", "Confirme o município");
  }
  if (!location.neighborhood) {
    add("neighborhood", "Mostre o bairro no anúncio");
  } else if (!portal.postalCode) {
    add("postal-code", "Falta o CEP");
  }

  const subtype = portal.subtype;
  if (!subtype) add("subtype", "Escolha o subtipo (sala, loja, galpão...)");

  const title = charCount(property.title);
  if (title < VRSYNC_TITLE.min || title > VRSYNC_TITLE.max) {
    add("title", `Título com ${VRSYNC_TITLE.min} a ${VRSYNC_TITLE.max} caracteres (tem ${title})`);
  }
  const description = charCount(property.description);
  if (description < VRSYNC_DESCRIPTION.min || description > VRSYNC_DESCRIPTION.max) {
    add(
      "description",
      `Descrição com ${VRSYNC_DESCRIPTION.min} a 3.000 caracteres (tem ${description})`,
    );
  }

  if (portal.photos.length < VRSYNC_MIN_PHOTOS) {
    add("photos", `Pelo menos ${VRSYNC_MIN_PHOTOS} fotos (tem ${portal.photos.length})`);
  }
  if (portal.photos.some((photo) => portalPhotoKey(photo) === null)) {
    add("photo-size", "Uma foto é grande demais: envie-a de novo, menor");
  }

  if (subtype) {
    const rules = VRSYNC_KINDS[subtype];
    if (rules.lotArea) {
      if (property.landArea === null) add("lot-area", "Falta a área do terreno");
    } else if (property.builtArea === null) {
      add("living-area", "Falta a área útil");
    }
    if (rules.bedrooms && property.bedrooms === null) add("bedrooms", "Falta o número de quartos");
    if (rules.bathrooms && property.bathrooms === null) {
      add("bathrooms", "Falta o número de banheiros");
    }
  }
  return issues;
}

/** Pendências do site inteiro: sem elas, nenhum anúncio é aceito pelo portal. */
export function siteIssues(identity: SiteIdentity): string[] {
  return identity.email ? [] : ["Falta o e-mail do site: os portais exigem o e-mail do anunciante"];
}

// ── XML ──────────────────────────────────────────────────────────────────────

/** Reais inteiros, arredondando meio para cima (o VRSync não aceita centavos). */
const reais = (cents: number) => Math.round(cents / 100);
/** Área inteira em m² (o VRSync não aceita casas decimais). */
const squareMetres = (area: number) => Math.round(area);
/** "(73) 99999-0000": o telefone sem o DDI, como nos exemplos do VRSync. */
const telephone = (digits: string) => formatWhatsapp(digits).replace(/^\+55 /, "");

/** "2026-12-03T09:00:00", no horário de Brasília, como no exemplo do cabeçalho. */
function publishDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}`;
}

/** Linhas de um elemento só quando há valor. */
const optional = (value: number | null | undefined, line: (value: number) => string) =>
  value === null || value === undefined ? [] : [line(value)];

/** Um `Listing` com as ofertas (já sem pendência) de um imóvel. */
function listingXml(group: PortalOffer[], identity: SiteIdentity, baseUrl: string): string | null {
  const [first] = group;
  const postalCode = first?.portal.postalCode;
  if (!first?.portal.subtype || !postalCode || !first.portal.stateName) return null;
  const sale = group.find((offer) => offer.purpose === "sale");
  const rent = group.find((offer) => offer.purpose === "rent");
  const { property, location, portal } = first;
  const rules = VRSYNC_KINDS[first.portal.subtype];
  const usage = rules.propertyType.split(" / ")[0] ?? "Residential";
  const transaction = sale && rent ? "Sale/Rent" : sale ? "For Sale" : "For Rent";
  const contact = rent ?? sale;
  // Condomínio e IPTU são da oferta; o Listing tem um campo só. Vale o do aluguel.
  const condo = rent?.terms.costs?.condoFeeCents ?? sale?.terms.costs?.condoFeeCents ?? null;
  const iptu = rent?.terms.iptu ?? sale?.terms.iptu ?? null;
  const conditions = rent?.terms.conditions ?? [];
  const features = conditions.flatMap((condition) => FEATURES[condition] ?? []);
  const warranties = conditions.flatMap((condition) => WARRANTIES[condition] ?? []);
  // O mesmo telefone do anúncio: o corretor responsável visível no site, ou o do site.
  const phone = contact?.responsible?.whatsapp || identity.whatsapp;
  const page = new URL(`/imoveis/${first.propertyId}`, baseUrl).href;
  const photos = portal.photos.map((photo) => portalPhotoKey(photo) ?? photo.storageKey);
  // Kitnet e studio levam o 0 quando o quarto não foi informado (regra do VRSync).
  const bedrooms =
    property.bedrooms ?? (portal.subtype === "kitnet" || portal.subtype === "studio" ? 0 : null);
  const condoReais = condo === null ? null : reais(condo);
  const iptuReais = iptu === null ? null : reais(iptu.cents);

  return [
    "    <Listing>",
    `      <ListingID>${xmlEscape(first.propertyId)}</ListingID>`,
    `      <Title>${cdata(property.title)}</Title>`,
    `      <TransactionType>${transaction}</TransactionType>`,
    "      <PublicationType>STANDARD</PublicationType>",
    `      <DetailViewUrl>${xmlEscape(page)}</DetailViewUrl>`,
    "      <Media>",
    ...photos.map(
      (key, index) =>
        `        <Item medium="image"${index === 0 ? ' primary="true"' : ""}>${xmlEscape(
          new URL(publicPhotoUrl(key), baseUrl).href,
        )}</Item>`,
    ),
    "      </Media>",
    "      <Details>",
    `        <UsageType>${usage}</UsageType>`,
    `        <PropertyType>${rules.propertyType}</PropertyType>`,
    `        <Description>${cdata(property.description)}</Description>`,
    ...(sale ? [`        <ListPrice currency="BRL">${reais(sale.priceCents)}</ListPrice>`] : []),
    ...(rent
      ? [
          `        <RentalPrice currency="BRL" period="Monthly">${reais(rent.priceCents)}</RentalPrice>`,
        ]
      : []),
    // 0 significa "isento" no VRSync: um valor que arredonda para 0 não vai.
    ...(condoReais
      ? [
          `        <PropertyAdministrationFee currency="BRL">${condoReais}</PropertyAdministrationFee>`,
        ]
      : []),
    ...(iptu && iptuReais
      ? [
          `        <Iptu currency="BRL" period="${iptu.period === "year" ? "Yearly" : "Monthly"}">${iptuReais}</Iptu>`,
        ]
      : []),
    ...optional(
      property.builtArea,
      (area) => `        <LivingArea unit="square metres">${squareMetres(area)}</LivingArea>`,
    ),
    ...optional(
      property.landArea,
      (area) => `        <LotArea unit="square metres">${squareMetres(area)}</LotArea>`,
    ),
    ...optional(bedrooms, (count) => `        <Bedrooms>${count}</Bedrooms>`),
    ...optional(property.bathrooms, (count) => `        <Bathrooms>${count}</Bathrooms>`),
    ...optional(
      property.parkingSpaces,
      (count) => `        <Garage type="Parking Space">${count}</Garage>`,
    ),
    ...(features.length > 0
      ? [
          "        <Features>",
          ...features.map((feature) => `          <Feature>${feature}</Feature>`),
          "        </Features>",
        ]
      : []),
    ...(warranties.length > 0
      ? [
          "        <Warranties>",
          ...warranties.map((warranty) => `          <Warranty>${warranty}</Warranty>`),
          "        </Warranties>",
        ]
      : []),
    "      </Details>",
    // O projeto não guarda rua nem número: o portal mostra só o bairro.
    '      <Location displayAddress="Neighborhood">',
    '        <Country abbreviation="BR">Brasil</Country>',
    `        <State abbreviation="${xmlEscape(location.state ?? "")}">${cdata(portal.stateName ?? "")}</State>`,
    `        <City>${cdata(location.city)}</City>`,
    `        <Neighborhood>${cdata(location.neighborhood ?? "")}</Neighborhood>`,
    `        <PostalCode>${formatPostalCode(postalCode)}</PostalCode>`,
    ...(location.point
      ? [
          `        <Latitude>${xmlEscape(location.point.latitude)}</Latitude>`,
          `        <Longitude>${xmlEscape(location.point.longitude)}</Longitude>`,
        ]
      : []),
    "      </Location>",
    "      <ContactInfo>",
    `        <Name>${cdata(identity.name)}</Name>`,
    `        <Email>${xmlEscape(identity.email ?? "")}</Email>`,
    `        <Website>${xmlEscape(new URL("/", baseUrl).href)}</Website>`,
    ...(phone ? [`        <Telephone>${xmlEscape(telephone(phone))}</Telephone>`] : []),
    "      </ContactInfo>",
    "    </Listing>",
  ].join("\n");
}

/**
 * Os anúncios do XML, um por imóvel: venda e aluguel do mesmo imóvel formam um
 * só. Só entram as ofertas sem pendência, e nenhuma enquanto faltar o e-mail do
 * site.
 */
function vrsyncListings(offers: PortalOffer[], identity: SiteIdentity, baseUrl: string): string[] {
  const ready =
    siteIssues(identity).length === 0 ? offers.filter((o) => !offerIssues(o).length) : [];
  const byProperty = new Map<string, PortalOffer[]>();
  for (const offer of ready) {
    byProperty.set(offer.propertyId, [...(byProperty.get(offer.propertyId) ?? []), offer]);
  }
  return [...byProperty.values()].flatMap((group) => listingXml(group, identity, baseUrl) ?? []);
}

/** Quantos anúncios o XML levaria com estas ofertas; o mesmo cálculo do feed. */
export const countVrsyncListings = (
  offers: PortalOffer[],
  identity: SiteIdentity,
  baseUrl: string,
): number => vrsyncListings(offers, identity, baseUrl).length;

/** Monta o XML a partir das ofertas marcadas, pelas regras de vrsyncListings. */
export function buildVrsyncFeed(
  offers: PortalOffer[],
  identity: SiteIdentity,
  baseUrl: string,
  now: Date,
): string {
  const listings = vrsyncListings(offers, identity, baseUrl);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<ListingDataFeed xmlns="${VRSYNC_NAMESPACE}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${SCHEMA_LOCATION}">`,
    "  <Header>",
    `    <Provider>${PROVIDER}</Provider>`,
    `    <Email>${xmlEscape(identity.email ?? "")}</Email>`,
    `    <ContactName>${cdata(identity.name)}</ContactName>`,
    `    <PublishDate>${publishDate(now)}</PublishDate>`,
    ...(identity.whatsapp
      ? [`    <Telephone>${xmlEscape(telephone(identity.whatsapp))}</Telephone>`]
      : []),
    "  </Header>",
    "  <Listings>",
    ...listings,
    "  </Listings>",
    "</ListingDataFeed>",
    "",
  ].join("\n");
}

/** Feed lido pela rota: as ofertas publicadas e disponíveis da seleção do portal (#398). */
export async function loadVrsyncFeed(
  db: Database,
  portalId: string,
  identity: SiteIdentity,
  baseUrl: string,
  now = new Date(),
): Promise<string> {
  return buildVrsyncFeed(await listPortalOffers(db, { portalId }), identity, baseUrl, now);
}
