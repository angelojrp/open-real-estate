import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import type { Database } from "../../db/client.js";
import type { Destination } from "../../destinations/overview.js";
import type { FetchClientDocument } from "../../marketplace/client-metadata.js";
import { FEED_V2_PATH } from "../../marketplace/contract.js";
import {
  createManualConnection,
  listConnections,
  MAX_CONNECTION_NAME_LENGTH,
  type MarketplaceConnection,
  revokeConnection,
} from "../../marketplace/credentials.js";
import {
  connectUrl,
  DISCOVERY_MAX_BYTES,
  DISCOVERY_TIMEOUT_MS,
  discoverMarketplace,
  discoveryRefusalMessage,
} from "../../marketplace/discovery.js";
import { noticeFailureLabel } from "../../marketplace/notices.js";
import { MAX_MARKETPLACE_CONNECTIONS } from "../../marketplace/protocol.js";
import {
  ageLabel,
  dismissEndedConnection,
  type EndedConnection,
  type FetchConnectionStatus,
  refreshConnectionStatus,
  safeActionUrl,
  statusFetcher,
} from "../../marketplace/status.js";
import { safeFetchJson } from "../../net/safe-fetch.js";
import type { SiteSettings } from "../../site/settings.js";
import { ChooseOffersLink, DestinationState, StartingCount } from "../../views/destination.js";
import { MARKETPLACE_REDIRECT, sendExternalRedirect } from "../../views/external-redirect.js";
import {
  CsrfField,
  err,
  FieldError,
  formatDate,
  invalidAttrs,
  type NoticeMessage,
  ok,
  Section,
  warn,
} from "../../views/forms.js";
import { Icon } from "../../views/icons.js";
import {
  Chip,
  type Confirmation,
  ConfirmContent,
  ConfirmLink,
  DESTINATIONS_PANEL_PATH,
  PanelPage,
  panelShell,
} from "../../views/panel.js";
import { panelOf } from "./context.js";
import type { RenderDestinations } from "./destinations.js";
import { SharingBody, saveStartingPoint } from "./sharing.js";

/**
 * Parte dos marketplaces na tela Portais e marketplaces (#321). O caminho da
 * antiga tela continua sendo o das ações e faz parte do contrato publicado: o
 * marketplace leva o dono de volta para ele com ?voltou=1.
 */
export const MARKETPLACE_PANEL_PATH = "/painel/marketplace";
/** Começa a conexão pelo endereço do marketplace (#333): leva o dono até ele. */
export const MARKETPLACE_START_PATH = `${MARKETPLACE_PANEL_PATH}/iniciar`;
/** Cria uma conexão manual: gera a chave para copiar. */
export const MARKETPLACE_MANUAL_PATH = `${MARKETPLACE_PANEL_PATH}/conectar`;

/** Confirmação (GET) e ação (POST) de desligar uma conexão. */
export const disconnectPath = (id: string) => `${MARKETPLACE_PANEL_PATH}/conexoes/${id}/desligar`;

/** "Verificar agora" (POST): consulta o status da conexão sem esperar o intervalo. */
export const verifyPath = (id: string) => `${MARKETPLACE_PANEL_PATH}/conexoes/${id}/verificar`;
/** "Remover da lista" (POST): tira da tela uma conexão recusada ou encerrada. */
const dismissPath = (id: string) => `${MARKETPLACE_PANEL_PATH}/conexoes/${id}/dispensar`;

export const MARKETPLACE_SHARING_PATH = `${MARKETPLACE_PANEL_PATH}/ofertas`;

/** Nome mostrado da conexão: o dado a ela, o host da origem ou, na chave antiga, um nome fixo. */
export function connectionLabel(connection: MarketplaceConnection): string {
  if (connection.name) return connection.name;
  if (connection.origin) return new URL(connection.origin).host;
  return "Chave copiada antes da atualização";
}

