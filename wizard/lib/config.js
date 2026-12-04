// @ts-check
// Validação dos dados que o corretor preenche e geração das variáveis de
// ambiente. Os valores gerados precisam passar no ConfigSchema da aplicação
// (src/config.ts): os testes em test/wizard-config.test.ts conferem isso.
// Sem dependências do navegador além de crypto.getRandomValues.

/** Letras e números: servem em qualquer painel e em qualquer formato de .env. */
export const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Alfabeto do INSTALL_CODE, sem caracteres que se confundem ao copiar à mão (0/O, 1/I/L). */
export const INSTALL_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Portas de SMTP autenticado aceitas pelo wizard (465 = TLS direto, 587 = STARTTLS). */
export const SMTP_PORTS = ["465", "587"];

/** Pastas públicas comuns de hospedagem: as fotos não podem ficar dentro delas. */
const PUBLIC_FOLDERS = ["public_html", "htdocs"];

// biome-ignore lint/suspicious/noControlCharactersInRegex: recusa justamente caracteres de controle.
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/**
 * @typedef {{ getRandomValues<T extends Uint8Array>(array: T): T }} RandomSource
 * @typedef {{ value: string, error?: string, warning?: string }} FieldCheck
 */

/**
 * Texto aleatório com distribuição uniforme no alfabeto (rejeita os bytes que
 * causariam viés no módulo).
 * @param {number} length
 * @param {string} alphabet
 * @param {RandomSource} [random]
 */
export function randomString(length, alphabet, random = globalThis.crypto) {
  if (alphabet.length < 2 || alphabet.length > 256) throw new Error("Alfabeto inválido.");
  const limit = 256 - (256 % alphabet.length);
  const bytes = new Uint8Array(64);
  let out = "";
  while (out.length < length) {
    random.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= limit) continue;
      out += alphabet[byte % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/** AUTH_SECRET: 48 letras e números (cerca de 285 bits). O mínimo da aplicação é 32. */
export function generateAuthSecret(random = globalThis.crypto) {
  return randomString(48, ALPHANUMERIC, random);
}

/** INSTALL_CODE no formato XXXX-XXXX-XXXX (14 caracteres; o mínimo da aplicação é 12). */
export function generateInstallCode(random = globalThis.crypto) {
  const raw = randomString(12, INSTALL_CODE_ALPHABET, random);
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
}

/**
 * Senha do usuário do banco: 24 letras e números, com pelo menos uma maiúscula,
 * uma minúscula e um número (a API de bancos da hospedagem exige as três
 * classes). Sorteia de novo até sair uma que tenha as três.
 * @param {RandomSource} [random]
 */
export function generateDatabasePassword(random = globalThis.crypto) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = randomString(24, ALPHANUMERIC, random);
    if (/[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value)) return value;
  }
  throw new Error("Não foi possível gerar a senha do banco.");
}

/**
 * Caracteres especiais da senha da caixa de e-mail: nenhum precisa de escape
 * no `.env`, na URL nem no JSON.
 */
const MAILBOX_SPECIAL = "!#%*+-=?@_";

/**
 * Senha da caixa de e-mail criada pelo caminho automático. A API de e-mail
 * exige de 8 a 50 caracteres, com maiúscula, minúscula, número e caractere
 * especial: sorteia até sair uma que tenha os quatro.
 * @param {RandomSource} [random]
 */
export function generateMailboxPassword(random = globalThis.crypto) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = randomString(24, ALPHANUMERIC + MAILBOX_SPECIAL, random);
    if (
      /[a-z]/.test(value) &&
      /[A-Z]/.test(value) &&
      /\d/.test(value) &&
      /[^A-Za-z0-9]/.test(value)
    ) {
      return value;
    }
  }
  throw new Error("Não foi possível gerar a senha da caixa de e-mail.");
}

/**
 * BASE_URL: só https, só o domínio (a aplicação exige ^https?://[^/?#]+$).
 * @param {string} input
 * @returns {FieldCheck}
 */
export function checkBaseUrl(input) {
  const text = input.trim();
  if (text === "") return { value: text, error: "Informe o endereço do site." };
  if (!/^https:\/\//i.test(text)) {
    return {
      value: text,
      error:
        "O endereço precisa começar com https://. Sem https, o acesso por passkey não funciona.",
    };
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return { value: text, error: "Endereço inválido. Exemplo: https://imobiliariaexemplo.com.br" };
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    return {
      value: text,
      error:
        "Use só o domínio ou o subdomínio, sem nada depois da barra. Exemplo: https://imobiliariaexemplo.com.br",
    };
  }
  if (!url.hostname.includes(".")) {
    return { value: text, error: "Use o domínio do site, como imobiliariaexemplo.com.br." };
  }
  return { value: url.origin };
}

