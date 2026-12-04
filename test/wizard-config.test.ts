import { parseEnv } from "node:util";
import mysql from "mysql2";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  ALPHANUMERIC,
  buildDatabaseUrl,
  buildEnv,
  checkBaseUrl,
  checkDatabase,
  checkMediaDir,
  checkSmtp,
  generateAuthSecret,
  generateDatabasePassword,
  generateInstallCode,
  INSTALL_CODE_ALPHABET,
  maskDatabaseUrl,
  quoteEnvValue,
  randomString,
  toDotenv,
} from "../wizard/lib/config.js";

// O mysql2 exporta o leitor de DATABASE_URL que a aplicação usa (createPool({ uri })).
const { ConnectionConfig } = mysql as unknown as {
  ConnectionConfig: {
    parseUrl(url: string): {
      host: string;
      port: number;
      database: string;
      user: string;
      password: string;
    };
  };
};

const SPECIAL_PASSWORDS = [
  "SenhaSimples123",
  "p@ss:w/rd?#&=+%20 ;,",
  "aspas'simples\"duplas`crase",
  "barra\\invertida\\n e % sozinho",
  "acentuação-çãõ-€-😀",
  "[colchetes]{chaves}<menor>|pipe^~!*()$",
];

function wizardData(overrides: Partial<Parameters<typeof buildEnv>[0]> = {}) {
  return {
    baseUrl: "https://imobiliariaexemplo.com.br",
    dbHost: "127.0.0.1",
    dbPort: "3306",
    dbName: "usuario_imoveis",
    dbUser: "usuario_imoveis",
    dbPassword: "SenhaExemplo123",
    mediaDir: "/home/usuario/fotos-do-site",
    emailSkipped: true,
    smtpHost: "",
    smtpPort: "587",
    smtpUser: "",
    smtpPassword: "",
    smtpFrom: "",
    ...overrides,
  };
}

function asEnv(entries: { name: string; value: string }[]): NodeJS.ProcessEnv {
  return Object.fromEntries(entries.map((entry) => [entry.name, entry.value]));
}

