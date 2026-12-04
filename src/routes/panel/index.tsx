import fastifyMultipart from "@fastify/multipart";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { Auth } from "../../auth/auth.js";
import { authHeaders, forwardSetCookies, loadPanelContext } from "../../auth/fastify.js";
import type { AppMailer } from "../../auth/mailer.js";
import { listPasskeys } from "../../auth/users.js";
import { managedPropertiesFilter } from "../../catalog/access.js";
import { listProperties } from "../../catalog/catalog.js";
import { MAX_PHOTO_BYTES, MAX_PHOTOS_PER_UPLOAD } from "../../catalog/photos.js";
import { countContacts, listContacts } from "../../contacts/contacts.js";
import type { Database } from "../../db/client.js";
import type { InstallStatsService } from "../../install-stats/send.js";
import type { MediaStorage } from "../../media/storage.js";
import type { NewsFeedService } from "../../news/fetch.js";
import { loadPanelNews } from "../../news/news.js";
import { listExpiringAuthorizations } from "../../owners/owners.js";
import { readDigestPreference, writeDigestPreference } from "../../pending/digest.js";
import { parseStaleDays } from "../../pending/model.js";
import { loadPending, pendingCount, readStaleDays, writeStaleDays } from "../../pending/pending.js";
import type { PortalKeys } from "../../portals/keys.js";
import type { SiteSettings } from "../../site/settings.js";
import { memberIdOfUser } from "../../site/team.js";
import { INSTALLED_VERSION, type UpdateChecker, updateWizardLink } from "../../updates/releases.js";
import { NewContactsPending } from "../../views/contacts.js";
import { Notice } from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import { StatsNotice } from "../../views/install-stats.js";
import { NewsCard, NewsSecurityBanner } from "../../views/news.js";
import { ExpiringAuthorizationsPending } from "../../views/owner.js";
import { PanelHead, PanelPage, panelShell } from "../../views/panel.js";
import { DigestBox, PendingList, pendingSummary } from "../../views/pending.js";
import { InstalledVersion, UpdateNotice } from "../../views/updates.js";
import { agendaPanelRoutes } from "./agenda.js";
import { attributeRoutes } from "./attributes.js";
import { catalogRoutes } from "./catalog.js";
import { contactPanelRoutes } from "./contacts.js";
import { catalogActorOf, panelOf, requireOwner } from "./context.js";
import { dataPanelRoutes } from "./data.js";
import { demandPanelRoutes } from "./demands.js";
import { distributionPanelRoutes } from "./distribution.js";
import { emailPanelRoutes } from "./email.js";
import { googlePanelRoutes } from "./google.js";
import { installStatsPanelRoutes } from "./install-stats.js";
import { marketplacePanelRoutes } from "./marketplace.js";
import { neighborhoodPanelRoutes } from "./neighborhoods.js";
import { newsPanelRoutes } from "./news.js";
import { portalPanelRoutes } from "./portals.js";
import { profileRoutes } from "./profile.js";
import { securityRoutes } from "./security.js";
import { siteRoutes } from "./site.js";
import { statsPanelRoutes } from "./stats.js";
import { teamPanelRoutes } from "./team.js";
import { cleanUploads, saveToDisk } from "./upload.js";

/** Contatos novos listados nas pendências do início; o resto fica no link para a lista. */
const PENDING_CONTACTS = 5;

/** Avisos do Início (#156), por código fixo; nunca refletidos da URL. */
const HOME_NOTICES = {
  "disponibilidade-confirmada": "Disponibilidade confirmada.",
  "resumo-ligado": "Você vai receber o resumo semanal toda segunda-feira.",
  "resumo-desligado": "Resumo semanal desligado.",
  "prazo-salvo": "Prazo de reconfirmação salvo.",
  "estatisticas-ligadas":
    "Obrigado. As estatísticas anônimas vão uma vez por semana; veja o que é enviado em Estatísticas anônimas.",
  "estatisticas-recusadas":
    "Tudo bem, nada é enviado. Se mudar de ideia, ligue em Estatísticas anônimas.",
} as const;

const HomeQuery = Type.Object(
  { aviso: Type.Optional(Type.String({ maxLength: 40 })) },
  { additionalProperties: false },
);

const DigestBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    receber: Type.Optional(Type.Literal("1")),
  },
  { additionalProperties: false },
);

const StaleDaysBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    dias: Type.String({ maxLength: 10 }),
  },
  { additionalProperties: false },
);

