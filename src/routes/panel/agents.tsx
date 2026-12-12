import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import { AGENT_PATH } from "../../agents/contract.js";
import { agentAccessEnabled, setAgentAccess } from "../../agents/settings.js";
import { listProperties } from "../../catalog/catalog.js";
import type { Database } from "../../db/client.js";
import type { SiteSettings } from "../../site/settings.js";
import {
  CsrfField,
  Notice,
  type NoticeMessage,
  noticeFor,
  ok,
  okKeep,
  Section,
} from "../../views/forms.js";
import { Chip, PanelHead, PanelPage, panelShell } from "../../views/panel.js";
import { SharingForm, sharingRows } from "../../views/sharing.js";
import { assetUrl } from "../assets.js";
import { requireOwner } from "./context.js";
import { COPY_SCRIPT } from "./google.js";
import { SharingBody, saveAgentSharing } from "./sharing.js";

export const AGENTS_PANEL_PATH = "/painel/agentes";

const NOTICES: Record<string, NoticeMessage> = {
  ligado: okKeep("Acesso ligado. Agentes de IA já podem consultar as ofertas marcadas."),
  desligado: ok("Acesso desligado. O endereço deixou de responder."),
  salva: ok("Escolha salva. Vale já na próxima consulta."),
};

const Query = Type.Object(
  { aviso: Type.Optional(Type.String({ maxLength: 40 })) },
  { additionalProperties: false },
);
const ToggleBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    liberar: Type.Union([Type.Literal("1"), Type.Literal("0")]),
  },
  { additionalProperties: false },
);

/**
 * Tela "Agentes de IA" (/painel/agentes, ADR-018, #30), só do dono: liga e
 * desliga as consultas por MCP e escolhe as ofertas que ficam de fora.
 */
export const agentPanelRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  site: SiteSettings;
  baseUrl: string;
}> = async (app, { db, site, baseUrl }) => {
  app.addHook("onRequest", requireOwner);
  const address = new URL(AGENT_PATH, baseUrl).href;

  app.get("/", { schema: { querystring: Query } }, async (request, reply) => {
    const { aviso } = request.query;
    const notice = noticeFor(NOTICES, aviso);
    const [identity, enabled, properties] = await Promise.all([
      site.identity(),
      agentAccessEnabled(db),
      listProperties(db),
    ]);
    const shell = panelShell(request, reply, identity.name);
    const html = await (
      <PanelPage
        shell={shell}
        title="Agentes de IA"
        current="google"
        scripts={[assetUrl(COPY_SCRIPT)]}
      >
        <PanelHead
          title="Agentes de IA"
          back={{ href: "/painel/google", label: "Google e Agentes de IA" }}
        />
        <Notice notice={notice} />
        <Section title="Acesso">
          <p>
            Com o acesso ligado, assistentes e outros agentes de IA compatíveis com MCP podem buscar
            os seus imóveis e responder com o link do anúncio.
          </p>
          <p class="row">
            {enabled ? (
              <Chip tone="ok" icon="check-circle">
                Ligado
              </Chip>
            ) : (
              <Chip tone="line" icon="info">
                Desligado
              </Chip>
            )}
            <span class="t2">
              {enabled
                ? "Qualquer agente que conheça o endereço pode consultar."
                : "Nenhum agente consulta os imóveis por este endereço."}
            </span>
          </p>
          <p class="small t2">
            O acesso é público, sem senha, e só de leitura. Os agentes veem o que o site já mostra:
            as ofertas publicadas, disponíveis e marcadas abaixo, e os contatos do site. Nunca veem
            interessados, visitas, proprietários, observações nem o endereço oculto.
          </p>
          {enabled ? (
            <p class="row" data-copy>
              <input
                id="endereco-mcp"
                class="input"
                readonly
                value={address}
                aria-label="Endereço para agentes (MCP)"
                size="60"
              />
            </p>
          ) : (
            ""
          )}
          <form method="post" action={`${AGENTS_PANEL_PATH}/acesso`} class="inline">
            <CsrfField token={shell.csrf} />
            <input type="hidden" name="liberar" value={enabled ? "0" : "1"} />
            <button type="submit" class={enabled ? "btn btn-secondary btn-sm" : "btn btn-primary"}>
              {enabled ? "Desligar acesso" : "Ligar acesso"}
            </button>
          </form>
        </Section>
        <Section title="Ofertas" id="ofertas">
          <p class="small t2">
            Toda oferta nova já vem marcada. Desmarcar vale só para esta consulta: o anúncio
            continua no site, onde buscadores e agentes podem ler a página.
          </p>
          <SharingForm
            action={`${AGENTS_PANEL_PATH}/ofertas`}
            csrf={shell.csrf}
            rows={sharingRows(properties)}
          />
        </Section>
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(html);
  });

  app.post("/acesso", { schema: { body: ToggleBody } }, async (request, reply) => {
    const enabled = request.body.liberar === "1";
    await setAgentAccess(db, enabled);
    request.log.info(`agentes: acesso ${enabled ? "ligado" : "desligado"}`);
    return reply.redirect(`${AGENTS_PANEL_PATH}?aviso=${enabled ? "ligado" : "desligado"}`, 303);
  });

  app.post("/ofertas", { schema: { body: SharingBody } }, async (request, reply) => {
    const { oferta, enviar = [] } = request.body;
    await saveAgentSharing(db, oferta, enviar);
    return reply.redirect(`${AGENTS_PANEL_PATH}?aviso=salva`, 303);
  });
};
