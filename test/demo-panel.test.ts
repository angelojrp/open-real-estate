import { readFileSync } from "node:fs";
import { join } from "node:path";
import { count, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appSettings,
  cities,
  contacts,
  demands,
  offerDailyStats,
  propertyOwners,
  sessions,
  states,
  teamMembers,
  users,
  visits,
} from "../src/db/schema.js";
import { DEMO_ALLOWED_WRITES, DEMO_CLOSED_READS, DEMO_CLOSED_WRITES } from "../src/demo/policy.js";
import { DEMO_PROFILES } from "../src/demo/profiles.js";
import {
  DEMO_CITY,
  DEMO_DIR,
  DEMO_MARKER,
  DEMO_STATE,
  DemoRefused,
  MARKER_CHECK_MS,
  RESTORE_INTERVAL_MS,
} from "../src/demo/restore.js";
import { SAMPLE_OFFERS } from "../src/demo/sample.js";
import type { ExportData } from "../src/portability/format.js";
import { browse, CookieJar, csrfFrom } from "./auth-helpers.js";
import { JPEG } from "./fixtures/images.js";
import { multipart } from "./fixtures/multipart.js";
import { createTestApp, resetAuthData, resetCatalogData } from "./helpers.js";

const data = JSON.parse(readFileSync(join(DEMO_DIR, "data.json"), "utf8")) as ExportData;

describe("exemplos do painel (src/demo/sample.ts)", () => {
  it("usam imóveis e ofertas que existem no pacote", () => {
    for (const { propertyId, offerId } of Object.values(SAMPLE_OFFERS)) {
      const property = data.properties.find((item) => item.id === propertyId);
      expect(property?.offers.map((offer) => offer.id)).toContain(offerId);
    }
  });

  it("ligam o corretor a uma pessoa da Equipe do pacote", () => {
    const broker = DEMO_PROFILES.find((profile) => profile.role === "broker");
    expect(data.team.map((member) => member.id)).toContain(broker?.memberId);
  });
});

