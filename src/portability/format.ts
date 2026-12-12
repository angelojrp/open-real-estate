import { type Static, type TSchema, Type } from "typebox";
import {
  ATTRIBUTE_VALUE_TYPES,
  COMMON_CONDITIONS,
  IPTU_PERIODS,
  LOCATION_PRECISIONS,
  OFFER_PURPOSES,
  OFFER_STATUSES,
  PROPERTY_TYPES,
  RENT_CONDITIONS,
  SALE_CONDITIONS,
} from "../catalog/model.js";
import { DEMAND_STATUSES, DEMAND_VISIBILITIES } from "../demands/model.js";
import { IMAGE_FORMATS } from "../media/images.js";
import { STORAGE_KEY_PATTERN } from "../media/storage.js";
import { APPEARANCES } from "../site/settings.js";

/**
 * Formato da exportação dos dados do site (#25, ADR-012). Estes schemas são a
 * fonte única: a exportação monta os registros por eles, a importação confere
 * cada registro com eles e o JSON Schema de docs/api/site-export/ sai daqui
 * (npm run export:schema).
 *
 * O pacote é um ZIP com:
 * - manifest.json: formato, versão e contagens;
 * - data.json: identidade, equipe, bairros, campos adicionais, imóveis (com os
 *   links de vídeo e tour desde a 1.2) e demandas (1.1);
 * - media/<chave>: os arquivos originais das imagens citadas no data.json.
 *
 * Versionamento: MAJOR.MINOR. Um campo novo e opcional sobe o MINOR, e uma
 * instalação lê qualquer MINOR do seu MAJOR (o que ela não conhece fica de
 * fora). Tirar um campo, mudar o tipo ou o sentido sobe o MAJOR, e a instalação
 * mais antiga recusa o pacote pedindo para atualizar.
 */
export const EXPORT_FORMAT = "imobiliaria-aberta/site-export";
/**
 * Formato dos pacotes exportados antes da troca do nome (#327, ADR-015): a
 * importação continua aceitando. Uma instalação anterior à #327 não reconhece
 * o formato novo.
 */
export const LEGACY_EXPORT_FORMAT = "open-real-estate/site-export";
/** Formatos que a importação aceita. */
export const IMPORT_FORMATS: readonly string[] = [EXPORT_FORMAT, LEGACY_EXPORT_FORMAT];
export const EXPORT_VERSION = "1.5";
export const EXPORT_MAJOR = 1;

/** Nomes das entradas do ZIP. */
export const MANIFEST_ENTRY = "manifest.json";
export const DATA_ENTRY = "data.json";
export const MEDIA_PREFIX = "media/";

const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const Enum = <const T extends string[]>(values: readonly [...T], description: string) =>
  Type.Enum(values, { description });
const Uuid = (description: string) => Type.String({ format: "uuid", description });
const DateTime = (description: string) => Type.String({ format: "date-time", description });
const Text = (description: string) => Type.String({ description });
const Count = (description: string) => Type.Integer({ minimum: 0, description });
const Cents = (description: string) => Type.Integer({ minimum: 0, description });

/** Caminho de uma imagem dentro do pacote: media/ e a chave do armazenamento. */
export const MEDIA_FILE_PATTERN = `^media/${STORAGE_KEY_PATTERN.slice(1)}`;

export const ExportImage = Type.Object(
  {
    file: Type.String({
      pattern: MEDIA_FILE_PATTERN,
      description: "Caminho do arquivo original no pacote (media/<uuid>.<jpg|png|webp>).",
    }),
    format: Enum(IMAGE_FORMATS, "Formato conferido pelo conteúdo: jpeg, png ou webp."),
    width: Type.Integer({ minimum: 1, description: "Largura em pixels." }),
    height: Type.Integer({ minimum: 1, description: "Altura em pixels." }),
  },
  { additionalProperties: false, description: "Imagem guardada no pacote." },
);

export const ExportSite = Type.Object(
  {
    name: Text("Nome comercial."),
    cities: Type.Array(Text("Cidade de atuação."), {
      description: "Cidades de atuação, na ordem do cabeçalho.",
    }),
    color: Text("Cor principal, #rrggbb."),
    whatsapp: Nullable(Text("WhatsApp do site, só dígitos com o DDI 55.")),
    instagram: Nullable(Text("Endereço https do Instagram.")),
    facebook: Nullable(Text("Endereço https do Facebook.")),
    youtube: Nullable(Text("Endereço https do YouTube.")),
    tagline: Nullable(Text("Chamada da página inicial.")),
    aboutText: Nullable(Text('Texto "Nossa história" da página Sobre.')),
    activeSince: Nullable(Type.Integer({ description: "Ano de início das atividades." })),
    creci: Nullable(Text("Registro no CRECI do site.")),
    email: Nullable(Text("E-mail de contato.")),
    phone: Nullable(Text("Telefone, só dígitos com o DDI 55.")),
    address: Nullable(Text("Endereço do escritório, numa linha.")),
    hours: Nullable(Text("Horário de atendimento, até 3 linhas.")),
    appearance: Enum(APPEARANCES, "Aparência do site: auto, clara ou escura."),
    defaultState: Nullable(Text("Sigla da UF padrão do formulário do imóvel.")),
    searchConsoleCode: Nullable(Text("Código de verificação do Search Console.")),
    logo: Nullable(ExportImage),
    portrait: Nullable(ExportImage),
    cover: Nullable(ExportImage),
    aboutPhoto: Nullable(ExportImage),
  },
  { additionalProperties: false, description: "Identidade do site (painel › Identidade do site)." },
);

