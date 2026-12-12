import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { sendInvitation } from "../../auth/invite.js";
import {
  type BrokerMember,
  createUser,
  EmailTakenError,
  findUser,
  inviteBroker,
  listUsers,
  MemberUnavailableError,
  removeUser,
  revokeSessions,
  TeamFullError,
} from "../../auth/users.js";
import type { Database } from "../../db/client.js";
import { listConnections } from "../../marketplace/credentials.js";
import { normalizeWhatsapp, type SiteSettings } from "../../site/settings.js";
import { listUnlinkedMembers, MAX_TEAM_MEMBERS } from "../../site/team.js";
import {
  ActionButton,
  CsrfField,
  err,
  FieldError,
  invalidAttrs,
  NOT_SAVED_FIELDS,
  Notice,
  type NoticeMessage,
  noticeFor,
  ok,
  Section,
  warn,
} from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import {
  type Confirmation,
  ConfirmContent,
  ConfirmLink,
  DESTINATIONS_PANEL_PATH,
  PanelHead,
  PanelPage,
  panelShell,
  SETTINGS_BACK,
  TeamTabs,
} from "../../views/panel.js";
import { panelOf, ROLE_LABELS, requireOwner } from "./context.js";
import { ConnectionList } from "./marketplace.js";

const removeAccess = (name: string): Confirmation => ({
  title: `Remover o acesso de ${name}?`,
  text: "A pessoa sai do painel na hora: as sessões e as passkeys dela são apagadas. Os imóveis não mudam.",
  confirmLabel: "Remover acesso",
});

const BASE = "/painel/seguranca/usuarios";

/** Avisos depois de cada ação; a URL só carrega o código, nunca o texto. */
const NOTICES: Record<string, NoticeMessage> = {
  "convite-enviado": ok("Acesso criado e convite enviado por e-mail."),
  "convite-sem-email": warn(
    "O acesso existe, mas o convite não saiu: falta configurar o e-mail de envio. Depois, use Reenviar convite.",
  ),
  "convite-falhou": warn(
    "O acesso existe, mas o convite não saiu. Confira o e-mail de envio e use Reenviar convite.",
  ),
  "convite-reenviado": ok("Convite enviado de novo."),
  "ja-entrou": warn("Essa pessoa já entrou no painel. Não precisa de convite."),
  "usuario-removido": ok("Acesso removido. As sessões e passkeys da pessoa foram apagadas."),
  "proprio-usuario": err("Você não pode remover o próprio acesso."),
  "sessoes-encerradas": ok("Sessões encerradas."),
  "nao-encontrado": err("Item não encontrado."),
};

type InviteField = "name" | "email" | "role" | "memberId" | "whatsapp";
type InviteValues = Partial<Record<InviteField, string>>;
type InviteErrors = Partial<Record<InviteField, string>>;

/** Mensagens fixas dos campos do convite; o que foi digitado só volta no próprio campo. */
const INVITE_ERRORS: Record<InviteField, string> = {
  name: "Informe o nome da pessoa.",
  email: "Informe um e-mail válido.",
  role: "Escolha o que a pessoa pode fazer.",
  memberId: "Essa pessoa já tem acesso ou saiu da Equipe. Escolha outra.",
  whatsapp: "Informe o WhatsApp com DDD, por exemplo (DD) 99999-0000.",
};
const EMAIL_TAKEN = "Este e-mail já tem acesso ao painel.";
const TEAM_FULL = `A Equipe já tem ${MAX_TEAM_MEMBERS} pessoas, o máximo. Escolha uma que já existe.`;

const INVITE_FIELDS = ["name", "email", "role", "memberId", "whatsapp"] as const;

/** Só os campos conhecidos, em texto e cortados no tamanho do formulário, para devolver a tela. */
function inviteValues(body: unknown): InviteValues {
  const raw = (body ?? {}) as Record<string, unknown>;
  const values: InviteValues = {};
  for (const field of INVITE_FIELDS) {
    const value = raw[field];
    if (typeof value === "string") values[field] = value.slice(0, 255);
  }
  return values;
}

/** Papéis do convite, do mais comum ao mais amplo. */
const INVITE_ROLES = [
  { role: "assistant", label: "Assistente", detail: "Todos os imóveis, contatos e visitas." },
  {
    role: "broker",
    label: "Corretor",
    detail: "Só os imóveis dele e os contatos que ele atende. Aparece na Equipe do site.",
  },
  { role: "owner", label: "Dono", detail: "Tudo, inclusive configurações e acessos." },
] as const;

const Query = Type.Object(
  { aviso: Type.Optional(Type.String({ maxLength: 40 })) },
  { additionalProperties: false },
);

