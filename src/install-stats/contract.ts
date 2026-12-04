import { type Static, Type } from "typebox";

/**
 * Contrato do envio das estatísticas anônimas da instalação (ADR-014 §6 e §8,
 * #205). Este schema é a fonte única: o envio é conferido por ele antes de sair
 * e o JSON Schema de docs/api/install-stats/ sai daqui
 * (npm run install-stats:schema).
 *
 * A lista de campos é FECHADA: um campo novo exige emendar o ADR-014 e subir o
 * MINOR do contrato. `additionalProperties: false` em todos os níveis faz o
 * teste do contrato falhar se o envio levar um campo fora da lista.
 */
export const INSTALL_STATS_VERSION = "1.0";

/** Faixas das ofertas no ar; o número exato não sai da instalação. */
export const OFFER_RANGES = ["0", "1-10", "11-50", "51+"] as const;
export type OfferRange = (typeof OFFER_RANGES)[number];

/** Forma de instalação, de INSTALL_METHOD; sem a variável, `unknown`. */
export const INSTALL_METHODS = ["automatic", "guided", "manual", "unknown"] as const;
export type InstallMethod = (typeof INSTALL_METHODS)[number];

/** INSTALL_METHOD como veio do ambiente: sem maiúsculas e espaços; valor fora da lista vira `unknown`. */
export function parseInstallMethod(value: string | undefined): InstallMethod {
  const method = (value ?? "").trim().toLowerCase();
  return (INSTALL_METHODS as readonly string[]).includes(method)
    ? (method as InstallMethod)
    : "unknown";
}

export const DATABASE_ENGINES = ["mysql", "mariadb"] as const;
export type DatabaseEngine = (typeof DATABASE_ENGINES)[number];

/** Siglas das 27 UFs, na ordem alfabética. */
export const UFS = [
  "AC",
  "AL",
  "AM",
  "AP",
  "BA",
  "CE",
  "DF",
  "ES",
  "GO",
  "MA",
  "MG",
  "MS",
  "MT",
  "PA",
  "PB",
  "PE",
  "PI",
  "PR",
  "RJ",
  "RN",
  "RO",
  "RR",
  "RS",
  "SC",
  "SE",
  "SP",
  "TO",
] as const;
export type Uf = (typeof UFS)[number];

const MajorMinor = (description: string) =>
  Type.String({ pattern: "^\\d{1,4}\\.\\d{1,4}$", description });

export const InstallStats = Type.Object(
  {
    version: Type.Literal(INSTALL_STATS_VERSION, {
      description: `Versão do contrato, MAJOR.MINOR (atual: ${INSTALL_STATS_VERSION}).`,
    }),
    installationId: Type.String({
      pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
      description:
        "UUID v4 aleatório, gerado quando o dono liga as estatísticas. Desligar apaga; ligar de novo gera outro.",
    }),
    week: Type.String({
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "Segunda-feira da semana do envio (AAAA-MM-DD, horário de Brasília).",
    }),
    app: Type.Object(
      {
        version: Type.String({
          pattern: "^\\d{1,4}\\.\\d{1,4}\\.\\d{1,6}$",
          description: "Versão do Open Real Estate (X.Y.Z).",
        }),
      },
      { additionalProperties: false },
    ),
    database: Type.Object(
      {
        engine: Type.Enum(DATABASE_ENGINES, { description: "Banco de dados." }),
        version: MajorMinor("Versão do banco, só MAJOR.MINOR."),
      },
      { additionalProperties: false },
    ),
    node: Type.Object(
      { version: MajorMinor("Versão do Node.js, só MAJOR.MINOR.") },
      { additionalProperties: false },
    ),
    installMethod: Type.Enum(INSTALL_METHODS, {
      description: "Forma de instalação (INSTALL_METHOD).",
    }),
    publishedOffers: Type.Enum(OFFER_RANGES, {
      description: "Faixa das ofertas no ar, calculada no envio.",
    }),
    features: Type.Object(
      {
        marketplace: Type.Boolean({ description: "Conexão ativa com o marketplace." }),
        portals: Type.Boolean({ description: "Feed dos portais ligado." }),
        team: Type.Boolean({ description: "Mais de uma pessoa com acesso ao painel." }),
      },
      { additionalProperties: false },
    ),
    uf: Type.Union([Type.Enum(UFS, { description: "Sigla da UF." }), Type.Null()], {
      description: "UF escolhida pelo dono numa caixa à parte; null sem a caixa marcada.",
    }),
  },
  {
    additionalProperties: false,
    description: "Corpo do POST em STATS_URL. Lista fechada de campos (ADR-014 §6).",
  },
);

export type InstallStats = Static<typeof InstallStats>;

/** Faixa de um número de ofertas no ar. */
export function offerRange(count: number): OfferRange {
  if (count <= 0) return "0";
  if (count <= 10) return "1-10";
  if (count <= 50) return "11-50";
  return "51+";
}

/** JSON Schema publicado em docs/api/install-stats/ (npm run install-stats:schema). */
export function installStatsJsonSchema() {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...JSON.parse(JSON.stringify(InstallStats)),
    title: `Estatísticas anônimas da instalação do Open Real Estate ${INSTALL_STATS_VERSION}`,
    description:
      "Corpo do POST que a instalação envia a STATS_URL, só com a escolha do dono. Gerado por npm run install-stats:schema a partir de src/install-stats/contract.ts. Lista fechada de campos (ADR-014 §6).",
  };
}
