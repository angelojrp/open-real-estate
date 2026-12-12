import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import {
  listPortalOffers,
  listProperties,
  type PortalOffer,
  type PropertyWithOffers,
} from "../../catalog/catalog.js";
import { isSharedPurpose } from "../../catalog/model.js";
import type { Database } from "../../db/client.js";
import { type DestinationType, excludedOffers } from "../../destinations/selection.js";
import {
  countLabel,
  countSent,
  type OfferSituation,
  offerSituation,
} from "../../destinations/situation.js";
import { listConnections } from "../../marketplace/credentials.js";
import type { PortalKeys } from "../../portals/keys.js";
import { offerIssues, siteIssues } from "../../portals/vrsync.js";
import type { SiteIdentity, SiteSettings } from "../../site/settings.js";
import { DestinationState, destinationPath, SITUATION_LABELS } from "../../views/destination.js";
import {
  CsrfField,
  Notice,
  type NoticeMessage,
  noticeFor,
  ok,
  Section,
} from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import { type ChoiceIssue, type ChoiceRow, OfferChoiceForm } from "../../views/offer-choice.js";
import {
  DESTINATIONS_PANEL_PATH,
  PanelHead,
  PanelPage,
  PanelTabs,
  panelShell,
} from "../../views/panel.js";
import { propertyTabUrl } from "../../views/property-tabs.js";
import { offlineLabel } from "../../views/sharing.js";
import { connectionLabel } from "./marketplace.js";
import { ISSUE_TABS } from "./portals.js";
import { choicesOf, SHARING_FIELDS, saveDestinationChoice } from "./sharing.js";

/** Caminho da informação que falta no site para os portais (siteIssues). */
const SITE_EMAIL_PATH = "/painel/site/canais";

/** Filtro da lista, pelo nome na URL (`?situacao=`). */
const FILTERS = {
  "no-feed": "sent",
  fora: "excluded",
  indisponivel: "offline",
  pendencia: "pending",
} as const satisfies Record<string, OfferSituation>;
type Filter = keyof typeof FILTERS;

const FILTER_LABELS: Record<Filter, string> = {
  "no-feed": "No feed",
  fora: "Fora",
  indisponivel: "Indisponíveis",
  pendencia: "Com pendência",
};

const NOTICES: Record<string, NoticeMessage> = {
  salva: ok("Escolha salva. O destino recebe a mudança na próxima leitura."),
};

/** Oferta de venda ou aluguel, com o que a tela do destino e a dos destinos novos mostram. */
export interface SharedOfferRow {
  offer: PropertyWithOffers["offers"][number];
  propertyId: string;
  title: string;
  /** A oferta como o feed a leria, ou undefined se ela não está no site. */
  published: PortalOffer | undefined;
}

/** As ofertas que os destinos conhecem: a temporada não vai a nenhum (#241). */
export function sharedOfferRows(
  properties: PropertyWithOffers[],
  published: PortalOffer[],
): SharedOfferRow[] {
  const online = new Map(published.map((offer) => [offer.id, offer]));
  return properties.flatMap((property) =>
    property.offers
      .filter((offer) => isSharedPurpose(offer.purpose))
      .map((offer) => ({
        offer,
        propertyId: property.id,
        title: property.title,
        published: online.get(offer.id),
      })),
  );
}

/**
 * Pendências para os portais, com a tela que resolve cada uma. As do site
 * inteiro vêm antes: sem elas, nenhum anúncio vai.
 */
export function portalIssuesOf(
  { published, propertyId }: SharedOfferRow,
  identity: SiteIdentity,
): ChoiceIssue[] {
  if (!published) return [];
  return [
    ...siteIssues(identity).map((message) => ({ message, href: SITE_EMAIL_PATH })),
    ...offerIssues(published).map((issue) => ({
      message: issue.message,
      href: propertyTabUrl(propertyId, ISSUE_TABS[issue.code]),
    })),
  ];
}

