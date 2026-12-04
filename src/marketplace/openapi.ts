import {
  FEED_PATH,
  FEED_RATE_LIMIT_PER_MINUTE,
  FEED_VERSION,
  Feed,
  type FeedData,
  FeedError,
} from "./contract.js";
import { TOKEN_PREFIX } from "./credentials.js";

/**
 * Documento OpenAPI 3.1 do feed do marketplace (#27), gerado dos schemas de
 * contract.ts. O arquivo em docs/api/ é a saída de `npm run feed:openapi`, e
 * test/marketplace-feed.test.ts falha se ele ficar diferente desta função.
 */

/** Exemplo fictício: venda e aluguel do mesmo apartamento, mais um terreno. */
export const FEED_EXAMPLE: FeedData = {
  version: FEED_VERSION,
  generatedAt: "2026-12-03T14:30:00.000Z",
  installationVersion: "0.3.0",
  advertiser: {
    name: "Imobiliária Exemplo",
    url: "https://imobiliaria-exemplo.test/",
    creci: "J-00000",
    whatsapp: "5573999990000",
    email: "contato@imobiliaria-exemplo.test",
  },
  offers: [
    {
      id: "6f1c2a7e-0000-4000-8000-000000000101",
      propertyId: "6f1c2a7e-0000-4000-8000-000000000001",
      url: "https://imobiliaria-exemplo.test/imoveis/6f1c2a7e-0000-4000-8000-000000000001?finalidade=sale",
      purpose: "sale",
      priceCents: 68_000_000,
      currency: "BRL",
      condoFeeCents: 65_000,
      iptu: { amountCents: 180_000, period: "year" },
      conditions: ["acceptsFinancing", "acceptsFgts", "documentsOk"],
      property: {
        type: "apartment",
        title: "Apartamento de 3 quartos perto da praia",
        description:
          "Apartamento ventilado, com varanda, suíte e duas vagas, a cinco minutos a pé da praia.",
        bedrooms: 3,
        bathrooms: 2,
        parkingSpaces: 2,
        builtArea: 92.5,
        landArea: null,
      },
      location: {
        precision: "neighborhood",
        cityCode: 2925303,
        city: "Porto Seguro",
        state: "BA",
        neighborhood: "Centro",
        reference: null,
        latitude: null,
        longitude: null,
      },
      photos: [
        {
          url: "https://imobiliaria-exemplo.test/fotos/0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c.jpg",
          position: 1,
          width: 2048,
          height: 1365,
        },
      ],
      attributes: [{ label: "Distância da praia", value: 400, unit: "m" }],
      responsible: null,
      publishedAt: "2026-11-20T13:00:00.000Z",
      availabilityCheckedAt: "2026-12-01T12:00:00.000Z",
      updatedAt: "2026-12-01T12:00:00.000Z",
    },
    {
      id: "6f1c2a7e-0000-4000-8000-000000000102",
      propertyId: "6f1c2a7e-0000-4000-8000-000000000001",
      url: "https://imobiliaria-exemplo.test/imoveis/6f1c2a7e-0000-4000-8000-000000000001?finalidade=rent",
      purpose: "rent",
      priceCents: 320_000,
      currency: "BRL",
      condoFeeCents: 65_000,
      iptu: null,
      conditions: ["furnished", "securityDeposit"],
      property: {
        type: "apartment",
        title: "Apartamento de 3 quartos perto da praia",
        description:
          "Apartamento ventilado, com varanda, suíte e duas vagas, a cinco minutos a pé da praia.",
        bedrooms: 3,
        bathrooms: 2,
        parkingSpaces: 2,
        builtArea: 92.5,
        landArea: null,
      },
      location: {
        precision: "neighborhood",
        cityCode: 2925303,
        city: "Porto Seguro",
        state: "BA",
        neighborhood: "Centro",
        reference: null,
        latitude: null,
        longitude: null,
      },
      photos: [],
      attributes: [],
      responsible: {
        name: "Corretora Exemplo",
        creci: "F-00000",
        whatsapp: "5573988880000",
      },
      publishedAt: "2026-11-25T09:00:00.000Z",
      availabilityCheckedAt: null,
      updatedAt: "2026-11-25T09:00:00.000Z",
    },
    {
      id: "6f1c2a7e-0000-4000-8000-000000000201",
      propertyId: "6f1c2a7e-0000-4000-8000-000000000002",
      url: "https://imobiliaria-exemplo.test/imoveis/6f1c2a7e-0000-4000-8000-000000000002?finalidade=sale",
      purpose: "sale",
      priceCents: 11_990_050,
      currency: "BRL",
      condoFeeCents: null,
      iptu: null,
      conditions: [],
      property: {
        type: "land",
        title: "Terreno plano com 450 m²",
        description: "",
        bedrooms: null,
        bathrooms: null,
        parkingSpaces: null,
        builtArea: null,
        landArea: 450,
      },
      location: {
        precision: "point",
        cityCode: 2925303,
        city: "Porto Seguro",
        state: "BA",
        neighborhood: "Village",
        reference: "Rua Exemplo, perto da praça",
        latitude: -16.4321,
        longitude: -39.0654,
      },
      photos: [],
      attributes: [],
      responsible: null,
      publishedAt: "2026-10-02T18:45:00.000Z",
      availabilityCheckedAt: "2026-11-30T10:15:00.000Z",
      updatedAt: "2026-11-30T10:15:00.000Z",
    },
  ],
};

