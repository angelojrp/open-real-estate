import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { listPortalOffers, listProperties } from "../../catalog/catalog.js";
import { listDestinations } from "../../destinations/overview.js";
import type { DestinationType } from "../../destinations/selection.js";
import { countSent } from "../../destinations/situation.js";
import { listConnections } from "../../marketplace/credentials.js";
import {
  listEndedConnections,
  refreshDueStatuses,
  STATUS_RETURN_INTERVAL_MS,
  statusFetcher,
} from "../../marketplace/status.js";
import { safeFetchJson } from "../../net/safe-fetch.js";
import { siteIssues } from "../../portals/vrsync.js";
import type { SiteIdentity } from "../../site/settings.js";
import { Notice, type NoticeMessage, noticeFor, Section, warn } from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import { OfferChoiceForm } from "../../views/offer-choice.js";
import { PanelHead, PanelPage, panelShell } from "../../views/panel.js";
import { offlineLabel } from "../../views/sharing.js";
import { assetUrl } from "../assets.js";
import { requireOwner } from "./context.js";
import {
  destinationOfferRoutes,
  portalIssuesOf,
  type SharedOfferRow,
  sharedOfferRows,
} from "./destination-offers.js";
import { COPY_SCRIPT } from "./google.js";
import {
  connectionLabel,
  MARKETPLACE_NOTICES,
  MARKETPLACE_SHARING_PATH,
  type MarketplacePanelOptions,
  MarketplaceSection,
  MarketplaceToken,
  marketplacePanelRoutes,
} from "./marketplace.js";
import {
  PORTAL_NOTICES,
  PORTAL_SHARING_PATH,
  type PortalPanelOptions,
  PortalSection,
  portalPanelRoutes,
} from "./portals.js";

/** O que uma ação devolve à tela quando não redireciona. */
export interface DestinationsState {
  notice?: NoticeMessage | undefined;
  /** Chave da conexão manual recém-criada, só nesta resposta. */
  token?: string;
  tokenName?: string;
  /** Formulário da conexão manual. */
  name?: string;
  nameError?: string;
  /** Formulário do endereço do marketplace. */
  address?: string;
  addressError?: string;
  /** Formulário do portal novo. */
  portalName?: string;
  portalNameError?: string;
}

export type RenderDestinations = (
  request: FastifyRequest,
  reply: FastifyReply,
  state?: DestinationsState,
) => Promise<string>;

export type DestinationPanelOptions = MarketplacePanelOptions & PortalPanelOptions;

const NOTICES = {
  ...MARKETPLACE_NOTICES,
  ...PORTAL_NOTICES,
  "destino-desligado": warn("Esse destino já não está ligado."),
};

const Query = Type.Object(
  {
    aviso: Type.Optional(Type.String({ maxLength: 40 })),
    voltou: Type.Optional(Type.String({ maxLength: 8 })),
  },
  { additionalProperties: false },
);

/**
 * "Ofertas para destinos novos" (ADR-024 §4): o ponto de partida de cada tipo,
 * que o dono vê e muda com ou sem destinos ligados.
 */
function NewDestinations({
  rows,
  identity,
  csrf,
}: {
  rows: SharedOfferRow[];
  identity: SiteIdentity;
  csrf: string;
}): JSX.Element {
  if (rows.length === 0) return "";
  const lists = [
    {
      type: "marketplace",
      title: "Marketplaces novos",
      mark: "shareOnMarketplace",
      action: MARKETPLACE_SHARING_PATH,
      submitLabel: "Salvar para os marketplaces novos",
    },
    {
      type: "portal",
      title: "Portais novos",
      mark: "shareOnPortals",
      action: PORTAL_SHARING_PATH,
      submitLabel: "Salvar para os portais novos",
    },
  ] as const;
  return (
    <Section title="Ofertas para destinos novos" id="destinos-novos">
      <p class="small t2">
        O que entra no que você conectar daqui em diante. Mudar aqui não altera os marketplaces e
        portais já ligados: cada um tem a própria escolha.
      </p>
      {lists.map(({ type, title, mark, action, submitLabel }) => {
        const marked = rows.filter((row) => row.offer[mark]).length;
        return (
          <details class="share-group" data-starting-point={type}>
            <summary>
              <span>{title}</span>
              <span class="n num" safe>{`${marked} de ${rows.length}`}</span>
              <Icon name="chevron-down" size={18} />
            </summary>
            <OfferChoiceForm
              action={action}
              csrf={csrf}
              submitLabel={submitLabel}
              rows={rows.map((row) => ({
                id: row.offer.id,
                title: row.title,
                purpose: row.offer.purpose,
                checked: row.offer[mark],
                status: offlineLabel(row.offer),
                issues: type === "portal" ? portalIssuesOf(row, identity) : [],
              }))}
            />
          </details>
        );
      })}
    </Section>
  );
}