export const ExportTeamMember = Type.Object(
  {
    id: Uuid("Identificador da pessoa, mantido na importação."),
    name: Text("Nome."),
    role: Text("Função; vazia quando não informada."),
    creci: Nullable(Text("CRECI da pessoa.")),
    whatsapp: Text("WhatsApp, só dígitos com o DDI 55."),
    instagram: Nullable(Text("Endereço https do Instagram.")),
    isPublic: Type.Boolean({ description: "Aparece na página Equipe do site." }),
    photo: Nullable(ExportImage),
  },
  {
    additionalProperties: false,
    description: "Pessoa da Equipe, na ordem da página. Sem a ligação com o acesso ao painel.",
  },
);

export const ExportNeighborhood = Type.Object(
  {
    id: Uuid("Identificador no site de origem, citado pelos imóveis."),
    cityCode: Type.Integer({ description: "Código do município no IBGE (7 dígitos)." }),
    name: Text("Nome do bairro ou localidade."),
    slug: Text("Endereço da página do bairro no site de origem (/bairros/<slug>)."),
    description: Text("Texto do corretor sobre o bairro; vazio se não escrito."),
    previousSlugs: Type.Optional(
      Type.Array(Type.String(), {
        description: "Endereços antigos do bairro, que levam ao atual. Desde a versão 1.3.",
      }),
    ),
  },
  { additionalProperties: false, description: "Bairro da lista do dono (#176)." },
);

export const ExportAttribute = Type.Object(
  {
    id: Uuid("Identificador no site de origem, citado pelos valores dos imóveis."),
    propertyType: Enum(PROPERTY_TYPES, "Tipo de imóvel a que o campo pertence."),
    label: Text("Nome do campo."),
    valueType: Enum(ATTRIBUTE_VALUE_TYPES, "Formato do valor: text ou number."),
    unit: Text("Unidade do número; vazia quando não se aplica."),
    isPublic: Type.Boolean({ description: "Aparece no anúncio do site." }),
  },
  { additionalProperties: false, description: "Campo adicional por tipo de imóvel (ADR-007)." },
);

const CONDITIONS = [...SALE_CONDITIONS, ...RENT_CONDITIONS, ...COMMON_CONDITIONS] as const;

export const ExportOffer = Type.Object(
  {
    id: Uuid("Identificador da oferta, mantido na importação."),
    purpose: Enum(
      OFFER_PURPOSES,
      "Finalidade: sale (venda), rent (aluguel) ou seasonal (temporada, desde a versão 1.5).",
    ),
    priceCents: Cents(
      "Preço em centavos de real: total na venda, mensal no aluguel, a diária mínima na temporada.",
    ),
    condoFeeCents: Nullable(Cents("Condomínio mensal em centavos.")),
    iptuCents: Nullable(Cents("IPTU em centavos, no período de iptuPeriod.")),
    iptuPeriod: Enum(IPTU_PERIODS, "Período do IPTU: month ou year."),
    conditions: Type.Object(
      Object.fromEntries(
        CONDITIONS.map((code) => [code, Type.Boolean({ description: `Condição ${code}.` })]),
      ) as Record<(typeof CONDITIONS)[number], ReturnType<typeof Type.Boolean>>,
      {
        additionalProperties: false,
        description: "Condições marcadas; só as da finalidade da oferta valem.",
      },
    ),
    status: Enum(OFFER_STATUSES, "Estado: draft, published ou withdrawn."),
    publishedAt: Nullable(DateTime("Última publicação.")),
    available: Type.Boolean({ description: "Disponível para negócio." }),
    availabilityCheckedAt: Nullable(DateTime("Última confirmação da disponibilidade.")),
    shareOnMarketplace: Type.Boolean({
      description:
        "Ponto de partida: a oferta entra nos marketplaces do site que importa. A seleção de cada conexão não vai no pacote.",
    }),
    shareOnPortals: Type.Boolean({
      description:
        "Ponto de partida: a oferta entra nos portais do site que importa. A seleção de cada portal não vai no pacote.",
    }),
    shareWithAgents: Type.Optional(
      Type.Boolean({
        description: "Liberada para agentes de IA. Desde a versão 1.4; ausente = liberada.",
      }),
    ),
    maxGuests: Type.Optional(
      Nullable(
        Type.Integer({
          minimum: 1,
          description:
            "Máximo de hóspedes da temporada. Desde a versão 1.5; null ou ausente fora da temporada.",
        }),
      ),
    ),
    minNights: Type.Optional(
      Nullable(
        Type.Integer({
          minimum: 1,
          description: "Mínimo de noites da temporada. Desde a versão 1.5; null = não informado.",
        }),
      ),
    ),
    cleaningFeeCents: Type.Optional(
      Nullable(
        Cents(
          "Taxa de limpeza da temporada em centavos. Desde a versão 1.5; null = não informada.",
        ),
      ),
    ),
    seasonalRules: Type.Optional(
      Text('"Valores e regras" da temporada. Desde a versão 1.5; vazio ou ausente = nada.'),
    ),
    createdAt: DateTime("Cadastro da oferta."),
    updatedAt: DateTime("Última alteração da oferta."),
  },
  { additionalProperties: false, description: "Oferta de venda, aluguel ou temporada do imóvel." },
);

