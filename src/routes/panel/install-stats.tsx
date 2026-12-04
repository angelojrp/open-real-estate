import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { Database } from "../../db/client.js";
import { type Consent, saveConsent } from "../../install-stats/consent.js";
import type { InstallStatsService } from "../../install-stats/send.js";
import type { SiteSettings } from "../../site/settings.js";
import { formatDate, Notice, Section } from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import {
  parseStatsChoice,
  STATS_CHOICE_PATH,
  STATS_PANEL_PATH,
  StatsChoiceBody,
  StatsChoiceForm,
  StatsFieldList,
  StatsSent,
} from "../../views/install-stats.js";
import { PanelHead, PanelPage, panelShell } from "../../views/panel.js";
import { requireOwner } from "./context.js";

/** Avisos da página, por código fixo; nunca refletidos da URL. */
const NOTICES = {
  ligadas: "Estatísticas anônimas ligadas. O envio sai uma vez por semana.",
  desligadas: "Estatísticas anônimas desligadas. Nada mais é enviado, e o código foi apagado.",
} as const;

const PageQuery = Type.Object(
  { aviso: Type.Optional(Type.String({ maxLength: 40 })) },
  { additionalProperties: false },
);

function StatusLine({ consent, enabled }: { consent: Consent | null; enabled: boolean }) {
  if (consent?.choice === "share") {
    return (
      <p data-stats-status="share">
        <b>Ligadas.</b>{" "}
        {consent.uf ? (
          <span safe>{`A UF informada é ${consent.uf}.`}</span>
        ) : (
          "A UF não é informada."
        )}{" "}
        {enabled
          ? ""
          : "O envio está desligado na configuração desta instalação (STATS_URL vazio)."}
      </p>
    );
  }
  return (
    <p data-stats-status={consent ? "declined" : "unanswered"}>
      <b>Desligadas.</b>{" "}
      {consent
        ? `Você escolheu não informar em ${formatDate(new Date(consent.answeredAt))}.`
        : "Você ainda não escolheu."}{" "}
      Nada é enviado.
    </p>
  );
}

/**
 * Estatísticas anônimas da instalação (/painel/estatisticas-anonimas, #205),
 * só do dono: liga e desliga o envio e mostra "Ver o que é enviado", com o
 * JSON exato do último envio e a prévia do próximo.
 */
export const installStatsPanelRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  site: SiteSettings;
  stats: InstallStatsService;
}> = async (app, { db, site, stats }) => {
  app.addHook("onRequest", requireOwner);

  async function render(
    request: FastifyRequest,
    reply: FastifyReply,
    state: { notice?: string | undefined; error?: string } = {},
  ) {
    const [identity, consent, last, preview] = await Promise.all([
      site.identity(),
      stats.readConsent(),
      stats.lastSend(),
      // A prévia não pode derrubar a página que tem o botão de desligar.
      stats.preview().catch((error: unknown) => {
        request.log.warn(
          { error: (error as { name?: string }).name },
          "estatísticas anônimas: prévia indisponível",
        );
        return null;
      }),
    ]);
    const shell = panelShell(request, reply, identity.name);
    const sharing = consent?.choice === "share";
    return (
      <PanelPage shell={shell} title="Estatísticas anônimas" current="estatisticas-anonimas">
        <PanelHead title="Estatísticas anônimas" />
        <Notice message={state.notice} />
        {stats.enabled ? (
          ""
        ) : (
          <div class="alert alert-info" role="status" data-stats-disabled>
            <Icon name="info" />
            <span>
              Esta instalação não tem endereço para o envio (STATS_URL vazio): nada é enviado,
              qualquer que seja a escolha abaixo.
            </span>
          </div>
        )}
        <Section title="Sua escolha">
          <p>
            As estatísticas anônimas ajudam o projeto a saber quantos sites estão no ar, em quais
            versões e com qual banco, para priorizar correções e manter a lista de compatibilidade.
            Elas só saem com a sua escolha, e você muda quando quiser.
          </p>
          <StatusLine consent={consent} enabled={stats.enabled} />
          <StatsFieldList />
          <StatsChoiceForm
            csrf={shell.csrf}
            action={STATS_CHOICE_PATH}
            consent={consent}
            error={state.error}
            declineLabel={sharing ? "Desligar" : "Agora não"}
          />
        </Section>
        <Section title="Ver o que é enviado" id="enviado">
          {sharing ? (
            <StatsSent last={last} preview={preview ? JSON.stringify(preview) : null} />
          ) : (
            <p class="t2">Com as estatísticas desligadas, nada é enviado.</p>
          )}
        </Section>
      </PanelPage>
    );
  }

  app.get("/", { schema: { querystring: PageQuery } }, async (request, reply) => {
    const code = request.query.aviso;
    const notice =
      code && Object.hasOwn(NOTICES, code) ? NOTICES[code as keyof typeof NOTICES] : undefined;
    return reply
      .type("text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .send(await render(request, reply, { notice }));
  });

  app.post(
    "/escolha",
    { schema: { body: StatsChoiceBody }, attachValidation: true },
    async (request, reply) => {
      if (request.validationError) {
        return reply
          .code(400)
          .type("text/html; charset=utf-8")
          .send(await render(request, reply, { error: "Escolha Informar ou Agora não." }));
      }
      const choice = parseStatsChoice(request.body);
      if ("error" in choice) {
        return reply
          .code(400)
          .type("text/html; charset=utf-8")
          .send(await render(request, reply, { error: choice.error }));
      }
      await saveConsent(db, choice, new Date());
      stats.invalidate();
      request.log.info({ share: choice.share }, "estatísticas anônimas: escolha do dono gravada");
      if (request.body.voltar === "inicio") {
        const code = choice.share ? "estatisticas-ligadas" : "estatisticas-recusadas";
        return reply.redirect(`/painel?aviso=${code}`, 303);
      }
      return reply.redirect(
        `${STATS_PANEL_PATH}?aviso=${choice.share ? "ligadas" : "desligadas"}`,
        303,
      );
    },
  );
};
