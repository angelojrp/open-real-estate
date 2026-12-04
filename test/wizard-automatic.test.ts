import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { smtpConfigured } from "../src/auth/mailer.js";
import { loadConfig } from "../src/config.js";
import { start } from "../wizard/app.js";
import { AUTO_STORAGE_KEY } from "../wizard/lib/progress.js";
import { checkTarget, planLabel } from "../wizard/providers/hostinger/automatic.js";
import { ACCOUNT, API_ORIGIN, FakeHostingApi, VALID_TOKEN } from "./fixtures/fake-hosting-api.js";

const WIZARD_DIR = new URL("../wizard/", import.meta.url).pathname;
const html = readFileSync(join(WIZARD_DIR, "index.html"), "utf8");
const body = html.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "";

type El = {
  value: string;
  checked: boolean;
  hidden: boolean;
  disabled: boolean;
  textContent: string;
  href: string;
  dataset: Record<string, string>;
  click(): void;
  dispatchEvent(event: unknown): boolean;
};

const RELEASE = { repository: "angelojrp/open-real-estate", tag: "v0.2.0", dist: "dist" };

function setup({
  api = new FakeHostingApi(),
  saved,
  release = RELEASE,
}: {
  api?: FakeHostingApi;
  saved?: string | null;
  release?: Record<string, string>;
} = {}) {
  const window = new Window({ url: "https://angelojrp.github.io/open-real-estate/wizard/" });
  const { document } = window;
  if (saved) window.localStorage.setItem(AUTO_STORAGE_KEY, saved);
  document.body.innerHTML = body;
  const requests: string[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    requests.push(String(url));
    if (url === "./release.json") return { ok: true, json: async () => release };
    return api.fetch(url, init);
  });
  const wizard = start({
    document,
    storage: window.localStorage,
    fetch: fetch as unknown as typeof globalThis.fetch,
    clipboard: { writeText: async () => {} },
    now: () => new Date("2026-12-01T12:00:00Z"),
    sleep: async () => {},
  });
  if (!wizard) throw new Error("wizard não iniciou");

  const $ = (selector: string) => {
    const element = document.querySelector(selector) as unknown as El | null;
    if (!element) throw new Error(`sem ${selector}`);
    return element;
  };
  const current = () => $("[data-view]:not([hidden])").dataset.view;
  const fill = (selector: string, value: string) => {
    const input = $(selector);
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const submit = (form: string) => $(`#${form} button[type="submit"]`).click();
  const stored = () => {
    const values: string[] = [];
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i) ?? "";
        values.push(key, storage.getItem(key) ?? "");
      }
    }
    values.push(document.cookie, window.location.href);
    return values.join("\n");
  };
  return { window, document, wizard, api, requests, $, current, fill, submit, stored };
}

type W = ReturnType<typeof setup>;

async function connect(w: W, token = VALID_TOKEN) {
  await w.wizard.ready;
  w.$('[data-provider="hostinger"]').click();
  expect(w.current()).toBe("auto-welcome");
  w.$("#a-start").click();
  expect(w.current()).toBe("auto-connect");
  w.fill("#a-token", token);
  w.submit("a-connect-form");
}

function chooseOwnDomain(w: W, domain = "imobiliariaexemplo.com.br") {
  w.$('input[name="a-mode"][value="own"]').click();
  w.fill("#a-domain", domain);
  w.fill("#a-site-name", "Imobiliária Exemplo");
  w.submit("a-where-form");
}

async function installUntil(w: W, view: string) {
  w.$("#a-install").click();
  await vi.waitFor(() => expect(w.current()).toBe(view));
  if (view === "auto-install") await vi.waitFor(() => expect(w.$("#a-failure").hidden).toBe(false));
}

/** Instala do zero num domínio próprio até a tela indicada. */
async function installOwn(w: W, view = "auto-done") {
  await connect(w);
  await vi.waitFor(() => expect(w.current()).toBe("auto-where"));
  chooseOwnDomain(w);
  expect(w.current()).toBe("auto-review");
  await installUntil(w, view);
}