/**
 * @typedef {{ dbHost: string, dbPort: string, dbName: string, dbUser: string, dbPassword: string }} DatabaseFields
 * @typedef {Partial<Record<keyof DatabaseFields, string>>} FieldMessages
 */

/**
 * @param {DatabaseFields} fields
 * @returns {{ errors: FieldMessages, warnings: FieldMessages }}
 */
export function checkDatabase(fields) {
  /** @type {FieldMessages} */
  const errors = {};
  /** @type {FieldMessages} */
  const warnings = {};
  const host = fields.dbHost.trim();
  if (host === "") errors.dbHost = "Informe o servidor do banco. Na dúvida, use 127.0.0.1.";
  else if (!HOSTNAME.test(host)) errors.dbHost = "Use um endereço como 127.0.0.1, sem espaços.";
  else if (host.toLowerCase() === "localhost") {
    warnings.dbHost =
      "Prefira 127.0.0.1: localhost pode apontar para o endereço IPv6 do servidor, que nem todo usuário do banco pode usar.";
  }
  const port = fields.dbPort.trim();
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    errors.dbPort = "A porta é um número de 1 a 65535. O padrão é 3306.";
  }
  if (fields.dbName.trim() === "") errors.dbName = "Informe o nome do banco, como o painel mostra.";
  else if (CONTROL.test(fields.dbName)) errors.dbName = "O nome tem caracteres inválidos.";
  if (fields.dbUser.trim() === "")
    errors.dbUser = "Informe o usuário do banco, como o painel mostra.";
  else if (CONTROL.test(fields.dbUser)) errors.dbUser = "O usuário tem caracteres inválidos.";
  if (fields.dbPassword === "") errors.dbPassword = "Informe a senha do usuário do banco.";
  else if (CONTROL.test(fields.dbPassword)) {
    errors.dbPassword = "A senha não pode ter quebra de linha nem tabulação.";
  }
  return { errors, warnings };
}

/**
 * DATABASE_URL com usuário, senha e nome do banco codificados: a aplicação
 * (mysql2) decodifica cada parte com decodeURIComponent.
 * @param {DatabaseFields} fields
 */
export function buildDatabaseUrl(fields) {
  const user = encodeURIComponent(fields.dbUser.trim());
  const password = encodeURIComponent(fields.dbPassword);
  const name = encodeURIComponent(fields.dbName.trim());
  return `mysql://${user}:${password}@${fields.dbHost.trim()}:${fields.dbPort.trim()}/${name}`;
}

/**
 * MEDIA_DIR: caminho absoluto. Dentro de uma pasta pública, gera aviso: as
 * fotos seriam apagadas na próxima publicação.
 * @param {string} input
 * @returns {FieldCheck}
 */
export function checkMediaDir(input) {
  let value = input.trim();
  if (value === "") return { value, error: "Informe o caminho completo da pasta." };
  if (!value.startsWith("/")) {
    return {
      value,
      error: "O caminho completo começa com /, como /home/seu-usuario/fotos-do-site.",
    };
  }
  if (CONTROL.test(value)) return { value, error: "O caminho tem caracteres inválidos." };
  const segments = value.split("/").filter(Boolean);
  if (segments.includes("..") || segments.includes(".")) {
    return { value, error: "Use o caminho completo, sem . nem .." };
  }
  if (segments.length === 0) return { value, error: "A pasta não pode ser a raiz (/)." };
  value = `/${segments.join("/")}`;
  const folder = segments.find((segment) => PUBLIC_FOLDERS.includes(segment.toLowerCase()));
  if (folder) {
    return {
      value,
      warning: `Esse caminho está dentro de ${folder}. As fotos seriam apagadas na próxima atualização do site. Crie a pasta fora dela, na pasta inicial da conta.`,
    };
  }
  return { value };
}

/**
 * @typedef {{ smtpHost: string, smtpPort: string, smtpUser: string, smtpPassword: string, smtpFrom: string }} SmtpFields
 * @typedef {Partial<Record<keyof SmtpFields, string>>} SmtpMessages
 */

/**
 * @param {SmtpFields} fields
 * @returns {SmtpMessages}
 */
