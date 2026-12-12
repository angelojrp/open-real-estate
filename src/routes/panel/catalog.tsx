import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";
import { Type } from "typebox";
import { dateToBrasilia } from "../../agenda/model.js";
import {
  type CatalogActor,
  canCreateNeighborhoods,
  canManageProperty,
  findPropertyOwnership,
  isScoped,
  managedPropertiesFilter,
} from "../../catalog/access.js";
import {
  type AttributeWithValue,
  addOffer,
  attributesOfProperty,
  createListing,
  DuplicatePurposeError,
  findOffer,
  findProperty,
  listPortalOffers,
  listProperties,
  type PropertyWithOffers,
  propertyLocation,
  publishOffer,
  setOfferAvailability,
  setResponsibleMember,
  updateDetails,
  updateOffer,
  updateProperty,
  withdrawOffer,
} from "../../catalog/catalog.js";
import {
  attributeFieldName,
  DETAILS_FIELDS,
  DetailsBody,
  DRAFT_FIELDS,
  DraftBody,
  type FieldErrors,
  type FormValues,
  LOCATION_FIELDS,
  LocationBody,
  MEDIA_FIELDS,
  MediaBody,
  NewOfferBody,
  OfferBody,
  parseAttributeValues,
  parseDetails,
  parseDraft,
  parseLocation,
  parseMedia,
  parseOffer,
} from "../../catalog/forms.js";
import {
  COMMON_CONDITIONS,
  conditionsFor,
  formatOfferPrice,
  formatPostalCode,
  formatPriceInput,
  isOfferPurpose,
  isPropertyType,
  isSharedPurpose,
  normalizeSearchText,
  OFFER_PURPOSE_LABELS,
  type OfferPurpose,
  PROPERTY_TYPE_LABELS,
  type PropertyType,
  publicLocation,
  RENT_CONDITIONS,
  SALE_CONDITIONS,
  trimDecimal,
} from "../../catalog/model.js";
import { readNeighborhoodField } from "../../catalog/neighborhood-field.js";
import {
  legacyNeighborhoodOf,
  linkLegacyNeighborhoods,
  listNeighborhoods,
} from "../../catalog/neighborhoods.js";
import { listPhotos, photoSummaries } from "../../catalog/photos.js";
import {
  cityLabel,
  findCity,
  initialPlace,
  listCities,
  listStates,
  parseCityCode,
} from "../../catalog/places.js";
import type { Database } from "../../db/client.js";
import type { Role } from "../../db/schema.js";
import { destinationsOfOffers } from "../../destinations/overview.js";
import { listConnections } from "../../marketplace/credentials.js";
import type { MediaStorage } from "../../media/storage.js";
import { findOwner } from "../../owners/owners.js";
import { readReportLink, reportUrl } from "../../owners/report.js";
import type { PortalKeys } from "../../portals/keys.js";
import { shortCode } from "../../share/texts.js";
import type { SiteSettings } from "../../site/settings.js";
import { listTeam } from "../../site/team.js";
import {
  AttributeValueFields,
  DetailsFields,
  DraftFields,
  LocationFields,
  LocationLine,
  MediaFields,
  type PlaceOptions,
} from "../../views/catalog.js";
import {
  CsrfField,
  err,
  FORM_ERROR,
  formatDate,
  INVALID_FORM,
  Notice,
  type NoticeMessage,
  noticeFor,
  ok,
  warn,
} from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import { photoVariantUrl } from "../../views/images.js";
import { OwnerSection, ownerFormValues } from "../../views/owner.js";
import {
  Chip,
  ConfirmContent,
  PanelHead,
  PanelPage,
  type PanelShell,
  panelShell,
} from "../../views/panel.js";
import { availabilityTexts, UNAVAILABLE_CONFIRM, unavailableText } from "../../views/pending.js";
import {
  AvailabilityChip,
  isOnAir,
  isPropertyTab,
  OfferStatusChip,
  OfferTab,
  offerTabUrl,
  PROPERTY_TABS,
  PropertySteps,
  type PropertyTab,
  PropertyTabs,
  propertyTabUrl,
  ResponsibleSection,
  StepQuery,
  SummaryTab,
} from "../../views/property-tabs.js";
import { assetUrl } from "../assets.js";
import { catalogActorOf, denyBroker, panelOf } from "./context.js";
import { COPY_SCRIPT } from "./google.js";
import { connectionLabel } from "./marketplace.js";
import { ownerRoutes } from "./owner.js";
import { PHOTO_NOTICES, PHOTO_SCRIPTS, PhotosSection, photoRoutes } from "./photos.js";
import { printRoutes } from "./print.js";
import { shareRoutes } from "./share.js";

const FICHA_UNAVAILABLE =
  "Publique a oferta e confirme que está disponível antes de imprimir a ficha: o QR Code só abre um anúncio que está no ar.";

/** Avisos depois de cada ação; a URL só carrega o código, nunca o texto. */
const NOTICES: Record<string, NoticeMessage> = {
  "imovel-criado": ok("Rascunho criado. Siga os passos e, quando quiser, publique no Resumo."),
  "captacao-oferta": ok(
    "Rascunho criado, com o proprietário e o preço. Siga os passos e, quando quiser, publique no Resumo.",
  ),
  captacao: ok("Rascunho criado, com o proprietário do pedido. Informe o preço e siga os passos."),
  "imovel-salvo": ok("Dados do imóvel salvos."),
  "tipo-alterado": warn("Dados do imóvel salvos. O tipo mudou: confira os campos adicionais."),
  "localizacao-salva": ok("Localização salva."),
  "links-salvos": ok("Links de vídeo e tour salvos."),
  "oferta-criada": ok("Oferta criada em rascunho."),
  "oferta-salva": ok("Oferta salva."),
  "oferta-publicada": ok("Oferta publicada. Ela já aparece no site."),
  "oferta-incompleta": err(
    "Para publicar a oferta de temporada, informe quantos hóspedes o imóvel recebe na aba Preço e condições.",
  ),
  "oferta-retirada": ok("Oferta retirada do site. Ela continua aqui e pode ser publicada de novo."),
  "ja-publicada": warn("A oferta já estava publicada."),
  "nao-publicada": warn("A oferta não estava publicada."),
  "disponibilidade-confirmada": ok("Disponibilidade confirmada."),
  "oferta-indisponivel": ok("Oferta marcada como indisponível. Ela não aparece no site."),
  "responsavel-salvo": ok("Corretor responsável salvo."),
  "proprietario-salvo": ok("Dados do proprietário salvos."),
  "proprietario-apagado": ok("Dados do proprietário apagados."),
  "proprietario-sem-dados": warn("Este imóvel não tem dados de proprietário gravados."),
  "relatorio-gerado": ok("Link do relatório gerado. Ele vale por 30 dias."),
  "relatorio-revogado": ok("Link do relatório revogado. Ele não abre mais."),
  "nao-encontrado": err("Item não encontrado."),
  "ficha-indisponivel": err(FICHA_UNAVAILABLE),
  "divulgar-indisponivel": err(
    "Publique uma oferta e confirme que está disponível antes de divulgar: o link e as imagens levam a um anúncio que está no ar.",
  ),
  ...PHOTO_NOTICES,
};

