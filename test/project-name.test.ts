import { createCipheriv, createHmac, hkdfSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret } from "../src/auth/email-settings.js";
import { openSearchTerm, sealSearchTerm } from "../src/auth/search-term.js";
import { loadConfig } from "../src/config.js";
import { checkFormStamp, signFormStamp } from "../src/contacts/form-guard.js";
import { signLinkToken, verifyLinkToken } from "../src/contacts/link-token.js";
import type { Database } from "../src/db/client.js";
import { PROJECT_LINK_PREFIXES } from "../src/news/trust.js";
import { EXPORT_FORMAT, IMPORT_FORMATS, LEGACY_EXPORT_FORMAT } from "../src/portability/format.js";
import { createPortalKeys } from "../src/portals/keys.js";
import { DEFAULT_REPOSITORY } from "../wizard/app.js";
import {
  AUTO_SAVED_FIELDS,
  AUTO_STORAGE_KEY,
  clearProgress,
  loadProgress,
  STORAGE_KEY,
} from "../wizard/lib/progress.js";
import { parseReleases, zipName, zipUrl } from "../wizard/lib/releases.js";
import {
  builtByAssistant,
  distZip,
  releaseDir,
  versionFromArchive,
} from "../wizard/providers/hostinger/automatic.js";

/**
 * Troca do nome do projeto (#220 e #327, ADR-015). Os identificadores novos usam
 * imobiliaria-aberta; o que um site instalado já tem com o nome antigo continua
 * valendo. Os valores fixos foram calculados com os parâmetros da 0.4.0: se um
 * desses testes falhar, um site atualizado perde dados ou links.
 */
const SECRET = "segredo-ficticio-de-teste-com-32-caracteres";
const ID = "00000000-0000-4000-8000-000000000001";
const OLD_SALT = "open-real-estate";
const NEW_SALT = "imobiliaria-aberta";

const derive = (salt: string, info: string) =>
  Buffer.from(hkdfSync("sha256", SECRET, salt, info, 32));
const hmac = (salt: string, info: string, data: string) =>
  createHmac("sha256", derive(salt, info)).update(data).digest("base64url");

/** Banco mínimo para o feed dos portais: uma linha ativa com o id ID. */
function portalDb() {
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: async () => [
      { id: ID, name: "Portais", keyId: ID, createdAt: new Date(), lastReadAt: null },
    ],
  };
  return {
    transaction: async () => undefined,
    select: () => chain,
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  } as unknown as Database;
}

/** Armazenamento do navegador em memória. */
function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

