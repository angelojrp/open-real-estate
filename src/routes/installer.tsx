import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import { type Static, Type } from "typebox";
import type { Auth } from "../auth/auth.js";
import {
  authHeaders,
  forwardSetCookies,
  loadPanelContext,
  type PanelContext,
} from "../auth/fastify.js";
import type { AppMailer, Mailer } from "../auth/mailer.js";
import {
  AlreadyInstalledError,
  installCodeMatches,
  installOwner,
  isInstalled,
  ownerAwaitingPasskey,
} from "../auth/users.js";
import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import { saveConsent } from "../install-stats/consent.js";
import type { InstallStatsService } from "../install-stats/send.js";
import {
  checkDatabase,
  checkEnvironment,
  type EnvironmentCheck,
  hasBlockingError,
} from "../installer/environment.js";
import { COLOR_PATTERN, DEFAULT_COLOR, identityRows, type SiteSettings } from "../site/settings.js";
import { CsrfField } from "../views/forms.js";
import { Icon } from "../views/icons.js";
import {
  parseStatsChoice,
  StatsChoiceBody,
  StatsChoiceForm,
  StatsFieldList,
} from "../views/install-stats.js";
import { Layout } from "../views/layout.js";
import { EMAIL_MISSING_WARNING } from "../views/panel.js";
import { PASSKEY_SCRIPTS } from "./assets.js";
import {
  EmailBody,
  type EmailFormErrors,
  type EmailFormValues,
  EmailSettingsContent,
  statusValues,
  submitEmailSettings,
  typedEmailValues,
} from "./email-settings.js";

const InstallBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    code: Type.String({ minLength: 1, maxLength: 200 }),
    name: Type.String({ minLength: 1, maxLength: 120, pattern: "\\S" }),
    email: Type.String({ format: "email", maxLength: 255 }),
    siteName: Type.String({ minLength: 1, maxLength: 120, pattern: "\\S" }),
    city: Type.String({ minLength: 1, maxLength: 120, pattern: "\\S" }),
    color: Type.String({ pattern: COLOR_PATTERN }),
  },
  { additionalProperties: false },
);

type InstallValues = Partial<Omit<Static<typeof InstallBody>, "_csrf" | "code">>;

/** Mensagem fixa por campo inválido; nada da requisição é refletido além dos valores digitados. */
const FIELD_ERRORS: Record<string, string> = {
  code: "Informe o código de instalação.",
  name: "Informe seu nome (até 120 caracteres).",
  email: "Informe um e-mail válido.",
  siteName: "Informe o nome comercial do site (até 120 caracteres).",
  city: "Informe a cidade de atuação (até 120 caracteres).",
  color: "Escolha uma cor no formato #rrggbb.",
};

