import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { appSettings } from "../src/db/schema.js";
import { identityRows } from "../src/site/settings.js";
import { browse, loginWithLink, type SeededUsers, seedBroker, seedUsers } from "./auth-helpers.js";
import { createTestApp, resetAuthData } from "./helpers.js";

describe("painel no sistema visual", async () => {
  const { app, db, mailer } = await createTestApp();
  let users: SeededUsers;
  afterAll(() => app.close());

  beforeEach(async () => {
    await resetAuthData(db);
    users = await seedUsers(db);
    await db
      .insert(appSettings)
      .values(
        identityRows({ name: "Imobiliária Exemplo", city: "Cidade Exemplo", color: "#1f5f8b" }),
      );
  });

  /** Rótulos e títulos do menu lateral, na ordem. */
  function menu(body: string): string[] {
    const nav = body.match(/<nav class="pn-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    return [...nav.matchAll(/<\/svg><span>([^<]+)|class="pn-group-title"[^>]*>([^<]+)/g)].map(
      ([, item, title]) => item ?? `# ${title}`,
    );
  }

  it("o menu agrupa o que cada papel usa, com a página atual marcada", async () => {
    const owner = await loginWithLink(app, mailer, users.owner.email);
    const ownerHome = (await browse(app, owner, { url: "/painel" })).body;
    expect(ownerHome).toContain('<a class="pn-link pn-bar" href="/painel" aria-current="page">');
    expect(menu(ownerHome)).toEqual([
      "Início",
      "Imóveis",
      "# Atendimento",
      "Contatos",
      "Agenda",
      "Demandas",
      "# Divulgação",
      "Google e Agentes de IA",
      "Portais e marketplaces",
      "Estatísticas",
      "Configurações",
      "Ver o site",
      "Minha conta",
      "Mais",
    ]);

    // Grupo com um só item fica sem título, e Configurações é só do dono.
    const broker = await seedBroker(db);
    for (const email of [users.assistant.email, broker.email]) {
      const jar = await loginWithLink(app, mailer, email);
      expect(menu((await browse(app, jar, { url: "/painel" })).body)).toEqual([
        "Início",
        "Imóveis",
        "# Atendimento",
        "Contatos",
        "Agenda",
        "Demandas",
        "Estatísticas",
        "Ver o site",
        "Minha conta",
        "Mais",
      ]);
    }
  });

  it("a barra do celular tem 5 itens, e Mais leva aos demais de cada papel", async () => {
    const owner = await loginWithLink(app, mailer, users.owner.email);
    const page = (await browse(app, owner, { url: "/painel/mais" })).body;
    expect(page).toContain("viewport-fit=cover");
    expect(
      [...page.matchAll(/class="pn-link pn-bar[^"]*" href="([^"]+)"/g)].map((m) => m[1]),
    ).toEqual(["/painel", "/painel/imoveis", "/painel/contatos", "/painel/agenda", "/painel/mais"]);
    const more = (body: string) => body.slice(body.indexOf('aria-label="Mais opções"'));
    expect(more(page)).toContain('href="/painel/demandas"');
    expect(more(page)).toContain('href="/painel/configuracoes"');
    expect(more(page)).not.toContain('href="/painel/contatos"');
    expect(more(page)).toContain('id="mais-divulgacao">Divulgação');
    expect(page).toContain('href="/painel/mais" aria-current="page"');
    // Fora da barra, a tela marca Mais no celular.
    const demands = (await browse(app, owner, { url: "/painel/demandas" })).body;
    expect(demands).toContain('href="/painel/mais" aria-current="true"');

    const assistant = await loginWithLink(app, mailer, users.assistant.email);
    const limited = more((await browse(app, assistant, { url: "/painel/mais" })).body);
    expect(limited).toContain('href="/painel/estatisticas"');
    for (const href of ["/painel/configuracoes", "/painel/google", "/painel/destinos"]) {
      expect(limited).not.toContain(`href="${href}"`);
    }
  });

  it("Configurações leva a cada ajuste, que volta para ela e a marca no menu", async () => {
    const owner = await loginWithLink(app, mailer, users.owner.email);
    const settings = (await browse(app, owner, { url: "/painel/configuracoes" })).body;
    const urls = [...settings.matchAll(/class="box shortcut" href="([^"]+)"/g)].map(
      ([, href]) => href as string,
    );
    expect(urls).toHaveLength(8);
    for (const url of [...urls, "/painel/site/sobre", "/painel/seguranca/usuarios"]) {
      const page = await browse(app, owner, { url });
      expect(page.statusCode, url).toBe(200);
      expect(page.body, url).toContain(
        '<a class="pn-link" href="/painel/configuracoes" aria-current="page">',
      );
      expect(page.body, url).toContain('<a class="back" href="/painel/configuracoes">');
    }
  });

  it("Identidade e Equipe e usuários têm abas com endereço próprio", async () => {
    const owner = await loginWithLink(app, mailer, users.owner.email);
    for (const [url, current] of [
      ["/painel/site", "Marca"],
      ["/painel/site/canais", "Contatos"],
      ["/painel/site/inicio", "Início"],
      ["/painel/site/atendimento", "Horários"],
      ["/painel/site/sobre", "Sobre"],
      ["/painel/site/equipe", "Equipe"],
      ["/painel/seguranca/usuarios", "Usuários"],
    ] as const) {
      const page = await browse(app, owner, { url });
      expect(page.body).toContain(
        `<a class="tab" href="${url}" aria-current="page">${current}</a>`,
      );
    }
    const assistant = await loginWithLink(app, mailer, users.assistant.email);
    expect((await browse(app, assistant, { url: "/painel/site/sobre" })).statusCode).toBe(403);
  });

  it("remover o acesso de alguém pede confirmação, só para o dono", async () => {
    const owner = await loginWithLink(app, mailer, users.owner.email);
    const security = (await browse(app, owner, { url: "/painel/seguranca/usuarios" })).body;
    expect(security).toContain(`href="/painel/seguranca/usuarios/${users.assistant.id}/excluir"`);
    const confirm = await browse(app, owner, {
      url: `/painel/seguranca/usuarios/${users.assistant.id}/excluir`,
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.body).toContain("Remover o acesso de Assistente Exemplo?");
    expect(confirm.body).toContain(
      `<form method="post" action="/painel/seguranca/usuarios/${users.assistant.id}/remover">`,
    );

    const assistant = await loginWithLink(app, mailer, users.assistant.email);
    const refused = await browse(app, assistant, {
      url: `/painel/seguranca/usuarios/${users.owner.id}/excluir`,
    });
    expect(refused.statusCode).toBe(403);
  });

  it("serve o script de confirmação", async () => {
    const response = await app.inject({ url: "/assets/confirmar.js" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(response.body).toContain("showModal");
  });
});