const IdParams = Type.Object(
  { id: Type.String({ format: "uuid" }) },
  { additionalProperties: false },
);

const InviteBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    name: Type.String({ pattern: "\\S", maxLength: 120 }),
    email: Type.String({ format: "email", maxLength: 255 }),
    role: Type.Union([Type.Literal("owner"), Type.Literal("assistant"), Type.Literal("broker")]),
    /** Corretor (#139): pessoa da Equipe que já existe; vazio cria uma nova com o nome do convite. */
    memberId: Type.Optional(Type.Union([Type.Literal(""), Type.String({ format: "uuid" })])),
    /** Corretor com pessoa nova: o WhatsApp dela, obrigatório. */
    whatsapp: Type.Optional(Type.String({ maxLength: 100 })),
  },
  { additionalProperties: false },
);

const CsrfBody = Type.Object(
  { _csrf: Type.Optional(Type.String({ maxLength: 200 })) },
  { additionalProperties: false },
);

export interface UsersOptions {
  db: Database;
  site: SiteSettings;
  /** Endereço público do site, para o link de /entrar no convite. */
  baseUrl: string;
}

/** Campos recusados pelo schema, conferidos um a um para marcar cada um na tela. */
function invalidInvite(values: InviteValues): InviteErrors {
  const errors: InviteErrors = {};
  for (const field of INVITE_FIELDS) {
    if (!Value.Check(InviteBody.properties[field], values[field] ?? undefined)) {
      if (values[field] === undefined && (field === "memberId" || field === "whatsapp")) continue;
      errors[field] = INVITE_ERRORS[field];
    }
  }
  return Object.keys(errors).length > 0 ? errors : { name: INVITE_ERRORS.name };
}

/** "Corretor (Bia na Equipe) · 2 sessões abertas", ou o convite à espera. */
function userDetail(item: Awaited<ReturnType<typeof listUsers>>[number]): string {
  const role = `${ROLE_LABELS[item.role][0]?.toUpperCase()}${ROLE_LABELS[item.role].slice(1)}`;
  const parts = [item.memberName ? `${role} (${item.memberName} na Equipe)` : role];
  if (item.invited) parts.push("ainda não entrou");
  else {
    if (item.passkeys > 0) {
      parts.push(`${item.passkeys} ${item.passkeys === 1 ? "passkey" : "passkeys"}`);
    }
    parts.push(
      item.sessions === 0
        ? "nenhuma sessão aberta"
        : `${item.sessions} ${item.sessions === 1 ? "sessão aberta" : "sessões abertas"}`,
    );
  }
  return parts.join(" · ");
}

/** Formulário do convite. Os campos do corretor só aparecem com o papel dele (CSS, :has). */
function InviteForm({
  csrf,
  values,
  errors,
  members,
}: {
  csrf: string;
  values: InviteValues;
  errors: InviteErrors;
  members: Awaited<ReturnType<typeof listUnlinkedMembers>>;
}): JSX.Element {
  const error = (field: InviteField) => <FieldError id={`erro-${field}`} message={errors[field]} />;
  const invalid = (field: InviteField) => invalidAttrs(`erro-${field}`, errors[field]);
  const role = INVITE_ROLES.some((item) => item.role === values.role) ? values.role : "assistant";
  return (
    <form method="post" action={BASE} class="box pn-form invite-form">
      <CsrfField token={csrf} />
      <div class="form-grid two">
        <label class="field">
          <span class="label">Nome</span>
          <input
            class="input"
            name="name"
            value={values.name ?? ""}
            required
            maxlength="120"
            {...invalid("name")}
          />
          {error("name")}
        </label>
        <label class="field">
          <span class="label">E-mail</span>
          <input
            class="input"
            name="email"
            type="email"
            value={values.email ?? ""}
            required
            maxlength="255"
            {...invalid("email")}
          />
          {error("email")}
        </label>
      </div>
      <fieldset class="field stack invite-roles">
        <legend class="label">O que a pessoa pode fazer</legend>
        {INVITE_ROLES.map((item) => (
          <label class="radio-card">
            <input type="radio" name="role" value={item.role} checked={item.role === role} />
            <span class="stack">
              <b>{item.label}</b>
              <span class="small t2">{item.detail}</span>
            </span>
          </label>
        ))}
        {error("role")}
      </fieldset>
      <div class="form-grid two invite-broker">
        {members.length > 0 || errors.memberId ? (
          <label class="field">
            <span class="label">Pessoa da Equipe</span>
            <select class="select" name="memberId" {...invalid("memberId")}>
              <option value="">Criar com o nome acima</option>
              {members.map((member) => (
                <option value={member.id} selected={member.id === values.memberId} safe>
                  {member.isPublic ? member.name : `${member.name} (oculta no site)`}
                </option>
              ))}
            </select>
            {error("memberId")}
          </label>
        ) : (
          ""
        )}
        <label class="field">
          <span class="label">WhatsApp do corretor</span>
          <input
            class="input"
            name="whatsapp"
            type="tel"
            value={values.whatsapp ?? ""}
            maxlength="25"
            placeholder="(DD) 99999-0000"
            {...invalid("whatsapp")}
          />
          {members.length > 0 ? (
            <span class="hint">Só para criar uma pessoa nova na Equipe.</span>
          ) : (
            ""
          )}
          {error("whatsapp")}
        </label>
      </div>
      <div class="row form-submit">
        <a class="btn btn-secondary" href={BASE}>
          Cancelar
        </a>
        <button type="submit" class="btn btn-primary">
          Enviar convite
        </button>
      </div>
    </form>
  );
}