describe("wizard automático: instalação do zero", () => {
  it("cria site, banco, variáveis, build e https e entrega o código do /instalar", async () => {
    const w = setup();
    await installOwn(w);
    const { api } = w;
    const domain = "imobiliariaexemplo.com.br";

    // Site novo, addon, no plano com Node.js.
    expect(api.sites.find((site) => site.domain === domain)).toMatchObject({
      vhost_type: "addon",
      order_id: 1001,
    });
    // Banco criado com a senha gerada no navegador, com o prefixo da conta.
    expect(api.databases).toHaveLength(1);
    const db = api.databases[0];
    expect(db?.name).toMatch(new RegExp(`^${ACCOUNT}_ore[a-z0-9]{5}$`));
    expect(db?.password).toMatch(/^[A-Za-z0-9]{24}$/);

    // Variáveis gravadas de uma vez, válidas para a aplicação, sem SMTP.
    const env = api.envOf(domain);
    const config = loadConfig(env);
    expect(config).toMatchObject({
      NODE_ENV: "production",
      BASE_URL: `https://${domain}`,
      SITE_NAME: "Imobiliária Exemplo",
      MEDIA_DIR: `/home/${ACCOUNT}/domains/${domain}/storage/media`,
      MIGRATE_ON_START: true,
      INSTALL_METHOD: "automatic",
    });
    expect(Object.keys(env).some((key) => key.startsWith("SMTP_"))).toBe(false);
    const url = new URL(config.DATABASE_URL);
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.username).toBe(db?.name);
    expect(decodeURIComponent(url.password)).toBe(db?.password);

    // A versão vem da branch pública clonada pela hospedagem.
    const clone = api.calls.find((call) => call.path.endsWith("/git/repositories/deploy"));
    expect(clone?.body).toEqual({
      repository_url: "https://github.com/angelojrp/open-real-estate.git",
      branch: "dist",
      directory: expect.stringMatching(/^ore-release-v0\.2\.0-[a-z0-9]{6}$/),
    });
    const directory = (clone?.body as { directory?: string } | undefined)?.directory ?? "";
    const build = [...api.builds.values()][0];
    expect(build?.body).toMatchObject({
      node_version: 22,
      entry_file: "dist/server.js",
      build_script: "build",
      source_type: "archive",
      source_options: { archive_path: `${directory}/open-real-estate-v0.2.0.zip` },
    });
    expect(api.count("POST", /\/ssl\/setup$/)).toBe(1);

    // Tela "Pronto": o código é o INSTALL_CODE gravado.
    expect(w.$("#a-install-code").textContent).toBe(env.INSTALL_CODE);
    expect(w.$("#a-installer-link").href).toBe(`https://${domain}/instalar`);
    expect(w.$("#a-new-code").hidden).toBe(true);
    expect(w.$("#a-log").textContent).toContain("Extracting archive");
    expect(w.$("#a-log").textContent).not.toContain("\u001b[");
  });

  it("instala num endereço temporário gerado antes da criação, sem pedir certificado", async () => {
    const w = setup();
    await connect(w);
    await vi.waitFor(() => expect(w.current()).toBe("auto-where"));
    w.$('input[name="a-mode"][value="temp"]').click();
    w.fill("#a-site-name", "Imobiliária Exemplo");
    w.submit("a-where-form");
    // O endereço temporário já vem com certificado: a revisão não promete criar um.
    expect(w.$("#a-plan-list").textContent).toContain("já vem com certificado");
    expect(w.$("#a-plan-list").textContent).not.toContain("O certificado de segurança");
    await installUntil(w, "auto-done");
    const created = w.api.calls.find((call) => /\/onboardings$/.test(call.path));
    expect(created?.body).toEqual({ domain: "sol-azul-1.hostingersite.com" });
    expect(w.api.count("POST", /\/ssl\/setup$/)).toBe(0);
    expect(w.$("#a-installer-link").href).toBe("https://sol-azul-1.hostingersite.com/instalar");
  });

  it("o token só vai para a API do provedor e nada secreto fica no navegador", async () => {
    const w = setup();
    await installOwn(w);
    const env = w.api.envOf("imobiliariaexemplo.com.br");

    for (const url of w.requests) {
      expect(url === "./release.json" || url.startsWith(`${API_ORIGIN}/`), url).toBe(true);
    }
    for (const call of w.api.calls) {
      expect(call.authorization).toBe(`Bearer ${VALID_TOKEN}`);
      expect(call.path).not.toContain(VALID_TOKEN);
      expect(JSON.stringify(call.body ?? "")).not.toContain(VALID_TOKEN);
    }
    const secrets = [
      VALID_TOKEN,
      env.AUTH_SECRET ?? "",
      env.INSTALL_CODE ?? "",
      w.api.databases[0]?.password ?? "",
    ];
    const stored = w.stored();
    const log = w.wizard.automatic.log.join("\n");
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(10);
      expect(stored).not.toContain(secret);
      expect(log).not.toContain(secret);
    }
    // O campo da tela não guarda o token depois de conectar.
    expect(w.$("#a-token").value).toBe("");
    const saved = JSON.parse(w.window.localStorage.getItem(AUTO_STORAGE_KEY) ?? "{}");
    expect(saved).toMatchObject({ provider: "hostinger", phase: "done" });

    // Concluir exige confirmar o código e esquece o progresso e o token.
    w.$("#a-finish").click();
    expect(w.$("#e-a-code-saved").hidden).toBe(false);
    w.$("#a-code-saved").click();
    w.$("#a-finish").click();
    expect(w.current()).toBe("home");
    expect(w.window.localStorage.getItem(AUTO_STORAGE_KEY)).toBeNull();
    expect(w.wizard.automatic.hasToken).toBe(false);
  });
});