describe("painel da demonstração", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let now: Date;

  beforeEach(async () => {
    // As telas (Início, Agenda) usam o relógio real: os exemplos partem de agora.
    now = new Date();
    ctx = await createTestApp(
      { DEMO_MODE: "true", UPDATE_WIZARD_URL: "https://wizard.exemplo.test/" },
      { demo: { clock: () => now } },
    );
    await resetAuthData(ctx.db);
    await resetCatalogData(ctx.db);
    await ctx.app.demo?.start();
  });

  afterEach(async () => {
    await ctx.app.demo?.idle();
    await resetAuthData(ctx.db);
    await resetCatalogData(ctx.db);
    await ctx.app.close();
  });

  afterAll(async () => {
    const { app, db } = await createTestApp();
    await db.delete(cities).where(eq(cities.ibgeCode, DEMO_CITY.ibgeCode));
    await db.delete(states).where(eq(states.code, DEMO_STATE.code));
    await app.close();
  });

  const total = async (
    table: typeof contacts | typeof visits | typeof users | typeof sessions | typeof demands,
  ) => (await ctx.db.select({ total: count() }).from(table))[0]?.total ?? 0;

  /** Entra pelo cartão do perfil, como o navegador faz sem JavaScript. */
  async function enter(slug: string, jar = new CookieJar()) {
    const page = await browse(ctx.app, jar, { url: "/demonstracao" });
    const response = await browse(ctx.app, jar, {
      method: "POST",
      url: `/demonstracao/entrar/${slug}`,
      form: { _csrf: csrfFrom(page.body) },
    });
    return { jar, response };
  }

  async function post(jar: CookieJar, url: string, form: Record<string, string> = {}) {
    const page = await browse(ctx.app, jar, { url: "/painel" });
    return browse(ctx.app, jar, {
      method: "POST",
      url,
      form: { _csrf: csrfFrom(page.body), ...form },
    });
  }

  it("a página de entrada tem um formulário por perfil, o site como cliente e a instalação", async () => {
    const page = await ctx.app.inject("/demonstracao");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Conheça o painel por dentro");
    for (const profile of DEMO_PROFILES) {
      expect(page.body).toContain(`action="/demonstracao/entrar/${profile.slug}"`);
      expect(page.body).toContain(profile.action);
    }
    // Funciona sem JavaScript: cada cartão é um formulário com o próprio token.
    expect(page.body.match(/<form method="post"/g)).toHaveLength(3);
    expect(page.body).toContain("Ver o site como cliente");
    expect(page.body).toContain('href="https://wizard.exemplo.test/"');
    // "Área do corretor" e /entrar levam a ela.
    expect((await ctx.app.inject("/entrar")).headers.location).toBe("/demonstracao");
  });

  it("um clique abre o painel com o perfil, e dá para trocar e sair", async () => {
    const { jar, response } = await enter("dono");
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/painel");
    const home = await browse(ctx.app, jar, { url: "/painel" });
    expect(home.statusCode).toBe(200);
    expect(home.body).toContain("Olá, Carla Exemplo");
    expect(home.body).toContain("você está como dono");
    expect(home.body).toContain('href="/demonstracao">Trocar de perfil');
    expect(home.body).toContain("Não digite dados reais");
    expect(home.body).not.toContain("E-mail de envio não configurado");
    expect(home.body).not.toContain("Deixe o site pronto");

    // Trocar de perfil: o cartão do corretor abre outra sessão no mesmo navegador.
    await enter("corretor", jar);
    expect((await browse(ctx.app, jar, { url: "/painel" })).body).toContain("como corretor");

    const out = await post(jar, "/painel/sair");
    expect(out.statusCode).toBe(303);
    expect((await browse(ctx.app, jar, { url: "/painel" })).headers.location).toBe("/demonstracao");
  });

  it("recusa a entrada sem o token do formulário ou com perfil que não existe", async () => {
    const jar = new CookieJar();
    const noToken = await browse(ctx.app, jar, {
      method: "POST",
      url: "/demonstracao/entrar/dono",
      form: {},
    });
    expect(noToken.statusCode).toBe(403);
    expect((await enter("administrador")).response.statusCode).toBe(404);
    expect(await total(sessions)).toBe(0);
  });

  it("cada perfil vê só o que o papel permite, com exemplos em Início, Contatos e Agenda", async () => {
    const owner = (await enter("dono")).jar;
    const home = await browse(ctx.app, owner, { url: "/painel" });
    expect(home.body).toContain("Helena Exemplo");
    const ownerContacts = await browse(ctx.app, owner, { url: "/painel/contatos" });
    expect(ownerContacts.body).toContain("Igor Modelo");
    const agenda = await browse(ctx.app, owner, { url: "/painel/agenda" });
    expect(agenda.body).toContain("Lucas Modelo");
    expect((await browse(ctx.app, owner, { url: "/painel/demandas" })).body).toContain(
      "Caio Modelo",
    );

    const broker = (await enter("corretor")).jar;
    const brokerContacts = await browse(ctx.app, broker, { url: "/painel/contatos" });
    expect(brokerContacts.body).toContain("Helena Exemplo");
    expect(brokerContacts.body).not.toContain("Igor Modelo");
    expect((await browse(ctx.app, broker, { url: "/painel/site" })).statusCode).toBe(403);

    const assistant = (await enter("assistente")).jar;
    expect((await browse(ctx.app, assistant, { url: "/painel/contatos" })).body).toContain(
      "Igor Modelo",
    );
    expect((await browse(ctx.app, assistant, { url: "/painel/site" })).statusCode).toBe(403);
  });

  it("o visitante grava o que é liberado, e a ação fechada mostra o aviso sem gravar", async () => {
    const { jar } = await enter("dono");
    const [lead] = await ctx.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.name, "Helena Exemplo"));
    const stage = await post(jar, `/painel/contatos/${lead?.id}/etapa`, { etapa: "talking" });
    expect(stage.statusCode).toBe(303);
    const [after] = await ctx.db
      .select({ status: contacts.status })
      .from(contacts)
      .where(eq(contacts.id, lead?.id ?? ""));
    expect(after?.status).toBe("talking");

    // O botão vira link direto com assets/responder.js: o data-reply também é trocado.
    const [fresh] = await ctx.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.name, "Igor Modelo"));
    const detail = await browse(ctx.app, jar, { url: `/painel/contatos/${fresh?.id}` });
    expect(detail.body).not.toContain("wa.me/55");
    expect(detail.body).toContain('data-reply="/demonstracao"');
    // Responder no WhatsApp: a página de passagem não leva ao número inventado.
    const reply = await post(jar, `/painel/contatos/${lead?.id}/responder`);
    const passage = await browse(ctx.app, jar, { url: reply.headers.location ?? "" });
    expect(passage.headers.refresh).toBe("0;url=/demonstracao");
    expect(passage.body).not.toContain("https://wa.me/55");

    for (const [url, form] of [
      ["/painel/email", { email: "spam@exemplo.test", senha: "x" }],
      ["/painel/seguranca/usuarios", { nome: "Pessoa", email: "p@exemplo.test" }],
      ["/painel/seguranca/sessoes/encerrar-todas", {}],
      ["/painel/google", { codigo: "abc" }],
      ["/painel/portais/adicionar", { nome: "Portal Exemplo" }],
      ["/painel/agenda/assinatura", {}],
    ] as const) {
      const response = await post(jar, url, form);
      expect(response.headers.location, url).toBe("/painel/desligado?motivo=fechado");
    }
    const off = await browse(ctx.app, jar, { url: "/painel/desligado?motivo=fechado" });
    expect(off.body).toContain("Desligado na demonstração");
    expect((await browse(ctx.app, jar, { url: "/painel/dados/exportar" })).headers.location).toBe(
      "/painel/desligado?motivo=fechado",
    );
    expect(await total(users)).toBe(3);
    expect(ctx.mailer.messages).toEqual([]);
  });

  it("troca a foto enviada por uma foto de exemplo", async () => {
    const { jar } = await enter("dono");
    const page = await browse(ctx.app, jar, { url: "/painel/site/equipe" });
    const [member] = await ctx.db.select({ id: teamMembers.id }).from(teamMembers).limit(1);
    const body = multipart({ _csrf: csrfFrom(page.body) }, [
      { field: "imagem", filename: "pessoa.jpg", data: JPEG },
    ]);
    const response = await ctx.app.inject({
      method: "POST",
      url: `/painel/site/equipe/${member?.id}/foto`,
      headers: { cookie: jar.header(), "content-type": body.contentType },
      payload: body.payload,
    });
    jar.store(response);
    expect(response.statusCode).toBe(303);
    const [saved] = await ctx.db
      .select({ key: teamMembers.photoKey, format: teamMembers.photoFormat })
      .from(teamMembers)
      .where(eq(teamMembers.id, member?.id ?? ""));
    expect(saved?.key).toBeTruthy();
    // As fotos de exemplo são WebP; o arquivo enviado era JPEG.
    expect(saved?.format).toBe("webp");
  });

  it("passadas 2 horas, o primeiro acesso já vê a base original, sem arquivos de visitantes", async () => {
    const { jar } = await enter("dono");
    const contactsBefore = await total(contacts);
    const visitsBefore = await total(visits);
    await ctx.db.delete(contacts);
    const page = await browse(ctx.app, jar, { url: "/painel/site/equipe" });
    const [member] = await ctx.db.select({ id: teamMembers.id }).from(teamMembers).limit(1);
    const body = multipart({ _csrf: csrfFrom(page.body) }, [
      { field: "imagem", filename: "pessoa.jpg", data: JPEG },
    ]);
    await ctx.app.inject({
      method: "POST",
      url: `/painel/site/equipe/${member?.id}/foto`,
      headers: { cookie: jar.header(), "content-type": body.contentType },
      payload: body.payload,
    });
    const [uploaded] = await ctx.db
      .select({ key: teamMembers.photoKey })
      .from(teamMembers)
      .where(eq(teamMembers.id, member?.id ?? ""));
    const photo = uploaded?.key ?? "";

    now = new Date(now.getTime() + RESTORE_INTERVAL_MS);
    // A mesma requisição que chega depois do prazo já recebe a base restaurada.
    const back = await browse(ctx.app, jar, { url: "/painel" });
    expect(back.statusCode).toBe(303);
    expect(back.headers.location).toBe("/demonstracao?aviso=reiniciada");
    const entry = await browse(ctx.app, jar, { url: back.headers.location ?? "" });
    expect(entry.body).toContain("A demonstração voltou ao início");
    expect(await total(contacts)).toBe(contactsBefore);
    expect(await total(visits)).toBe(visitsBefore);
    const [restored] = await ctx.db
      .select({ key: teamMembers.photoKey })
      .from(teamMembers)
      .where(eq(teamMembers.id, member?.id ?? ""));
    expect(restored?.key).toBeNull();
    const storage = (await import("../src/media/storage.js")).createStorage(ctx.config);
    const left = (await storage.keys()).filter((key) => key.startsWith(photo.slice(0, 36)));
    expect(left).toEqual([]);
  });

  it("o mantenedor restaura na hora trocando a marca por {}, sem reiniciar", async () => {
    await ctx.db.delete(demands);
    await ctx.app.inject("/");
    expect(await total(demands)).toBe(0);
    await ctx.db.update(appSettings).set({ value: "{}" }).where(eq(appSettings.key, DEMO_MARKER));
    now = new Date(now.getTime() + MARKER_CHECK_MS);
    await ctx.app.inject("/");
    expect(await total(demands)).toBe(3);
  });

  it("a restauração aceita as contas fictícias e recusa qualquer outra", async () => {
    await ctx.db.insert(users).values({
      id: "00000000-0000-4000-8000-0000000000aa",
      name: "Pessoa Real",
      email: "real@exemplo.test",
      emailVerified: true,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    });
    now = new Date(now.getTime() + RESTORE_INTERVAL_MS);
    await expect(ctx.app.demo?.start()).rejects.toThrow(DemoRefused);
    expect(await total(users)).toBe(4);
  });

  it("o movimento do painel nasce com a restauração", async () => {
    expect(await total(contacts)).toBe(9);
    expect(await total(visits)).toBe(6);
    expect(await total(demands)).toBe(3);
    const owners = await ctx.db.select({ total: count() }).from(propertyOwners);
    expect(owners[0]?.total).toBe(4);
    const stats = await ctx.db.select({ total: count() }).from(offerDailyStats);
    expect(stats[0]?.total).toBeGreaterThan(0);
    const [broker] = await ctx.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(eq(teamMembers.id, DEMO_PROFILES[2]?.memberId ?? ""));
    expect(broker?.userId).toBe(DEMO_PROFILES[2]?.userId);
  });

  it("toda rota de gravação está classificada, e nenhuma nas duas listas", () => {
    const registered = new Set(ctx.app.demoWriteRoutes);
    const classified = new Set([...DEMO_ALLOWED_WRITES, ...Object.keys(DEMO_CLOSED_WRITES)]);
    const unclassified = [...registered].filter((route) => !classified.has(route));
    expect(unclassified).toEqual([]);
    expect(DEMO_ALLOWED_WRITES.filter((route) => route in DEMO_CLOSED_WRITES)).toEqual([]);
    // Toda rota liberada existe: um nome errado na lista não libera nada por engano.
    expect(DEMO_ALLOWED_WRITES.filter((route) => !registered.has(route))).toEqual([]);
    expect(DEMO_CLOSED_READS.length).toBeGreaterThan(0);
  });
});