export function checkSmtp(fields) {
  /** @type {SmtpMessages} */
  const errors = {};
  const host = fields.smtpHost.trim();
  if (host === "") errors.smtpHost = "Informe o servidor SMTP, como a hospedagem mostra.";
  else if (!HOSTNAME.test(host)) errors.smtpHost = "Use um endereço como smtp.seudominio.com.br.";
  if (!SMTP_PORTS.includes(fields.smtpPort)) errors.smtpPort = "Escolha a porta 465 ou 587.";
  if (fields.smtpUser.trim() === "")
    errors.smtpUser = "Informe o usuário, em geral o próprio e-mail.";
  else if (CONTROL.test(fields.smtpUser)) errors.smtpUser = "O usuário tem caracteres inválidos.";
  if (fields.smtpPassword === "") errors.smtpPassword = "Informe a senha da caixa de e-mail.";
  else if (CONTROL.test(fields.smtpPassword)) {
    errors.smtpPassword = "A senha não pode ter quebra de linha nem tabulação.";
  }
  const from = fields.smtpFrom.trim();
  if (from !== "" && (from.length < 3 || CONTROL.test(from))) {
    errors.smtpFrom = "Use um remetente como Imobiliária Exemplo <painel@seudominio.com.br>.";
  }
  return errors;
}

/**
 * @typedef {{ name: string, value: string, secret: boolean }} EnvEntry
 * @typedef {DatabaseFields & SmtpFields & { baseUrl: string, mediaDir: string, emailSkipped: boolean }} WizardData
 * @typedef {{ authSecret: string, installCode: string }} Secrets
 */

/**
 * Todas as variáveis da aplicação, na ordem em que o corretor as cria.
 * `secret` marca os valores mostrados mascarados. INSTALL_METHOD diz como o
 * site foi instalado (estatísticas anônimas, ADR-014): `guided` no passo a
 * passo, `automatic` quando o assistente grava tudo pela API da hospedagem.
 * @param {WizardData} data
 * @param {Secrets} secrets
 * @param {"guided" | "automatic"} [installMethod]
 * @returns {EnvEntry[]}
 */
export function buildEnv(data, secrets, installMethod = "guided") {
  /** @type {EnvEntry[]} */
  const entries = [
    { name: "NODE_ENV", value: "production", secret: false },
    { name: "BASE_URL", value: checkBaseUrl(data.baseUrl).value, secret: false },
    { name: "DATABASE_URL", value: buildDatabaseUrl(data), secret: true },
    { name: "MEDIA_DIR", value: checkMediaDir(data.mediaDir).value, secret: false },
    { name: "MIGRATE_ON_START", value: "true", secret: false },
    { name: "AUTH_SECRET", value: secrets.authSecret, secret: true },
    { name: "INSTALL_CODE", value: secrets.installCode, secret: false },
    { name: "INSTALL_METHOD", value: installMethod, secret: false },
  ];
  if (!data.emailSkipped) {
    const user = data.smtpUser.trim();
    entries.push(
      { name: "SMTP_HOST", value: data.smtpHost.trim(), secret: false },
      { name: "SMTP_PORT", value: data.smtpPort, secret: false },
      { name: "SMTP_USER", value: user, secret: false },
      { name: "SMTP_PASSWORD", value: data.smtpPassword, secret: true },
      { name: "SMTP_FROM", value: data.smtpFrom.trim() || user, secret: false },
    );
  }
  return entries;
}

/**
 * Valor no formato .env (o mesmo do dotenv e do util.parseEnv do Node): sem
 * aspas quando só tem caracteres seguros; senão, o primeiro tipo de aspas que
 * não aparece no valor. Aspas simples e crase não interpretam escapes; aspas
 * duplas interpretam \n, por isso só servem sem barra invertida.
 * Devolve null quando o valor não cabe em nenhum formato.
 * @param {string} value
 */
export function quoteEnvValue(value) {
  if (/^[A-Za-z0-9_./:@+,%-]*$/.test(value)) return value;
  if (/[\r\n]/.test(value)) return null;
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes("`")) return `\`${value}\``;
  if (!value.includes('"') && !value.includes("\\")) return `"${value}"`;
  return null;
}

/**
 * Conteúdo do arquivo .env. `skipped` lista as variáveis que não cabem no
 * formato e precisam ser copiadas uma a uma.
 * @param {EnvEntry[]} entries
 */
export function toDotenv(entries) {
  /** @type {string[]} */
  const skipped = [];
  const lines = [
    "# Configurações do Open Real Estate, geradas pelo assistente de instalação.",
    "# Contém senhas e chaves: use só no painel da hospedagem e apague o arquivo depois.",
  ];
  for (const entry of entries) {
    const quoted = quoteEnvValue(entry.value);
    if (quoted === null) skipped.push(entry.name);
    else lines.push(`${entry.name}=${quoted}`);
  }
  return { text: `${lines.join("\n")}\n`, skipped };
}

/**
 * Valor do DATABASE_URL com a senha escondida, para exibir na tela.
 * @param {string} url
 */
export function maskDatabaseUrl(url) {
  return url.replace(/^(mysql:\/\/[^:]*:)[^@]*(@)/, "$1••••••••$2");
}