describe("wizard automático: conectar e escolher o endereço", () => {
  it("recusa token inválido sem guardar nada", async () => {
    const w = setup();
    await connect(w, "token-errado");
    await vi.waitFor(() => expect(w.$("#e-a-token").hidden).toBe(false));
    expect(w.$("#e-a-token").textContent).toContain("não foi aceita");
    expect(w.current()).toBe("auto-connect");
    expect(w.stored()).not.toContain("token-errado");
    expect(w.api.writes()).toHaveLength(0);
  });

  it("avisa a conta sem plano com Node.js", async () => {
    const api = new FakeHostingApi();
    api.orders = [{ id: 1002, status: "active", plan: { name: "hostinger_single" } }];
    const w = setup({ api });
    await connect(w);
    await vi.waitFor(() => expect(w.$("#a-no-plan").hidden).toBe(false));
    expect(w.current()).toBe("auto-connect");
  });

  it("bloqueia domínio que já tem site, sem alterar a conta", async () => {
    const w = setup();
    await connect(w);
    await vi.waitFor(() => expect(w.current()).toBe("auto-where"));
    chooseOwnDomain(w, "ocupado-exemplo.com.br");
    expect(w.current()).toBe("auto-where");
    expect(w.$("#e-a-domain").textContent).toContain("já tem um site");
    chooseOwnDomain(w, "principal-exemplo.com.br");
    expect(w.$("#e-a-domain").textContent).toContain("já tem um site");
    expect(w.api.writes()).toHaveLength(0);
  });

  it("para a instalação se o domínio ganhou um site depois da revisão", async () => {
    const w = setup();
    await connect(w);
    await vi.waitFor(() => expect(w.current()).toBe("auto-where"));
    chooseOwnDomain(w);
    // Outro site aparece no domínio entre a revisão e a instalação.
    w.api.sites.push({ ...w.api.sites[1], domain: "imobiliariaexemplo.com.br" } as never);
    await installUntil(w, "auto-install");
    expect(w.$("#a-fail-message").textContent).toContain("já tem um site");
    expect(w.$("#a-retry").textContent).toBe("Escolher outro endereço");
    expect(w.api.writes()).toHaveLength(0);
    w.$("#a-retry").click();
    expect(w.current()).toBe("auto-where");
  });

  it("volta à escolha do endereço quando a hospedagem o recusa", async () => {
    const api = new FakeHostingApi();
    const w = setup({ api });
    await connect(w);
    await vi.waitFor(() => expect(w.current()).toBe("auto-where"));
    chooseOwnDomain(w, "a.b.imobiliariaexemplo.com.br");
    const original = api.fetch;
    api.fetch = async (input, init) =>
      /onboardings$/.test(input) && init?.method === "POST"
        ? ({
            ok: false,
            status: 422,
            text: async () => JSON.stringify({ message: "Only one subdomain level is allowed." }),
          } as unknown as Response)
        : original(input, init);
    await installUntil(w, "auto-install");
    expect(w.$("#a-fail-message").textContent).toContain("recusou o endereço");
    expect(w.$("#a-retry").textContent).toBe("Escolher outro endereço");
    w.$("#a-retry").click();
    expect(w.current()).toBe("auto-where");
    expect(w.window.localStorage.getItem(AUTO_STORAGE_KEY)).toBeNull();
  });

  it("confere plano, subdomínio e nome do site", () => {
    const account = {
      plans: [
        { id: 1, label: "Business", compatible: true },
        { id: 2, label: "Single", compatible: false },
      ],
      domains: ["imobiliariaexemplo.com.br"],
      sites: [{ domain: "imobiliariaexemplo.com.br", vhost: "main" }],
    };
    const base = {
      orderId: "1",
      domainMode: "sub",
      domain: "",
      subdomain: "Imoveis",
      parent: "https://imobiliariaexemplo.com.br/",
      siteName: " Imobiliária Exemplo ",
    };
    expect(checkTarget(account, base).target).toEqual({
      orderId: 1,
      planLabel: "Business",
      domainMode: "sub",
      domain: "imoveis.imobiliariaexemplo.com.br",
      siteName: "Imobiliária Exemplo",
    });
    expect(checkTarget(account, { ...base, orderId: "2" }).errors.orderId).toContain("Node.js");
    expect(checkTarget(account, { ...base, subdomain: "www" }).errors.subdomain).toBeTruthy();
    expect(checkTarget(account, { ...base, siteName: "" }).errors.siteName).toBeTruthy();
    expect(
      checkTarget(account, { ...base, domainMode: "own", domain: "www.exemplo.com.br" }).errors
        .domain,
    ).toContain("www");
    expect(planLabel("hostinger_business_v2")).toBe("Business");
    expect(planLabel("cloud_professional")).toBe("Cloud Professional");
  });

  it("sem a branch com o ZIP, oferece só o caminho guiado", async () => {
    const w = setup({ release: { repository: "angelojrp/open-real-estate", tag: "v0.2.0" } });
    await w.wizard.ready;
    w.$('[data-provider="hostinger"]').click();
    expect(w.$("#a-unavailable").hidden).toBe(false);
    expect(w.$("#a-start").disabled).toBe(true);
    w.$("#a-guided").click();
    expect(w.current()).toBe("hosting");
    expect(w.$('[data-view="hosting"] [data-instructions]').textContent).toContain("hPanel");
  });
});

