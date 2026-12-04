import fastifyCookie from "@fastify/cookie";
import fastifyCsrfProtection from "@fastify/csrf-protection";
import fastifyFormbody from "@fastify/formbody";
import fastifyRateLimit from "@fastify/rate-limit";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Fastify, { type FastifyRequest } from "fastify";
import { ALERT_HOURLY_CAP } from "./alerts/model.js";
import { AlertDispatcher } from "./alerts/notify.js";
import { createAuth, isSecureBaseUrl } from "./auth/auth.js";
import { authBridgeRoutes } from "./auth/fastify.js";
import { createMailer, type Mailer, type SmtpTransportFactory } from "./auth/mailer.js";
import { marketplaceIssuer } from "./auth/marketplace-login.js";
import { type Config, trustProxySetting } from "./config.js";
import { type BackgroundTasks, createBackgroundTasks } from "./contacts/background.js";
import { createGlobalCap, type GlobalCap } from "./contacts/form-guard.js";
import { createRetentionScheduler, type RetentionScheduler } from "./contacts/retention.js";
import { contentSecurityPolicy } from "./csp.js";
import type { Database } from "./db/client.js";
import { parseInstallMethod } from "./install-stats/contract.js";
import { createInstallStats, type InstallStatsService } from "./install-stats/send.js";
import { createStorage, type MediaStorage } from "./media/storage.js";
import { createNewsFeed, type NewsFeedService } from "./news/fetch.js";
import type { NewsPublicKeys } from "./news/trust.js";
import { WeeklyDigestScheduler } from "./pending/digest.js";
import { createPortalKeys } from "./portals/keys.js";
import { aboutRoutes } from "./routes/about.js";
import { alertRoutes } from "./routes/alerts.js";
import { assetRoutes } from "./routes/assets.js";
import { calendarFeedRoutes } from "./routes/calendar.js";
import { contactRoutes } from "./routes/contact.js";
import { contactErasureRoutes } from "./routes/erasure.js";
import { healthRoutes } from "./routes/health.js";
import { homeRoutes } from "./routes/home.js";
import { identityImageRoutes } from "./routes/identity.js";
import { installerRoutes } from "./routes/installer.js";
import { listingRoutes } from "./routes/listing.js";
import { loginRoutes } from "./routes/login.js";
import { maintenanceHook } from "./routes/maintenance.js";
import { marketplaceFeedRoutes } from "./routes/marketplace-feed.js";
import { neighborhoodRoutes } from "./routes/neighborhoods.js";
import { ownerReportRoutes } from "./routes/owner-report.js";
import { panelRoutes } from "./routes/panel/index.js";
import { publicPhotoRoutes } from "./routes/photos.js";
import { portalFeedRoutes } from "./routes/portal-feed.js";
import { privacyRoutes } from "./routes/privacy.js";
import { seoRoutes } from "./routes/seo.js";
import { teamRoutes } from "./routes/team.js";
import { themeRoutes } from "./routes/theme.js";
import { createSiteSettings } from "./site/settings.js";
import { createUpdateChecker } from "./updates/releases.js";