const FORM_ERROR_PHOTOS = err("Confira as fotos enviadas.");
const DUPLICATE_PURPOSE = err(
  "O imóvel já tem uma oferta com essa finalidade. Altere a oferta existente.",
);

const TabQuery = Type.Object(
  {
    aviso: Type.Optional(Type.String({ maxLength: 40 })),
    finalidade: Type.Optional(Type.String({ maxLength: 20 })),
  },
  { additionalProperties: false },
);

const PropertyParams = Type.Object(
  { id: Type.String({ format: "uuid" }) },
  { additionalProperties: false },
);

const OfferParams = Type.Object(
  { id: Type.String({ format: "uuid" }), offerId: Type.String({ format: "uuid" }) },
  { additionalProperties: false },
);

const ResponsibleBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    memberId: Type.Union([Type.Literal(""), Type.String({ format: "uuid" })]),
  },
  { additionalProperties: false },
);

const CsrfBody = Type.Object(
  { _csrf: Type.Optional(Type.String({ maxLength: 200 })) },
  { additionalProperties: false },
);

/** Confirmação da disponibilidade; `voltar=inicio` volta à lista de pendências do Início (#156). */
const AvailabilityBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    voltar: Type.Optional(Type.Literal("inicio")),
  },
  { additionalProperties: false },
);

/** Volta ao Início depois do diálogo de confirmação, que só envia o token (#274). */
const AvailabilityQuery = Type.Object(
  { voltar: Type.Optional(Type.Literal("inicio")) },
  { additionalProperties: false },
);

/** Só os campos de texto conhecidos, para repreencher o formulário depois de um erro. */
function formValues(body: unknown, fields: readonly string[]): FormValues {
  const values: FormValues = {};
  if (typeof body !== "object" || body === null) return values;
  for (const field of fields) {
    const value = (body as Record<string, unknown>)[field];
    if (typeof value === "string") values[field] = value.slice(0, 5000);
  }
  return values;
}

const OFFER_FIELDS = [
  "purpose",
  "price",
  "condoFee",
  "iptu",
  "iptuPeriod",
  "maxGuests",
  "minNights",
  "cleaningFee",
  "seasonalRules",
  ...SALE_CONDITIONS,
  ...RENT_CONDITIONS,
  ...COMMON_CONDITIONS,
] as const;

/** Valores do formulário da oferta gravada: preço, custos e condições (#153) e hospedagem (#241). */
function offerValues(offer: PropertyWithOffers["offers"][number]): FormValues {
  const money = (cents: number | null) => (cents === null ? "" : formatPriceInput(cents));
  const values: FormValues = {
    price: formatPriceInput(offer.priceCents),
    condoFee: money(offer.condoFeeCents),
    iptu: money(offer.iptuCents),
    iptuPeriod: offer.iptuPeriod,
    maxGuests: offer.maxGuests === null ? "" : String(offer.maxGuests),
    minNights: offer.minNights === null ? "" : String(offer.minNights),
    cleaningFee: money(offer.cleaningFeeCents),
    seasonalRules: offer.seasonalRules ?? "",
  };
  for (const condition of conditionsFor(offer.purpose)) {
    if (offer[condition]) values[condition] = "1";
  }
  return values;
}

const numberValue = (value: number | null) => (value === null ? "" : String(value));
/** Área no formulário com vírgula decimal: 120.5 → "120,5". */
const areaValue = (value: number | null) => numberValue(value).replace(".", ",");

/**
 * Valores do formulário do imóvel gravado. O município ainda por confirmar
 * (#163) começa na UF padrão do site, sem município escolhido.
 */
function propertyValues(property: PropertyWithOffers, defaultState?: string): FormValues {
  return {
    type: property.type,
    subtype: property.subtype ?? "",
    title: property.title,
    description: property.description,
    seoTitle: property.seoTitle,
    seoDescription: property.seoDescription,
    bedrooms: numberValue(property.bedrooms),
    bathrooms: numberValue(property.bathrooms),
    parkingSpaces: numberValue(property.parkingSpaces),
    builtArea: areaValue(property.builtArea),
    landArea: areaValue(property.landArea),
    state: property.place?.stateCode ?? defaultState ?? "",
    cityCode: property.place ? String(property.place.ibgeCode) : "",
    neighborhoodId: property.neighborhoodId ?? "",
    // Texto digitado antes da lista de bairros (#176), ainda não ligado.
    legacyNeighborhood: property.neighborhoodId ? "" : property.neighborhood,
    reference: property.reference,
    postalCode: property.postalCode ? formatPostalCode(property.postalCode) : "",
    latitude: property.latitude === null ? "" : trimDecimal(property.latitude),
    longitude: property.longitude === null ? "" : trimDecimal(property.longitude),
    locationPrecision: property.locationPrecision,
    videoUrl: property.videoUrl ?? "",
    tourUrl: property.tourUrl ?? "",
  };
}

function attributeFormValues(attributes: readonly AttributeWithValue[]): FormValues {
  const values: FormValues = {};
  for (const attribute of attributes) {
    values[attributeFieldName(attribute.id)] =
      attribute.value === null ? "" : String(attribute.value);
  }
  return values;
}

/** O que a aba mostra além do que está gravado. */
interface TabState {
  notice?: NoticeMessage | undefined;
  /** Finalidade da oferta aberta em Preço e condições. */
  purpose?: OfferPurpose | undefined;
  /** Formulário da aba que voltou com erro (ou só para trocar a lista de municípios). */
  form?: { values: FormValues; errors: FieldErrors };
  /** Mensagens do envio de fotos que falhou. */
  photoErrors?: string[];
}