/**
 * Usuários do painel (/painel/seguranca/usuarios, ADR-003 §3): papéis, convite,
 * remoção, sessões de outra pessoa e o acesso do marketplace. Só o dono. Saiu
 * da tela de Segurança para Configurações (#249), com os mesmos endereços.
 */
export const userRoutes: FastifyPluginAsyncTypebox<UsersOptions> = async (
  app,
  { db, site, baseUrl },
) => {
  app.addHook("onRequest", requireOwner);

  const back = (aviso: keyof typeof NOTICES) => `${BASE}?aviso=${aviso}`;

  app.get("/", { schema: { querystring: Query } }, async (request, reply) => {
    const { user } = panelOf(request);
    const [allUsers, identity, marketplace] = await Promise.all([
      listUsers(db),
      site.identity(),
      listConnections(db),
    ]);
    const notice = noticeFor(NOTICES, request.query.aviso);
    const shell = panelShell(request, reply, identity.name);
    const csrf = shell.csrf;
    const html = await (
      <PanelPage shell={shell} title="Usuários" current="configuracoes">
        <PanelHead title="Equipe e usuários" back={SETTINGS_BACK}>
          <a class="btn btn-primary" href={`${BASE}/novo`}>
            <Icon name="plus" />
            Dar acesso
          </a>
        </PanelHead>
        <TeamTabs current="usuarios" />
        <Notice notice={notice} />
        <Section title="Quem acessa o painel">
          <ul class="list">
            {allUsers.map((item) => (
              <li>
                <Icon name="user" />
                <span class="grow stack user-info">
                  <b safe>{item.name}</b>
                  <span class="small t2" safe>
                    {item.email}
                  </span>
                  <span class="small t2" safe>
                    {userDetail(item)}
                  </span>
                </span>
                {item.id === user.id ? (
                  <span class="chip">você</span>
                ) : (
                  <span class="row">
                    {item.invited ? (
                      <ActionButton
                        action={`${BASE}/${item.id}/convite`}
                        csrf={csrf}
                        label="Reenviar convite"
                        ariaLabel={`Reenviar convite a ${item.name}`}
                      />
                    ) : (
                      ""
                    )}
                    {item.sessions > 0 ? (
                      <ActionButton
                        action={`${BASE}/${item.id}/encerrar-sessoes`}
                        csrf={csrf}
                        label="Encerrar sessões"
                        ariaLabel={`Encerrar as sessões de ${item.name}`}
                      />
                    ) : (
                      ""
                    )}
                    <ConfirmLink
                      {...removeAccess(item.name)}
                      href={`${BASE}/${item.id}/excluir`}
                      action={`${BASE}/${item.id}/remover`}
                      csrf={csrf}
                      label="Remover"
                      ariaLabel={`Remover o acesso de ${item.name}`}
                    />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Marketplace" id="marketplace">
          <ConnectionList connections={marketplace} csrf={csrf} disconnectLabel="Revogar acesso" />
          <div class="row">
            <a class="btn btn-secondary btn-sm" href={`${DESTINATIONS_PANEL_PATH}#marketplaces`}>
              {marketplace.length > 0
                ? "Conexões e ofertas divulgadas"
                : "Conectar a um marketplace"}
            </a>
          </div>
        </Section>
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(html);
  });

  const invitePage = async (
    request: FastifyRequest,
    reply: FastifyReply,
    values: InviteValues = {},
    errors: InviteErrors = {},
  ) => {
    const [unlinked, identity] = await Promise.all([listUnlinkedMembers(db), site.identity()]);
    const shell = panelShell(request, reply, identity.name);
    const failed = Object.keys(errors).length > 0;
    const html = await (
      <PanelPage shell={shell} title="Dar acesso" current="configuracoes">
        <PanelHead title="Dar acesso ao painel" back={{ href: BASE, label: "Usuários" }} />
        <Notice notice={failed ? NOT_SAVED_FIELDS : undefined} />
        <InviteForm csrf={shell.csrf} values={values} errors={errors} members={unlinked} />
      </PanelPage>
    );
    return reply
      .code(failed ? 400 : 200)
      .type("text/html; charset=utf-8")
      .send(html);
  };

  app.get("/novo", async (request, reply) => invitePage(request, reply));

  /** Manda o convite e devolve o aviso da lista. */
  const invite = async (
    request: FastifyRequest,
    target: { email: string; name: string },
    sent: "convite-enviado" | "convite-reenviado",
  ) => {
    const { mailer } = request.server;
    if (!mailer.isConfigured()) return back("convite-sem-email");
    const delivered = await sendInvitation(mailer, request.log, {
      to: target.email,
      name: target.name,
      inviterName: panelOf(request).user.name,
      siteName: (await site.identity()).name,
      baseUrl,
    });
    return back(delivered ? sent : "convite-falhou");
  };

  app.get("/:id/excluir", { schema: { params: IdParams } }, async (request, reply) => {
    const target = (await listUsers(db)).find((item) => item.id === request.params.id);
    if (!target) return reply.redirect(back("nao-encontrado"), 303);
    const shell = panelShell(request, reply, (await site.identity()).name);
    const html = await (
      <PanelPage shell={shell} title="Remover acesso" current="configuracoes">
        <ConfirmContent
          {...removeAccess(target.name)}
          action={`${BASE}/${target.id}/remover`}
          csrf={shell.csrf}
          cancelHref={BASE}
        />
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(html);
  });

  app.post(
    "/",
    { schema: { body: InviteBody }, attachValidation: true },
    async (request, reply) => {
      const values = inviteValues(request.body);
      const fail = (errors: InviteErrors) => invitePage(request, reply, values, errors);
      if (request.validationError) return fail(invalidInvite(values));
      const { name, email, role, memberId = "", whatsapp = "" } = request.body;
      let member: BrokerMember | undefined;
      if (role === "broker") {
        // Um acesso, uma pessoa: a que já existe ou uma nova, com o WhatsApp (#139).
        const normalized = memberId ? undefined : normalizeWhatsapp(whatsapp);
        if (!memberId && !normalized) return fail({ whatsapp: INVITE_ERRORS.whatsapp });
        member = memberId ? { memberId } : { whatsapp: normalized as string };
      }
      try {
        if (member) await inviteBroker(db, { name, email }, member);
        else await createUser(db, { name, email, role });
      } catch (error) {
        if (error instanceof EmailTakenError) return fail({ email: EMAIL_TAKEN });
        if (error instanceof MemberUnavailableError) {
          return fail({ memberId: INVITE_ERRORS.memberId });
        }
        if (error instanceof TeamFullError) return fail({ memberId: TEAM_FULL });
        throw error;
      }
      request.log.info({ role }, "painel: acesso criado");
      return reply.redirect(await invite(request, { email, name }, "convite-enviado"), 303);
    },
  );

  // "Reenviar convite": só para quem ainda não entrou, com limite de envios.
  app.post(
    "/:id/convite",
    {
      schema: { params: IdParams, body: CsrfBody },
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const target = (await listUsers(db)).find((item) => item.id === request.params.id);
      if (!target) return reply.redirect(back("nao-encontrado"), 303);
      if (!target.invited) return reply.redirect(back("ja-entrou"), 303);
      return reply.redirect(await invite(request, target, "convite-reenviado"), 303);
    },
  );

  app.post(
    "/:id/remover",
    { schema: { params: IdParams, body: CsrfBody } },
    async (request, reply) => {
      const result = await removeUser(db, panelOf(request).user.id, request.params.id);
      if (result === "self") return reply.redirect(back("proprio-usuario"), 303);
      if (result === "not-found") return reply.redirect(back("nao-encontrado"), 303);
      if (result === "not-owner") {
        return reply.errorPage("owner-only");
      }
      request.log.info("painel: acesso removido");
      return reply.redirect(back("usuario-removido"), 303);
    },
  );

  app.post(
    "/:id/encerrar-sessoes",
    { schema: { params: IdParams, body: CsrfBody } },
    async (request, reply) => {
      if (!(await findUser(db, request.params.id))) {
        return reply.redirect(back("nao-encontrado"), 303);
      }
      await revokeSessions(db, request.params.id);
      return reply.redirect(back("sessoes-encerradas"), 303);
    },
  );
};