export interface AppDeps {
  config: Config;
  db: Database;
  /** Envio de e-mail; os testes passam um que só guarda as mensagens. */
  mailer?: Mailer;
  /** Conexão SMTP do e-mail de envio; os testes passam uma que só guarda as mensagens. */
  smtpTransport?: SmtpTransportFactory;
  /** Erro das migrações na inicialização: a aplicação abre em modo de manutenção. */
  migrationError?: unknown;
  /** Armazenamento das fotos; por padrão, o disco local em MEDIA_DIR. */
  storage?: MediaStorage;
  /** Cliente HTTP da consulta de versões e das chamadas ao marketplace; os testes passam um falso. */
  fetch?: typeof fetch;
  /**
   * Limpeza dos dados de terceiros disparada por requisição (ADR-011 §3). Os
   * testes a desligam (false) e chamam a função de limpeza com relógio controlado.
   */
  retention?: boolean;
  /** Teto global de pedidos do anúncio por hora; os testes passam um menor. */
  contactCap?: GlobalCap;
  /** Teto global de alertas criados por hora (#175); os testes passam um menor. */
  alertCap?: GlobalCap;
  /**
   * Disparo dos avisos do alerta (#175) depois das respostas. Ligado por padrão;
   * os testes o desligam e chamam dispatchAlerts, menos os que passam o relógio.
   */
  alertDispatch?: boolean | { clock: () => Date };
  /**
   * Resumo semanal disparado pelo acesso (#156). Ligado por padrão; os testes o
   * desligam, menos os do resumo, que passam o relógio.
   */
  weeklyDigest?: boolean | { clock: () => Date };
  /**
   * Novidades do projeto (#204): os testes passam as chaves públicas de um par
   * gerado na hora e o relógio. Sem NEWS_FEED_URL, a busca fica desligada.
   */
  news?: { keys?: NewsPublicKeys; clock?: () => Date };
  /**
   * Envio das estatísticas anônimas (#205) disparado pelo acesso. Os testes o
   * desligam por padrão (como o resumo semanal) ou passam o relógio.
   */
  installStats?: boolean | { clock: () => Date };
}

declare module "fastify" {
  interface FastifyInstance {
    /** Disparo do resumo semanal; null quando desligado ou em manutenção. */
    weeklyDigest: WeeklyDigestScheduler | null;
    /** Disparo dos avisos do alerta de imóvel novo (#175); null quando desligado ou em manutenção. */
    alertDispatcher: AlertDispatcher | null;
    /** Feed de Novidades do projeto (#204); desligado com NEWS_FEED_URL vazio. */
    newsFeed: NewsFeedService;
    /** Estatísticas anônimas da instalação (#205); envio desligado com STATS_URL vazio. */
    installStats: InstallStatsService;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    /** Limpeza idempotente dos dados de terceiros vencidos (ADR-011 §3). */
    retention: RetentionScheduler;
    /** Tarefas depois da resposta, como a confirmação por e-mail (#167); os testes esperam por settled(). */
    backgroundTasks: BackgroundTasks;
  }
}