/** Filtros da lista de imóveis por situação das ofertas. */
export const LIST_FILTERS = {
  todos: { label: "Todos", match: () => true },
  publicadas: {
    label: "Publicadas",
    match: (p: PropertyWithOffers) => p.offers.some((o) => o.status === "published"),
  },
  rascunhos: {
    label: "Rascunhos",
    // O imóvel da captação (#210) nasce sem oferta: também é um rascunho.
    match: (p: PropertyWithOffers) =>
      p.offers.length === 0 || p.offers.some((o) => o.status === "draft"),
  },
  retiradas: {
    label: "Retiradas",
    match: (p: PropertyWithOffers) => p.offers.some((o) => o.status === "withdrawn"),
  },
  indisponiveis: {
    label: "Indisponíveis",
    match: (p: PropertyWithOffers) => p.offers.some((o) => !o.available),
  },
} as const;
type ListFilter = keyof typeof LIST_FILTERS;
const LIST_FILTER_KEYS = Object.keys(LIST_FILTERS) as ListFilter[];
const isListFilter = (value: string | undefined): value is ListFilter =>
  value !== undefined && value in LIST_FILTERS;

/**
 * Busca da lista (#255), sobre os imóveis que a pessoa já pode ver: cada
 * palavra está no título, no bairro ou na referência, ou é o código do anúncio.
 * Sem diferença de acento ou caixa. Os dados do proprietário não entram.
 */
function matchesSearch(property: PropertyWithOffers, search: string): boolean {
  const { neighborhood, reference } = propertyLocation(property);
  const text = normalizeSearchText([property.title, neighborhood, reference].join(" "));
  const code = shortCode(property.id).toLowerCase();
  return normalizeSearchText(search)
    .replace(/^cod(?:igo)?[. ]+(?=[0-9a-f]{8}$)/, "")
    .split(" ")
    .every((word) => text.includes(word) || word === code);
}

const CitiesQuery = Type.Object(
  { uf: Type.String({ pattern: "^[A-Z]{2}$" }) },
  { additionalProperties: false },
);

const CitiesResponse = Type.Array(
  Type.Object({ code: Type.Integer(), name: Type.String() }, { additionalProperties: false }),
);

/** Lista de municípios que muda com a UF e busca (#163), melhoria progressiva. */
const CITY_SCRIPTS = [assetUrl("/assets/municipios.js")];

/** O que se completa nas abas depois do cadastro (#253). */
const DRAFT_LATER = [
  { icon: "photo", label: "Fotos e vídeo", detail: "até 20 fotos" },
  { icon: "edit", label: "Descrição e características", detail: "quartos, vagas e área" },
  { icon: "tag", label: "Custos e condições", detail: "condomínio, IPTU, financiamento" },
  { icon: "pin", label: "Localização no anúncio", detail: "referência, CEP e mapa" },
] as const;

/** Aviso de alterações não salvas e aba atual à vista (#251), melhoria progressiva. */
const EDIT_SCRIPT = "/assets/edicao.js";

/** Aviso do imóvel cujo município antigo não casou com a lista do IBGE (#163). */
const CONFIRM_CITY = "Confirme o município";

function ConfirmCityChip(): JSX.Element {
  return (
    <Chip tone="warn" icon="alert">
      {CONFIRM_CITY}
    </Chip>
  );
}

const ListQuery = Type.Object(
  {
    aviso: Type.Optional(Type.String({ maxLength: 40 })),
    situacao: Type.Optional(Type.String({ maxLength: 20 })),
    q: Type.Optional(Type.String({ maxLength: 120 })),
  },
  { additionalProperties: false },
);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Id do imóvel na URL, lido antes da validação do schema: "absent" se a rota
 * não leva o imóvel, "invalid" se leva um valor fora do formato de UUID.
 */
function propertyIdOf(params: unknown): string | "absent" | "invalid" {
  const id = (params as { id?: unknown } | undefined)?.id;
  if (id === undefined) return "absent";
  return typeof id === "string" && UUID_PATTERN.test(id) ? id : "invalid";
}

export interface CatalogOptions {
  db: Database;
  site: SiteSettings;
  storage: MediaStorage;
  /** Endereço público do site (BASE_URL), para o QR Code da placa. */
  baseUrl?: string;
  /** AUTH_SECRET: cifra a chave do link do relatório ao proprietário (#177). */
  secret: string;
  /** Portais ligados, para dizer ao dono em quais destinos a oferta está (#400). */
  portals: PortalKeys;
}

/**
 * Cadastro do catálogo no painel (/painel/imoveis): imóveis, ofertas de venda e
 * aluguel, publicação e retirada. Dono e assistente mantêm todos os imóveis; o
 * corretor, só os que canManageProperty libera (ADR-003, #139).
 */