export const ExportAttributeValue = Type.Object(
  {
    attributeId: Uuid("Campo adicional (attributes[].id)."),
    value: Type.Union([Type.String(), Type.Integer({ minimum: 0 })], {
      description: "Texto ou número inteiro, conforme o formato do campo.",
    }),
  },
  { additionalProperties: false },
);

export const ExportLocation = Type.Object(
  {
    cityCode: Nullable(Type.Integer({ description: "Código do município no IBGE." })),
    cityText: Text("Município digitado antes da lista do IBGE; vazio quando cityCode existe."),
    neighborhoodId: Nullable(Uuid("Bairro da lista (neighborhoods[].id).")),
    neighborhoodText: Text("Bairro digitado antes da lista; vazio quando neighborhoodId existe."),
    reference: Text("Referência para chegar ao imóvel; vazia se não informada."),
    latitude: Nullable(Text("Latitude em graus decimais, com ponto.")),
    longitude: Nullable(Text("Longitude em graus decimais, com ponto.")),
    postalCode: Nullable(Text("CEP com 8 dígitos, sem hífen.")),
    precision: Enum(LOCATION_PRECISIONS, "Quanto da localização o anúncio mostra."),
  },
  {
    additionalProperties: false,
    description: "Localização completa, inclusive o que o anúncio não mostra.",
  },
);

export const ExportProperty = Type.Object(
  {
    id: Uuid("Identificador do imóvel, mantido na importação (endereço /imoveis/<id>)."),
    type: Enum(PROPERTY_TYPES, "Tipo do imóvel."),
    subtype: Nullable(Text("Subtipo do tipo; null para o padrão.")),
    title: Text("Título do anúncio."),
    description: Text("Descrição do anúncio."),
    bedrooms: Nullable(Count("Quartos.")),
    bathrooms: Nullable(Count("Banheiros.")),
    parkingSpaces: Nullable(Count("Vagas de garagem.")),
    builtArea: Nullable(Type.Number({ minimum: 0, description: "Área útil ou construída, m²." })),
    landArea: Nullable(Type.Number({ minimum: 0, description: "Área do terreno, m²." })),
    location: ExportLocation,
    videoUrl: Type.Optional(
      Nullable(Text("Link do vídeo do anúncio (#173), desde a versão 1.2; null sem vídeo.")),
    ),
    tourUrl: Type.Optional(
      Nullable(Text("Link do tour 360° do anúncio (#173), desde a versão 1.2; null sem tour.")),
    ),
    seoTitle: Text("Título para o Google; vazio para o gerado."),
    seoDescription: Text("Descrição para o Google; vazia para a gerada."),
    responsibleMemberId: Nullable(Uuid("Pessoa da Equipe responsável (team[].id).")),
    createdAt: DateTime("Cadastro do imóvel."),
    updatedAt: DateTime("Última alteração do imóvel."),
    offers: Type.Array(ExportOffer, { description: "Ofertas, no máximo uma por finalidade." }),
    attributeValues: Type.Array(ExportAttributeValue, {
      description: "Valores preenchidos dos campos adicionais.",
    }),
    photos: Type.Array(ExportImage, {
      description: "Fotos na ordem da galeria; a primeira é a principal.",
    }),
  },
  { additionalProperties: false, description: "Imóvel com as ofertas, os valores e as fotos." },
);

