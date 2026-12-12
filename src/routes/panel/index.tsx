import fastifyMultipart from "@fastify/multipart";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { listTodayVisits } from "../../agenda/visits.js";
import type { Auth } from "../../auth/auth.js";
import { authHeaders, forwardSetCookies, loadPanelContext } from "../../auth/fastify.js";
import type { AppMailer } from "../../auth/mailer.js";
import { loginUrl } from "../../auth/return-to.js";
import { listPasskeys } from "../../auth/users.js";
import { managedPropertiesFilter } from "../../catalog/access.js";
import { listProperties } from "../../catalog/catalog.js";
import { MAX_PHOTO_BYTES, MAX_PHOTOS_PER_UPLOAD } from "../../catalog/photos.js";
import { countContacts, countNewContacts, listWaitingContacts } from "../../contacts/contacts.js";
import {
  CONTACT_ALERT_SECTION,
  writeContactAlertPreference,
} from "../../contacts/new-contact-alert.js";
import type { Database } from "../../db/client.js";
import { sampleDemoPhoto } from "../../demo/photos.js";
import type { InstallStatsService } from "../../install-stats/send.js";
import type { FetchClientDocument } from "../../marketplace/client-metadata.js";
import type { FetchConnectionStatus } from "../../marketplace/status.js";
import type { MediaStorage } from "../../media/storage.js";
import type { NewsFeedService } from "../../news/fetch.js";
import { loadPanelNews } from "../../news/news.js";
import { listExpiringAuthorizations } from "../../owners/owners.js";
import { writeDigestPreference } from "../../pending/digest.js";
import { parseStaleDays } from "../../pending/model.js";
import { loadPending, pendingCount, readStaleDays, writeStaleDays } from "../../pending/pending.js";
import type { PortalKeys } from "../../portals/keys.js";
import { hasContact, type SiteSettings } from "../../site/settings.js";
import { memberIdOfUser } from "../../site/team.js";
import { INSTALLED_VERSION, type UpdateChecker, updateWizardLink } from "../../updates/releases.js";
import { NewContactsPending } from "../../views/contacts.js";
import { Notice, type NoticeMessage, noticeFor, ok } from "../../views/forms.js";
import { SetupList, setupSteps, TodayVisits } from "../../views/home.js";
import { Icon } from "../../views/icons.js";
import { StatsNotice } from "../../views/install-stats.js";
import { NewsCard, NewsSecurityBanner } from "../../views/news.js";
import { ExpiringAuthorizationsPending } from "../../views/owner.js";
import { MoreMenu, PanelHead, PanelPage, panelShell } from "../../views/panel.js";
import { PENDING_LIMIT, PendingList, pendingSummary } from "../../views/pending.js";
import { DEMO_PATH } from "../../views/site.js";
import { InstalledVersion, UpdateNotice } from "../../views/updates.js";
import { notFound } from "../errors.js";
import { agendaPanelRoutes } from "./agenda.js";
import { agentPanelRoutes } from "./agents.js";
import { appInstallRoutes } from "./app-install.js";
import { attributeRoutes } from "./attributes.js";
import { catalogRoutes, LIST_FILTERS } from "./catalog.js";
import { contactPanelRoutes } from "./contacts.js";
import { catalogActorOf, panelOf, requireOwner } from "./context.js";
import { dataPanelRoutes } from "./data.js";
import { demandPanelRoutes } from "./demands.js";
import { destinationPanelRoutes } from "./destinations.js";
import { distributionPanelRoutes } from "./distribution.js";
import { emailPanelRoutes } from "./email.js";
import { googlePanelRoutes } from "./google.js";
import { installStatsPanelRoutes } from "./install-stats.js";
import { neighborhoodPanelRoutes } from "./neighborhoods.js";
import { newsPanelRoutes } from "./news.js";
import { profileRoutes } from "./profile.js";
import { pushPanelRoutes } from "./push.js";
import { securityRoutes } from "./security.js";
import { settingsPanelRoutes } from "./settings.js";
import { siteRoutes } from "./site.js";
import { statsPanelRoutes } from "./stats.js";
import { teamPanelRoutes } from "./team.js";
import { cleanUploads, saveToDisk } from "./upload.js";
import { userRoutes } from "./users.js";

/** Contatos novos listados nas pendências do início; o resto fica no link para a lista. */
/** Números do Início: imóveis de cada situação, com a lista já filtrada no link. */
const HOME_NUMBERS = [
  { filter: "publicadas", label: "no site" },
  { filter: "rascunhos", label: "em rascunho" },
  { filter: "indisponiveis", label: "indisponíveis" },
] as const;