const DestinationParams = Type.Object(
  { id: Type.String({ pattern: "^[0-9a-f-]{36}$" }) },
  { additionalProperties: false },
);
const Query = Type.Object(
  {
    situacao: Type.Optional(Type.String({ maxLength: 20 })),
    aviso: Type.Optional(Type.String({ maxLength: 40 })),
  },
  { additionalProperties: false },
);
const ChoiceBody = Type.Object(
  {
    ...SHARING_FIELDS,
    // Seleção em massa: marca ou desmarca todas as que a tela mostrava.
    acao: Type.Optional(Type.Union([Type.Literal("marcar"), Type.Literal("desmarcar")])),
  },
  { additionalProperties: false },
);

/** O filtro pedido, se o destino o tem: o feed-v2 não tem pendências. */
function filterOf(value: string | undefined, type: DestinationType): Filter | undefined {
  if (!value || !Object.hasOwn(FILTERS, value)) return undefined;
  return value === "pendencia" && type !== "portal" ? undefined : (value as Filter);
}

const filterUrl = (id: string, filter: Filter | undefined) =>
  filter ? `${destinationPath(id)}?situacao=${filter}` : destinationPath(id);

/** Marcar ou desmarcar de uma vez as ofertas mostradas pelo filtro. */
function BulkActions({
  action,
  csrf,
  rows,
}: {
  action: string;
  csrf: string;
  rows: ChoiceRow[];
}): JSX.Element {
  return (
    <form method="post" action={action} class="row" data-bulk>
      <CsrfField token={csrf} />
      {rows.map((row) => (
        <input type="hidden" name="oferta" value={row.id} />
      ))}
      <button type="submit" class="btn btn-secondary btn-sm" name="acao" value="marcar" safe>
        {`Enviar todas as mostradas (${rows.length})`}
      </button>
      <button type="submit" class="btn btn-secondary btn-sm" name="acao" value="desmarcar" safe>
        {`Tirar todas as mostradas (${rows.length})`}
      </button>
    </form>
  );
}

export interface DestinationOfferOptions {
  db: Database;
  site: SiteSettings;
  portals: PortalKeys;
  baseUrl: string;
}

/**
 * Tela de um destino (/painel/destinos/:id; #400): o que está selecionado e o
 * que está indo, o filtro por situação, a escolha das ofertas e, nos portais,
 * as pendências. Registrada dentro de destinationPanelRoutes, só do dono.
 */
