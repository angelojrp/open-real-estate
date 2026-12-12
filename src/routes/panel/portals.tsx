import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import type { Database } from "../../db/client.js";
import type { Destination } from "../../destinations/overview.js";
import {
  MAX_PORTAL_NAME_LENGTH,
  MAX_PORTALS,
  type Portal,
  type PortalKeys,
} from "../../portals/keys.js";
import type { PortalIssue } from "../../portals/vrsync.js";
import type { SiteSettings } from "../../site/settings.js";
import { ChooseOffersLink, DestinationState, StartingCount } from "../../views/destination.js";
import {
  CsrfField,
  err,
  FieldError,
  formatDate,
  invalidAttrs,
  type NoticeMessage,
  ok,
  okKeep,
  Section,
  warn,
} from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import {
  type Confirmation,
  ConfirmContent,
  ConfirmLink,
  DESTINATIONS_PANEL_PATH,
  PanelPage,
  panelShell,
} from "../../views/panel.js";
import type { PropertyTab } from "../../views/property-tabs.js";
import { panelOf } from "./context.js";
import type { RenderDestinations } from "./destinations.js";
import { parseConnectionName } from "./marketplace.js";
import { SharingBody, saveStartingPoint } from "./sharing.js";

/** Parte dos portais na tela Portais e marketplaces (#321): o caminho das ações. */
const PORTALS_PANEL_PATH = "/painel/portais";
const ADD_PATH = `${PORTALS_PANEL_PATH}/adicionar`;
export const PORTAL_SHARING_PATH = `${PORTALS_PANEL_PATH}/ofertas`;
const renamePath = (id: string) => `${PORTALS_PANEL_PATH}/${id}/nome`;
const keyPath = (id: string) => `${PORTALS_PANEL_PATH}/${id}/chave`;
const disablePath = (id: string) => `${PORTALS_PANEL_PATH}/${id}/desligar`;

const disableConfirmation = (portal: Portal): Confirmation => ({
  title: `Desligar o envio para ${portal.name}?`,
  text: "O endereço deste portal deixa de funcionar na hora, e ele para de receber as ofertas deste site. A escolha de ofertas dele é apagada. Os outros portais continuam. Você pode adicioná-lo de novo depois, com outro endereço.",
  confirmLabel: "Desligar",
  icon: "x-circle",
});

const LIMIT_REACHED = `Limite de ${MAX_PORTALS} portais atingido. Desligue um para adicionar outro.`;
const NAME_REQUIRED = "Dê um nome ao portal, para reconhecê-lo na lista.";

export const PORTAL_NOTICES: Record<string, NoticeMessage> = {
  adicionado: okKeep("Portal adicionado. Copie o endereço e cole na área de integração dele."),
  "limite-portais": err(`O portal não foi adicionado. ${LIMIT_REACHED}`),
  renomeado: ok("Nome salvo. O endereço do portal não mudou."),
  "sem-nome": err(`O nome não foi salvo. ${NAME_REQUIRED}`),
  "chave-trocada": okKeep(
    "Endereço trocado. O endereço antigo deixou de funcionar: informe o novo no portal.",
  ),
  desligado: ok("Portal desligado. O endereço dele deixou de funcionar, e os outros continuam."),
  "nao-ligado": warn("Esse portal já estava desligado."),
  "salva-portais": ok(
    "Escolha salva. Ela vale para os portais que você adicionar daqui em diante.",
  ),
};

const CsrfBody = Type.Object(
  { _csrf: Type.Optional(Type.String({ maxLength: 200 })) },
  { additionalProperties: false },
);
const NameBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    nome: Type.Optional(Type.String({ maxLength: 400 })),
  },
  { additionalProperties: false },
);
const PortalParams = Type.Object(
  { id: Type.String({ pattern: "^[0-9a-f-]{36}$" }) },
  { additionalProperties: false },
);

export interface PortalPanelOptions {
  db: Database;
  site: SiteSettings;
  portals: PortalKeys;
}

/** Aba do imóvel que resolve cada pendência. */
export const ISSUE_TABS: Record<PortalIssue["code"], PropertyTab> = {
  city: "localizacao",
  neighborhood: "localizacao",
  "postal-code": "localizacao",
  subtype: "dados",
  title: "dados",
  description: "dados",
  "living-area": "dados",
  "lot-area": "dados",
  bedrooms: "dados",
  bathrooms: "dados",
  photos: "fotos",
  "photo-size": "fotos",
};