export interface PanelOptions {
  db: Database;
  auth: Auth;
  site: SiteSettings;
  storage: MediaStorage;
  updates: UpdateChecker;
  /** Feed de Novidades do projeto (#204); desligado com NEWS_FEED_URL vazio. */
  news: NewsFeedService;
  /** Estatísticas anônimas da instalação (#205). */
  stats: InstallStatsService;
  /** Página do assistente de atualização (vazio desliga o link) e endereço público do site. */
  wizardUrl?: string;
  baseUrl?: string;
  /** AUTH_SECRET: cifra a chave da agenda (#169) e assina os links do convite. */
  secret: string;
  /** E-mail de envio configurável pelo dono (/painel/email). */
  email: AppMailer;
  /** Endereço e chave do feed dos portais (/painel/portais, #174). */
  portals: PortalKeys;
  /** "Entrar com Google" pela conta do marketplace (#37): ligado com MARKETPLACE_URL. */
  marketplaceLogin?: boolean;
  /** Endereço do marketplace (MARKETPLACE_URL normalizado) para a conexão por redirecionamento (#206). */
  marketplaceUrl?: string | null;
  /** Cliente HTTP das chamadas ao marketplace; os testes passam um falso. */
  fetch?: typeof fetch;
}

/**
 * Painel em /painel. Toda rota registrada aqui dentro exige sessão válida
 * (bloqueio por padrão) e, em métodos que alteram dados, o token CSRF.
 */