/**
 * Tela "Portais e marketplaces" (/painel/destinos; ADR-024, #321), só do dono:
 * todos os destinos, com o estado, a última leitura e a quantidade enviada, e o
 * ponto de partida dos destinos novos. A escolha de cada destino fica na tela
 * dele (/painel/destinos/:id, #400). As ações ficam em /painel/marketplace e
 * /painel/portais. O site funciona completo sem nenhum destino.
 */
export const destinationPanelRoutes: FastifyPluginAsyncTypebox<DestinationPanelOptions> = async (
  app,
  options,
) => {
  const {
    db,
    site,
    portals,
    baseUrl,
    secret,
    fetchStatus = statusFetcher(safeFetchJson, true),
  } = options;
  app.addHook("onRequest", requireOwner);

  const render: RenderDestinations = async (request, reply, state = {}) => {
    const [identity, connections, ended, connected, properties, published] = await Promise.all([
      site.identity(),
      listConnections(db),
      listEndedConnections(db),
      portals.list(db),
      listProperties(db),
      listPortalOffers(db),
    ]);
    const destinations = new Map(
      (
        await listDestinations(
          db,
          {
            marketplaces: connections.map((connection) => ({
              id: connection.id,
              name: connectionLabel(connection),
              lastReadAt: connection.lastUsedAt,
            })),
            portals: connected,
          },
          { offers: published, identity, baseUrl },
        )
      ).map((destination) => [destination.id, destination]),
    );
    const shared = sharedOfferRows(properties, published);
    /** As ofertas do ponto de partida do tipo que estão no site. */
    const startingOffers = (mark: "shareOnMarketplace" | "shareOnPortals") =>
      shared.flatMap((row) => (row.offer[mark] ? (row.published ?? []) : []));
    const startingCount = (type: DestinationType) =>
      shared.length === 0
        ? undefined
        : countSent(
            type,
            startingOffers(type === "portal" ? "shareOnPortals" : "shareOnMarketplace"),
            identity,
            baseUrl,
          );
    const shell = panelShell(request, reply, identity.name);
    return await (
      <PanelPage
        shell={shell}
        title="Portais e marketplaces"
        current="destinos"
        scripts={[assetUrl(COPY_SCRIPT)]}
      >
        <PanelHead title="Portais e marketplaces" />
        <Notice notice={state.notice} />
        {state.token ? (
          <MarketplaceToken token={state.token} name={state.tokenName ?? ""} baseUrl={baseUrl} />
        ) : (
          ""
        )}
        <p class="t2">
          Os lugares que mostram seus imóveis fora do seu site, que funciona completo sem eles. Vai
          só o que o anúncio mostra; nada do proprietário, dos interessados nem das observações.
          Desligar um não afeta os outros.
        </p>
        <MarketplaceSection
          connections={connections}
          ended={ended}
          destinations={destinations}
          csrf={shell.csrf}
          name={state.name}
          nameError={state.nameError}
          address={state.address}
          addressError={state.addressError}
          starting={startingCount("marketplace")}
        />
        <PortalSection
          portals={connected}
          destinations={destinations}
          siteWarnings={siteIssues(identity)}
          csrf={shell.csrf}
          name={state.portalName}
          nameError={state.portalNameError}
          starting={startingCount("portal")}
        />
        <NewDestinations rows={shared} identity={identity} csrf={shell.csrf} />
      </PanelPage>
    );
  };

  app.get("/destinos", { schema: { querystring: Query } }, async (request, reply) => {
    const { aviso, voltou } = request.query;
    // Consulta o status das conexões por OAuth: no máximo a cada 5 minutos por
    // conexão, ou a cada 30 segundos quando o dono volta do marketplace (#332).
    await refreshDueStatuses({ db, secret, fetchStatus, log: app.log }, await listConnections(db), {
      ...(voltou === "1" ? { minAgeMs: STATUS_RETURN_INTERVAL_MS } : {}),
    });
    const notice = noticeFor(NOTICES, aviso);
    return reply.type("text/html; charset=utf-8").send(await render(request, reply, { notice }));
  });

  await app.register(destinationOfferRoutes, { db, site, portals, baseUrl, prefix: "/destinos" });
  await app.register(marketplacePanelRoutes, { ...options, render, prefix: "/marketplace" });
  await app.register(portalPanelRoutes, { ...options, render, prefix: "/portais" });
};