/** Um portal ligado: situação, endereço para copiar e as ações, que só valem para ele. */
function PortalItem({
  portal,
  sent,
  csrf,
}: {
  portal: Portal;
  sent: number | undefined;
  csrf: string;
}): JSX.Element {
  const nameId = `nome-${portal.id}`;
  return (
    <li data-portal={portal.id}>
      <span class="grow stack">
        <b safe>{portal.name}</b>
        <DestinationState type="portal" lastReadAt={portal.lastReadAt} sent={sent} />
        <span class="small t2" safe>
          {portal.lastReadAt
            ? `Última leitura em ${formatDate(portal.lastReadAt)}`
            : `Adicionado em ${formatDate(portal.createdAt)}`}
        </span>
        <span class="row" data-copy>
          <input
            id={`endereco-${portal.id}`}
            class="input"
            readonly
            value={portal.url}
            aria-label={`Endereço para ${portal.name}`}
            size="60"
            autocomplete="off"
            spellcheck="false"
          />
        </span>
        <details>
          <summary class="small">Mudar o nome</summary>
          <form method="post" action={renamePath(portal.id)} class="stack">
            <CsrfField token={csrf} />
            <div class="field">
              <label class="label" for={nameId} safe>
                {`Novo nome de ${portal.name}`}
              </label>
              <input
                id={nameId}
                class="input"
                name="nome"
                value={portal.name}
                maxlength={String(MAX_PORTAL_NAME_LENGTH)}
                required
              />
            </div>
            <p>
              <button type="submit" class="btn btn-secondary btn-sm">
                Salvar o nome
              </button>
            </p>
          </form>
        </details>
        <span class="row">
          <ChooseOffersLink id={portal.id} name={portal.name} />
          <a
            class="btn btn-secondary btn-sm"
            href={keyPath(portal.id)}
            aria-label={`Trocar o endereço de ${portal.name}`}
          >
            Trocar o endereço
          </a>
          <ConfirmLink
            {...disableConfirmation(portal)}
            href={disablePath(portal.id)}
            action={disablePath(portal.id)}
            csrf={csrf}
            label="Desligar"
            ariaLabel={`Desligar ${portal.name}`}
          />
        </span>
      </span>
    </li>
  );
}

/** Nome do portal novo; o endereço é gerado ao adicionar. */
function AddForm({
  csrf,
  name = "",
  error,
  starting,
}: {
  csrf: string;
  name?: string | undefined;
  error?: string | undefined;
  starting?: number | undefined;
}): JSX.Element {
  return (
    <form method="post" action={ADD_PATH} class="stack" data-add-portal>
      <CsrfField token={csrf} />
      <StartingCount type="portal" total={starting} />
      <div class="field">
        <label class="label" for="nome-portal">
          Nome do portal
        </label>
        <input
          id="nome-portal"
          class="input"
          name="nome"
          value={name}
          maxlength={String(MAX_PORTAL_NAME_LENGTH)}
          placeholder="Portal Exemplo"
          required
          {...invalidAttrs("nome-portal-erro", error)}
        />
        <FieldError id="nome-portal-erro" message={error} />
        <span class="hint">Para você reconhecer o portal na lista.</span>
      </div>
      <p>
        <button type="submit" class="btn btn-primary">
          Adicionar portal
        </button>
      </p>
    </form>
  );
}

/**
 * Os portais na tela (#174 e #320): cada um com o próprio endereço do feed
 * VRSync, para adicionar, copiar, trocar e desligar.
 */
export function PortalSection({
  portals,
  destinations,
  siteWarnings,
  csrf,
  name,
  nameError,
  starting,
}: {
  portals: readonly Portal[];
  destinations: ReadonlyMap<string, Destination>;
  /** O que falta no site para o XML levar algum anúncio (siteIssues). */
  siteWarnings: readonly string[];
  csrf: string;
  name?: string | undefined;
  nameError?: string | undefined;
  /** Quantos anúncios um portal novo leva (ponto de partida); undefined sem ofertas. */
  starting?: number | undefined;
}): JSX.Element {
  return (
    <Section title="Portais" id="portais">
      <p class="small t2">
        Cadastre uma vez aqui e os portais copiam os anúncios. Vai também o CEP dos imóveis que
        mostram o bairro.
      </p>
      {siteWarnings.map((message) => (
        <div class="alert alert-warn" role="status">
          <Icon name="alert" />
          <span>
            <span safe>{message}</span>. Sem ele, nenhum anúncio vai.{" "}
            <a href="/painel/site/canais">Informar o e-mail</a>
          </span>
        </div>
      ))}
      {portals.length > 0 ? (
        <>
          <p class="small t2">
            Cole o endereço na área de integração do portal. Se ele perguntar o formato, é VRSync.
            Use um endereço para cada portal: assim você troca ou desliga um sem parar os outros.
          </p>
          <ul class="list" data-portals>
            {portals.map((portal) => (
              <PortalItem portal={portal} sent={destinations.get(portal.id)?.sent} csrf={csrf} />
            ))}
          </ul>
          <p class="hint" data-portal-count safe>
            {`${portals.length} de ${MAX_PORTALS} portais.`}
          </p>
          {portals.length >= MAX_PORTALS ? (
            <div class="alert alert-warn" role="status">
              <Icon name="alert" />
              <span>{LIMIT_REACHED}</span>
            </div>
          ) : (
            <AddForm csrf={csrf} name={name} error={nameError} starting={starting} />
          )}
        </>
      ) : (
        // Nenhum portal: só como ligar. Nada é dito sobre ofertas, porque nenhuma sai do site.
        <>
          <h3 class="small">Como ligar</h3>
          <ol class="how-to">
            <li>Adicione o portal em que você anuncia. O painel mostra um endereço só dele.</li>
            <li>Cole o endereço na área de integração do portal.</li>
            <li>O portal passa a ler seus anúncios e a atualizar sozinho.</li>
          </ol>
          <AddForm csrf={csrf} name={name} error={nameError} starting={starting} />
        </>
      )}
    </Section>
  );
}