export const ExportDemand = Type.Object(
  {
    id: Uuid("Identificador no site de origem, mantido na importação."),
    purpose: Enum(
      OFFER_PURPOSES,
      "sale (compra), rent (aluguel) ou seasonal (temporada, desde a versão 1.5).",
    ),
    propertyType: Nullable(Enum(PROPERTY_TYPES, "Tipo procurado; null = qualquer tipo.")),
    cityCode: Type.Integer({ description: "Código do município no IBGE (7 dígitos)." }),
    neighborhoodId: Nullable(
      Uuid("Bairro da lista (id em neighborhoods do pacote); null = qualquer bairro."),
    ),
    minPriceCents: Nullable(Cents("Valor mínimo em centavos (compra: total; aluguel: por mês).")),
    maxPriceCents: Nullable(Cents("Valor máximo em centavos (compra: total; aluguel: por mês).")),
    clientName: Text("Nome do cliente; vazio se não informado. Dado pessoal."),
    clientContact: Text("Telefone ou e-mail do cliente; vazio se não informado. Dado pessoal."),
    notes: Text("Observações internas; vazio se não escritas."),
    visibility: Enum(
      DEMAND_VISIBILITIES,
      "private (só no painel) ou marketplace (pode ir ao marketplace, sem os dados do cliente).",
    ),
    status: Enum(DEMAND_STATUSES, "active (ativa) ou closed (encerrada)."),
    createdAt: DateTime("Cadastro."),
    updatedAt: DateTime("Última alteração."),
    closedAt: Nullable(DateTime("Encerramento; null enquanto ativa.")),
  },
  {
    additionalProperties: false,
    description:
      "Demanda de compra ou aluguel (#28, ADR-013), desde a versão 1.1. Sem quem cadastrou: no site novo, só o dono e o assistente a veem.",
  },
);

export const ExportData = Type.Object(
  {
    site: Nullable(ExportSite),
    team: Type.Array(ExportTeamMember),
    neighborhoods: Type.Array(ExportNeighborhood),
    attributes: Type.Array(ExportAttribute),
    properties: Type.Array(ExportProperty),
    demands: Type.Optional(Type.Array(ExportDemand, { description: "Desde a versão 1.1." })),
  },
  { additionalProperties: false, description: "Conteúdo de data.json." },
);

/**
 * Casca do data.json conferida antes dos registros: cada registro é conferido
 * à parte, para um registro ruim ser pulado sem recusar o pacote.
 */
export const ExportEnvelope = Type.Object({
  site: Type.Unknown(),
  team: Type.Array(Type.Unknown()),
  neighborhoods: Type.Array(Type.Unknown()),
  attributes: Type.Array(Type.Unknown()),
  properties: Type.Array(Type.Unknown()),
  demands: Type.Optional(Type.Array(Type.Unknown())),
});

export const ExportManifest = Type.Object(
  {
    format: Type.Union([Type.Literal(EXPORT_FORMAT), Type.Literal(LEGACY_EXPORT_FORMAT)], {
      description: `Identifica o pacote: "${EXPORT_FORMAT}" (o que a exportação grava) ou o anterior, "${LEGACY_EXPORT_FORMAT}" (só lido).`,
    }),
    version: Type.String({
      pattern: "^[0-9]+\\.[0-9]+$",
      description: "Versão do formato, MAJOR.MINOR.",
    }),
    appVersion: Text("Versão da Imobiliária Aberta que exportou."),
    exportedAt: DateTime("Momento da exportação."),
    siteName: Text("Nome do site exportado."),
    counts: Type.Object(
      {
        properties: Count("Imóveis."),
        offers: Count("Ofertas."),
        photos: Count("Fotos dos imóveis."),
        team: Count("Pessoas da Equipe."),
        neighborhoods: Count("Bairros."),
        attributes: Count("Campos adicionais."),
        demands: Type.Optional(Count("Demandas (desde a versão 1.1).")),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false, description: "Conteúdo de manifest.json." },
);

export type ExportImage = Static<typeof ExportImage>;
export type ExportSite = Static<typeof ExportSite>;
export type ExportTeamMember = Static<typeof ExportTeamMember>;
export type ExportNeighborhood = Static<typeof ExportNeighborhood>;
export type ExportAttribute = Static<typeof ExportAttribute>;
export type ExportOffer = Static<typeof ExportOffer>;
export type ExportProperty = Static<typeof ExportProperty>;
export type ExportDemand = Static<typeof ExportDemand>;
export type ExportData = Static<typeof ExportData>;
export type ExportManifest = Static<typeof ExportManifest>;

/** JSON Schema publicado em docs/api/site-export/ (npm run export:schema). */
export function exportJsonSchema() {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: `Exportação da Imobiliária Aberta ${EXPORT_VERSION}`,
    description:
      "Pacote ZIP com manifest.json (Manifest), data.json (Data) e media/<chave> com as imagens. Gerado por npm run export:schema a partir de src/portability/format.ts.",
    $defs: { Manifest: ExportManifest, Data: ExportData },
  };
}