export const catalogRoutes: FastifyPluginAsyncTypebox<CatalogOptions> = async (
  app,
  { db, site, storage, baseUrl = "", secret, portals },
) => {
  const siteName = async () => (await site.identity()).name;
  const defaultState = async () => (await site.identity()).defaultState;

  /** UFs, os municípios da UF do formulário (#163) e os bairros da lista (#176). */
  const placesFor = async (values: FormValues, role: Role): Promise<PlaceOptions> => {
    const [states, cities, neighborhoods] = await Promise.all([
      listStates(db),
      listCities(db, values.state ?? ""),
      listNeighborhoods(db),
    ]);
    return { states, cities, neighborhoods, createNeighborhoods: canCreateNeighborhoods(role) };
  };

  /** Município do código enviado, lido do banco; undefined se não estiver na lista. */
  const cityOf = (values: FormValues) => findCity(db, parseCityCode(values.cityCode));
  const base = "/painel/imoveis";
  /** Aba do imóvel, com o aviso da última ação. */
  const tabUrl = (id: string, tab: PropertyTab, aviso: keyof typeof NOTICES) =>
    `${propertyTabUrl(id, tab)}?aviso=${aviso}`;
  /** Aba pedida pelos passos, com o aviso; `stay` é o endereço sem passo. */
  const stepUrl = (id: string, ir: string | undefined, aviso: string, stay: string) =>
    ir && isPropertyTab(ir) ? tabUrl(id, ir, aviso) : stay;
  const summaryUrl = (id: string, aviso: keyof typeof NOTICES) => tabUrl(id, "resumo", aviso);

  const send = (reply: FastifyReply, html: JSX.Element) =>
    reply.type("text/html; charset=utf-8").send(html);

  /**
   * Imóvel que o ator não mantém, ou que não existe, para quem só vê parte do
   * catálogo: 404, a mesma resposta nos dois casos, sem revelar que ele existe.
   */
  const hiddenProperty = async (reply: FastifyReply) => {
    const shell = panelShell(reply.request, reply, await siteName());
    const html = await (
      <PanelPage shell={shell} title="Imóvel não encontrado" current="imoveis">
        <PanelHead title="Imóvel não encontrado" back={{ href: base, label: "Imóveis" }} />
        <p>Este imóvel não existe ou não está entre os seus.</p>
      </PanelPage>
    );
    return reply.code(404).type("text/html; charset=utf-8").send(html);
  };

  // Checagem única do imóvel (#139), antes de ler o corpo: vale para toda rota
  // com :id deste plugin e dos registrados depois dele (ofertas, campos
  // adicionais, responsável e fotos, inclusive os arquivos). O dono e o
  // assistente seguem para a rota, que trata o imóvel inexistente como antes.
  //
  // Falha fechado: um :id fora do formato (com espaço no fim, por exemplo) não
  // pula a checagem. As rotas POST usam attachValidation e mostrariam a página
  // do imóvel com esse id, e uma colação PAD SPACE ainda acharia o imóvel.
  app.addHook("onRequest", async (request, reply) => {
    const id = propertyIdOf(request.params);
    if (id === "absent") return;
    const actor = catalogActorOf(request);
    if (!isScoped(actor)) return;
    if (id === "invalid") return hiddenProperty(reply);
    const property = await findPropertyOwnership(db, id);
    if (property && canManageProperty(actor, property)) return;
    request.log.info("catálogo: imóvel fora do escopo do corretor");
    return hiddenProperty(reply);
  });

  // ── Lista ──────────────────────────────────────────────────────────────────

  app.get("/", { schema: { querystring: ListQuery } }, async (request, reply) => {
    const actor = catalogActorOf(request);
    const [list, name, photos] = await Promise.all([
      listProperties(db, managedPropertiesFilter(actor)),
      siteName(),
      photoSummaries(db),
    ]);
    const notice = noticeFor(NOTICES, request.query.aviso);
    const filter = isListFilter(request.query.situacao) ? request.query.situacao : "todos";
    const search = (request.query.q ?? "").trim();
    const found = search === "" ? list : list.filter((item) => matchesSearch(item, search));
    const shown = found.filter((property) => LIST_FILTERS[filter].match(property));
    const listUrl = (key: ListFilter, q = "") => {
      const query = new URLSearchParams();
      if (key !== "todos") query.set("situacao", key);
      if (q !== "") query.set("q", q);
      return query.size === 0 ? base : `${base}?${query}`;
    };
    const shell = panelShell(request, reply, name);
    const html = (
      <PanelPage shell={shell} title="Imóveis" current="imoveis">
        <PanelHead title="Imóveis">
          <a class="btn btn-primary" href={`${base}/novo`}>
            <Icon name="plus" />
            Cadastrar imóvel
          </a>
        </PanelHead>
        <Notice notice={notice} />
        {list.length === 0 ? (
          <div class="empty">
            <span class="ic">
              <Icon name="house" size={28} />
            </span>
            <h2>
              {isScoped(actor) ? "Nenhum imóvel seu ainda." : "Nenhum imóvel cadastrado ainda."}
            </h2>
            <p>
              Comece pelo que você mais quer anunciar. Dá para salvar como rascunho e publicar
              depois.
            </p>
            <a class="btn btn-primary" href={`${base}/novo`}>
              <Icon name="plus" />
              Cadastrar imóvel
            </a>
          </div>
        ) : (
          <>
            <form method="get" action={base} aria-label="Buscar imóveis" class="list-search">
              {filter === "todos" ? "" : <input type="hidden" name="situacao" value={filter} />}
              <input
                type="search"
                name="q"
                value={search}
                maxlength={120}
                aria-label="Buscar por título, bairro, referência ou código"
                placeholder="Título, bairro, referência ou código"
              />
              <button type="submit" class="btn btn-secondary">
                <Icon name="search" />
                Buscar
              </button>
              {search !== "" && shown.length > 0 ? (
                <a class="btn btn-secondary" href={listUrl(filter)}>
                  Limpar busca
                </a>
              ) : (
                ""
              )}
            </form>
            <nav class="tabs" aria-label="Filtrar por situação">
              {LIST_FILTER_KEYS.map((key) => {
                const total = found.filter((property) => LIST_FILTERS[key].match(property)).length;
                const href = listUrl(key, search);
                return key === filter ? (
                  <a class="tab" href={href} aria-current="page">
                    <span>{LIST_FILTERS[key].label}</span>
                    <span class="n" safe>
                      {String(total)}
                    </span>
                  </a>
                ) : (
                  <a class="tab" href={href}>
                    <span>{LIST_FILTERS[key].label}</span>
                    <span class="n" safe>
                      {String(total)}
                    </span>
                  </a>
                );
              })}
            </nav>
            {shown.length === 0 && search !== "" ? (
              <div class="empty">
                <h2
                  safe
                >{`Nenhum imóvel para “${search}”${found.length > 0 ? " nesta situação" : ""}.`}</h2>
                <a class="btn btn-secondary" href={listUrl(filter)}>
                  Limpar busca
                </a>
              </div>
            ) : shown.length === 0 ? (
              <p class="t2">Nenhum imóvel nesta situação.</p>
            ) : (
              <ul class="box prop-list">
                {shown.map((property) => {
                  const summary = photos.get(property.id);
                  const main = summary?.main;
                  return (
                    <li class="prop-row">
                      <div class="th">
                        {main ? (
                          <img
                            src={photoVariantUrl(`${base}/${property.id}/fotos`, main, "160")}
                            width="88"
                            height="66"
                            alt=""
                            loading="lazy"
                          />
                        ) : (
                          <span class="th-empty">
                            <Icon name="photo" />
                          </span>
                        )}
                      </div>
                      <div class="stack prop-info">
                        <div class="stack prop-name">
                          <a class="prop-title" href={propertyTabUrl(property.id)} safe>
                            {property.title}
                          </a>
                          <span class="small t2" safe>
                            {[
                              PROPERTY_TYPE_LABELS[property.type],
                              property.place ? cityLabel(property.place) : property.city,
                              summary
                                ? `${summary.count} ${summary.count === 1 ? "foto" : "fotos"}`
                                : "sem fotos",
                              `alterado em ${formatDate(property.updatedAt)}`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </div>
                        {property.place ? "" : <ConfirmCityChip />}
                        {property.offers.length === 0 ? (
                          <span class="small t2">Rascunho sem oferta: falta o preço.</span>
                        ) : (
                          ""
                        )}
                        <ul class="offer-lines">
                          {property.offers.map((offer) => (
                            <li class="row">
                              <b class="small" safe>
                                {OFFER_PURPOSE_LABELS[offer.purpose]}
                              </b>
                              <span class="small num" safe>
                                {formatOfferPrice(offer.purpose, offer.priceCents)}
                              </span>
                              <OfferStatusChip status={offer.status} />
                              <AvailabilityChip available={offer.available} />
                              <span class="xs muted">
                                {offer.availabilityCheckedAt
                                  ? `confirmada em ${formatDate(offer.availabilityCheckedAt)}`
                                  : "disponibilidade nunca confirmada"}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div class="acts">
                        <a class="btn btn-secondary btn-sm" href={propertyTabUrl(property.id)}>
                          <Icon name="edit" size={18} />
                          Editar
                        </a>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </PanelPage>
    );
    return send(reply, await html);
  });

  // ── Cadastro ───────────────────────────────────────────────────────────────

  const newPage = async (
    shell: PanelShell,
    values: FormValues,
    errors: FieldErrors,
    notice?: NoticeMessage,
  ) => (
    <PanelPage shell={shell} title="Cadastrar imóvel" current="imoveis" scripts={CITY_SCRIPTS}>
      <PanelHead title="Cadastrar imóvel" back={{ href: base, label: "Imóveis" }} />
      <Notice notice={notice} />
      <div class="draft-grid">
        <form method="post" action={base} class="box pn-form">
          <CsrfField token={shell.csrf} />
          <DraftFields
            values={values}
            errors={errors}
            places={await placesFor(values, shell.role)}
          />
          <div class="row form-submit">
            <a class="btn btn-secondary draft-cancel" href={base}>
              Cancelar
            </a>
            <button type="submit" class="btn btn-primary">
              Criar rascunho e adicionar fotos
            </button>
          </div>
        </form>
        <aside class="box pn-sec" aria-labelledby="depois">
          <h2 id="depois">Depois, no rascunho</h2>
          <p class="small t2">O imóvel só aparece no site quando você publicar.</p>
          <ul class="check-list">
            {DRAFT_LATER.map((item) => (
              <li>
                <Icon name={item.icon} />
                <span>
                  <b>{item.label}</b>
                  <span class="small t2" safe>{`: ${item.detail}`}</span>
                </span>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </PanelPage>
  );

  const shellOf = async (reply: FastifyReply) => panelShell(reply.request, reply, await siteName());

  app.get("/novo", async (request, reply) => {
    const place = await initialPlace(db, catalogActorOf(request), await site.identity());
    return send(reply, await newPage(await shellOf(reply), place, {}));
  });

  // Municípios de uma UF para assets/municipios.js (#163): a lista é pública
  // (IBGE), mas a rota fica no painel, que é quem a usa.
  app.get(
    "/municipios",
    { schema: { querystring: CitiesQuery, response: { 200: CitiesResponse } } },
    async (request, reply) => {
      const list = await listCities(db, request.query.uf);
      return reply
        .header("cache-control", "private, max-age=86400")
        .send(list.map((city) => ({ code: city.ibgeCode, name: city.name })));
    },
  );

  app.post("/", { schema: { body: DraftBody }, attachValidation: true }, async (request, reply) => {
    const values = formValues(request.body, DRAFT_FIELDS);
    if (request.validationError) {
      return send(reply.code(400), await newPage(await shellOf(reply), values, {}, INVALID_FORM));
    }
    // "Atualizar municípios" sem JavaScript: só remonta a tela com a lista da UF.
    if (request.body.acao === "municipios") {
      return send(reply, await newPage(await shellOf(reply), values, {}));
    }
    const { user, memberId } = panelOf(request);
    const city = await cityOf(values);
    const area = await readNeighborhoodField(db, user.role, values, city);
    const parsed = parseDraft(area.values, city, area.neighborhood);
    if (!parsed.ok || area.errors.neighborhoodId) {
      const errors = { ...(parsed.ok ? {} : parsed.errors), ...area.errors };
      return send(reply.code(400), await newPage(await shellOf(reply), values, errors, FORM_ERROR));
    }
    const { offer } = parsed.value;
    const property = { ...parsed.value.property, neighborhoodId: await area.save() };
    // Quem cadastra fica registrado; o corretor também vira o responsável (#139).
    const id = await createListing(db, property, offer, {
      userId: user.id,
      responsibleMemberId: user.role === "broker" ? memberId : null,
    });
    request.log.info({ purpose: offer.purpose }, "catálogo: imóvel cadastrado");
    return reply.redirect(tabUrl(id, "preco", "imovel-criado"), 303);
  });

  // ── Abas do imóvel (#251) ──────────────────────────────────────────────────

  const notFound = (reply: FastifyReply) => reply.redirect(`${base}?aviso=nao-encontrado`, 303);

  /**
   * Em quais destinos está cada oferta de venda ou aluguel do imóvel (#400).
   * Os destinos são só do dono: para os outros papéis, nada é consultado.
   */
  const destinationsOf = async (role: Role, property: PropertyWithOffers) => {
    if (role !== "owner") return undefined;
    const offerIds = property.offers
      .filter((offer) => isSharedPurpose(offer.purpose))
      .map((offer) => offer.id);
    if (offerIds.length === 0) return undefined;
    const [connections, connected] = await Promise.all([listConnections(db), portals.list(db)]);
    if (connections.length + connected.length === 0) return undefined;
    const [identity, published] = await Promise.all([
      site.identity(),
      listPortalOffers(db, { offerIds }),
    ]);
    const marketplaces = connections.map((connection) => ({
      id: connection.id,
      name: connectionLabel(connection),
    }));
    return destinationsOfOffers(db, { marketplaces, portals: connected }, offerIds, {
      published,
      identity,
    });
  };

  /** Conteúdo da aba: cada uma lê do banco só o que mostra. */
  const tabContent: Record<
    PropertyTab,
    (
      property: PropertyWithOffers,
      shell: PanelShell,
      state: TabState,
      actor: CatalogActor,
    ) => Promise<JSX.Element>
  > = {
    resumo: async (property, shell) => {
      const [photos, team, destinations] = await Promise.all([
        listPhotos(db, property.id),
        listTeam(db),
        destinationsOf(shell.role, property),
      ]);
      return (
        <SummaryTab
          property={property}
          photoCount={photos.length}
          csrf={shell.csrf}
          destinations={destinations}
        >
          <ResponsibleSection property={property} team={team} role={shell.role} csrf={shell.csrf} />
        </SummaryTab>
      );
    },

    preco: async (property, shell, state) => {
      const purpose = state.purpose ?? property.offers[0]?.purpose ?? "sale";
      const offer = property.offers.find((item) => item.purpose === purpose);
      const destinations = await destinationsOf(shell.role, property);
      return (
        <OfferTab
          destinations={offer ? destinations?.get(offer.id) : undefined}
          property={property}
          purpose={purpose}
          values={state.form?.values ?? (offer ? offerValues(offer) : {})}
          errors={state.form?.errors ?? {}}
          unsaved={Boolean(state.form)}
          csrf={shell.csrf}
        />
      );
    },

    dados: async (property, shell, state) => {
      // Depois de um erro, os campos adicionais são os do tipo escolhido na tela.
      const chosen = state.form?.values.type ?? "";
      const type = isPropertyType(chosen) ? chosen : property.type;
      const attributes = await attributesOfProperty(db, property.id, type);
      const values = {
        ...attributeFormValues(attributes),
        ...(state.form?.values ?? propertyValues(property)),
      };
      const errors = state.form?.errors ?? {};
      return (
        <form
          method="post"
          action={propertyTabUrl(property.id, "dados")}
          class="box pn-form"
          data-unsaved={state.form ? "1" : ""}
          data-step
        >
          <CsrfField token={shell.csrf} />
          <DetailsFields values={values} errors={errors}>
            <details
              class="fold"
              open={attributes.some((attribute) => errors[attributeFieldName(attribute.id)])}
            >
              <summary>
                Campos adicionais
                {attributes.length > 0 ? (
                  <span class="t2" safe>{` (${attributes.length})`}</span>
                ) : (
                  ""
                )}
              </summary>
              <div class="stack">
                <p class="small t2" safe>
                  {attributes.length === 0
                    ? `Nenhum campo adicional para ${PROPERTY_TYPE_LABELS[type]}.`
                    : `Campos do tipo ${PROPERTY_TYPE_LABELS[type]}. Deixe em branco o que não se aplica.`}
                </p>
                <AttributeValueFields attributes={attributes} values={values} errors={errors} />
                {shell.role === "owner" ? (
                  <p class="small">
                    <a href={`${base}/campos`}>Configurar os campos de cada tipo</a>
                  </p>
                ) : (
                  ""
                )}
              </div>
            </details>
          </DetailsFields>
          <button type="submit" class="btn btn-primary">
            Salvar dados
          </button>
        </form>
      );
    },

    fotos: async (property, shell, state) => {
      const values = state.form?.values ?? propertyValues(property);
      return (
        <>
          <PhotosSection
            propertyId={property.id}
            photos={await listPhotos(db, property.id)}
            csrf={shell.csrf}
            errors={state.photoErrors}
          />
          <details
            class="box fold"
            open={Boolean(state.form || property.videoUrl || property.tourUrl)}
          >
            <summary>Vídeo e tour 360° (opcional)</summary>
            <form
              method="post"
              action={`${base}/${property.id}/midia`}
              class="pn-form"
              data-unsaved={state.form ? "1" : ""}
              data-step
            >
              <CsrfField token={shell.csrf} />
              <MediaFields values={values} errors={state.form?.errors ?? {}} />
              <button type="submit" class="btn btn-primary">
                Salvar links
              </button>
            </form>
          </details>
        </>
      );
    },

    localizacao: async (property, shell, state) => {
      const values = state.form?.values ?? propertyValues(property, await defaultState());
      const location = propertyLocation(property);
      return (
        <form
          method="post"
          action={propertyTabUrl(property.id, "localizacao")}
          class="box pn-form"
          data-unsaved={state.form ? "1" : ""}
          data-step
        >
          <CsrfField token={shell.csrf} />
          {location.city ? (
            <div class="small">
              <p>O anúncio mostra esta localização:</p>
              <LocationLine location={publicLocation(location)} />
            </div>
          ) : (
            <p>Localização ainda não informada.</p>
          )}
          <LocationFields
            values={values}
            errors={state.form?.errors ?? {}}
            places={await placesFor(values, shell.role)}
          />
          <button type="submit" class="btn btn-primary">
            Salvar localização
          </button>
        </form>
      );
    },

    // Única aba que lê os dados do proprietário (ADR-011).
    proprietario: async (property, shell, state, actor) => {
      const owner = await findOwner(db, actor, property.id);
      const report = await readReportLink(db, actor, property.id, secret);
      return (
        <OwnerSection
          propertyId={property.id}
          propertyTitle={property.title}
          owner={owner}
          values={state.form?.values ?? ownerFormValues(owner)}
          errors={state.form?.errors}
          unsaved={Boolean(state.form)}
          csrf={shell.csrf}
          today={dateToBrasilia(new Date()).day}
          report={
            report.state === "ok" ? { ...report, url: reportUrl(baseUrl, report.key) } : report
          }
        />
      );
    },
  };

  const TAB_SCRIPTS: Partial<Record<PropertyTab, string[]>> = {
    fotos: PHOTO_SCRIPTS,
    localizacao: CITY_SCRIPTS,
    proprietario: [assetUrl(COPY_SCRIPT)],
  };

  /** Mostra uma aba; com `state`, o formulário dela que falhou volta preenchido. */
  async function showTab(
    reply: FastifyReply,
    id: string,
    tab: PropertyTab,
    state: TabState = {},
    status = 200,
  ): Promise<FastifyReply> {
    const property = await findProperty(db, id);
    if (!property) return notFound(reply);
    const shell = await shellOf(reply);
    const safeContent = await tabContent[tab](
      property,
      shell,
      state,
      catalogActorOf(reply.request),
    );
    const html = await (
      <PanelPage
        shell={shell}
        title={`${PROPERTY_TABS[tab]} · ${property.title}`}
        current="imoveis"
        scripts={[...(TAB_SCRIPTS[tab] ?? []), assetUrl(EDIT_SCRIPT)]}
      >
        <PanelHead title={property.title} back={{ href: base, label: "Imóveis" }}>
          {property.offers.some(isOnAir) ? (
            <>
              <a class="btn btn-secondary btn-sm" href={`/imoveis/${property.id}`}>
                <Icon name="external" size={18} />
                Ver anúncio
              </a>
              <a class="btn btn-primary btn-sm" href={`${base}/${property.id}/divulgar`}>
                <Icon name="share" size={18} />
                Divulgar
              </a>
            </>
          ) : (
            ""
          )}
        </PanelHead>
        <PropertyTabs id={property.id} current={tab} />
        <Notice notice={state.notice} />
        {property.place ? (
          ""
        ) : (
          <div class="alert alert-warn" role="status" data-confirm-city>
            <Icon name="alert" />
            <span>
              <strong>{CONFIRM_CITY}.</strong>{" "}
              {property.city ? (
                <span safe>
                  {`O município “${property.city}” não foi encontrado na lista do IBGE. Escolha a UF e o município em `}
                </span>
              ) : (
                "Escolha a UF e o município em "
              )}
              <a href={propertyTabUrl(property.id, "localizacao")}>Localização</a>. Enquanto isso, o
              anúncio continua no site.
            </span>
          </div>
        )}
        {safeContent}
        <PropertySteps id={property.id} current={tab} />
      </PanelPage>
    );
    return send(reply.code(status), html);
  }

  for (const tab of Object.keys(PROPERTY_TABS) as PropertyTab[]) {
    app.get(
      tab === "resumo" ? "/:id" : `/:id/${tab}`,
      { schema: { params: PropertyParams, querystring: TabQuery } },
      async (request, reply) => {
        const { aviso, finalidade } = request.query;
        return showTab(reply, request.params.id, tab, {
          notice: noticeFor(NOTICES, aviso),
          purpose: finalidade && isOfferPurpose(finalidade) ? finalidade : undefined,
        });
      },
    );
  }

  // Dados do imóvel e campos adicionais (ADR-007), num envio só.
  app.post(
    "/:id/dados",
    {
      schema: { params: PropertyParams, querystring: StepQuery, body: DetailsBody },
      attachValidation: true,
    },
    async (request, reply) => {
      const { id } = request.params;
      const details = formValues(request.body, DETAILS_FIELDS);
      const property = await findProperty(db, id);
      if (!property) return notFound(reply);
      // Com o tipo trocado, os campos do tipo anterior são ignorados e continuam gravados.
      const type = isPropertyType(details.type ?? "") ? (details.type as PropertyType) : null;
      const attributes = await attributesOfProperty(db, id, type ?? property.type);
      const values = {
        ...details,
        ...formValues(
          request.body,
          attributes.map((attribute) => attributeFieldName(attribute.id)),
        ),
      };
      if (request.validationError) {
        return showTab(
          reply,
          id,
          "dados",
          { notice: INVALID_FORM, form: { values, errors: {} } },
          400,
        );
      }
      const parsed = parseDetails(values);
      const extra = parseAttributeValues(values, attributes);
      if (!parsed.ok || !extra.ok) {
        const errors = { ...(parsed.ok ? {} : parsed.errors), ...(extra.ok ? {} : extra.errors) };
        return showTab(reply, id, "dados", { notice: FORM_ERROR, form: { values, errors } }, 400);
      }
      if (!(await updateDetails(db, id, parsed.value, extra.value))) return notFound(reply);
      const changed = parsed.value.type !== property.type && attributes.length > 0;
      // Com o tipo trocado, a pessoa fica na aba para conferir os campos adicionais.
      if (changed) return reply.redirect(tabUrl(id, "dados", "tipo-alterado"), 303);
      const stay = tabUrl(id, "dados", "imovel-salvo");
      return reply.redirect(stepUrl(id, request.query.ir, "imovel-salvo", stay), 303);
    },
  );

  app.post(
    "/:id/localizacao",
    {
      schema: { params: PropertyParams, querystring: StepQuery, body: LocationBody },
      attachValidation: true,
    },
    async (request, reply) => {
      const { id } = request.params;
      const values = formValues(request.body, LOCATION_FIELDS);
      const again = (status: number, notice?: NoticeMessage, errors: FieldErrors = {}) =>
        showTab(reply, id, "localizacao", { notice, form: { values, errors } }, status);
      if (request.validationError) return again(400, INVALID_FORM);
      if (request.body.acao === "municipios") return again(200);
      const city = await cityOf(values);
      const area = await readNeighborhoodField(db, panelOf(request).user.role, values, city);
      const parsed = parseLocation(
        area.values,
        city,
        area.neighborhood,
        await legacyNeighborhoodOf(db, id),
      );
      if (!parsed.ok || area.errors.neighborhoodId) {
        return again(400, FORM_ERROR, { ...(parsed.ok ? {} : parsed.errors), ...area.errors });
      }
      const neighborhoodId = await area.save();
      if (!(await updateProperty(db, id, { ...parsed.value, neighborhoodId }))) {
        return notFound(reply);
      }
      // Com o município confirmado, o bairro digitado antes da lista vai para ela (#176).
      if (!neighborhoodId) await linkLegacyNeighborhoods(db);
      const stay = tabUrl(id, "localizacao", "localizacao-salva");
      return reply.redirect(stepUrl(id, request.query.ir, "localizacao-salva", stay), 303);
    },
  );

  // Links de vídeo e tour 360° (#173), na aba Fotos e vídeo.
  app.post(
    "/:id/midia",
    {
      schema: { params: PropertyParams, querystring: StepQuery, body: MediaBody },
      attachValidation: true,
    },
    async (request, reply) => {
      const { id } = request.params;
      const values = formValues(request.body, MEDIA_FIELDS);
      const parsed = request.validationError ? null : parseMedia(values);
      if (!parsed?.ok) {
        const errors = parsed ? parsed.errors : {};
        const notice = parsed ? FORM_ERROR : INVALID_FORM;
        return showTab(reply, id, "fotos", { notice, form: { values, errors } }, 400);
      }
      if (!(await updateProperty(db, id, parsed.value))) return notFound(reply);
      const stay = tabUrl(id, "fotos", "links-salvos");
      return reply.redirect(stepUrl(id, request.query.ir, "links-salvos", stay), 303);
    },
  );

  // ── Ofertas ────────────────────────────────────────────────────────────────

  const offerSavedUrl = (id: string, purpose: OfferPurpose, aviso: keyof typeof NOTICES) =>
    `${offerTabUrl(id, purpose)}&aviso=${aviso}`;

  app.post(
    "/:id/ofertas",
    {
      schema: { params: PropertyParams, querystring: StepQuery, body: NewOfferBody },
      attachValidation: true,
    },
    async (request, reply) => {
      const { id } = request.params;
      const values = formValues(request.body, OFFER_FIELDS);
      const asked = values.purpose ?? "";
      const purpose = isOfferPurpose(asked) ? asked : undefined;
      const parsed = request.validationError ? null : parseOffer(values);
      if (!parsed?.ok) {
        const errors = parsed ? parsed.errors : {};
        const notice = parsed ? FORM_ERROR : INVALID_FORM;
        return showTab(reply, id, "preco", { notice, purpose, form: { values, errors } }, 400);
      }
      try {
        if ((await addOffer(db, id, parsed.value)) === "not-found") return notFound(reply);
      } catch (error) {
        if (!(error instanceof DuplicatePurposeError)) throw error;
        // A tela só cria a oferta que falta: a existente aparece, com o aviso no topo.
        return showTab(reply, id, "preco", { notice: DUPLICATE_PURPOSE, purpose }, 400);
      }
      const stay = offerSavedUrl(id, parsed.value.purpose, "oferta-criada");
      return reply.redirect(stepUrl(id, request.query.ir, "oferta-criada", stay), 303);
    },
  );

  // Preço, custos e condições (#153) da oferta, num envio só.
  app.post(
    "/:id/ofertas/:offerId",
    {
      schema: { params: OfferParams, querystring: StepQuery, body: OfferBody },
      attachValidation: true,
    },
    async (request, reply) => {
      const { id, offerId } = request.params;
      const offer = await findOffer(db, id, offerId);
      if (!offer) return notFound(reply);
      const { purpose } = offer;
      const values = formValues(request.body, OFFER_FIELDS.slice(1));
      const parsed = request.validationError ? null : parseOffer({ ...values, purpose });
      if (!parsed?.ok) {
        const errors = parsed ? parsed.errors : {};
        const notice = parsed ? FORM_ERROR : INVALID_FORM;
        return showTab(reply, id, "preco", { notice, purpose, form: { values, errors } }, 400);
      }
      if (!(await updateOffer(db, id, offerId, parsed.value))) return notFound(reply);
      const stay = offerSavedUrl(id, purpose, "oferta-salva");
      return reply.redirect(stepUrl(id, request.query.ir, "oferta-salva", stay), 303);
    },
  );

  app.post(
    "/:id/ofertas/:offerId/publicar",
    { schema: { params: OfferParams, body: CsrfBody } },
    async (request, reply) => {
      const { id, offerId } = request.params;
      const result = await publishOffer(db, id, offerId);
      if (result === "not-found") return notFound(reply);
      // Temporada sem o máximo de hóspedes (#241): a aba que o pede, com o aviso.
      if (result === "incomplete") {
        return reply.redirect(`${offerTabUrl(id, "seasonal")}&aviso=oferta-incompleta`, 303);
      }
      if (result === "changed") request.log.info("catálogo: oferta publicada");
      return reply.redirect(
        summaryUrl(id, result === "changed" ? "oferta-publicada" : "ja-publicada"),
        303,
      );
    },
  );

  app.post(
    "/:id/ofertas/:offerId/retirar",
    { schema: { params: OfferParams, body: CsrfBody } },
    async (request, reply) => {
      const { id, offerId } = request.params;
      const result = await withdrawOffer(db, id, offerId);
      if (result === "not-found") return notFound(reply);
      if (result === "changed") request.log.info("catálogo: oferta retirada");
      return reply.redirect(
        summaryUrl(id, result === "changed" ? "oferta-retirada" : "nao-publicada"),
        303,
      );
    },
  );

  // Confirmação de "Não está mais disponível" para quem navega sem JavaScript (#274).
  app.get(
    "/:id/ofertas/:offerId/indisponivel",
    { schema: { params: OfferParams, querystring: AvailabilityQuery } },
    async (request, reply) => {
      const { id, offerId } = request.params;
      const property = await findProperty(db, id);
      const offer = property?.offers.find((item) => item.id === offerId);
      if (!property || !offer) return notFound(reply);
      const home = request.query.voltar === "inicio";
      const shell = await shellOf(reply);
      const html = (
        <PanelPage
          shell={shell}
          title={availabilityTexts(offer.purpose).title}
          current={home ? "inicio" : "imoveis"}
        >
          <ConfirmContent
            title={availabilityTexts(offer.purpose).title}
            text={unavailableText(property.title, offer.purpose)}
            action={`${base}/${id}/ofertas/${offerId}/indisponivel${home ? "?voltar=inicio" : ""}`}
            csrf={shell.csrf}
            cancelHref={home ? "/painel#pendencias" : propertyTabUrl(id)}
            confirmLabel={UNAVAILABLE_CONFIRM}
            icon="eye-off"
          />
        </PanelPage>
      );
      return send(reply, await html);
    },
  );

  for (const [path, available, notice] of [
    ["disponivel", true, "disponibilidade-confirmada"],
    ["indisponivel", false, "oferta-indisponivel"],
  ] as const) {
    app.post(
      `/:id/ofertas/:offerId/${path}`,
      { schema: { params: OfferParams, body: AvailabilityBody, querystring: AvailabilityQuery } },
      async (request, reply) => {
        const { id, offerId } = request.params;
        if (!(await setOfferAvailability(db, id, offerId, available))) return notFound(reply);
        request.log.info(`catálogo: disponibilidade ${available ? "confirmada" : "negada"}`);
        if (request.body.voltar === "inicio" || request.query.voltar === "inicio") {
          return reply.redirect(`/painel?aviso=${notice}#pendencias`, 303);
        }
        return reply.redirect(summaryUrl(id, notice), 303);
      },
    );
  }

  // ── Corretor responsável (#71) ─────────────────────────────────────────────

  // Só o dono e o assistente trocam o responsável; o corretor recebe 403 (#139).
  app.post(
    "/:id/responsavel",
    {
      schema: { params: PropertyParams, querystring: StepQuery, body: ResponsibleBody },
      onRequest: denyBroker,
    },
    async (request, reply) => {
      const memberId = request.body.memberId || null;
      const result = await setResponsibleMember(db, request.params.id, memberId);
      if (result === "not-found") return notFound(reply);
      if (result === "invalid-member") {
        return reply.redirect(summaryUrl(request.params.id, "nao-encontrado"), 303);
      }
      request.log.info("catálogo: corretor responsável salvo");
      const { id } = request.params;
      const stay = summaryUrl(id, "responsavel-salvo");
      return reply.redirect(stepUrl(id, request.query.ir, "responsavel-salvo", stay), 303);
    },
  );

  // ── Proprietário e autorização de venda (#171) ─────────────────────────────

  await app.register(ownerRoutes, {
    db,
    secret,
    rerender: (reply, id, owner, notice) =>
      showTab(
        reply,
        id,
        "proprietario",
        { notice: notice === "invalid" ? INVALID_FORM : FORM_ERROR, form: owner },
        400,
      ),
    redirectTo: (reply, id, aviso, ir) =>
      reply.redirect(stepUrl(id, ir, aviso, tabUrl(id, "proprietario", aviso)), 303),
    notFound,
    shellOf,
  });

  // ── Ficha para imprimir e QR Code da placa (#155) ──────────────────────────

  await app.register(printRoutes, {
    db,
    site,
    baseUrl,
    unavailable: (reply, id) => reply.redirect(summaryUrl(id, "ficha-indisponivel"), 303),
    notFound,
  });

  // ── Divulgar nas redes (#172) ──────────────────────────────────────────────

  await app.register(shareRoutes, {
    db,
    site,
    baseUrl,
    unavailable: (reply, id) => reply.redirect(summaryUrl(id, "divulgar-indisponivel"), 303),
    notFound,
    shellOf,
  });

  // ── Fotos ──────────────────────────────────────────────────────────────────

  await app.register(photoRoutes, {
    db,
    storage,
    rerender: (reply, id, photoErrors, status) =>
      showTab(reply, id, "fotos", { notice: FORM_ERROR_PHOTOS, photoErrors }, status),
    redirectTo: (reply, id, notice) => reply.redirect(tabUrl(id, "fotos", notice), 303),
    notFound,
    shellOf,
  });
};