/** Avisos do Início (#156), por código fixo; nunca refletidos da URL. */
const HOME_NOTICES = {
  "disponibilidade-confirmada": ok("Disponibilidade confirmada."),
  "oferta-indisponivel": ok("A oferta saiu do site."),
  "estatisticas-ligadas": ok(
    "Obrigado. As estatísticas anônimas vão uma vez por semana; veja o que é enviado em Estatísticas anônimas.",
  ),
  "estatisticas-recusadas": ok(
    "Tudo bem, nada é enviado. Se mudar de ideia, ligue em Estatísticas anônimas.",
  ),
} satisfies Record<string, NoticeMessage>;

const HomeQuery = Type.Object(
  {
    aviso: Type.Optional(Type.String({ maxLength: 40 })),
    // Pendência aberta por inteiro, pelo link "e mais N" (#274).
    ver: Type.Optional(Type.String({ maxLength: 20 })),
  },
  { additionalProperties: false },
);

const DemoOffQuery = Type.Object(
  { motivo: Type.Optional(Type.String({ maxLength: 20 })) },
  { additionalProperties: false },
);

const ContactAlertBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    email: Type.Optional(Type.Literal("1")),
  },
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
  /** Endereço e chave do feed dos portais (tela Portais e marketplaces, #174). */
  portals: PortalKeys;
  /** "Entrar com Google" pelo provedor de identidade (#37, #330). */
  identityProvider?: boolean;
  /** Consulta do status da aprovação (#332); por padrão, safeFetchJson em produção. */
  fetchStatus?: FetchConnectionStatus;
  /** Busca da descoberta do marketplace (#333); por padrão, safeFetchJson em produção. */
  fetchDiscovery?: FetchClientDocument;
  /** Site de demonstração (DEMO_MODE, #224): entrada por perfil e fotos de exemplo. */
  demo?: boolean;
  /** Instalação por Docker (INSTALL_METHOD=docker, ADR-020): o aviso de versão leva ao guia do VPS. */
  docker?: boolean;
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
    demo = false,
    docker = false,
  } = opts;
  app.decorateRequest("panel", null);
  app.decorate("countNewContacts", (request: FastifyRequest) =>
    countNewContacts(db, catalogActorOf(request)),
  );

  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "no-store");
  });

  // Sessão conferida no onRequest, antes de qualquer validação ou leitura do corpo.
  app.addHook("onRequest", async (request, reply) => {
    const context = await loadPanelContext(auth, request, reply);
    if (!context && demo) {
      // Sem sessão na demonstração: de volta aos perfis. Quem tinha sessão perdeu-a na restauração.
      const restarted = Object.keys(request.cookies).some((name) => name.endsWith("session_token"));
      return reply.redirect(restarted ? `${DEMO_PATH}?aviso=reiniciada` : DEMO_PATH, 303);
    }
    if (!context) {
      if (request.method === "GET") return reply.redirect(loginUrl(request.url), 303);
      return reply.errorPage("session-ended");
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
      // Na demonstração, o arquivo enviado é descartado e entra uma foto de exemplo (#224):
      // nenhuma imagem de visitante fica no endereço do projeto.
      if (demo && "data" in value) value.data = await sampleDemoPhoto();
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

  // Dentro do plugin, o endereço que não existe também pede sessão e mostra o menu.
  app.setNotFoundHandler((request, reply) => notFound(request, reply));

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
      contactTotals,
      newContacts,
      visits,
      expiring,
      panelNews,
    ] = await Promise.all([
      listPasskeys(db, user.id),
      site.identity(),
      listProperties(db, scope),
      loadPending({ db, scope, now, staleDays }),
      countContacts(db, actor, now),
      listWaitingContacts(db, actor, now, PENDING_LIMIT),
      listTodayVisits(db, actor, now),
      listExpiringAuthorizations(db, actor, now),
      loadPanelNews(db, news, user),
    ]);
    const notice = noticeFor(HOME_NOTICES, request.query.aviso);
    // Só o dono atualiza o site, então só ele dispara a consulta e vê o aviso.
    const updateStatus = user.role === "owner" ? await updates.status() : undefined;
    // Aviso único das estatísticas (#205): só para o dono, com STATS_URL e sem resposta.
    const askStats = user.role === "owner" && stats.enabled && (await stats.readConsent()) === null;
    const offers = properties.flatMap((property) => property.offers);
    const nothingOnline = !offers.some((offer) => offer.status === "published" && offer.available);
    const total = pendingCount(pending) + contactTotals.new + expiring.length;
    // Instalação nova (#274): só o dono completa os passos, então só ele os vê.
    // Na demonstração, o passo do e-mail nunca se completa (o envio fica desligado).
    const steps =
      user.role === "owner" && !demo
        ? setupSteps({
            hasContact: hasContact(identity),
            propertyId: properties[0]?.id ?? null,
            published: offers.some((offer) => offer.publishedAt !== null),
            emailConfigured: app.mailer.isConfigured(),
          })
        : [];
    const settingUp = steps.some((step) => !step.done);
    const shell = panelShell(request, reply, identity.name);
    // O passo do e-mail já diz o que o aviso fixo diria.
    if (settingUp) shell.emailMissing = false;
    const html = (
      <PanelPage shell={shell} title="Início" current="inicio">
        <PanelHead title={`Olá, ${user.name}`}>
          <a class="btn btn-primary" href="/painel/imoveis/novo">
            <Icon name="plus" />
            Cadastrar imóvel
          </a>
        </PanelHead>
        {settingUp && nothingOnline && total === 0 ? (
          ""
        ) : (
          <p class="t2" data-pending-summary safe>
            {pendingSummary(total)}
          </p>
        )}
        <Notice notice={notice} />
        <NewsSecurityBanner news={panelNews} csrf={shell.csrf} />
        <TodayVisits visits={visits} userId={user.id} />
        <SetupList steps={steps} />
        {updateStatus ? (
          <UpdateNotice
            status={updateStatus}
            wizardLink={updateWizardLink(wizardUrl, baseUrl, INSTALLED_VERSION)}
            docker={docker}
          />
        ) : (
          ""
        )}
        {askStats ? <StatsNotice csrf={shell.csrf} /> : ""}
        {passkeys.length === 0 && !demo ? (
          <div class="alert alert-info" role="status">
            <Icon name="info" />
            <span>
              Entre com a digital, o rosto ou o PIN do aparelho, sem esperar o e-mail:{" "}
              <a href="/painel/seguranca">cadastre este aparelho</a>.
            </span>
          </div>
        ) : (
          ""
        )}
        <div class="stack" id="pendencias">
          <NewContactsPending total={contactTotals.new} items={newContacts} now={now} />
          <ExpiringAuthorizationsPending
            items={expiring}
            all={request.query.ver === "autorizacoes"}
          />
          <PendingList
            groups={pending}
            csrf={shell.csrf}
            others={contactTotals.new + expiring.length}
            open={request.query.ver}
            nothingOnline={nothingOnline}
          />
        </div>
        {properties.length === 0 ? (
          ""
        ) : (
          <section class="stats" aria-label="Seus imóveis">
            {HOME_NUMBERS.map(({ filter, label }) => (
              <a class="box stat" href={`/painel/imoveis?situacao=${filter}`}>
                <b class="num" safe>
                  {String(properties.filter(LIST_FILTERS[filter].match).length)}
                </b>
                <span class="small t2">{label}</span>
              </a>
            ))}
          </section>
        )}
        <NewsCard news={panelNews} />
        <InstalledVersion version={updateStatus?.installed ?? INSTALLED_VERSION} />
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(await html);
  });

  // Ação desligada na demonstração (#224): a tela abre, a gravação não.
  if (demo) {
    typed.get("/desligado", { schema: { querystring: DemoOffQuery } }, async (request, reply) => {
      const shell = panelShell(request, reply, (await site.identity()).name);
      const limit = request.query.motivo === "limite";
      const html = await (
        <PanelPage shell={shell} title="Desligado na demonstração" current="inicio">
          <PanelHead
            title="Desligado na demonstração"
            back={{ href: "/painel", label: "Início" }}
          />
          <div class="alert alert-info" role="status">
            <Icon name="info" />
            <span>
              {limit
                ? "Você fez muitas alterações em pouco tempo. Espere alguns minutos ou até a demonstração voltar ao início."
                : "Esta ação fica desligada na demonstração: ela enviaria e-mail, mudaria o acesso de outras pessoas, levaria dados para fora ou usaria um serviço externo. Nada foi gravado. No seu site, ela funciona normalmente."}
            </span>
          </div>
          <p>
            <a class="btn btn-secondary" href="/painel">
              Voltar ao Início
            </a>
          </p>
        </PanelPage>
      );
      return reply.type("text/html; charset=utf-8").send(html);
    });
  }

  // Itens do menu que não cabem na barra inferior do celular (#250).
  typed.get("/mais", async (request, reply) => {
    const shell = panelShell(request, reply, (await site.identity()).name);
    const html = await (
      <PanelPage shell={shell} title="Mais" current="mais">
        <PanelHead title="Mais" />
        <MoreMenu shell={shell} />
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(html);
  });

  // Cada pessoa liga ou desliga o próprio aviso de contato novo por e-mail (#232).
  typed.post(
    "/avisos-de-contato",
    { schema: { body: ContactAlertBody } },
    async (request, reply) => {
      const { user } = panelOf(request);
      const enabled = request.body.email === "1";
      await writeContactAlertPreference(db, user.id, enabled);
      return reply.redirect(
        `/painel/seguranca?aviso=avisos-${enabled ? "ligados" : "desligados"}#${CONTACT_ALERT_SECTION}`,
        303,
      );
    },
  );

  // Cada pessoa liga ou desliga o próprio resumo semanal (#156).
  typed.post("/resumo-semanal", { schema: { body: DigestBody } }, async (request, reply) => {
    const { user } = panelOf(request);
    const enabled = request.body.receber === "1";
    await writeDigestPreference(db, user.id, enabled);
    return reply.redirect(
      `/painel/seguranca?aviso=resumo-${enabled ? "ligado" : "desligado"}`,
      303,
    );
  });

  // Prazo para pedir a reconfirmação da disponibilidade: só o dono muda (#156).
  typed.post(
    "/pendencias/prazo",
    { schema: { body: StaleDaysBody }, onRequest: requireOwner },
    async (request, reply) => {
      const days = parseStaleDays(request.body.dias);
      if (days === undefined)
        return reply.redirect("/painel/email?aviso=prazo-invalido#reconfirmacao", 303);
      await writeStaleDays(db, days);
      request.log.info("pendências: prazo de reconfirmação salvo");
      return reply.redirect("/painel/email?aviso=prazo-salvo", 303);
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
    identityProvider: opts.identityProvider ?? false,
    prefix: "/seguranca",
  });
  await app.register(userRoutes, { db, site, baseUrl, prefix: "/seguranca/usuarios" });
  await app.register(settingsPanelRoutes, { site, prefix: "/configuracoes" });
  await app.register(emailPanelRoutes, { db, site, email, prefix: "/email" });
  await app.register(googlePanelRoutes, { db, site, baseUrl, prefix: "/google" });
  await app.register(destinationPanelRoutes, {
    db,
    site,
    portals,
    baseUrl,
    secret,
    ...(opts.fetchStatus ? { fetchStatus: opts.fetchStatus } : {}),
    ...(opts.fetchDiscovery ? { fetchDiscovery: opts.fetchDiscovery } : {}),
  });
  await app.register(agentPanelRoutes, { db, site, baseUrl, prefix: "/agentes" });
  await app.register(dataPanelRoutes, { db, site, storage, prefix: "/dados" });
  await app.register(catalogRoutes, {
    db,
    site,
    storage,
    baseUrl,
    secret,
    portals,
    prefix: "/imoveis",
  });
  await app.register(demandPanelRoutes, { db, site, baseUrl, secret, prefix: "/demandas" });
  await app.register(newsPanelRoutes, { db, site, news, prefix: "/novidades" });
  await app.register(installStatsPanelRoutes, {
    db,
    site,
    stats,
    prefix: "/estatisticas-anonimas",
  });
  await app.register(statsPanelRoutes, { db, site, prefix: "/estatisticas" });
  await app.register(contactPanelRoutes, { db, site, secret, prefix: "/contatos" });
  await app.register(agendaPanelRoutes, { db, site, baseUrl, secret, prefix: "/agenda" });
  await app.register(attributeRoutes, { db, site, prefix: "/imoveis/campos" });
  await app.register(neighborhoodPanelRoutes, { db, site, prefix: "/imoveis/bairros" });
  await app.register(siteRoutes, { db, site, storage, prefix: "/site" });
  await app.register(teamPanelRoutes, { db, site, storage, prefix: "/site/equipe" });
  await app.register(distributionPanelRoutes, { db, site, prefix: "/site/contatos" });
  await app.register(profileRoutes, { db, site, storage, prefix: "/perfil" });
  // Instalar no celular (#233, ADR-021): todos os papéis, aberta por Minha conta.
  await app.register(appInstallRoutes, { site, baseUrl, prefix: "/aplicativo" });
  // Avisos no celular (#234, ADR-022): dono e corretor, aberta por Minha conta.
  await app.register(pushPanelRoutes, {
    db,
    site,
    push: app.push,
    secret,
    baseUrl,
    prefix: "/avisos-no-celular",
  });
}