export async function panelRoutes(app: FastifyInstance, opts: PanelOptions): Promise<void> {
  const {
    db,
    auth,
    site,
    storage,
    updates,
    news,
    stats,
    email,
    portals,
    secret,
    wizardUrl = "",
    baseUrl = "",
  } = opts;
  app.decorateRequest("panel", null);

  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "no-store");
  });

  // Sessão conferida no onRequest, antes de qualquer validação ou leitura do corpo.
  app.addHook("onRequest", async (request, reply) => {
    const context = await loadPanelContext(auth, request, reply);
    if (!context) {
      if (request.method === "GET") return reply.redirect("/entrar", 303);
      return reply
        .code(401)
        .type("text/plain; charset=utf-8")
        .send("Sessão inválida ou encerrada.");
    }
    // A ligação do corretor com a Equipe é lida a cada requisição: o escopo
    // dele segue o banco, sem cache na sessão (#139).
    const memberId =
      context.user.role === "broker" ? await memberIdOfUser(db, context.user.id) : null;
    request.panel = { ...context, memberId };
  });

  // Novidades (#204): o primeiro acesso do dia ao painel busca o feed depois
  // da resposta, sem segurar a página; a página mostra o feed guardado.
  app.addHook("onResponse", async (request) => {
    if (request.panel && request.method === "GET") news.trigger();
  });

  // Envio de fotos (multipart). Registrado antes do hook de CSRF: o token do
  // formulário vem no corpo, que precisa estar lido quando o CSRF é conferido.
  // Só roda depois da sessão conferida, e os limites cortam o envio no meio.
  await app.register(fastifyMultipart, {
    attachFieldsToBody: "keyValues",
    limits: {
      fileSize: MAX_PHOTO_BYTES,
      files: MAX_PHOTOS_PER_UPLOAD,
      fields: 5,
      fieldSize: 1000,
      fieldNameSize: 100,
      parts: MAX_PHOTOS_PER_UPLOAD + 5,
      headerPairs: 100,
    },
    // Guarda o nome só para a mensagem de erro; o arquivo nunca é salvo com ele.
    // A rota com uploadToDisk (importação, #25) recebe o arquivo num temporário.
    async onFile(this: FastifyRequest, part) {
      const value = this.routeOptions.config.uploadToDisk
        ? await saveToDisk(this, part)
        : { filename: part.filename, data: await part.toBuffer() };
      (part as unknown as { value: unknown }).value = value;
    },
  });
  app.decorateRequest("uploadDirs", null);
  // O temporário sai antes da resposta (onSend), inclusive na recusa do CSRF;
  // onRequestAbort e onResponse cobrem a conexão que caiu no meio.
  app.addHook("onSend", async (request, _reply, payload) => {
    await cleanUploads(request);
    return payload;
  });
  app.addHook("onRequestAbort", cleanUploads);
  app.addHook("onResponse", cleanUploads);

  // CSRF antes da validação do corpo: requisição sem token recebe 403, nunca 400.
  app.addHook("preValidation", (request, reply, done) => {
    if (request.method === "GET" || request.method === "HEAD") return done();
    app.csrfProtection(request, reply, done);
  });

  const typed = app.withTypeProvider<TypeBoxTypeProvider>();

  typed.get("/", { schema: { querystring: HomeQuery } }, async (request, reply) => {
    const { user } = panelOf(request);
    const actor = catalogActorOf(request);
    const scope = managedPropertiesFilter(actor);
    const now = new Date();
    const staleDays = await readStaleDays(db);
    const [
      passkeys,
      identity,
      properties,
      pending,
      digestOn,
      contactTotals,
      newContacts,
      expiring,
      panelNews,
    ] = await Promise.all([
      listPasskeys(db, user.id),
      site.identity(),
      listProperties(db, scope),
      loadPending({ db, scope, now, staleDays }),
      readDigestPreference(db, user),
      countContacts(db, actor, now),
      listContacts(db, actor, "new", now, PENDING_CONTACTS),
      listExpiringAuthorizations(db, actor, now),
      loadPanelNews(db, news, user),
    ]);
    const code = request.query.aviso;
    const notice =
      code && Object.hasOwn(HOME_NOTICES, code)
        ? HOME_NOTICES[code as keyof typeof HOME_NOTICES]
        : undefined;
    const invalidDays = code === "prazo-invalido";
    // Só o dono atualiza o site, então só ele dispara a consulta e vê o aviso.
    const updateStatus = user.role === "owner" ? await updates.status() : undefined;
    // Aviso único das estatísticas (#205): só para o dono, com STATS_URL e sem resposta.
    const askStats = user.role === "owner" && stats.enabled && (await stats.readConsent()) === null;
    const offers = properties.flatMap((property) => property.offers);
    const published = offers.filter((offer) => offer.status === "published").length;
    const drafts = offers.filter((offer) => offer.status === "draft").length;
    const unavailable = offers.filter(
      (offer) => offer.status === "published" && !offer.available,
    ).length;
    const shell = panelShell(request, reply, identity.name);
    const html = (
      <PanelPage shell={shell} title="Início" current="inicio">
        <PanelHead title={`Olá, ${user.name}`}>
          <a class="btn btn-primary" href="/painel/imoveis/novo">
            <Icon name="plus" />
            Cadastrar imóvel
          </a>
        </PanelHead>
        <p class="t2" data-pending-summary safe>
          {pendingSummary(pendingCount(pending) + contactTotals.new + expiring.length)}
        </p>
        <Notice message={notice} />
        {invalidDays ? (
          <div class="alert alert-err" role="alert">
            <Icon name="x-circle" />
            <span>Informe um prazo de 1 a 365 dias.</span>
          </div>
        ) : (
          ""
        )}
        {updateStatus ? (
          <UpdateNotice
            status={updateStatus}
            wizardLink={updateWizardLink(wizardUrl, baseUrl, INSTALLED_VERSION)}
          />
        ) : (
          ""
        )}
        <NewsSecurityBanner news={panelNews} csrf={shell.csrf} />
        {askStats ? <StatsNotice csrf={shell.csrf} /> : ""}
        {passkeys.length === 0 ? (
          <div class="alert alert-info" role="status">
            <Icon name="info" />
            <span>
              Cadastre uma passkey em <a href="/painel/seguranca">Segurança</a> para entrar nos
              próximos acessos sem esperar o e-mail.
            </span>
          </div>
        ) : (
          ""
        )}
        <div class="home-grid" id="pendencias">
          <div class="stack">
            <NewContactsPending total={contactTotals.new} items={newContacts} now={now} />
            <ExpiringAuthorizationsPending items={expiring} />
            <PendingList
              groups={pending}
              csrf={shell.csrf}
              others={contactTotals.new + expiring.length}
            />
          </div>
          <DigestBox
            enabled={digestOn}
            emailConfigured={request.server.mailer.isConfigured()}
            isOwner={user.role === "owner"}
            staleDays={staleDays}
            csrf={shell.csrf}
          />
        </div>
        <NewsCard news={panelNews} />
        <section class="stats" aria-label="Resumo">
          <a class="box stat" href="/painel/imoveis">
            <b class="num" safe>
              {String(published)}
            </b>
            <span class="small t2">publicadas no site</span>
          </a>
          <a class="box stat" href="/painel/imoveis">
            <b class="num" safe>
              {String(drafts)}
            </b>
            <span class="small t2">em rascunho</span>
          </a>
          <a class="box stat" href="/painel/imoveis">
            <b class="num" safe>
              {String(unavailable)}
            </b>
            <span class="small t2">publicadas e indisponíveis</span>
          </a>
        </section>
        <nav class="shortcuts" aria-label="Atalhos">
          <a class="box shortcut" href="/painel/imoveis">
            <Icon name="list" size={24} />
            <span>
              <b>Imóveis</b>
              <span class="small t2">Cadastrar, publicar e confirmar a disponibilidade</span>
            </span>
          </a>
          <a class="box shortcut" href="/painel/contatos">
            <Icon name="chat" size={24} />
            <span>
              <b>Contatos</b>
              <span class="small t2">Pedidos de visita e de informação feitos no site</span>
            </span>
          </a>
          <a class="box shortcut" href="/painel/agenda">
            <Icon name="calendar" size={24} />
            <span>
              <b>Agenda</b>
              <span class="small t2">Visitas da semana e a agenda no celular</span>
            </span>
          </a>
          {user.role === "owner" ? (
            <a class="box shortcut" href="/painel/site">
              <Icon name="palette" size={24} />
              <span>
                <b>Identidade do site</b>
                <span class="small t2">Nome, cor, contatos, Sobre e Equipe</span>
              </span>
            </a>
          ) : (
            ""
          )}
          {user.role === "broker" ? (
            <a class="box shortcut" href="/painel/perfil">
              <Icon name="users" size={24} />
              <span>
                <b>Meu perfil</b>
                <span class="small t2">Foto, WhatsApp, Instagram e CRECI na Equipe</span>
              </span>
            </a>
          ) : (
            ""
          )}
          {user.role === "owner" ? (
            <a class="box shortcut" href="/painel/email">
              <Icon name="mail" size={24} />
              <span>
                <b>E-mail de envio</b>
                <span class="small t2">Servidor do link de acesso por e-mail</span>
              </span>
            </a>
          ) : (
            ""
          )}
          <a class="box shortcut" href="/painel/seguranca">
            <Icon name="shield" size={24} />
            <span>
              <b>Segurança</b>
              <span class="small t2">Passkeys, sessões e usuários</span>
            </span>
          </a>
          <a class="box shortcut" href="/">
            <Icon name="external" size={24} />
            <span>
              <b>Ver o site</b>
              <span class="small t2">Como o visitante vê</span>
            </span>
          </a>
        </nav>
        <InstalledVersion version={updateStatus?.installed ?? INSTALLED_VERSION} />
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(await html);
  });

  // Cada pessoa liga ou desliga o próprio resumo semanal (#156).
  typed.post("/resumo-semanal", { schema: { body: DigestBody } }, async (request, reply) => {
    const { user } = panelOf(request);
    const enabled = request.body.receber === "1";
    await writeDigestPreference(db, user.id, enabled);
    return reply.redirect(`/painel?aviso=resumo-${enabled ? "ligado" : "desligado"}`, 303);
  });

  // Prazo para pedir a reconfirmação da disponibilidade: só o dono muda (#156).
  typed.post(
    "/pendencias/prazo",
    { schema: { body: StaleDaysBody }, onRequest: requireOwner },
    async (request, reply) => {
      const days = parseStaleDays(request.body.dias);
      if (days === undefined) return reply.redirect("/painel?aviso=prazo-invalido", 303);
      await writeStaleDays(db, days);
      request.log.info("pendências: prazo de reconfirmação salvo");
      return reply.redirect("/painel?aviso=prazo-salvo#pendencias", 303);
    },
  );

  app.post("/sair", async (request, reply) => {
    const result = await auth.api.signOut({ headers: authHeaders(request), returnHeaders: true });
    forwardSetCookies(reply, result.headers);
    return reply.redirect("/entrar?saiu=1", 303);
  });

  await app.register(securityRoutes, {
    db,
    auth,
    site,
    marketplaceLogin: opts.marketplaceLogin ?? false,
    prefix: "/seguranca",
  });
  await app.register(emailPanelRoutes, { site, email, prefix: "/email" });
  await app.register(googlePanelRoutes, { db, site, baseUrl, prefix: "/google" });
  await app.register(marketplacePanelRoutes, {
    db,
    site,
    baseUrl,
    issuer: opts.marketplaceUrl ?? null,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    prefix: "/marketplace",
  });
  await app.register(portalPanelRoutes, { db, site, portals, prefix: "/portais" });
  await app.register(dataPanelRoutes, { db, site, storage, prefix: "/dados" });
  await app.register(catalogRoutes, { db, site, storage, baseUrl, secret, prefix: "/imoveis" });
  await app.register(demandPanelRoutes, { db, site, prefix: "/demandas" });
  await app.register(newsPanelRoutes, { db, site, news, prefix: "/novidades" });
  await app.register(installStatsPanelRoutes, {
    db,
    site,
    stats,
    prefix: "/estatisticas-anonimas",
  });
  await app.register(statsPanelRoutes, { db, site, prefix: "/estatisticas" });
  await app.register(contactPanelRoutes, { db, site, prefix: "/contatos" });
  await app.register(agendaPanelRoutes, { db, site, baseUrl, secret, prefix: "/agenda" });
  await app.register(attributeRoutes, { db, site, prefix: "/imoveis/campos" });
  await app.register(neighborhoodPanelRoutes, { db, site, prefix: "/imoveis/bairros" });
  await app.register(siteRoutes, { db, site, storage, prefix: "/site" });
  await app.register(teamPanelRoutes, { db, site, storage, prefix: "/site/equipe" });
  await app.register(distributionPanelRoutes, { db, site, prefix: "/site/contatos" });
  await app.register(profileRoutes, { db, site, storage, prefix: "/perfil" });
}