const UNAUTHORIZED = {
  description:
    "Chave ausente, desconhecida ou revogada, ou conexão desligada pelo dono do site. Retire do marketplace as ofertas deste site.",
  headers: {
    "WWW-Authenticate": {
      description: 'Sempre `Bearer realm="marketplace", error="invalid_token"`.',
      schema: { type: "string" },
    },
  },
  content: {
    "application/json": { schema: FeedError, example: { error: "invalid_token" } },
  },
};

export function feedOpenApi() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Feed do marketplace — Open Real Estate",
      version: FEED_VERSION,
      description: [
        "Feed autenticado das ofertas que o dono do site autorizou divulgar (ADR-004).",
        "Cada instalação é um site próprio: o endereço do servidor é o do site.",
        `A chave começa com \`${TOKEN_PREFIX}\` e é de somente leitura. A instalação a entrega ao marketplace quando o dono aprova a conexão (redirecionamento), ou o dono a gera no painel (Marketplace) e a cola no marketplace.`,
        "Versionamento: o caminho leva o MAJOR; `version`, no corpo, leva MAJOR.MINOR. Um MINOR novo só acrescenta campos opcionais; ignore campos desconhecidos.",
        "Valores em centavos de real; datas em ISO 8601 (UTC); campos sem valor vêm `null`.",
      ].join("\n\n"),
      license: { name: "Apache-2.0", identifier: "Apache-2.0" },
    },
    servers: [
      {
        url: "https://{site}",
        variables: {
          site: { default: "imobiliaria-exemplo.test", description: "Endereço do site." },
        },
      },
    ],
    security: [{ feedKey: [] }],
    paths: {
      [FEED_PATH]: {
        get: {
          operationId: "listOffers",
          summary: "Ofertas divulgadas",
          description:
            "Todas as ofertas publicadas, disponíveis e marcadas para divulgação, numa resposta só. A oferta que deixa de aparecer foi retirada, ficou indisponível ou deixou de ser divulgada: retire-a do marketplace.",
          responses: {
            "200": {
              description: "Feed completo.",
              content: { "application/json": { schema: Feed, example: FEED_EXAMPLE } },
            },
            "401": UNAUTHORIZED,
            "429": {
              description: `Mais de ${FEED_RATE_LIMIT_PER_MINUTE} consultas por minuto com a mesma chave. Espere os segundos de \`retry-after\`.`,
            },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        feedKey: {
          type: "http",
          scheme: "bearer",
          description:
            "Chave do feed no cabeçalho `Authorization: Bearer <chave>`. Nunca é aceita na URL.",
        },
      },
    },
  };
}