describe("restauração pelo endpoint (DEMO_RESTORE_TOKEN)", () => {
  const TOKEN = "token-de-teste-da-restauracao-0123456789";
  let ctx: Awaited<ReturnType<typeof createTestApp>>;

  beforeEach(async () => {
    ctx = await createTestApp({ DEMO_MODE: "true", DEMO_RESTORE_TOKEN: TOKEN });
    await resetAuthData(ctx.db);
    await resetCatalogData(ctx.db);
    await ctx.app.demo?.start();
  });

  afterEach(async () => {
    await ctx.app.demo?.idle();
    await resetAuthData(ctx.db);
    await resetCatalogData(ctx.db);
    await ctx.app.close();
  });

  // As outras suítes contam só as UFs e os municípios do IBGE.
  afterAll(async () => {
    const { app, db } = await createTestApp();
    await db.delete(cities).where(eq(cities.ibgeCode, DEMO_CITY.ibgeCode));
    await db.delete(states).where(eq(states.code, DEMO_STATE.code));
    await app.close();
  });

  const restore = (authorization?: string, remoteAddress = "203.0.113.10") =>
    ctx.app.inject({
      method: "POST",
      url: "/demonstracao/restaurar",
      remoteAddress,
      ...(authorization ? { headers: { authorization } } : {}),
    });
  const demandTotal = async () =>
    (await ctx.db.select({ total: count() }).from(demands))[0]?.total ?? 0;

  it("restaura na hora, dentro do prazo, com o token certo", async () => {
    await ctx.db.delete(demands);
    const response = await restore(`Bearer ${TOKEN}`);
    expect(response.statusCode).toBe(204);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(await demandTotal()).toBe(3);
  });

  it("recusa sem token, com token errado ou fora do cabeçalho, sem apagar nada", async () => {
    await ctx.db.delete(demands);
    for (const authorization of [undefined, "Bearer errado", `Basic ${TOKEN}`, TOKEN]) {
      const response = await restore(authorization, "203.0.113.11");
      expect(response.statusCode, authorization).toBe(401);
    }
    const inQuery = await ctx.app.inject({
      method: "POST",
      url: `/demonstracao/restaurar?token=${TOKEN}`,
      remoteAddress: "203.0.113.12",
    });
    expect(inQuery.statusCode).toBe(401);
    expect(await demandTotal()).toBe(0);
  });

  it("limita as tentativas por IP", async () => {
    const codes: number[] = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      codes.push((await restore("Bearer errado", "203.0.113.13")).statusCode);
    }
    expect(codes.at(-1)).toBe(429);
  });

  it("sem DEMO_RESTORE_TOKEN, o endpoint responde 404", async () => {
    const plain = await createTestApp({ DEMO_MODE: "true" });
    const response = await plain.app.inject({
      method: "POST",
      url: "/demonstracao/restaurar",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.statusCode).toBe(404);
    await plain.app.close();
  });
});

describe("sem DEMO_MODE", () => {
  it("a entrada por perfil e a restauração pelo endpoint não existem", async () => {
    const { app } = await createTestApp({
      DEMO_RESTORE_TOKEN: "token-de-teste-da-restauracao-0123456789",
    });
    const response = await app.inject({
      method: "POST",
      url: "/demonstracao/entrar/dono",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "",
    });
    expect(response.statusCode).toBe(404);
    expect(app.demoWriteRoutes).toEqual([]);
    // Mesmo com o token definido, sem DEMO_MODE nada restaura.
    const restore = await app.inject({
      method: "POST",
      url: "/demonstracao/restaurar",
      headers: { authorization: "Bearer token-de-teste-da-restauracao-0123456789" },
    });
    expect(restore.statusCode).toBe(404);
    await app.close();
  });
});