/** Também na lista de acessos (Usuários). */
export function disconnectConfirmation(connection: MarketplaceConnection): Confirmation {
  const choice = connection.keepsSelection
    ? "A escolha de ofertas dela fica guardada para quando o marketplace for reconectado."
    : "A escolha de ofertas dela é apagada.";
  return {
    title: `Desligar a conexão com ${connectionLabel(connection)}?`,
    text: `A chave desta conexão deixa de valer na hora, e o marketplace retira as ofertas deste site na próxima consulta. As outras conexões continuam. ${choice} Você pode conectar de novo depois.`,
    confirmLabel: "Desligar",
    icon: "x-circle",
  };
}

export const MARKETPLACE_NOTICES: Record<string, NoticeMessage> = {
  desligada: ok("Conexão desligada. A chave dela deixou de valer, e as outras conexões continuam."),
  "nao-conectada": warn("Essa conexão já estava desligada."),
  limite: err(
    `Já há ${MAX_MARKETPLACE_CONNECTIONS} conexões ligadas. Desligue uma para conectar outra.`,
  ),
  // Status da aprovação (#332).
  verificada: ok("Status verificado no marketplace."),
  "verificada-revogada": warn(
    "O marketplace não aceita mais esta conexão. A chave foi revogada; veja o motivo abaixo.",
  ),
  "verificacao-falhou": warn(
    "Não foi possível verificar o status no marketplace agora. A conexão não mudou; tente de novo mais tarde.",
  ),
  "sem-status": warn("Esta conexão não informa o status da aprovação."),
  dispensada: ok("Conexão retirada da lista."),
  salva: ok("Escolha salva. Ela vale para os marketplaces que você conectar daqui em diante."),
};

const NAME_REQUIRED = "Dê um nome à conexão, por exemplo o nome do marketplace.";

const ReturnQuery = Type.Object(
  {
    // O marketplace leva o dono de volta com ?voltou=1 (#332): consulta o status de novo.
    voltou: Type.Optional(Type.String({ maxLength: 8 })),
  },
  { additionalProperties: false },
);
const CsrfBody = Type.Object(
  { _csrf: Type.Optional(Type.String({ maxLength: 200 })) },
  { additionalProperties: false },
);
const StartBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    endereco: Type.Optional(Type.String({ maxLength: 2100 })),
  },
  { additionalProperties: false },
);
const ManualBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    nome: Type.Optional(Type.String({ maxLength: 400 })),
  },
  { additionalProperties: false },
);
const ConnectionParams = Type.Object(
  { id: Type.String({ pattern: "^[0-9a-f-]{36}$" }) },
  { additionalProperties: false },
);