/** Ações dos portais; registradas dentro de destinationPanelRoutes, só do dono. */
export const portalPanelRoutes: FastifyPluginAsyncTypebox<
  PortalPanelOptions & { render: RenderDestinations }
> = async (app, { db, site, portals, render }) => {
  const back = (aviso: string) => `${DESTINATIONS_PANEL_PATH}?aviso=${aviso}`;

  // Endereço da antiga tela dos portais.
  app.get("/", async (_request, reply) =>
    reply.redirect(`${DESTINATIONS_PANEL_PATH}#portais`, 303),
  );

  /** O portal ligado do id, ou undefined. */
  async function findActive(id: string): Promise<Portal | undefined> {
    return (await portals.list(db)).find((portal) => portal.id === id);
  }

  app.post("/adicionar", { schema: { body: NameBody } }, async (request, reply) => {
    const name = parseConnectionName(request.body.nome);
    if (!name) {
      const html = await render(request, reply, {
        notice: err("O portal não foi adicionado. Confira o nome."),
        portalName: request.body.nome ?? "",
        portalNameError: NAME_REQUIRED,
      });
      return reply.code(422).type("text/html; charset=utf-8").send(html);
    }
    const added = await portals.add(db, panelOf(request).user.id, name);
    if (added === "limit") return reply.redirect(back("limite-portais"), 303);
    request.log.info("portais: portal adicionado");
    return reply.redirect(back("adicionado"), 303);
  });

  app.post(
    "/:id/nome",
    { schema: { params: PortalParams, body: NameBody } },
    async (request, reply) => {
      const name = parseConnectionName(request.body.nome);
      if (!name) return reply.redirect(back("sem-nome"), 303);
      const renamed = await portals.rename(db, request.params.id, name);
      return reply.redirect(back(renamed ? "renomeado" : "nao-ligado"), 303);
    },
  );

  app.get("/:id/chave", { schema: { params: PortalParams } }, async (request, reply) => {
    const portal = await findActive(request.params.id);
    if (!portal) return reply.redirect(back("nao-ligado"), 303);
    const identity = await site.identity();
    const shell = panelShell(request, reply, identity.name);
    const html = (
      <PanelPage shell={shell} title="Trocar o endereço" current="destinos">
        <ConfirmContent
          title={`Trocar o endereço de ${portal.name}?`}
          text="O endereço atual deixa de funcionar na hora. Depois, informe o novo no portal. Os outros portais continuam com o endereço deles."
          action={keyPath(portal.id)}
          csrf={shell.csrf}
          cancelHref={DESTINATIONS_PANEL_PATH}
          confirmLabel="Trocar o endereço"
          icon="refresh"
        />
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(await html);
  });

  app.post(
    "/:id/chave",
    { schema: { params: PortalParams, body: CsrfBody } },
    async (request, reply) => {
      const rotated = await portals.rotate(db, request.params.id, panelOf(request).user.id);
      if (rotated) request.log.info("portais: endereço de um portal trocado");
      return reply.redirect(back(rotated ? "chave-trocada" : "nao-ligado"), 303);
    },
  );

  app.get("/:id/desligar", { schema: { params: PortalParams } }, async (request, reply) => {
    const portal = await findActive(request.params.id);
    if (!portal) return reply.redirect(back("nao-ligado"), 303);
    const identity = await site.identity();
    const shell = panelShell(request, reply, identity.name);
    const html = (
      <PanelPage shell={shell} title="Desligar portal" current="destinos">
        <ConfirmContent
          {...disableConfirmation(portal)}
          action={disablePath(portal.id)}
          csrf={shell.csrf}
          cancelHref={DESTINATIONS_PANEL_PATH}
        />
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(await html);
  });

  app.post(
    "/:id/desligar",
    { schema: { params: PortalParams, body: CsrfBody } },
    async (request, reply) => {
      const disabled = await portals.disable(db, request.params.id);
      if (disabled) request.log.info("portais: portal desligado");
      return reply.redirect(back(disabled ? "desligado" : "nao-ligado"), 303);
    },
  );

  app.post("/ofertas", { schema: { body: SharingBody } }, async (request, reply) => {
    const { oferta, enviar = [] } = request.body;
    await saveStartingPoint(db, "portal", oferta, enviar);
    return reply.redirect(back("salva-portais"), 303);
  });
};