describe("wizard automático: falha, retomada e desfazer", () => {
  it("retoma do passo que falhou sem refazer os concluídos", async () => {
    const api = new FakeHostingApi();
    api.failBuilds = 1;
    const w = setup({ api });
    await installOwn(w, "auto-install");
    expect(w.$("#a-fail-message").textContent).toContain("build");
    expect(w.$('#a-progress [data-step="deploy"]').textContent).toContain("falhou");
    expect(w.$("#a-log").textContent).toContain("ETIMEDOUT");
    // A análise da hospedagem vem em HTML e vai para o registro como texto.
    const log = w.$("#a-log").textContent;
    expect(log).toContain("análise da hospedagem: O registro de pacotes não respondeu & parou.");
    expect(log).toContain("- Confira o .env.");
    expect(log).not.toMatch(/<\/?(p|code|ul|li)>|&amp;/);

    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    expect(api.count("POST", /\/onboardings$/)).toBe(1);
    expect(api.count("POST", /\/databases$/)).toBe(1);
    expect(api.count("PUT", /\/settings\/env$/)).toBe(1);
    expect(api.count("POST", /\/nodejs\/builds$/)).toBe(2);
  });

  it("orienta em português quando a hospedagem recusa a senha do banco e conclui ao tentar de novo", async () => {
    const api = new FakeHostingApi();
    api.rejectDbPasswords = 1;
    const w = setup({ api });
    await installOwn(w, "auto-install");
    expect(w.$("#a-fail-message").textContent).toContain("recusou a senha");
    expect(w.$("#a-fail-message").textContent).not.toContain("HTTP 422");
    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    expect(api.databases).toHaveLength(1);
    expect(api.databases[0]?.password).toMatch(/[a-z]/);
    expect(api.databases[0]?.password).toMatch(/[A-Z]/);
    expect(api.databases[0]?.password).toMatch(/\d/);
  });

  it("retoma numa página nova pedindo o token e gravando segredos novos", async () => {
    const api = new FakeHostingApi();
    api.failBuilds = 1;
    const first = setup({ api });
    await installOwn(first, "auto-install");
    const firstEnv = api.envOf("imobiliariaexemplo.com.br");
    const saved = first.window.localStorage.getItem(AUTO_STORAGE_KEY);

    const w = setup({ api, saved });
    await w.wizard.ready;
    expect(w.current()).toBe("home");
    expect(w.$("#resume").hidden).toBe(false);
    expect(w.$("#resume-text").textContent).toContain("imobiliariaexemplo.com.br");
    w.$("#resume-continue").click();
    expect(w.current()).toBe("auto-connect");
    expect(w.$("#a-resume-notice").hidden).toBe(false);
    w.fill("#a-token", VALID_TOKEN);
    w.submit("a-connect-form");
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));

    // Nada criado de novo; a senha do banco trocada e as variáveis regravadas.
    expect(api.count("POST", /\/onboardings$/)).toBe(1);
    expect(api.count("POST", /\/databases$/)).toBe(1);
    expect(api.count("PATCH", /\/change-password$/)).toBe(1);
    const env = api.envOf("imobiliariaexemplo.com.br");
    expect(env.INSTALL_CODE).not.toBe(firstEnv.INSTALL_CODE);
    expect(decodeURIComponent(new URL(env.DATABASE_URL ?? "").password)).toBe(
      api.databases[0]?.password,
    );
    expect(w.$("#a-install-code").textContent).toBe(env.INSTALL_CODE);
    expect(w.$("#a-new-code").hidden).toBe(false);
  });

  it("avisa que retomar uma instalação concluída troca as chaves do site", async () => {
    const api = new FakeHostingApi();
    const first = setup({ api });
    await installOwn(first);
    const saved = first.window.localStorage.getItem(AUTO_STORAGE_KEY);

    const w = setup({ api, saved });
    await w.wizard.ready;
    expect(w.$("#resume-text").textContent).toContain("já criou o acesso de dono no /instalar");
    w.$("#resume-continue").click();
    expect(w.current()).toBe("auto-connect");
    expect(w.$("#a-resume-notice-text").textContent).toContain("já terminou");
    expect(w.$("#a-resume-notice-text").textContent).toContain("troca as chaves do site");
  });

  it("numa retomada, a troca de senha que falhou é refeita antes de gravar as variáveis", async () => {
    const api = new FakeHostingApi();
    api.failBuilds = 1;
    const first = setup({ api });
    await installOwn(first, "auto-install");
    const saved = first.window.localStorage.getItem(AUTO_STORAGE_KEY);

    const original = api.fetch;
    let rejected = false;
    api.fetch = async (input, init) => {
      if (!rejected && /change-password$/.test(input)) {
        rejected = true;
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ message: "Erro simulado." }),
        } as unknown as Response;
      }
      return original(input, init);
    };
    const w = setup({ api, saved });
    await w.wizard.ready;
    w.$("#resume-continue").click();
    w.fill("#a-token", VALID_TOKEN);
    w.submit("a-connect-form");
    await vi.waitFor(() => expect(w.$("#a-failure").hidden).toBe(false));
    const putsBefore = api.count("PUT", /\/settings\/env$/);

    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    // A primeira troca foi recusada antes de chegar à API simulada; a segunda valeu.
    expect(rejected).toBe(true);
    expect(api.count("PATCH", /\/change-password$/)).toBe(1);
    expect(api.count("PUT", /\/settings\/env$/)).toBe(putsBefore + 1);
    const env = api.envOf("imobiliariaexemplo.com.br");
    expect(decodeURIComponent(new URL(env.DATABASE_URL ?? "").password)).toBe(
      api.databases[0]?.password,
    );
  });

  it("retomada antes do deploy instala a versão publicada no momento", async () => {
    const api = new FakeHostingApi();
    api.failBuilds = 1;
    const first = setup({ api });
    await installOwn(first, "auto-install");
    const saved = first.window.localStorage.getItem(AUTO_STORAGE_KEY);

    const w = setup({ api, saved, release: { ...RELEASE, tag: "v0.3.0" } });
    await w.wizard.ready;
    w.$("#resume-continue").click();
    w.fill("#a-token", VALID_TOKEN);
    w.submit("a-connect-form");
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    const clones = api.calls.filter((call) => call.path.endsWith("/git/repositories/deploy"));
    const directory = (clones.at(-1)?.body as { directory?: string } | undefined)?.directory ?? "";
    expect(clones.at(-1)?.body).toMatchObject({ branch: "dist" });
    expect(directory).toMatch(/^ore-release-v0\.3\.0-[a-z0-9]{6}$/);
    expect([...api.builds.values()].at(-1)?.body).toMatchObject({
      source_options: { archive_path: `${directory}/open-real-estate-v0.3.0.zip` },
    });
  });

  it("retomada com build começado acompanha esse build, com a versão dele", async () => {
    const api = new FakeHostingApi();
    api.holdBuilds = true;
    const first = setup({ api });
    await installOwn(first, "auto-install");
    expect(first.$("#a-fail-message").textContent).toContain("demorando");
    const saved = first.window.localStorage.getItem(AUTO_STORAGE_KEY);

    // Saiu uma versão nova enquanto a página estava fechada.
    api.holdBuilds = false;
    const w = setup({ api, saved, release: { ...RELEASE, tag: "v0.3.0" } });
    await w.wizard.ready;
    w.$("#resume-continue").click();
    w.fill("#a-token", VALID_TOKEN);
    w.submit("a-connect-form");
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    expect(api.count("POST", /\/git\/repositories\/deploy$/)).toBe(1);
    expect(api.count("POST", /\/nodejs\/builds$/)).toBe(1);
    expect(w.$("#a-log").textContent).not.toContain("Versão atualizada");
    expect(w.$("#a-log").textContent).toContain("v0.2.0 montada");
  });

  it("nova tentativa clona numa pasta nova, mesmo depois que a branch foi regravada", async () => {
    const api = new FakeHostingApi();
    api.failBuilds = 1;
    const w = setup({ api });
    await installOwn(w, "auto-install");
    api.distRewritten = true;

    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    const dirs = api.calls
      .filter((call) => call.path.endsWith("/git/repositories/deploy"))
      .map((call) => (call.body as { directory: string }).directory);
    expect(dirs).toHaveLength(2);
    expect(new Set(dirs).size).toBe(2);
    expect([...api.builds.values()].at(-1)?.body).toMatchObject({
      source_options: { archive_path: `${dirs[1]}/open-real-estate-v0.2.0.zip` },
    });
  });

  it("desfazer remove só o banco e o site criados, com confirmação", async () => {
    const api = new FakeHostingApi();
    api.failBuilds = 1;
    const w = setup({ api });
    await installOwn(w, "auto-install");
    const before = api.sites.map((site) => site.domain);

    w.$("#a-undo").click();
    expect(w.$("#a-undo-list").textContent).toContain("imobiliariaexemplo.com.br");
    w.$("#a-undo-run").click();
    expect(w.$("#e-a-undo").hidden).toBe(false);
    expect(api.count("DELETE", /./)).toBe(0);

    w.$("#a-undo-ok").click();
    w.$("#a-undo-run").click();
    await vi.waitFor(() => expect(w.$("#a-undo-result").hidden).toBe(false));
    expect(api.databases).toHaveLength(0);
    expect(api.sites.map((site) => site.domain)).toEqual(
      before.filter((domain) => domain !== "imobiliariaexemplo.com.br"),
    );
    expect(api.sites.map((site) => site.domain)).toEqual(
      expect.arrayContaining(["principal-exemplo.com.br", "ocupado-exemplo.com.br"]),
    );
    const deleted = api.calls.filter((call) => call.method === "DELETE").map((call) => call.path);
    expect(deleted).toHaveLength(2);
    expect(deleted[0]).toMatch(
      new RegExp(`^/api/hosting/v1/accounts/${ACCOUNT}/databases/${ACCOUNT}_ore`),
    );
    expect(deleted[1]).toBe("/api/hosting/v1/websites/imobiliariaexemplo.com.br");
    expect(w.window.localStorage.getItem(AUTO_STORAGE_KEY)).toBeNull();
  });

  it("desfazer nunca apaga o site principal da conta, nem quando o assistente o criou", async () => {
    const api = new FakeHostingApi();
    api.failBuilds = 1;
    api.nextVhost = "main";
    const w = setup({ api });
    await installOwn(w, "auto-install");

    w.$("#a-undo").click();
    expect(w.$("#a-undo-list").textContent).toContain("site principal");
    w.$("#a-undo-ok").click();
    w.$("#a-undo-run").click();
    await vi.waitFor(() => expect(w.$("#a-undo-result").hidden).toBe(false));
    expect(api.count("DELETE", /^\/api\/hosting\/v1\/websites\//)).toBe(0);
    expect(api.sites.some((site) => site.domain === "imobiliariaexemplo.com.br")).toBe(true);
    expect(api.databases).toHaveLength(0);
    expect(api.envOf("imobiliariaexemplo.com.br")).toEqual({});
    expect(w.$("#a-undo-results").textContent).toContain("site principal");
  });

  it("acusa erro registrado pela aplicação depois do deploy", async () => {
    const api = new FakeHostingApi();
    api.runtimeErrors = ["Falha ao conectar no banco (fictício)"];
    const w = setup({ api });
    await installOwn(w, "auto-install");
    expect(w.$("#a-fail-message").textContent).toContain("erro ao iniciar");
    expect(w.$("#a-log").textContent).toContain("Falha ao conectar no banco");
    api.runtimeErrors = [];
    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    expect(api.count("POST", /\/nodejs\/builds$/)).toBe(1);
  });

  it("o aviso de inicialização lenta da hospedagem não reprova a conferência", async () => {
    const api = new FakeHostingApi();
    api.runtimeErrors = [
      "App did not call listen() within 3 seconds. Possible causes: (1) ... (2) App is hanging at startup.",
    ];
    const w = setup({ api });
    await installOwn(w);
    expect(w.$("#a-log").textContent).toContain(
      "aviso da hospedagem (a aplicação demorou a iniciar)",
    );
  });

  it("a nova tentativa da conferência só considera erros registrados depois", async () => {
    const api = new FakeHostingApi();
    api.runtimeErrors = ["Falha ao conectar no banco (fictício)"];
    const w = setup({ api });
    await installOwn(w, "auto-install");

    // Erro novo, depois do que já foi mostrado: reprova de novo.
    api.runtimeLog.push({
      timestamp: "2026-12-01T12:00:09Z",
      level: "ERROR",
      message: "Tabela ausente (fictício)",
    });
    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.$("#a-log").textContent).toContain("Tabela ausente"));
    await vi.waitFor(() => expect(w.$("#a-failure").hidden).toBe(false));
    expect(w.current()).toBe("auto-install");

    // Sem erro novo no log (os antigos continuam lá): passa.
    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
  });
});