/** Monta a aplicação sem abrir porta; os testes usam app.inject(). */
export async function buildApp(
  {
    config,
    db,
    mailer,
    smtpTransport,
    migrationError,
    storage = createStorage(config),
    fetch,
    retention = true,
    contactCap,
    alertCap = createGlobalCap(ALERT_HOURLY_CAP),
    alertDispatch = true,
    weeklyDigest = true,
    news: newsDeps = {},
    installStats: installStatsDeps = true,
  }: AppDeps,
  options: { logStream?: NodeJS.WritableStream } = {},
) {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Sem querystring no log: o link de acesso leva o token na URL.
      serializers: {
        req: (request: FastifyRequest) => ({
          method: request.method,
          url: request.url.split("?")[0] ?? "",
          remoteAddress: request.ip,
        }),
      },
      ...(options.logStream ? { stream: options.logStream } : {}),
    },
    trustProxy: trustProxySetting(config.TRUST_PROXY),
  }).withTypeProvider<TypeBoxTypeProvider>();

  const secure = isSecureBaseUrl(config);
  // O e-mail de envio é opcional (ADR-003): o painel e o instalador consultam app.mailer.
  // A tela "E-mail de envio" grava a configuração e a troca na hora (issue #107).
  const email = await createMailer({
    config,
    db,
    log: app.log,
    ...(smtpTransport ? { transport: smtpTransport } : {}),
  });
  const appMailer = mailer ?? email;
  app.decorate("mailer", appMailer);
  const auth = createAuth({ config, db, mailer: appMailer, log: app.log });
  const marketplaceUrl = marketplaceIssuer(config.MARKETPLACE_URL);
  const csp = contentSecurityPolicy();

  app.addHook("onSend", async (_request, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    if (!reply.hasHeader("referrer-policy")) reply.header("referrer-policy", "same-origin");
    // Uma rota pode definir a própria CSP (a página do imóvel com vídeo incorporado).
    if (
      String(reply.getHeader("content-type") ?? "").startsWith("text/html") &&
      !reply.hasHeader("content-security-policy")
    ) {
      reply.header("content-security-policy", csp);
    }
  });

  await app.register(fastifyFormbody);
  await app.register(fastifyCookie, { secret: config.AUTH_SECRET });
  await app.register(fastifyCsrfProtection, {
    cookieKey: secure ? "__Host-ore.csrf" : "ore.csrf",
    cookieOpts: { signed: true, httpOnly: true, sameSite: "lax", secure, path: "/" },
  });
  // Limites por rota (config.rateLimit), pelo IP calculado com TRUST_PROXY.
  await app.register(fastifyRateLimit, { global: false });

  // Modo de manutenção: sem as migrações, só o instalador (diagnóstico) e o tema respondem.
  const maintenance = migrationError !== undefined;
  if (maintenance) app.addHook("onRequest", maintenanceHook);

  // Prazos do ADR-011 sem depender de cron: a limpeza roda na inicialização
  // (server.ts) e, depois, no máximo uma vez por hora, disparada por uma
  // requisição, depois da resposta. No modo de manutenção não há tabelas.
  const backgroundTasks = createBackgroundTasks();
  app.decorate("backgroundTasks", backgroundTasks);
  // Um desligamento não corta um e-mail em andamento.
  app.addHook("onClose", async () => backgroundTasks.settled());
  const scheduler = createRetentionScheduler({ db, log: app.log });
  app.decorate("retention", scheduler);
  if (retention && !maintenance) {
    app.addHook("onResponse", async () => {
      scheduler.maybeRun();
    });
  }

  // Identidade do site (instalador e painel); SITE_NAME vale até a instalação.
  const site = createSiteSettings(db, config.SITE_NAME);

  await app.register(healthRoutes, { db });
  await app.register(homeRoutes, {
    db,
    site,
    baseUrl: config.BASE_URL,
    secret: config.AUTH_SECRET,
    alertCap,
  });
  await app.register(aboutRoutes, { site });
  await app.register(listingRoutes, {
    db,
    site,
    baseUrl: config.BASE_URL,
    secret: config.AUTH_SECRET,
    ...(contactCap ? { contactCap } : {}),
    background: backgroundTasks,
  });
  await app.register(neighborhoodRoutes, { db, site, baseUrl: config.BASE_URL });
  await app.register(seoRoutes, { db, site, baseUrl: config.BASE_URL });
  await app.register(contactErasureRoutes, { db, site, secret: config.AUTH_SECRET });
  await app.register(alertRoutes, {
    db,
    site,
    secret: config.AUTH_SECRET,
    baseUrl: config.BASE_URL,
    cap: alertCap,
    background: backgroundTasks,
  });
  await app.register(privacyRoutes, { site });
  await app.register(calendarFeedRoutes, { db, site, baseUrl: config.BASE_URL });
  await app.register(ownerReportRoutes, { db, site });
  await app.register(marketplaceFeedRoutes, { db, site, baseUrl: config.BASE_URL });
  // Feed dos portais (#174): a chave do endereço é derivada do AUTH_SECRET.
  const portals = createPortalKeys(config.AUTH_SECRET, config.BASE_URL);
  await app.register(portalFeedRoutes, { db, site, portals, baseUrl: config.BASE_URL });
  await app.register(teamRoutes, { db, site, storage });
  await app.register(contactRoutes, { db, site });
  await app.register(themeRoutes, { site });
  await app.register(assetRoutes);
  await app.register(publicPhotoRoutes, { db, storage });
  await app.register(identityImageRoutes, { site, storage });
  await app.register(authBridgeRoutes, { auth, baseUrl: config.BASE_URL });
  // Estatísticas anônimas (#205, ADR-014): só com a escolha "Informar" do dono.
  const stats = createInstallStats({
    db,
    url: maintenance ? "" : config.STATS_URL,
    installMethod: parseInstallMethod(config.INSTALL_METHOD),
    log: app.log,
    ...(typeof installStatsDeps === "object" ? { now: installStatsDeps.clock } : {}),
    ...(fetch ? { fetch } : {}),
  });
  app.decorate("installStats", stats);
  if (installStatsDeps && stats.enabled) {
    // Primeiro acesso da semana a qualquer página, depois da resposta.
    app.addHook("onResponse", async () => stats.trigger());
  }
  app.addHook("onClose", async () => stats.idle());
  await app.register(installerRoutes, {
    stats,
    db,
    auth,
    site,
    config,
    mailer: appMailer,
    email,
    migrationFailed: maintenance,
  });
  await app.register(loginRoutes, {
    auth,
    site,
    mailer: appMailer,
    baseUrl: config.BASE_URL,
    marketplace: marketplaceUrl !== null,
  });
  const updates = createUpdateChecker({
    db,
    url: config.UPDATE_CHECK_URL,
    log: app.log,
    ...(fetch ? { fetch } : {}),
  });
  // Novidades (#204, ADR-014): o feed é buscado depois da resposta do painel.
  const news = createNewsFeed({
    db,
    url: maintenance ? "" : config.NEWS_FEED_URL,
    log: app.log,
    ...(newsDeps.keys ? { keys: newsDeps.keys } : {}),
    ...(newsDeps.clock ? { now: newsDeps.clock } : {}),
    ...(fetch ? { fetch } : {}),
  });
  app.decorate("newsFeed", news);
  app.addHook("onClose", async () => news.idle());
  await app.register(panelRoutes, {
    db,
    auth,
    site,
    storage,
    updates,
    news,
    stats,
    wizardUrl: config.UPDATE_WIZARD_URL,
    baseUrl: config.BASE_URL,
    secret: config.AUTH_SECRET,
    email,
    portals,
    marketplaceLogin: marketplaceUrl !== null,
    marketplaceUrl,
    ...(fetch ? { fetch } : {}),
    prefix: "/painel",
  });

  // Resumo semanal (#156): sem cron na hospedagem compartilhada, o primeiro
  // acesso da semana dispara o envio depois da resposta (handbook de infra, §1).
  const digest =
    weeklyDigest && !maintenance
      ? new WeeklyDigestScheduler(
          { db, mailer: appMailer, site, baseUrl: config.BASE_URL, log: app.log, news },
          typeof weeklyDigest === "object" ? weeklyDigest.clock : undefined,
        )
      : null;
  app.decorate("weeklyDigest", digest);
  if (digest) {
    app.addHook("onResponse", async () => digest.trigger());
    app.addHook("onClose", async () => digest.idle());
  }

  // Alerta de imóvel novo (#175): sem fila, na mesma estratégia do resumo. Um
  // POST do painel (publicar, editar, importar) faz a rodada sair logo depois
  // da resposta; fora isso, a rodada sai no máximo a cada 15 minutos.
  const alerts =
    alertDispatch && !maintenance
      ? new AlertDispatcher(
          {
            db,
            mailer: appMailer,
            site,
            log: app.log,
            secret: config.AUTH_SECRET,
            baseUrl: config.BASE_URL,
          },
          typeof alertDispatch === "object" ? alertDispatch.clock : undefined,
        )
      : null;
  app.decorate("alertDispatcher", alerts);
  if (alerts) {
    app.addHook("onResponse", async (request) => {
      if (request.method === "POST" && request.url.startsWith("/painel")) alerts.touch();
      alerts.trigger();
    });
    app.addHook("onClose", async () => alerts.idle());
  }

  return app;
}
