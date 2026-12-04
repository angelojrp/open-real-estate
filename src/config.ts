import { isAbsolute, relative, resolve } from "node:path";
import { envSchema } from "env-schema";
import { type Static, Type } from "typebox";

/**
 * Configuração da instalação, lida de variáveis de ambiente.
 * Toda variável nova entra aqui e no .env.example.
 */
export const ConfigSchema = Type.Object({
  NODE_ENV: Type.Union(
    [Type.Literal("development"), Type.Literal("test"), Type.Literal("production")],
    { default: "production" },
  ),
  HOST: Type.String({ default: "0.0.0.0" }),
  PORT: Type.Integer({ default: 3000, minimum: 1, maximum: 65535 }),
  LOG_LEVEL: Type.String({ default: "info" }),
  DATABASE_URL: Type.String({ pattern: "^mysql://" }),
  MIGRATE_ON_START: Type.Boolean({ default: true }),
  // Nome exibido antes da instalação; depois vale o nome comercial gravado pelo instalador.
  SITE_NAME: Type.String({ default: "Open Real Estate", minLength: 1, maxLength: 120 }),

  // Endereço público do site, sem barra no fim. As passkeys ficam vinculadas a este domínio.
  BASE_URL: Type.String({ pattern: "^https?://[^/?#]+$" }),
  // Segredo das sessões e do CSRF. Gere com pelo menos 32 caracteres aleatórios.
  AUTH_SECRET: Type.String({ minLength: 32 }),
  // Código que o instalador exige para criar o primeiro dono. Sem ele, o instalador fica fechado.
  INSTALL_CODE: Type.Optional(Type.String({ minLength: 12 })),
  // Proxies confiáveis para obter o IP do visitante (cabeçalho X-Forwarded-For):
  // vazio = nenhum; "true" = qualquer um; ou lista de IPs/CIDRs separados por vírgula.
  TRUST_PROXY: Type.String({ default: "" }),

  // E-mail de envio (opcional): SMTP autenticado para o link de acesso e a recuperação.
  // Porta 465 usa TLS direto; 587 exige STARTTLS. Sem os quatro valores, nada é enviado.
  SMTP_HOST: Type.Optional(Type.String({ minLength: 1 })),
  SMTP_PORT: Type.Integer({ default: 587, minimum: 1, maximum: 65535 }),
  SMTP_USER: Type.Optional(Type.String({ minLength: 1 })),
  SMTP_PASSWORD: Type.Optional(Type.String({ minLength: 1 })),
  SMTP_FROM: Type.Optional(Type.String({ minLength: 3 })),

  // Diretório gravável das fotos, fora da pasta de deploy (recriada a cada deploy).
  // Em produção, caminho absoluto obrigatório; o padrão relativo serve ao ambiente local.
  // O instalador confere se ele aceita gravação.
  MEDIA_DIR: Type.String({ default: "storage/media", minLength: 1 }),

  // Lista das versões publicadas, consultada no máximo uma vez por dia quando o dono
  // abre o painel, para avisar sobre versões novas. Vazio desliga a consulta.
  UPDATE_CHECK_URL: Type.String({
    default: "https://api.github.com/repos/angelojrp/open-real-estate/releases?per_page=20",
    pattern: "^(https://[^\\s]+)?$",
  }),

  // Feed de Novidades do projeto (ADR-014): avisos de segurança, versões e dicas no
  // painel, buscados no máximo uma vez por dia, sem nenhum dado do site. Vazio desliga.
  // Começa vazio até o serviço do projeto estar no ar.
  NEWS_FEED_URL: Type.String({ default: "", pattern: "^(https://[^\\s]+)?$" }),

  // Estatísticas anônimas da instalação (ADR-014): envio semanal, só depois da escolha
  // "Informar" do dono, com a lista fechada de campos. Vazio desliga o envio e a pergunta,
  // qualquer que seja a escolha. Começa vazio até o serviço do projeto estar no ar.
  STATS_URL: Type.String({ default: "", pattern: "^(https://[^\\s]+)?$" }),
  // Forma de instalação, gravada pelo assistente (automatic ou guided) ou pelo roteiro
  // manual (manual). Vai nas estatísticas anônimas; ausente, vazia ou com outro valor,
  // vai "unknown". Um valor errado não impede a aplicação de iniciar: é só um rótulo.
  INSTALL_METHOD: Type.Optional(Type.String()),

  // Endereço do marketplace (emissor OpenID Connect) para "Entrar com Google" (#37) e
  // para a conexão do feed por redirecionamento (#206). Vazio desliga as duas opções;
  // o acesso local (passkey e e-mail) e a chave para copiar não dependem dele.
  MARKETPLACE_URL: Type.String({ default: "", pattern: "^(https?://[^\\s?#]+)?$" }),

  // Página do assistente de atualização, aberta pelo link do aviso de versão nova.
  // O link leva só o domínio do site e a versão instalada. Vazio desliga o link.
  UPDATE_WIZARD_URL: Type.String({
    default: "https://angelojrp.github.io/open-real-estate/wizard/",
    pattern: "^(https://[^\\s?#]+)?$",
  }),
});

export type Config = Static<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = envSchema<Config>({ schema: ConfigSchema, data: env, dotenv: false });
  if (config.NODE_ENV === "production" && !config.BASE_URL.startsWith("https://")) {
    throw new Error("BASE_URL precisa usar https:// em produção.");
  }
  if (
    config.NODE_ENV === "production" &&
    config.MARKETPLACE_URL !== "" &&
    !config.MARKETPLACE_URL.startsWith("https://")
  ) {
    throw new Error("MARKETPLACE_URL precisa usar https:// em produção.");
  }
  if (config.NODE_ENV === "production") checkProductionMediaDir(config.MEDIA_DIR);
  return config;
}

/**
 * Em produção, as fotos precisam ficar fora da pasta da aplicação: cada deploy
 * recria essa pasta e apagaria os arquivos (ADR-002).
 */
function checkProductionMediaDir(dir: string): void {
  if (!isAbsolute(dir)) {
    throw new Error(
      "MEDIA_DIR precisa ser um caminho absoluto em produção, fora da pasta de deploy.",
    );
  }
  const inside = relative(process.cwd(), resolve(dir));
  if (process.cwd() !== "/" && !inside.startsWith("..") && !isAbsolute(inside)) {
    throw new Error("MEDIA_DIR não pode ficar dentro da pasta da aplicação: o deploy a recria.");
  }
}

/** Valor de trustProxy do Fastify a partir de TRUST_PROXY. */
export function trustProxySetting(value: string): boolean | string[] {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "false") return false;
  if (trimmed === "true") return true;
  return trimmed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