function invalidField(request: FastifyRequest): string {
  const [first] = request.validationError?.validation ?? [];
  const params = (first?.params ?? {}) as { missingProperty?: string };
  const field = params.missingProperty ?? String(first?.instancePath ?? "").replace(/^\//, "");
  return FIELD_ERRORS[field] ?? "Confira os campos do formulário.";
}

/** Valores digitados, para preencher o formulário de novo depois de um erro. */
function typedValues(body: unknown): InstallValues {
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const values: InstallValues = {};
  for (const key of ["name", "email", "siteName", "city", "color"] as const) {
    const value = source[key];
    if (typeof value === "string") values[key] = value.slice(0, 255);
  }
  return values;
}

export interface InstallerOptions {
  db: Database;
  auth: Auth;
  site: SiteSettings;
  config: Config;
  /** Envio de e-mail; o instalador só consulta se está configurado. */
  mailer: Mailer;
  /** E-mail de envio configurável na etapa opcional /instalar/email (issue #107). */
  email: AppMailer;
  /** As migrações falharam na inicialização (modo de manutenção). */
  migrationFailed?: boolean;
  /** Estatísticas anônimas (#205): a escolha é o passo final, com STATS_URL definido. */
  stats: InstallStatsService;
}

const STATUS_LABELS: Record<EnvironmentCheck["status"], string> = {
  ok: "OK",
  warning: "Atenção",
  error: "Corrigir",
};
/** Selo de cada estado: ícone e texto, nunca só cor. */
const STATUS_CHIPS: Record<EnvironmentCheck["status"], string> = {
  ok: "chip-ok",
  warning: "chip-warn",
  error: "chip-err",
};
const STATUS_ICONS: Record<EnvironmentCheck["status"], "check-circle" | "alert" | "x-circle"> = {
  ok: "check-circle",
  warning: "alert",
  error: "x-circle",
};

function EnvironmentChecks({ checks }: { checks: EnvironmentCheck[] }): JSX.Element {
  return (
    <section class="stack">
      <h2>1. Verificação do ambiente</h2>
      <ul class="checks">
        {checks.map((check) => (
          <li class={check.status} data-check={check.id} data-status={check.status}>
            <strong safe>{check.label}</strong>
            <span class={`chip ${STATUS_CHIPS[check.status]}`}>
              <Icon name={STATUS_ICONS[check.status]} size={16} />
              <span safe>{STATUS_LABELS[check.status]}</span>
            </span>
            <span class="small t2 check-msg" safe>
              {check.message}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function InstallForm({
  csrf,
  error,
  values = {},
}: {
  csrf: string;
  error?: string | undefined;
  values?: InstallValues;
}): JSX.Element {
  return (
    <section class="stack">
      <h2>2. Seus dados e os do site</h2>
      <form method="post" action="/instalar" class="stack">
        <CsrfField token={csrf} />
        {error ? (
          <p class="alert alert-err" role="alert" safe>
            {error}
          </p>
        ) : (
          ""
        )}
        <fieldset>
          <legend>Acesso de dono</legend>
          <p>
            <label>
              Código de instalação (o valor de INSTALL_CODE){" "}
              <input name="code" required maxlength="200" autocomplete="off" />
            </label>
          </p>
          <p>
            <label>
              Seu nome{" "}
              <input name="name" required maxlength="120" autocomplete="name" value={values.name} />
            </label>
          </p>
          <p>
            <label>
              Seu e-mail (para o link de acesso e a recuperação por e-mail){" "}
              <input
                name="email"
                type="email"
                required
                maxlength="255"
                autocomplete="email"
                value={values.email}
              />
            </label>
          </p>
        </fieldset>
        <fieldset>
          <legend>Site</legend>
          <p>
            <label>
              Nome comercial{" "}
              <input
                name="siteName"
                required
                maxlength="120"
                placeholder="Imobiliária Exemplo"
                value={values.siteName}
              />
            </label>
          </p>
          <p>
            <label>
              Cidade de atuação{" "}
              <input
                name="city"
                required
                maxlength="120"
                autocomplete="address-level2"
                value={values.city}
              />
            </label>
          </p>
          <p>
            <label>
              Cor principal{" "}
              <input name="color" type="color" required value={values.color ?? DEFAULT_COLOR} />
            </label>
          </p>
          <p>Você poderá ajustar o nome, a cidade e a cor depois.</p>
        </fieldset>
        <PasskeyUnsupportedBeforeInstall />
        <button type="submit" class="btn btn-primary">
          Criar o acesso de dono
        </button>
      </form>
    </section>
  );
}

/** Retomada: o dono existe, mas o site ainda não tem nenhuma passkey. */
function ResumeForm({ csrf, error }: { csrf: string; error?: string | undefined }): JSX.Element {
  return (
    <section class="stack">
      <p>
        O acesso de dono já foi criado, mas a passkey ainda não foi cadastrada. Informe o código de
        instalação para continuar de onde parou.
      </p>
      <form method="post" action="/instalar/retomar" class="stack">
        <CsrfField token={csrf} />
        {error ? (
          <p class="alert alert-err" role="alert" safe>
            {error}
          </p>
        ) : (
          ""
        )}
        <p>
          <label>
            Código de instalação (o valor de INSTALL_CODE){" "}
            <input name="code" required maxlength="200" autocomplete="off" />
          </label>
        </p>
        <button type="submit" class="btn btn-primary">
          Continuar
        </button>
      </form>
    </section>
  );
}

const ResumeBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    code: Type.String({ minLength: 1, maxLength: 200 }),
  },
  { additionalProperties: false },
);

/**
 * Aviso antes de criar o dono, revelado por assets/passkey.js quando o navegador
 * não aceita passkey: o instalador fecha depois do primeiro dono, então o melhor
 * é concluir num navegador que aceite.
 */
function PasskeyUnsupportedBeforeInstall(): JSX.Element {
  return (
    <>
      <div class="alert alert-warn" role="status" data-passkey-unsupported hidden>
        <Icon name="alert" />
        <span>
          <b>Este navegador não aceita passkey.</b> A passkey é o seu acesso ao painel. Sem ela,
          você só entra pelo navegador em que concluir a instalação, enquanto a sessão durar. Abra
          este endereço num navegador atualizado (Chrome, Edge, Safari ou Firefox), num aparelho com
          bloqueio de tela (PIN, digital ou rosto), e conclua a instalação por lá.
        </span>
      </div>
      <noscript>
        <p class="alert alert-warn">
          A passkey precisa de JavaScript. Ative o JavaScript neste navegador antes de concluir a
          instalação.
        </p>
      </noscript>
    </>
  );
}

/**
 * Última etapa: o dono já está com a sessão aberta e cadastra a passkey deste
 * aparelho. Sem passkey no navegador, a página explica o que fazer.
 */
function PasskeyStep({
  emailConfigured,
  next,
}: {
  emailConfigured: boolean;
  /** Próxima etapa: o e-mail de envio, ou o painel se a hospedagem já o define. */
  next: string;
}): JSX.Element {
  return (
    <>
      <p>
        Pronto, o site está instalado e você já entrou no painel neste navegador. Falta o principal:
        cadastrar a passkey, o seu acesso nos próximos dias. O aparelho usa a digital, o rosto ou o
        PIN, sem senha.
      </p>
      {emailConfigured ? (
        ""
      ) : (
        <div class="alert alert-warn" role="status" data-email-missing>
          <Icon name="alert" />
          <span>
            <b>{EMAIL_MISSING_WARNING}.</b> A passkey é o seu único acesso fora deste navegador.
            Você pode configurar o e-mail na próxima etapa ou depois, pelo painel.
          </span>
        </div>
      )}
      <section class="stack">
        <h2>3. Cadastre a passkey deste aparelho</h2>
        <form data-passkey-register data-passkey-next={next} class="stack">
          <label>
            Nome do aparelho <input name="name" maxlength="60" placeholder="Celular" />
          </label>
          <button type="submit" class="btn btn-primary btn-block">
            <Icon name="shield" />
            Cadastrar passkey e continuar
          </button>
          <p data-passkey-status role="status"></p>
        </form>
        <div class="alert alert-warn" role="status" data-passkey-unsupported hidden>
          <Icon name="alert" />
          <span>
            <b>Este navegador não aceita passkey.</b> Você já está no painel por este navegador, e a
            sessão vale 7 dias, renovada a cada dia de uso. Para não perder o acesso, atualize este
            navegador ou ative o bloqueio de tela do aparelho (PIN, digital ou rosto) e cadastre a
            passkey em Painel › Segurança, neste mesmo navegador.
            {emailConfigured
              ? " Se perder o acesso, peça um link por e-mail em /entrar."
              : " Configure também o e-mail de envio, para poder receber o link de acesso."}
          </span>
        </div>
        <noscript>
          <p class="alert alert-warn">
            A passkey precisa de JavaScript. Ative o JavaScript e cadastre a passkey em Painel ›
            Segurança, neste mesmo navegador.
          </p>
        </noscript>
      </section>
      <p>
        <a href={next}>Cadastrar depois e continuar</a> · <a href="/">Ver o site</a>
      </p>
      <p class="small t2">
        Se sair antes de cadastrar a passkey, volte a /instalar com o código de instalação: nas 24
        horas seguintes à criação do acesso de dono, ele reabre esta etapa. Depois da passkey, o
        instalador fecha de vez, e você pode apagar a variável INSTALL_CODE no painel da hospedagem.
      </p>
    </>
  );
}

/**
 * Instalador guiado: verifica o ambiente, exige o código INSTALL_CODE, cria o
 * primeiro dono com a identidade inicial do site, abre a sessão dele e pede o
 * cadastro da passkey, sem depender de e-mail (ADR-003). Fecha de vez depois
 * que o dono é criado.
 */
export const installerRoutes: FastifyPluginAsyncTypebox<InstallerOptions> = async (
  app,
  { db, auth, site, config, mailer, email, migrationFailed = false, stats },
) => {
  /**
   * Passo final (#205): a escolha das estatísticas anônimas, só com STATS_URL
   * definido. Sem ele, a instalação termina no painel.
   */
  const STATS_STEP = "/instalar/estatisticas";
  const finalStep = () => (stats.enabled ? STATS_STEP : "/painel");
  const page = async (body: JSX.Element, heading = "Instalação", scripts = PASSKEY_SCRIPTS) => {
    const { name } = await site.identity().catch(() => ({ name: config.SITE_NAME }));
    return (
      <Layout title={`${heading} · ${name}`} scripts={scripts}>
        <main class="auth">
          <div class="box auth-card wide">
            <h1 safe>{heading}</h1>
            {body}
          </div>
        </main>
      </Layout>
    );
  };

  const closed = () =>
    page(
      <p>
        O acesso de dono já foi criado. <a href="/entrar">Entrar no painel</a> ·{" "}
        <a href="/">Ver o site</a>.
      </p>,
      "Instalação concluída",
    );

  /** O banco pode estar fora do ar: nesse caso as verificações dizem o que corrigir. */
  const installed = async () => {
    try {
      return await isInstalled(db);
    } catch {
      return false;
    }
  };

  const environment = (request: FastifyRequest) =>
    checkEnvironment({
      db,
      config,
      requestHost: request.host,
      emailConfigured: mailer.isConfigured(),
      migrationFailed,
    });

  const intro = (
    <p>
      Bem-vindo. Confira o ambiente da hospedagem e informe o código de instalação para criar o seu
      acesso de dono. Em seguida, você cadastra a passkey deste aparelho.
    </p>
  );

  const blocked = (checks: EnvironmentCheck[]) =>
    page(
      <>
        {intro}
        <EnvironmentChecks checks={checks} />
        <p>
          Corrija os itens marcados com <strong>Corrigir</strong> no painel da hospedagem, reinicie
          a aplicação e <a href="/instalar">verifique de novo</a>.
        </p>
      </>,
    );

  /**
   * Site já instalado no modo de manutenção, por exemplo depois de uma
   * atualização cuja migração falhou (#136): só a verificação do banco, sem o
   * formulário e sem as outras verificações, para o dono saber o que fazer.
   */
  const maintenance = async () =>
    page(
      <>
        <p>
          O site está em manutenção: as migrações do banco não terminaram na última inicialização da
          aplicação.
        </p>
        <EnvironmentChecks checks={[await checkDatabase(db, { migrationFailed: true })]} />
        <p>
          Reinicie a aplicação no painel da hospedagem e <a href="/instalar">verifique de novo</a>.
          Se o erro continuar depois de uma atualização, publique de novo a versão anterior e
          restaure o backup do banco feito antes dela, como manda o roteiro de atualização.
        </p>
      </>,
      "Site em manutenção",
      [],
    );

  const form = (checks: EnvironmentCheck[], csrf: string, error?: string, values?: InstallValues) =>
    page(
      <>
        {intro}
        <EnvironmentChecks checks={checks} />
        <InstallForm csrf={csrf} error={error} values={values ?? {}} />
      </>,
    );

  /** Dono à espera da passkey, só com INSTALL_CODE definido (ver ownerAwaitingPasskey). */
  const pendingOwner = async () => {
    if (!config.INSTALL_CODE) return undefined;
    try {
      return await ownerAwaitingPasskey(db);
    } catch {
      return undefined;
    }
  };

  const resume = (csrf: string, error?: string) =>
    page(<ResumeForm csrf={csrf} error={error} />, "Continuar a instalação");

  /**
   * Abre a sessão do dono e pede a passkey. Se a sessão não abrir, o dono volta
   * ao /instalar e retoma com o código, enquanto não houver passkey.
   */
  const ownerSession = async (request: FastifyRequest, reply: FastifyReply, ownerId: string) => {
    try {
      // Sessão aberta aqui, sem e-mail: o dono cadastra a passkey na etapa seguinte.
      const result = await auth.api.openOwnerSession({
        body: { userId: ownerId },
        headers: authHeaders(request),
        returnHeaders: true,
      });
      forwardSetCookies(reply, result.headers);
    } catch (error) {
      const { name } = error as { name?: string };
      request.log.error({ error: name }, "instalador: falha ao abrir a sessão do dono");
      return reply.code(503).send(
        await page(
          <p>
            O acesso de dono foi criado, mas não foi possível entrar no painel agora.{" "}
            <a href="/instalar">Tente de novo</a> com o código de instalação.
          </p>,
          "Continuar a instalação",
        ),
      );
    }
    const next = email.source() === "hosting" ? finalStep() : "/instalar/email";
    return reply.send(
      await page(
        <PasskeyStep emailConfigured={mailer.isConfigured()} next={next} />,
        "Instalação concluída",
      ),
    );
  };

  // Limite folgado: cada visita antes da instalação consulta o banco e grava um arquivo de teste.
  app.get(
    "/instalar",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      reply.type("text/html; charset=utf-8").header("cache-control", "no-store");
      if (await installed()) {
        if (await pendingOwner()) return reply.send(await resume(reply.generateCsrf()));
        if (migrationFailed) return reply.code(503).send(await maintenance());
        return reply.code(404).send(await closed());
      }
      const checks = await environment(request);
      if (hasBlockingError(checks)) return reply.code(503).send(await blocked(checks));
      return reply.send(await form(checks, reply.generateCsrf()));
    },
  );

  app.post(
    "/instalar",
    {
      schema: { body: InstallBody },
      attachValidation: true,
      preValidation: app.csrfProtection,
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      reply.type("text/html; charset=utf-8").header("cache-control", "no-store");
      if (await installed()) return reply.code(404).send(await closed());
      const checks = await environment(request);
      if (!config.INSTALL_CODE) return reply.code(403).send(await blocked(checks));
      if (hasBlockingError(checks)) return reply.code(503).send(await blocked(checks));
      const csrf = reply.generateCsrf();
      const values = typedValues(request.body);
      if (request.validationError) {
        const error = invalidField(request);
        return reply.code(400).send(await form(checks, csrf, error, values));
      }
      const body = request.body as Static<typeof InstallBody>;
      if (!installCodeMatches(config.INSTALL_CODE, body.code)) {
        request.log.warn("instalador: código de instalação incorreto");
        const error = "Código de instalação incorreto. Confira o valor de INSTALL_CODE.";
        return reply.code(403).send(await form(checks, csrf, error, values));
      }
      let ownerId: string;
      try {
        ownerId = await installOwner(
          db,
          { name: body.name, email: body.email },
          identityRows({ name: body.siteName, city: body.city, color: body.color }),
        );
      } catch (error) {
        if (error instanceof AlreadyInstalledError) return reply.code(404).send(await closed());
        throw error;
      }
      request.log.info("instalador: dono criado");
      return ownerSession(request, reply, ownerId);
    },
  );

  // Retomada com o código enquanto o site não tem passkey. Mesmo limite do
  // formulário de instalação: o código é o único fator.
  app.post(
    "/instalar/retomar",
    {
      schema: { body: ResumeBody },
      attachValidation: true,
      preValidation: app.csrfProtection,
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      reply.type("text/html; charset=utf-8").header("cache-control", "no-store");
      if (!(await installed())) return reply.redirect("/instalar", 303);
      const ownerId = await pendingOwner();
      if (!ownerId) return reply.code(404).send(await closed());
      const csrf = reply.generateCsrf();
      if (request.validationError) {
        return reply.code(400).send(await resume(csrf, "Informe o código de instalação."));
      }
      const body = request.body as Static<typeof ResumeBody>;
      if (!installCodeMatches(config.INSTALL_CODE, body.code)) {
        request.log.warn("instalador: código de instalação incorreto na retomada");
        const error = "Código de instalação incorreto. Confira o valor de INSTALL_CODE.";
        return reply.code(403).send(await resume(csrf, error));
      }
      request.log.info("instalador: sessão do dono reaberta antes da passkey");
      return ownerSession(request, reply, ownerId);
    },
  );

  // ── Etapa 4 (opcional): e-mail de envio, com a sessão que o instalador abriu ──

  const emailPage = async (
    reply: FastifyReply,
    ownerEmail: string,
    state: { values: EmailFormValues; error?: string; errors?: EmailFormErrors | undefined },
  ) =>
    page(
      <>
        <p>
          Último passo, opcional: o e-mail de envio. Com ele, o site manda o link de acesso ao
          painel e a recuperação por e-mail. Se ainda não tiver os dados da caixa de e-mail, pule e
          configure depois em Painel › E-mail de envio.
        </p>
        <section class="stack">
          <h2>4. Configure o e-mail de envio (opcional)</h2>
          <EmailSettingsContent
            status={email.status()}
            csrf={reply.generateCsrf()}
            action="/instalar/email"
            ownerEmail={ownerEmail}
            values={state.values}
            error={state.error}
            errors={state.errors}
            skipHref={finalStep()}
          />
        </section>
      </>,
      "E-mail de envio",
      [],
    );

  /** Dono conferido no onRequest do POST /instalar/email. */
  const owners = new WeakMap<FastifyRequest, PanelContext>();

  /** Só o dono, com sessão aberta, depois da instalação. */
  const ownerOf = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!(await installed())) return null;
    const context = await loadPanelContext(auth, request, reply);
    return context?.user.role === "owner" ? context : null;
  };

  const EmailQuery = Type.Object(
    { pronto: Type.Optional(Type.Literal("1")) },
    { additionalProperties: false },
  );

  app.get(
    "/instalar/email",
    {
      schema: { querystring: EmailQuery },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const owner = await ownerOf(request, reply);
      if (!owner) return reply.redirect((await installed()) ? "/entrar" : "/instalar", 303);
      if (email.source() === "hosting") return reply.redirect(finalStep(), 303);
      reply.type("text/html; charset=utf-8");
      if (request.query.pronto && email.source() === "panel") {
        return reply.send(
          await page(
            <>
              <p class="alert alert-ok" role="status">
                <Icon name="check-circle" />
                <span>
                  E-mail de teste enviado e configuração salva. O link de acesso por e-mail já
                  funciona.
                </span>
              </p>
              <p>
                <a class="btn btn-primary" href={finalStep()}>
                  {stats.enabled ? "Continuar" : "Ir para o painel"}
                </a>
              </p>
            </>,
            "E-mail de envio",
            [],
          ),
        );
      }
      return reply.send(
        await emailPage(reply, owner.user.email, { values: statusValues(email.status()) }),
      );
    },
  );

  app.post(
    "/instalar/email",
    {
      schema: { body: EmailBody },
      attachValidation: true,
      // Sessão conferida antes do CSRF e da validação: sem ela, nada é lido.
      onRequest: async (request, reply) => {
        const owner = await ownerOf(request, reply);
        if (!owner) {
          return reply
            .code(401)
            .type("text/plain; charset=utf-8")
            .send("Sessão inválida ou encerrada.");
        }
        owners.set(request, owner);
      },
      preValidation: app.csrfProtection,
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const owner = owners.get(request);
      if (!owner) throw new Error("Sessão do dono não conferida.");
      const { name } = await site.identity();
      const result = await submitEmailSettings({
        request,
        email,
        ownerEmail: owner.user.email,
        ownerId: owner.user.id,
        siteName: name,
      });
      if (result.ok) return reply.redirect("/instalar/email?pronto=1", 303);
      if (result.status === 409) return reply.redirect(finalStep(), 303);
      const html = await emailPage(reply, owner.user.email, {
        values: typedEmailValues(request.body),
        error: result.error,
        errors: result.errors,
      });
      return reply.code(result.status).type("text/html; charset=utf-8").send(html);
    },
  );

  // ── Passo final (opcional): estatísticas anônimas (#205, ADR-014 §7) ──

  const statsPage = (reply: FastifyReply, error?: string) =>
    page(
      <>
        <p>
          Último passo: quer ajudar o projeto com estatísticas anônimas? O Open Real Estate não sabe
          quantos sites estão no ar nem em quais versões. Com esses números, o projeto sabe quantas
          instalações uma correção de segurança precisa alcançar e quais bancos e versões do Node.js
          manter. Nada é enviado sem a sua escolha, e você muda depois em Painel › Estatísticas
          anônimas.
        </p>
        <section class="stack">
          <h2>Estatísticas anônimas (opcional)</h2>
          <StatsFieldList />
          <StatsChoiceForm csrf={reply.generateCsrf()} action={STATS_STEP} error={error} />
        </section>
      </>,
      "Estatísticas anônimas",
      [],
    );

  /** O passo só vale para o dono, com STATS_URL e sem resposta ainda. */
  const statsPending = async () => stats.enabled && (await stats.readConsent()) === null;

  app.get(
    STATS_STEP,
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const owner = await ownerOf(request, reply);
      if (!owner) return reply.redirect((await installed()) ? "/entrar" : "/instalar", 303);
      if (!(await statsPending())) return reply.redirect("/painel", 303);
      return reply.type("text/html; charset=utf-8").send(await statsPage(reply));
    },
  );

  app.post(
    STATS_STEP,
    {
      schema: { body: StatsChoiceBody },
      attachValidation: true,
      // Sessão conferida antes do CSRF e da validação: sem ela, nada é lido.
      onRequest: async (request, reply) => {
        const owner = await ownerOf(request, reply);
        if (!owner) {
          return reply
            .code(401)
            .type("text/plain; charset=utf-8")
            .send("Sessão inválida ou encerrada.");
        }
      },
      preValidation: app.csrfProtection,
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      if (!(await statsPending())) return reply.redirect("/painel", 303);
      const choice = request.validationError
        ? { error: "Escolha Informar ou Agora não." }
        : parseStatsChoice(request.body);
      if ("error" in choice) {
        return reply
          .code(400)
          .type("text/html; charset=utf-8")
          .send(await statsPage(reply, choice.error));
      }
      await saveConsent(db, choice, new Date());
      stats.invalidate();
      request.log.info({ share: choice.share }, "instalador: escolha das estatísticas gravada");
      const code = choice.share ? "estatisticas-ligadas" : "estatisticas-recusadas";
      return reply.redirect(`/painel?aviso=${code}`, 303);
    },
  );
};