export const destinationOfferRoutes: FastifyPluginAsyncTypebox<DestinationOfferOptions> = async (
  app,
  { db, site, portals, baseUrl },
) => {
  const gone = `${DESTINATIONS_PANEL_PATH}?aviso=destino-desligado`;

  /** O destino ligado do id, ou undefined. */
  async function findDestination(id: string) {
    const [connections, connected] = await Promise.all([listConnections(db), portals.list(db)]);
    const portal = connected.find((item) => item.id === id);
    if (portal) {
      return { type: "portal" as const, name: portal.name, lastReadAt: portal.lastReadAt };
    }
    const connection = connections.find((item) => item.id === id);
    if (!connection) return undefined;
    return {
      type: "marketplace" as const,
      name: connectionLabel(connection),
      lastReadAt: connection.lastUsedAt,
    };
  }

  app.get(
    "/:id",
    { schema: { params: DestinationParams, querystring: Query } },
    async (request, reply) => {
      const { id } = request.params;
      const destination = await findDestination(id);
      if (!destination) return reply.redirect(gone, 303);
      const { type, name, lastReadAt } = destination;
      const [identity, properties, published, excluded] = await Promise.all([
        site.identity(),
        listProperties(db),
        listPortalOffers(db),
        excludedOffers(db, [id]),
      ]);
      const offers = sharedOfferRows(properties, published).map((row) => {
        const selected = !excluded.get(id)?.has(row.offer.id);
        return {
          ...row,
          selected,
          situation: offerSituation(type, selected, row.published, identity),
        };
      });

      const selected = offers.filter((row) => row.selected);
      // No portal, venda e aluguel do mesmo imóvel formam um anúncio.
      const selectedTotal =
        type === "portal" ? new Set(selected.map((row) => row.propertyId)).size : selected.length;
      const sentTotal = countSent(
        type,
        selected.flatMap((row) => row.published ?? []),
        identity,
        baseUrl,
      );

      const filter = filterOf(request.query.situacao, type);
      const shown = filter ? offers.filter((row) => row.situation === FILTERS[filter]) : offers;
      const rows: ChoiceRow[] = shown.map((row) => {
        const offline = offlineLabel(row.offer);
        const status =
          row.situation === "offline"
            ? (offline ?? SITUATION_LABELS.offline)
            : [SITUATION_LABELS[row.situation], row.situation === "excluded" ? offline : null]
                .filter(Boolean)
                .join(" · ");
        return {
          id: row.offer.id,
          title: row.title,
          purpose: row.offer.purpose,
          checked: row.selected,
          status,
          issues: row.situation === "pending" ? portalIssuesOf(row, identity) : [],
        };
      });
      const filters = (Object.keys(FILTERS) as Filter[]).filter(
        (item) => filterOf(item, type) !== undefined,
      );
      const tabs = [
        { href: filterUrl(id, undefined), label: `Todas (${offers.length})` },
        ...filters.map((item) => ({
          href: filterUrl(id, item),
          label: `${FILTER_LABELS[item]} (${offers.filter((row) => row.situation === FILTERS[item]).length})`,
        })),
      ];

      const shell = panelShell(request, reply, identity.name);
      const action = `${destinationPath(id)}/ofertas${filter ? `?situacao=${filter}` : ""}`;
      const html = (
        <PanelPage shell={shell} title={name} current="destinos">
          <PanelHead
            title={name}
            back={{ href: DESTINATIONS_PANEL_PATH, label: "Portais e marketplaces" }}
          />
          <Notice notice={noticeFor(NOTICES, request.query.aviso)} />
          <p>
            <DestinationState type={type} lastReadAt={lastReadAt} />
          </p>
          {type === "portal"
            ? siteIssues(identity).map((message) => (
                <div class="alert alert-warn" role="status">
                  <Icon name="alert" />
                  <span>
                    <span safe>{message}</span>. Sem ele, nenhum anúncio vai.{" "}
                    <a href={SITE_EMAIL_PATH}>Informar o e-mail</a>
                  </span>
                </div>
              ))
            : ""}
          <div class="box stack">
            <p data-count="selected">
              Selecionado: <b safe>{countLabel(type, selectedTotal)}</b>
            </p>
            <p data-count="sent">
              Indo agora: <b safe>{countLabel(type, sentTotal)}</b>
            </p>
            <p class="small t2">
              {type === "portal"
                ? "Venda e aluguel do mesmo imóvel formam um anúncio. Compare com o limite do seu plano. A escolha vale só para este portal."
                : "A escolha vale só para este marketplace."}{" "}
              Uma oferta nova entra marcada.
            </p>
          </div>
          <Section title="Ofertas" id="ofertas">
            {offers.length === 0 ? (
              <p class="t2">Nenhuma oferta para enviar ainda.</p>
            ) : (
              <>
                <PanelTabs
                  label="Filtrar por situação"
                  tabs={tabs}
                  current={filterUrl(id, filter)}
                />
                {rows.length === 0 ? (
                  <p class="t2">Nenhuma oferta nesta situação.</p>
                ) : (
                  <>
                    <BulkActions action={action} csrf={shell.csrf} rows={rows} />
                    <OfferChoiceForm
                      action={action}
                      csrf={shell.csrf}
                      rows={rows}
                      submitLabel="Salvar escolha"
                    />
                  </>
                )}
              </>
            )}
          </Section>
        </PanelPage>
      );
      return reply.type("text/html; charset=utf-8").send(await html);
    },
  );

  app.post(
    "/:id/ofertas",
    { schema: { params: DestinationParams, querystring: Query, body: ChoiceBody } },
    async (request, reply) => {
      const { id } = request.params;
      const { oferta, enviar = [], acao } = request.body;
      const choices = acao
        ? [{ shared: acao === "marcar", offerIds: oferta }]
        : choicesOf(oferta, enviar);
      if (!(await saveDestinationChoice(db, id, choices))) return reply.redirect(gone, 303);
      const { situacao } = request.query;
      const kept = situacao && Object.hasOwn(FILTERS, situacao) ? `situacao=${situacao}&` : "";
      return reply.redirect(`${destinationPath(id)}?${kept}aviso=salva`, 303);
    },
  );
};