describe("segredos gerados no navegador", () => {
  it("usa crypto.getRandomValues", () => {
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues");
    generateAuthSecret();
    generateInstallCode();
    generateDatabasePassword();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("a senha do banco sempre tem maiúscula, minúscula e número", () => {
    // Primeira tentativa só com letras (bytes 0..51), segunda aceita qualquer caractere.
    let calls = 0;
    const random = {
      getRandomValues<T extends Uint8Array>(array: T): T {
        calls++;
        // 1ª tentativa: só "A"; depois, bytes espalhados pelas três classes.
        for (let i = 0; i < array.length; i++) array[i] = calls <= 1 ? 0 : (i * 7) % 62;
        return array;
      },
    };
    const password = generateDatabasePassword(random);
    expect(calls).toBeGreaterThan(1);
    expect(password).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/\d/);
  });

  it("gera AUTH_SECRET, INSTALL_CODE e senha do banco nos formatos esperados", () => {
    expect(generateAuthSecret()).toMatch(/^[A-Za-z0-9]{48}$/);
    expect(generateDatabasePassword()).toMatch(/^[A-Za-z0-9]{24}$/);
    const code = generateInstallCode();
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(code.length).toBeGreaterThanOrEqual(12);
  });

  it("não repete valores e usa todo o alfabeto", () => {
    const secrets = new Set(Array.from({ length: 50 }, () => generateAuthSecret()));
    expect(secrets.size).toBe(50);
    const sample = randomString(20_000, ALPHANUMERIC);
    expect(new Set(sample).size).toBe(ALPHANUMERIC.length);
    expect(new Set(randomString(5_000, INSTALL_CODE_ALPHABET)).size).toBe(
      INSTALL_CODE_ALPHABET.length,
    );
  });

  it("descarta os bytes que dariam viés", () => {
    // 62 símbolos: bytes de 248 a 255 são descartados.
    let call = 0;
    const random = {
      getRandomValues<T extends Uint8Array>(array: T): T {
        array.fill(call++ === 0 ? 255 : 0);
        return array;
      },
    };
    expect(randomString(3, ALPHANUMERIC, random)).toBe("AAA");
  });
});

describe("variáveis geradas x ConfigSchema da aplicação", () => {
  const secrets = { authSecret: generateAuthSecret(), installCode: generateInstallCode() };

  it("passam no loadConfig em produção, sem e-mail", () => {
    const entries = buildEnv(wizardData(), secrets);
    const config = loadConfig(asEnv(entries));
    expect(config).toMatchObject({
      NODE_ENV: "production",
      BASE_URL: "https://imobiliariaexemplo.com.br",
      MEDIA_DIR: "/home/usuario/fotos-do-site",
      MIGRATE_ON_START: true,
      AUTH_SECRET: secrets.authSecret,
      INSTALL_CODE: secrets.installCode,
      // Estatísticas anônimas (ADR-014): o assistente guiado se identifica.
      INSTALL_METHOD: "guided",
    });
    expect(loadConfig(asEnv(buildEnv(wizardData(), secrets, "automatic"))).INSTALL_METHOD).toBe(
      "automatic",
    );
    expect(config.SMTP_HOST).toBeUndefined();
    expect(entries.map((entry) => entry.name)).not.toContain("SMTP_HOST");
  });

  it("passam no loadConfig com o e-mail de envio", () => {
    const entries = buildEnv(
      wizardData({
        emailSkipped: false,
        smtpHost: "smtp.imobiliariaexemplo.com.br",
        smtpPort: "465",
        smtpUser: "painel@imobiliariaexemplo.com.br",
        smtpPassword: "senha 'ficticia' #1",
        smtpFrom: "",
      }),
      secrets,
    );
    const config = loadConfig(asEnv(entries));
    expect(config).toMatchObject({
      SMTP_HOST: "smtp.imobiliariaexemplo.com.br",
      SMTP_PORT: 465,
      SMTP_USER: "painel@imobiliariaexemplo.com.br",
      SMTP_PASSWORD: "senha 'ficticia' #1",
      SMTP_FROM: "painel@imobiliariaexemplo.com.br",
    });
  });

  it.each(SPECIAL_PASSWORDS)(
    "DATABASE_URL leva a senha %j sem alteração até o mysql2",
    (password) => {
      const data = wizardData({
        dbPassword: password,
        dbUser: "conta_usuário@x",
        dbName: "conta_banco-1",
      });
      expect(checkDatabase(data).errors).toEqual({});
      const entries = buildEnv(data, secrets);
      const config = loadConfig(asEnv(entries));
      const parsed = ConnectionConfig.parseUrl(config.DATABASE_URL);
      expect(parsed).toMatchObject({
        host: "127.0.0.1",
        port: 3306,
        user: "conta_usuário@x",
        password,
        database: "conta_banco-1",
      });
    },
  );

  it("monta o DATABASE_URL do roteiro de instalação", () => {
    expect(
      buildDatabaseUrl({
        dbHost: "127.0.0.1",
        dbPort: "3306",
        dbName: "banco_exemplo",
        dbUser: "usuario_exemplo",
        dbPassword: "SenhaExemplo123",
      }),
    ).toBe("mysql://usuario_exemplo:SenhaExemplo123@127.0.0.1:3306/banco_exemplo");
  });

  it("esconde só a senha do DATABASE_URL na tela", () => {
    const url = buildDatabaseUrl({
      dbHost: "127.0.0.1",
      dbPort: "3306",
      dbName: "banco",
      dbUser: "usuario",
      dbPassword: "p@ss:w/rd",
    });
    expect(maskDatabaseUrl(url)).toBe("mysql://usuario:••••••••@127.0.0.1:3306/banco");
  });
});

describe("arquivo .env", () => {
  // Com aspas simples, duplas e crase ao mesmo tempo, o valor não cabe no .env (teste abaixo).
  const ALL_QUOTES = SPECIAL_PASSWORDS[2];

  it.each([
    ...SPECIAL_PASSWORDS.filter((password) => password !== ALL_QUOTES),
    "",
    "com # cerco",
    "  espaços nas pontas  ",
    "Imobiliária Exemplo <painel@imobiliariaexemplo.com.br>",
    "só'aspas",
    "\\n literal",
  ])("guarda %j sem alteração (lido pelo util.parseEnv do Node)", (value) => {
    const quoted = quoteEnvValue(value);
    expect(quoted).not.toBeNull();
    expect(parseEnv(`VALOR=${quoted}\n`).VALOR ?? "").toBe(value);
  });

  it("não aceita quebra de linha nem valor com os três tipos de aspas e barra", () => {
    expect(quoteEnvValue("duas\nlinhas")).toBeNull();
    expect(quoteEnvValue("'`\"\\")).toBeNull();
    expect(quoteEnvValue(ALL_QUOTES ?? "")).toBeNull();
  });

  it("gera um .env que devolve todas as variáveis", () => {
    const secrets = { authSecret: generateAuthSecret(), installCode: generateInstallCode() };
    for (const password of SPECIAL_PASSWORDS.slice(0, 5)) {
      const entries = buildEnv(
        wizardData({
          dbPassword: password,
          emailSkipped: false,
          smtpHost: "smtp.imobiliariaexemplo.com.br",
          smtpPort: "587",
          smtpUser: "painel@imobiliariaexemplo.com.br",
          smtpPassword: password,
          smtpFrom: "Imobiliária Exemplo <painel@imobiliariaexemplo.com.br>",
        }),
        secrets,
      );
      const { text, skipped } = toDotenv(entries);
      const expected = asEnv(entries.filter((entry) => !skipped.includes(entry.name)));
      expect(parseEnv(text)).toEqual(expected);
      expect(skipped).toEqual(quoteEnvValue(password) === null ? ["SMTP_PASSWORD"] : []);
      expect(loadConfig(parseEnv(text)).DATABASE_URL).toBe(expected.DATABASE_URL);
    }
  });
});

describe("validação dos campos", () => {
  it.each([
    ["https://imobiliariaexemplo.com.br", "https://imobiliariaexemplo.com.br"],
    ["  https://Imobiliariaexemplo.com.br/ ", "https://imobiliariaexemplo.com.br"],
    ["https://site.imobiliariaexemplo.com.br:8443", "https://site.imobiliariaexemplo.com.br:8443"],
  ])("aceita o endereço %j como %j", (input, value) => {
    expect(checkBaseUrl(input)).toEqual({ value });
    expect(
      loadConfig(
        asEnv(
          buildEnv(wizardData({ baseUrl: input }), {
            authSecret: generateAuthSecret(),
            installCode: generateInstallCode(),
          }),
        ),
      ),
    ).toMatchObject({ BASE_URL: value });
  });

  it.each([
    ["", "Informe"],
    ["http://imobiliariaexemplo.com.br", "https://"],
    ["imobiliariaexemplo.com.br", "https://"],
    ["https://imobiliariaexemplo.com.br/site", "sem nada depois da barra"],
    ["https://imobiliariaexemplo.com.br/?a=1", "sem nada depois da barra"],
    ["https://localhost", "domínio"],
  ])("recusa o endereço %j", (input, message) => {
    expect(checkBaseUrl(input).error).toContain(message);
  });

  it("confere o banco e avisa sobre localhost", () => {
    const base = {
      dbHost: "127.0.0.1",
      dbPort: "3306",
      dbName: "banco",
      dbUser: "usuario",
      dbPassword: "senha",
    };
    expect(checkDatabase(base)).toEqual({ errors: {}, warnings: {} });
    expect(checkDatabase({ ...base, dbHost: "localhost" }).warnings.dbHost).toContain("127.0.0.1");
    const errors = checkDatabase({
      dbHost: "servidor errado",
      dbPort: "70000",
      dbName: " ",
      dbUser: "",
      dbPassword: "linha\nquebrada",
    }).errors;
    expect(Object.keys(errors).sort()).toEqual([
      "dbHost",
      "dbName",
      "dbPassword",
      "dbPort",
      "dbUser",
    ]);
  });

  it("exige caminho absoluto e avisa sobre public_html", () => {
    expect(checkMediaDir("/home/usuario/fotos-do-site/")).toEqual({
      value: "/home/usuario/fotos-do-site",
    });
    expect(checkMediaDir("fotos").error).toContain("começa com /");
    expect(checkMediaDir("/").error).toContain("raiz");
    expect(checkMediaDir("/home/usuario/../fotos").error).toBeDefined();
    const inside = checkMediaDir("/home/usuario/public_html/fotos");
    expect(inside.error).toBeUndefined();
    expect(inside.warning).toContain("public_html");
  });

  it("confere o SMTP", () => {
    const smtp = {
      smtpHost: "smtp.imobiliariaexemplo.com.br",
      smtpPort: "587",
      smtpUser: "painel@imobiliariaexemplo.com.br",
      smtpPassword: "senha",
      smtpFrom: "",
    };
    expect(checkSmtp(smtp)).toEqual({});
    expect(Object.keys(checkSmtp({ ...smtp, smtpPort: "25", smtpPassword: "" })).sort()).toEqual([
      "smtpPassword",
      "smtpPort",
    ]);
  });
});