/** Nome da conexão manual: sem caracteres de controle e espaços repetidos; null se vazio. */
export function parseConnectionName(value: string | undefined): string | null {
  const name = (value ?? "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CONNECTION_NAME_LENGTH)
    .trim();
  return name === "" ? null : name;
}

export interface MarketplacePanelOptions {
  db: Database;
  site: SiteSettings;
  baseUrl: string;
  /** AUTH_SECRET, que decifra o connection_token da consulta de status (#332). */
  secret: string;
  /** Consulta do status da aprovação; por padrão, safeFetchJson. */
  fetchStatus?: FetchConnectionStatus;
  /** Busca da descoberta do marketplace (#333); por padrão, safeFetchJson. */
  fetchDiscovery?: FetchClientDocument;
}

/** Como a chave chegou ao marketplace, numa frase. */
function connectedHow(connection: MarketplaceConnection): string {
  if (connection.kind === "oauth") return "autorizado por você";
  // A chave entregue pelo redirecionamento (#206, retirado na #333) nunca foi vista pelo dono: o final dela não ajuda.
  if (connection.kind === "migrated" && connection.origin) return "aprovado no marketplace";
  return `chave terminada em ${connection.tokenHint}`;
}

/**
 * Aprovação da conexão no marketplace. A manual e a migrada não têm endpoint de
 * status. A por OAuth mostra o que o marketplace informou na última consulta
 * (#332) ou, se a última tentativa falhou, "Não foi possível verificar" com a
 * data da última leitura do status.
 */
function ConnectionState({
  connection,
  now,
}: {
  connection: MarketplaceConnection;
  now: Date;
}): JSX.Element {
  if (connection.kind !== "oauth") return "";
  const { status, statusCheckedAt: checked, statusAttemptedAt: attempted } = connection;
  if (attempted !== null && (checked === null || attempted > checked)) {
    return (
      <Chip tone="warn" icon="alert">
        Não foi possível verificar
      </Chip>
    );
  }
  switch (status) {
    case "pending":
      return (
        <Chip tone="warn" icon="clock">
          Aguardando aprovação
        </Chip>
      );
    case "approved":
      return (
        <Chip tone="ok" icon="check-circle">
          {checked ? `Aprovado · verificado ${ageLabel(checked, now)}` : "Aprovado"}
        </Chip>
      );
    case "suspended":
      return (
        <Chip tone="warn" icon="alert">
          Suspenso pelo marketplace
        </Chip>
      );
    default:
      return (
        <Chip tone="line" icon="info">
          Aguardando a primeira verificação
        </Chip>
      );
  }
}

/** Mensagem do marketplace (texto simples) e o link para concluir, se houver. */
function StatusDetail({ connection }: { connection: MarketplaceConnection }): JSX.Element {
  if (connection.kind !== "oauth") return "";
  const { status, statusCheckedAt: checked, statusAttemptedAt: attempted } = connection;
  if (attempted !== null && (checked === null || attempted > checked)) {
    return (
      <p class="small t2" data-status-failed>
        {checked
          ? `Última verificação em ${formatDate(checked)}. A conexão não mudou.`
          : "Nenhuma verificação foi concluída ainda. A conexão não mudou."}
      </p>
    );
  }
  const link = safeActionUrl(connection.statusActionUrl, connection.clientId);
  const linkLabel = status === "suspended" ? "Ver no marketplace" : "Concluir no marketplace";
  return (
    <>
      {connection.statusMessage ? (
        <p class="small" data-status-message safe>
          {connection.statusMessage}
        </p>
      ) : (
        ""
      )}
      {link && (status === "pending" || status === "suspended") ? (
        <a class="small" href={link} rel="noopener noreferrer" target="_blank" data-status-link>
          {linkLabel}
        </a>
      ) : (
        ""
      )}
    </>
  );
}

/**
 * Aviso de mudança (#376): último aviso entregue, última falha (só em texto
 * fixo) e pendência. Conexão sem aviso diz que o marketplace lê o catálogo
 * periodicamente.
 */
function NoticeDetail({
  connection,
  now,
}: {
  connection: MarketplaceConnection;
  now: Date;
}): JSX.Element {
  if (!connection.receivesNotice) {
    return (
      <p class="small t2" data-notice-none>
        Não recebe avisos; o marketplace lê o catálogo periodicamente.
      </p>
    );
  }
  const { noticeDeliveredAt: delivered, noticeFailedAt: failed } = connection;
  const lastFailed = failed !== null && (delivered === null || failed > delivered);
  return (
    <p class="small t2" data-notice>
      {delivered ? (
        <span
          data-notice-delivered
          safe
        >{`Último aviso entregue ${ageLabel(delivered, now)}`}</span>
      ) : (
        <span data-notice-delivered>Nenhum aviso entregue ainda</span>
      )}
      {lastFailed ? (
        <span data-notice-failed safe>
          {` · Falha em ${formatDate(failed)}: ${noticeFailureLabel(connection.noticeFailure)}`}
        </span>
      ) : (
        ""
      )}
      {connection.noticePending ? <span data-notice-pending>{" · Aviso pendente"}</span> : ""}
    </p>
  );
}

/**
 * Conexão de antes da atualização (migrada): continua lendo as ofertas, mas
 * não informa o status da aprovação. Sugere reconectar pelo marketplace
 * (#333). Com a origem conhecida, o botão leva direto a ele; a troca da chave
 * só acontece quando o dono aprova no marketplace.
 */
function ReconnectHint({
  connection,
  csrf,
}: {
  connection: MarketplaceConnection;
  csrf: string;
}): JSX.Element {
  if (connection.kind !== "migrated") return "";
  return (
    <>
      <p class="small t2" data-reconnect-hint>
        Esta conexão foi feita antes da atualização e continua lendo as ofertas. Reconecte pelo
        marketplace para acompanhar aqui o status da aprovação.
        {connection.origin
          ? " Ao reconectar, a chave atual é trocada pela nova."
          : " Conecte pelo endereço do marketplace e, depois, desligue esta chave."}
      </p>
      {connection.origin ? (
        <form method="post" action={MARKETPLACE_START_PATH} class="inline">
          <CsrfField token={csrf} />
          <input type="hidden" name="endereco" value={connection.origin} />
          <button type="submit" class="btn btn-secondary btn-sm">
            Reconectar pelo marketplace
          </button>
        </form>
      ) : (
        ""
      )}
    </>
  );
}

/**
 * Conexões ativas, uma por linha: nome, origem, estado com a última leitura das
 * ofertas e a quantidade enviada, a aprovação do marketplace (#332) e os botões.
 * Também usada na tela Usuários, sem a quantidade.
 */
export function ConnectionList({
  connections,
  csrf,
  disconnectLabel = "Desligar",
  destinations,
  now = new Date(),
}: {
  connections: readonly MarketplaceConnection[];
  csrf: string;
  disconnectLabel?: string;
  /** Destinos por id, de onde sai a quantidade enviada. */
  destinations?: ReadonlyMap<string, Destination> | undefined;
  now?: Date;
}): JSX.Element {
  if (connections.length === 0) {
    return (
      <p class="row">
        <Chip tone="line" icon="info">
          Desconectado
        </Chip>
        <span class="t2">Nenhum marketplace consegue buscar as ofertas deste site.</span>
      </p>
    );
  }
  return (
    <ul class="list" data-connections>
      {connections.map((connection) => {
        const used = connection.lastUsedAt
          ? `última leitura das ofertas em ${formatDate(connection.lastUsedAt)}`
          : "ofertas ainda não lidas";
        return (
          <li data-connection={connection.id}>
            <Icon name="store" />
            <span class="grow stack">
              <b safe>{connectionLabel(connection)}</b>
              {connection.origin ? (
                <span class="small t2" safe>
                  {connection.origin}
                </span>
              ) : (
                ""
              )}
              <DestinationState
                type="marketplace"
                lastReadAt={connection.lastUsedAt}
                sent={destinations?.get(connection.id)?.sent}
                now={now}
              />
              <span class="row" data-connection-state>
                <ConnectionState connection={connection} now={now} />
                <span class="small t2" safe>
                  {`Desde ${formatDate(connection.createdAt)} · ${connectedHow(connection)} · ${used}`}
                </span>
              </span>
              <StatusDetail connection={connection} />
              <NoticeDetail connection={connection} now={now} />
              <ReconnectHint connection={connection} csrf={csrf} />
              {destinations ? (
                <span class="row">
                  <ChooseOffersLink id={connection.id} name={connectionLabel(connection)} />
                </span>
              ) : (
                ""
              )}
              {connection.kind === "oauth" ? (
                <form method="post" action={verifyPath(connection.id)} class="inline">
                  <CsrfField token={csrf} />
                  <button type="submit" class="btn btn-secondary btn-sm">
                    Verificar agora
                  </button>
                </form>
              ) : (
                ""
              )}
            </span>
            <ConfirmLink
              {...disconnectConfirmation(connection)}
              href={disconnectPath(connection.id)}
              action={disconnectPath(connection.id)}
              csrf={csrf}
              label={disconnectLabel}
            />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Conexões que o marketplace recusou ou encerrou (#332): a chave foi
 * revogada, e o dono vê o motivo até retirar da lista.
 */
function EndedList({
  ended,
  csrf,
}: {
  ended: readonly EndedConnection[];
  csrf: string;
}): JSX.Element {
  if (ended.length === 0) return "";
  return (
    <>
      <h3 class="small">Recusadas ou encerradas pelo marketplace</h3>
      <ul class="list" data-ended-connections>
        {ended.map((item) => (
          <li data-ended-connection={item.id}>
            <Icon name="x-circle" />
            <span class="grow stack">
              <b safe>{item.name ?? (item.origin ? new URL(item.origin).host : "Marketplace")}</b>
              {item.origin ? (
                <span class="small t2" safe>
                  {item.origin}
                </span>
              ) : (
                ""
              )}
              <span class="row">
                <Chip tone="err" icon="x-circle">
                  {item.status === "rejected" ? "Recusado" : "Encerrado"}
                </Chip>
                <span class="small t2" safe>
                  {`em ${formatDate(item.endedAt)} · a chave foi revogada e o marketplace não lê mais as ofertas`}
                </span>
              </span>
              {item.message ? (
                <p class="small" data-status-message safe>
                  {item.message}
                </p>
              ) : (
                ""
              )}
            </span>
            <form method="post" action={dismissPath(item.id)} class="inline">
              <CsrfField token={csrf} />
              <button type="submit" class="btn btn-secondary btn-sm">
                Remover da lista
              </button>
            </form>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A chave de uma conexão manual recém-criada, mostrada uma única vez. */
export function MarketplaceToken({
  token,
  name,
  baseUrl,
}: {
  token: string;
  name: string;
  baseUrl: string;
}): JSX.Element {
  return (
    <Section title="Chave do marketplace">
      <div class="alert alert-warn" role="status">
        <Icon name="alert" />
        <span>
          <b>Copie a chave agora.</b> Ela não aparece de novo. Se perder, desligue a conexão e crie
          outra.
        </span>
      </div>
      <p safe>
        {`Conexão "${name}" criada. No marketplace, escolha conectar um site e informe o endereço das ofertas e esta chave. Ela só permite ler as ofertas que você escolher para esta conexão.`}
      </p>
      <p class="row" data-copy>
        <input
          id="chave-marketplace"
          class="input"
          readonly
          value={token}
          aria-label="Chave do marketplace"
          size="60"
          autocomplete="off"
          spellcheck="false"
        />
      </p>
      <p class="row" data-copy>
        <input
          id="endereco-feed"
          class="input"
          readonly
          value={new URL(FEED_V2_PATH, baseUrl).href}
          aria-label="Endereço das ofertas"
          size="60"
        />
      </p>
    </Section>
  );
}

/**
 * Os marketplaces na tela (ADR-004, #27; ADR-019, #331): as conexões ativas,
 * cada uma com o botão de desligar, as encerradas, o início pelo endereço e a
 * conexão manual, com nome (gera a chave de somente leitura).
 */
export function MarketplaceSection({
  connections,
  ended,
  destinations,
  csrf,
  name,
  nameError,
  address,
  addressError,
  starting,
}: {
  connections: readonly MarketplaceConnection[];
  ended: readonly EndedConnection[];
  destinations: ReadonlyMap<string, Destination>;
  csrf: string;
  name?: string | undefined;
  nameError?: string | undefined;
  address?: string | undefined;
  addressError?: string | undefined;
  /** Quantas ofertas um marketplace novo recebe (ponto de partida); undefined sem ofertas. */
  starting?: number | undefined;
}): JSX.Element {
  const atLimit = connections.length >= MAX_MARKETPLACE_CONNECTIONS;
  return (
    <Section title="Marketplaces" id="marketplaces">
      <p class="small t2">
        Cada conexão tem a própria chave. Para trocar a chave de um marketplace, conecte-o de novo
        pelo endereço dele. Na conexão manual, desligue e crie outra.
      </p>
      <ConnectionList connections={connections} csrf={csrf} destinations={destinations} />
      <EndedList ended={ended} csrf={csrf} />
      <p class="hint" data-connection-count safe>
        {`${connections.length} de ${MAX_MARKETPLACE_CONNECTIONS} conexões.`}
      </p>
      {atLimit ? (
        <div class="alert alert-warn" role="status">
          <Icon name="alert" />
          <span>
            {`Limite de ${MAX_MARKETPLACE_CONNECTIONS} conexões atingido. Desligue uma para conectar outra; um marketplace já conectado ainda pode ser reconectado.`}
          </span>
        </div>
      ) : (
        ""
      )}
      <StartingCount type="marketplace" total={starting} />
      {/* No limite, só um marketplace já conectado pode ser reconectado (a chave dele é trocada). */}
      <form method="post" action={MARKETPLACE_START_PATH} class="stack" data-start-form>
        <CsrfField token={csrf} />
        <div class="field">
          <label class="label" for="endereco-marketplace">
            Endereço do marketplace
          </label>
          <input
            id="endereco-marketplace"
            class="input"
            name="endereco"
            type="text"
            inputmode="url"
            value={address ?? ""}
            maxlength="2100"
            placeholder="https://marketplace.exemplo.test"
            autocomplete="off"
            spellcheck="false"
            required
            {...invalidAttrs("endereco-marketplace-erro", addressError)}
          />
          <FieldError id="endereco-marketplace-erro" message={addressError} />
          <span class="hint">
            Você vai até o marketplace, vê como as ofertas vão aparecer e aprova. A conexão só
            permite ler as ofertas; quando e como elas aparecem é decisão do marketplace.
          </span>
        </div>
        <p>
          <button type="submit" class="btn btn-primary">
            Conectar ao marketplace
          </button>
        </p>
      </form>
      {atLimit ? (
        ""
      ) : (
        <details open={nameError !== undefined}>
          <summary class="small">O marketplace pede uma chave?</summary>
          <p class="small t2">
            Se o marketplace não oferecer a conexão pelo endereço, crie uma conexão manual: dê um
            nome, gere a chave, copie e informe-a lá. Ela aparece uma vez só.
          </p>
          <form method="post" action={MARKETPLACE_MANUAL_PATH} class="stack">
            <CsrfField token={csrf} />
            <div class="field">
              <label class="label" for="nome-conexao">
                Nome da conexão
              </label>
              <input
                id="nome-conexao"
                class="input"
                name="nome"
                value={name ?? ""}
                maxlength={String(MAX_CONNECTION_NAME_LENGTH)}
                placeholder="Portal Exemplo"
                required
                {...invalidAttrs("nome-conexao-erro", nameError)}
              />
              <FieldError id="nome-conexao-erro" message={nameError} />
              <span class="hint">Para você reconhecer a conexão na lista.</span>
            </div>
            <p>
              <button type="submit" class="btn btn-secondary btn-sm">
                Gerar chave para copiar
              </button>
            </p>
          </form>
        </details>
      )}
    </Section>
  );
}

/** Ações dos marketplaces (ADR-019); registradas dentro de destinationPanelRoutes, só do dono. */
export const marketplacePanelRoutes: FastifyPluginAsyncTypebox<
  MarketplacePanelOptions & { render: RenderDestinations }
> = async (
  app,
  {
    db,
    site,
    baseUrl,
    secret,
    render,
    fetchStatus = statusFetcher(safeFetchJson, true),
    fetchDiscovery = (url) =>
      safeFetchJson(url, {
        production: true,
        maxBytes: DISCOVERY_MAX_BYTES,
        timeoutMs: DISCOVERY_TIMEOUT_MS,
      }),
  },
) => {
  const statusDeps = { db, secret, fetchStatus, log: app.log };

  const back = (aviso: string) => `${DESTINATIONS_PANEL_PATH}?aviso=${aviso}`;

  // Endereço da antiga tela Marketplace, para onde o marketplace leva o dono
  // (contrato da conexão): segue para a tela nova, que consulta o status.
  app.get("/", { schema: { querystring: ReturnQuery } }, async (request, reply) => {
    const returning = request.query.voltou === "1" ? "?voltou=1" : "";
    return reply.redirect(`${DESTINATIONS_PANEL_PATH}${returning}`, 303);
  });

  // Conexão manual. A chave sai só nesta resposta (o painel manda no-store),
  // nunca na URL nem no log.
  app.post("/conectar", { schema: { body: ManualBody } }, async (request, reply) => {
    const name = parseConnectionName(request.body.nome);
    if (!name) {
      const html = await render(request, reply, {
        notice: err("A chave não foi gerada. Confira o nome da conexão."),
        name: request.body.nome ?? "",
        nameError: NAME_REQUIRED,
      });
      return reply.code(422).type("text/html; charset=utf-8").send(html);
    }
    const created = await createManualConnection(db, panelOf(request).user.id, name);
    if (created === "limit") return reply.redirect(back("limite"), 303);
    request.log.info("marketplace: conexão manual criada");
    return reply
      .type("text/html; charset=utf-8")
      .send(await render(request, reply, { token: created.token, tokenName: name }));
  });
  // Início pelo painel (#333): o dono informa o endereço do marketplace, a
  // instalação lê a descoberta dele e leva o navegador a connect_uri?site=...
  // Dali em diante o fluxo é o OAuth da #323. Nada é gravado aqui. A página de
  // passagem leva o dono, porque o form-action da CSP conferiria cada salto
  // de um redirecionamento.
  app.post("/iniciar", { schema: { body: StartBody } }, async (request, reply) => {
    const address = request.body.endereco ?? "";
    const found = await discoverMarketplace(fetchDiscovery, address);
    if ("reason" in found) {
      request.log.warn(`marketplace: início pelo painel recusado (${found.reason})`);
      const html = await render(request, reply, {
        notice: err("A conexão não foi iniciada. Confira o endereço do marketplace."),
        address,
        addressError: discoveryRefusalMessage(found),
      });
      return reply.code(422).type("text/html; charset=utf-8").send(html);
    }
    // Sem vaga, a não ser que a origem já tenha conexão (que só troca de chave).
    const connections = await listConnections(db);
    if (
      connections.length >= MAX_MARKETPLACE_CONNECTIONS &&
      !connections.some((item) => item.origin === found.origin)
    ) {
      return reply.redirect(back("limite"), 303);
    }
    request.log.info(`marketplace: conexão iniciada pelo painel (${found.origin})`);
    return sendExternalRedirect(reply, connectUrl(found.connectUri, baseUrl), MARKETPLACE_REDIRECT);
  });

  /** A conexão ativa do id, ou undefined. */
  async function findActive(id: string): Promise<MarketplaceConnection | undefined> {
    return (await listConnections(db)).find((item) => item.id === id);
  }

  app.get(
    "/conexoes/:id/desligar",
    { schema: { params: ConnectionParams } },
    async (request, reply) => {
      const connection = await findActive(request.params.id);
      if (!connection) return reply.redirect(back("nao-conectada"), 303);
      const identity = await site.identity();
      const shell = panelShell(request, reply, identity.name);
      const html = (
        <PanelPage shell={shell} title="Desligar conexão" current="destinos">
          <ConfirmContent
            {...disconnectConfirmation(connection)}
            action={disconnectPath(connection.id)}
            csrf={shell.csrf}
            cancelHref={DESTINATIONS_PANEL_PATH}
          />
        </PanelPage>
      );
      return reply.type("text/html; charset=utf-8").send(await html);
    },
  );

  app.post(
    "/conexoes/:id/desligar",
    { schema: { params: ConnectionParams, body: CsrfBody } },
    async (request, reply) => {
      const revoked = await revokeConnection(db, request.params.id);
      if (revoked) request.log.info("marketplace: conexão desligada");
      return reply.redirect(back(revoked ? "desligada" : "nao-conectada"), 303);
    },
  );

  // "Verificar agora" (#332): consulta o status sem esperar o intervalo.
  app.post(
    "/conexoes/:id/verificar",
    { schema: { params: ConnectionParams, body: CsrfBody } },
    async (request, reply) => {
      const connection = await findActive(request.params.id);
      if (!connection) return reply.redirect(back("nao-conectada"), 303);
      if (connection.kind !== "oauth") return reply.redirect(back("sem-status"), 303);
      const outcome = await refreshConnectionStatus(statusDeps, connection.id, { minAgeMs: 0 });
      const aviso = {
        checked: "verificada",
        revoked: "verificada-revogada",
        failed: "verificacao-falhou",
        skipped: "verificada",
      }[outcome];
      return reply.redirect(back(aviso), 303);
    },
  );

  // Tira da lista uma conexão recusada ou encerrada (a chave já foi revogada).
  app.post(
    "/conexoes/:id/dispensar",
    { schema: { params: ConnectionParams, body: CsrfBody } },
    async (request, reply) => {
      await dismissEndedConnection(db, request.params.id);
      return reply.redirect(back("dispensada"), 303);
    },
  );

  app.post("/ofertas", { schema: { body: SharingBody } }, async (request, reply) => {
    const { oferta, enviar = [] } = request.body;
    await saveStartingPoint(db, "marketplace", oferta, enviar);
    return reply.redirect(back("salva"), 303);
  });
};