/** Captura os arquivos que a página oferece para baixar. */
function captureDownloads(w: W) {
  const files: Blob[] = [];
  const url = w.window.URL as unknown as {
    createObjectURL(blob: Blob): string;
    revokeObjectURL(url: string): void;
  };
  url.createObjectURL = (blob: Blob) => {
    files.push(blob);
    return "blob:https://angelojrp.github.io/teste";
  };
  url.revokeObjectURL = () => {};
  return async () => Promise.all(files.map((file) => file.text()));
}

describe("wizard automático: e-mail de envio", () => {
  const domain = "imobiliariaexemplo.com.br";

  it("com e-mail ativo no domínio, cria a caixa painel@ e grava o SMTP", async () => {
    const api = new FakeHostingApi();
    const order = api.addMailOrder(domain);
    const w = setup({ api });
    const downloads = captureDownloads(w);
    await installOwn(w);

    expect(api.mailboxes).toHaveLength(1);
    const box = api.mailboxes[0];
    expect(box).toMatchObject({ orderId: order, address: `painel@${domain}` });
    // A regra da API: maiúscula, minúscula, número e caractere especial.
    expect(box?.password).toMatch(/[a-z]/);
    expect(box?.password).toMatch(/[A-Z]/);
    expect(box?.password).toMatch(/\d/);
    expect(box?.password).toMatch(/[^A-Za-z0-9]/);

    // SMTP na mesma troca das outras variáveis, válido para a aplicação.
    expect(api.count("PUT", /\/settings\/env$/)).toBe(1);
    const env = api.envOf(domain);
    const config = loadConfig(env);
    expect(config).toMatchObject({
      SMTP_HOST: "smtp.hostinger.com",
      SMTP_PORT: 465,
      SMTP_USER: `painel@${domain}`,
      SMTP_PASSWORD: box?.password,
      SMTP_FROM: `painel@${domain}`,
    });
    expect(smtpConfigured(config)).toBe(true);

    // A tela "Pronto" diz que o e-mail está configurado, com o limite do plano.
    expect(w.$("#a-notes").hidden).toBe(false);
    expect(w.$("#a-notes").textContent).toContain(`painel@${domain}`);
    expect(w.$("#a-notes").textContent).toContain("100 mensagens por hora");
    expect(w.$('#a-progress [data-step="email"]').textContent).toContain(`painel@${domain}`);

    // A senha da caixa não fica no navegador, no registro nem no resumo.
    w.$("#a-download-summary").click();
    w.$("[data-download-log]").click();
    const files = await downloads();
    expect(files[0]).toContain(`E-mail de envio: painel@${domain}`);
    const password = box?.password ?? "";
    expect(password.length).toBeGreaterThan(10);
    expect(w.stored()).not.toContain(password);
    expect(w.wizard.automatic.log.join("\n")).not.toContain(password);
    for (const file of files) expect(file).not.toContain(password);
    const saved = JSON.parse(w.window.localStorage.getItem(AUTO_STORAGE_KEY) ?? "{}");
    expect(saved).toMatchObject({ mailAddress: `painel@${domain}`, mailRequested: true });
    expect(JSON.stringify(saved)).not.toContain(password);
  });

  it("não substitui uma caixa que já existe: escolhe outro nome e desfaz só a dele", async () => {
    const api = new FakeHostingApi();
    const order = api.addMailOrder(domain);
    const existing = api.addMailbox(order, `painel@${domain}`);
    api.failBuilds = 1;
    const w = setup({ api });
    await installOwn(w, "auto-install");

    expect(existing.password).toBe("Senha-Ficticia-1");
    expect(api.mailboxes).toHaveLength(2);
    const created = api.mailboxes[1];
    expect(created?.address).toMatch(
      new RegExp(`^painel-[a-z0-9]{4}@${domain.replace(/\./g, "\\.")}$`),
    );
    expect(api.envOf(domain).SMTP_USER).toBe(created?.address);

    w.$("#a-undo").click();
    expect(w.$("#a-undo-list").textContent).toContain(created?.address ?? "?");
    expect(w.$("#a-undo-list").textContent).not.toContain(`painel@${domain}`);
    w.$("#a-undo-ok").click();
    w.$("#a-undo-run").click();
    await vi.waitFor(() => expect(w.$("#a-undo-result").hidden).toBe(false));
    expect(api.mailboxes).toEqual([existing]);
    expect(api.count("DELETE", /^\/api\/mail\/v1\/mailboxes\//)).toBe(1);
    expect(w.$("#a-undo-results").textContent).toContain(`Caixa de e-mail ${created?.address}`);
  });

  it("o desfazer não remove a caixa quando ela nem foi criada", async () => {
    const api = new FakeHostingApi();
    const order = api.addMailOrder(domain);
    const existing = api.addMailbox(order, `contato@${domain}`);
    api.failBuilds = 1;
    api.mailForbidden = true;
    const w = setup({ api });
    await installOwn(w, "auto-install");
    api.mailForbidden = false;

    w.$("#a-undo").click();
    expect(w.$("#a-undo-list").textContent).not.toContain("caixa");
    w.$("#a-undo-ok").click();
    w.$("#a-undo-run").click();
    await vi.waitFor(() => expect(w.$("#a-undo-result").hidden).toBe(false));
    expect(api.mailboxes).toEqual([existing]);
    expect(api.count("DELETE", /^\/api\/mail\//)).toBe(0);
  });

  it("sem e-mail no domínio, pula a etapa, explica e conclui sem SMTP", async () => {
    const api = new FakeHostingApi();
    api.addMailOrder("outro-exemplo.com.br");
    const w = setup({ api });
    await installOwn(w);
    expect(api.count("POST", /^\/api\/mail\//)).toBe(0);
    expect(Object.keys(api.envOf(domain)).some((key) => key.startsWith("SMTP_"))).toBe(false);
    expect(w.$('#a-progress [data-step="email"]').textContent).toContain("pulada");
    expect(w.$("#a-notes").textContent).toContain(`${domain} não tem e-mail na hospedagem`);
    expect(w.$("#a-notes").textContent).toContain("Painel › E-mail de envio");
  });

  it("com o e-mail ainda não ativado, orienta a ativação no painel", async () => {
    const api = new FakeHostingApi();
    api.addMailOrder(domain, "pending_setup");
    const w = setup({ api });
    await installOwn(w);
    expect(api.mailboxes).toHaveLength(0);
    expect(api.envOf(domain).SMTP_HOST).toBeUndefined();
    expect(w.$("#a-notes").textContent).toContain("ainda não foi ativado");
  });

  it("sem permissão para o e-mail, segue a instalação sem SMTP", async () => {
    const api = new FakeHostingApi();
    api.addMailOrder(domain);
    api.mailForbidden = true;
    const w = setup({ api });
    await installOwn(w);
    expect(api.envOf(domain).SMTP_HOST).toBeUndefined();
    expect(w.$("#a-notes").textContent).toContain("não conseguiu criar a caixa");
    expect(w.$("#a-log").textContent).toContain("não tem permissão");
  });

  it("no endereço temporário, nem consulta o e-mail", async () => {
    const api = new FakeHostingApi();
    api.addMailOrder("sol-azul-1.hostingersite.com");
    const w = setup({ api });
    await connect(w);
    await vi.waitFor(() => expect(w.current()).toBe("auto-where"));
    w.$('input[name="a-mode"][value="temp"]').click();
    w.fill("#a-site-name", "Imobiliária Exemplo");
    w.submit("a-where-form");
    expect(w.$("#a-plan-list").textContent).toContain("o endereço temporário não tem e-mail");
    await installUntil(w, "auto-done");
    expect(api.calls.some((call) => call.path.startsWith("/api/mail/"))).toBe(false);
    expect(api.envOf("sol-azul-1.hostingersite.com").SMTP_HOST).toBeUndefined();
    expect(w.$("#a-notes").textContent).toContain("O endereço temporário não tem e-mail");
  });

  it("num subdomínio, usa o e-mail do domínio pai", async () => {
    const api = new FakeHostingApi();
    api.addMailOrder(domain);
    const w = setup({ api });
    await connect(w);
    await vi.waitFor(() => expect(w.current()).toBe("auto-where"));
    w.$('input[name="a-mode"][value="sub"]').click();
    w.fill("#a-subdomain", "imoveis");
    w.fill("#a-parent", domain);
    w.fill("#a-site-name", "Imobiliária Exemplo");
    w.submit("a-where-form");
    await installUntil(w, "auto-done");
    expect(api.mailboxes[0]?.address).toBe(`painel@${domain}`);
    expect(api.envOf(`imoveis.${domain}`).SMTP_USER).toBe(`painel@${domain}`);
  });

  it("numa página nova, troca a senha da caixa em vez de reaproveitá-la", async () => {
    const api = new FakeHostingApi();
    api.addMailOrder(domain);
    api.failBuilds = 1;
    const first = setup({ api });
    await installOwn(first, "auto-install");
    const firstPassword = api.mailboxes[0]?.password;
    const saved = first.window.localStorage.getItem(AUTO_STORAGE_KEY);

    const w = setup({ api, saved });
    await w.wizard.ready;
    w.$("#resume-continue").click();
    w.fill("#a-token", VALID_TOKEN);
    w.submit("a-connect-form");
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));

    expect(api.mailboxes).toHaveLength(1);
    expect(api.count("POST", /\/mailboxes$/)).toBe(1);
    expect(api.count("PATCH", /^\/api\/mail\/v1\/mailboxes\/[^/]+\/password$/)).toBe(1);
    const password = api.mailboxes[0]?.password ?? "";
    expect(password).not.toBe(firstPassword);
    expect(api.envOf(domain).SMTP_PASSWORD).toBe(password);
    expect(w.wizard.automatic.log.join("\n")).not.toContain(password);
    expect(w.stored()).not.toContain(password);
  });

  it("retomada depois de a página fechar com o pedido da caixa sem resposta", async () => {
    const api = new FakeHostingApi();
    api.addMailOrder(domain);
    const original = api.fetch;
    let dropped = false;
    // A caixa é criada, mas a resposta não chega (rede caiu).
    api.fetch = async (input, init) => {
      const response = await original(input, init);
      if (!dropped && init?.method === "POST" && /\/mailboxes$/.test(input)) {
        dropped = true;
        throw new TypeError("rede caiu");
      }
      return response;
    };
    const w = setup({ api });
    await installOwn(w, "auto-install");
    expect(w.$('#a-progress [data-step="email"]').textContent).toContain("falhou");
    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    // Achou a caixa que pediu e não criou outra.
    expect(api.mailboxes).toHaveLength(1);
    expect(api.envOf(domain).SMTP_PASSWORD).toBe(api.mailboxes[0]?.password);
  });
});

describe("wizard automático: e-mail de envio, disputa pelo nome", () => {
  it("se outra caixa toma o nome entre a leitura e a criação, nunca a toma como sua", async () => {
    const domain = "imobiliariaexemplo.com.br";
    const api = new FakeHostingApi();
    const order = api.addMailOrder(domain);
    const original = api.fetch;
    let raced = false;
    let failLookup = false;
    api.fetch = async (input, init) => {
      if (!raced && init?.method === "POST" && /\/mailboxes$/.test(input)) {
        // Outro cliente cria painel@ antes do pedido do assistente chegar (409).
        raced = true;
        failLookup = true;
        api.addMailbox(order, `painel@${domain}`);
      } else if (failLookup && /\/mailboxes\?/.test(input)) {
        // E a leitura seguinte falha: a marca de criação já precisa ter saído.
        failLookup = false;
        throw new TypeError("rede caiu");
      }
      return original(input, init);
    };
    const w = setup({ api });
    await installOwn(w, "auto-install");
    expect(w.$('#a-progress [data-step="email"]').textContent).toContain("falhou");
    const saved = JSON.parse(w.window.localStorage.getItem(AUTO_STORAGE_KEY) ?? "{}");
    expect(saved.mailRequested).toBe(false);

    // A primeira leitura depois da recusa falha (rede); a seguinte conclui.
    w.$("#a-retry").click();
    await vi.waitFor(() => expect(failLookup).toBe(false));
    await vi.waitFor(() => expect(w.$("#a-failure").hidden).toBe(false));
    expect(api.mailboxes).toHaveLength(1);
    w.$("#a-retry").click();
    await vi.waitFor(() => expect(w.current()).toBe("auto-done"));
    const [other, created] = api.mailboxes;
    expect(other?.address).toBe(`painel@${domain}`);
    expect(other?.password).toBe("Senha-Ficticia-1");
    expect(created?.address).not.toBe(`painel@${domain}`);
    expect(api.envOf(domain).SMTP_USER).toBe(created?.address);
  });
});