describe("dados de sites instalados antes da troca do nome", () => {
  it("lê a senha SMTP já cifrada (v1)", () => {
    const stored = "v1.BwcHBwcHBwcHBwcH.VhB75rvjiTa7NW8GuoykFA.VNh-COIezi4bUKNzSTc";
    expect(decryptSecret(stored, SECRET)).toBe("senha-ficticia");
  });

  it("aceita os links por e-mail já enviados", () => {
    const token = "2iIxM4O4-O0FdQmDpV9AHJS01IfoGrOO-j9MoJD77Fs";
    expect(verifyLinkToken(SECRET, "contact-erase", ID, token)).toBe(true);
  });

  it("aceita o formulário aberto antes da atualização", () => {
    const stamp = "1796655600000.O65senJ5CcZvD4-7E5zrnC-zTeBf4sZ5ejFa8BiaBZ4";
    expect(checkFormStamp(SECRET, stamp, new Date(1796655600000 + 60_000))).toBe(true);
  });

  it("abre o endereço de uma busca do painel feita antes da atualização", () => {
    const iv = Buffer.alloc(12, 7);
    const cipher = createCipheriv("aes-256-gcm", derive(OLD_SALT, "panel-search"), iv, {
      authTagLength: 16,
    });
    cipher.setAAD(Buffer.from(ID));
    const data = Buffer.concat([cipher.update("Maria", "utf8"), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
    expect(openSearchTerm(sealed, SECRET, ID)).toBe("Maria");
  });

  it("continua aceitando o endereço do feed que os portais já têm", async () => {
    const keys = createPortalKeys(SECRET, "https://site.exemplo.test");
    expect(await keys.verify(portalDb(), hmac(OLD_SALT, "portal-feed-key", ID))).toBe(ID);
    expect(await keys.verify(portalDb(), hmac(NEW_SALT, "portal-feed-key", ID))).toBe(ID);
    expect(await keys.verify(portalDb(), hmac("outro", "portal-feed-key", ID))).toBeNull();
  });

  it("importa as exportações com o formato antigo", () => {
    expect(LEGACY_EXPORT_FORMAT).toBe("open-real-estate/site-export");
    expect(IMPORT_FORMATS).toEqual([EXPORT_FORMAT, LEGACY_EXPORT_FORMAT]);
  });

  it("retoma a instalação salva na chave antiga do navegador e apaga a antiga", () => {
    const storage = memoryStorage({
      "open-real-estate:wizard:auto:v1": JSON.stringify({ domain: "site.exemplo.test" }),
    });
    expect(loadProgress(storage, AUTO_STORAGE_KEY, AUTO_SAVED_FIELDS)).toEqual({
      domain: "site.exemplo.test",
    });
    expect([...storage.items.keys()]).toEqual([AUTO_STORAGE_KEY]);
    // A chave nova vale sobre a antiga, e limpar apaga as duas.
    storage.items.set("open-real-estate:wizard:v1", JSON.stringify({ baseUrl: "antigo" }));
    storage.items.set(STORAGE_KEY, JSON.stringify({ baseUrl: "novo" }));
    expect(loadProgress(storage)).toEqual({ baseUrl: "novo" });
    clearProgress(storage);
    expect(storage.items.has("open-real-estate:wizard:v1")).toBe(false);
  });

  it("reconhece a versão montada com o nome antigo do ZIP e da pasta, para atualizar e voltar", () => {
    const archive = "ore-release-v0.7.0-abc123/open-real-estate-v0.7.0.zip";
    expect(versionFromArchive(archive)).toBe("v0.7.0");
    expect(builtByAssistant(archive)).toBe(true);
    // Release.json anterior à #327 (sem `zip`): todas as versões tinham o nome antigo.
    const releases = parseReleases([{ tag: "v0.7.0" }]);
    expect(zipUrl("dono/projeto", "v0.7.0", releases)).toBe(
      "https://github.com/dono/projeto/releases/download/v0.7.0/open-real-estate-v0.7.0.zip",
    );
    expect(distZip({ tag: "v0.7.0", zip: "" } as Parameters<typeof distZip>[0])).toBe(
      "open-real-estate-v0.7.0.zip",
    );
  });
});

describe("identificadores novos (#327)", () => {
  it("cifra a senha SMTP em v2, com o salt e o AAD novos", () => {
    const sealed = encryptSecret("senha-ficticia", SECRET);
    expect(sealed.startsWith("v2.")).toBe(true);
    expect(decryptSecret(sealed, SECRET)).toBe("senha-ficticia");
    // Um v2 não abre com os parâmetros do v1.
    expect(decryptSecret(`v1.${sealed.slice(3)}`, SECRET)).toBeNull();
  });

  it("assina links, selos de formulário e buscas com o salt novo", () => {
    expect(signLinkToken(SECRET, "contact-erase", ID)).toBe(
      hmac(NEW_SALT, "link-token", `contact-erase:${ID}`),
    );
    const at = new Date(1796655600000);
    expect(signFormStamp(SECRET, at)).toBe(
      `${at.getTime()}.${hmac(NEW_SALT, "form-stamp", `form-stamp:${at.getTime()}`)}`,
    );
    expect(openSearchTerm(sealSearchTerm("João", SECRET, ID), SECRET, ID)).toBe("João");
  });

  it("mostra o endereço do feed dos portais com a chave do salt novo", async () => {
    const [portal] = await createPortalKeys(SECRET, "https://site.exemplo.test").list(portalDb());
    expect(new URL(portal?.url ?? "").searchParams.get("chave")).toBe(
      hmac(NEW_SALT, "portal-feed-key", ID),
    );
  });

  it("exporta, guarda o progresso e monta a release com o nome novo", () => {
    expect(EXPORT_FORMAT).toBe("imobiliaria-aberta/site-export");
    expect(STORAGE_KEY).toBe("imobiliaria-aberta:wizard:v1");
    expect(AUTO_STORAGE_KEY).toBe("imobiliaria-aberta:wizard:auto:v1");
    expect(releaseDir("v0.8.0", "abc123")).toBe("imobiliaria-aberta-v0.8.0-abc123");
    const archive = "imobiliaria-aberta-v0.8.0-abc123/imobiliaria-aberta-v0.8.0.zip";
    expect(versionFromArchive(archive)).toBe("v0.8.0");
    expect(builtByAssistant(archive)).toBe(true);
    const releases = parseReleases([
      { tag: "v0.8.0", zip: "imobiliaria-aberta-v0.8.0.zip" },
      { tag: "v0.7.0", zip: "open-real-estate-v0.7.0.zip" },
      { tag: "v0.6.0", zip: "outro-v0.6.0.zip" },
    ]);
    expect(zipName(releases, "v0.8.0")).toBe("imobiliaria-aberta-v0.8.0.zip");
    expect(zipName(releases, "v0.7.0")).toBe("open-real-estate-v0.7.0.zip");
    // Um nome fora do padrão é ignorado.
    expect(zipName(releases, "v0.6.0")).toBe("open-real-estate-v0.6.0.zip");
  });
});

describe("nome e endereços padrão", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("usam o nome e o repositório novos", () => {
    // O env-schema também lê o process.env: um .env local não pode esconder o padrão.
    for (const name of ["SITE_NAME", "UPDATE_CHECK_URL", "UPDATE_WIZARD_URL"]) {
      vi.stubEnv(name, undefined);
    }
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: "mysql://u:p@db.exemplo.test/site",
      BASE_URL: "https://site.exemplo.test",
      AUTH_SECRET: SECRET,
    });
    expect(config.SITE_NAME).toBe("Imobiliária Aberta");
    expect(DEFAULT_REPOSITORY).toBe("angelojrp/imobiliaria-aberta");
    expect(config.UPDATE_CHECK_URL).toBe(
      "https://api.github.com/repos/angelojrp/imobiliaria-aberta/releases?per_page=20",
    );
    expect(config.UPDATE_WIZARD_URL).toBe("https://angelojrp.github.io/imobiliaria-aberta/wizard/");
    expect(PROJECT_LINK_PREFIXES).toEqual([
      "https://github.com/angelojrp/imobiliaria-aberta/",
      "https://angelojrp.github.io/imobiliaria-aberta/",
    ]);
  });
});
