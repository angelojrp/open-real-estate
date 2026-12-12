import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { decryptSecret } from "../auth/email-settings.js";
import { SHARED_PURPOSES } from "../catalog/model.js";
import type { BackgroundTasks } from "../contacts/background.js";
import type { Database } from "../db/client.js";
import { feedOfferChanges, marketplaceConnections, offers, properties } from "../db/schema.js";
import { choicesChangedSince, inSelection } from "../destinations/selection.js";
import { SafeFetchError, safePost } from "../net/safe-fetch.js";
import { originOf } from "./credentials.js";
import { markNoticePending, notifiable, seconds } from "./notice-marks.js";
import {
  type ChangeNotice,
  MAX_NOTICE_OFFER_IDS,
  NOTICE_MAX_DELAY_SECONDS,
  NOTICE_QUIET_SECONDS,
  NOTICE_RETRY_DELAYS_SECONDS,
  NOTICE_TIMEOUT_SECONDS,
  PROTOCOL_VERSION,
} from "./protocol.js";

export { markNoticePending };

/**
 * Aviso de mudança ao marketplace (ADR-023 §5 e §6, #374).
 *
 * A instalação avisa o marketplace que algumas ofertas mudaram, só com os
 * ids; ele busca os dados pelo feed. O aviso nunca sai dentro da requisição
 * do dono:
 *
 * 1. **Pendência.** Uma gravação no painel só marca a pendência nas conexões
 *    com aviso (markNoticePending): prazo de 60 s depois da última mudança,
 *    com teto de 5 min desde a primeira pendente.
 * 2. **Despachante.** NoticeDispatcher roda depois das respostas (onResponse)
 *    e por um temporizador programado para o prazo, sem cron, como o alerta
 *    de imóvel novo (handbook de infra, "Tarefas periódicas sem cron").
 * 3. **Reserva.** Antes de enviar, um UPDATE condicional reserva a conexão
 *    (prazo vencido e sem reserva válida): dois processos, ou dois
 *    acionamentos, não mandam o mesmo aviso. A reserva vence sozinha em
 *    NOTICE_CLAIM_MS, para um processo que caiu não travar a conexão.
 * 4. **Conteúdo.** As ofertas da seleção da conexão alteradas desde a marca
 *    d'água dela (updated_at da oferta ou do imóvel), já publicadas alguma vez e
 *    de finalidade que o feed divulga, em avisos offers.changed de até 100 ids.
 *    A marca só avança quando todos os avisos da rodada recebem 2xx.
 * 5. **Novas tentativas.** Uma falha agenda a próxima pelo
 *    NOTICE_RETRY_DELAYS_SECONDS (1, 5, 15 e 60 min, depois a cada 6 h)
 *    enquanto houver pendência. O reenvio do mesmo conteúdo repete o eventId.
 *
 * Rede: só por safePost (src/net/safe-fetch.ts, #337): https, sem
 * redirecionamento, IP público conferido na conexão, 5 s e corpo da resposta
 * descartado. Vai só o connection_token, decifrado dentro da rodada; nunca a
 * chave do feed nem cookie. O log leva a origem e o código do erro, nunca o
 * token nem a resposta.
 *
 * Avisos explícitos (#375; src/marketplace/notice-marks.ts):
 *
 * - **Ofertas que a data não registra** (apagadas, município ou bairro antigo
 *   ligado) vêm de feed_offer_changes, pela mesma marca d'água, junto com as do
 *   updated_at. As marcadas ou desmarcadas na conexão vêm da data da escolha
 *   (src/destinations/selection.ts, #398).
 * - **catalog.reset** (importação, migração) e **advertiser.changed**
 *   (identidade do site) são marcas por conexão. O catalog.reset sai sozinho,
 *   no lugar dos outros avisos da rodada: a leitura completa cobre tudo. A
 *   rodada só limpa a marca que leu, e só com 2xx.
 * - **connection.revoked**: o dono desligou a conexão no painel. Uma tentativa,
 *   depois da resposta, e então o connection_token é apagado, entregue ou não.
 */

/** Por quanto tempo a reserva de um envio vale; depois, outro processo pode reservar. */
export const NOTICE_CLAIM_MS = 5 * 60 * 1000;
/**
 * Recuo da marca d'água em relação ao momento em que a rodada leu as
 * ofertas. Cobre a gravação que
 * já tinha a data mas ainda não estava confirmada no banco na leitura; o
 * custo é repetir, uma vez, no aviso seguinte, uma oferta alterada nesses
 * segundos (o aviso é só uma pista).
 */
export const NOTICE_WATERMARK_MARGIN_MS = 5_000;
/**
 * Avisos offers.changed numa rodada. Acima disso (mais de 2.000 ofertas
 * alteradas), a rodada manda um catalog.reset, e o marketplace faz a leitura
 * completa (ADR-023 §6).
 */
export const MAX_NOTICES_PER_ROUND = 20;
/** Sem temporizador neste processo, o acesso ao site confere o banco no máximo a cada minuto. */
export const NOTICE_POLL_INTERVAL_MS = 60_000;

/** Envia o corpo do aviso; em produção, safePost com o Bearer e o prazo da especificação. */
export type SendNotice = (
  url: string,
  body: Buffer,
  connectionToken: string,
) => Promise<{ status: number }>;

/**
 * Envio sobre safePost: POST JSON com `Authorization: Bearer <connection_token>`,
 * prazo de NOTICE_TIMEOUT_SECONDS e as proteções de rede da #337. Nunca manda
 * cookie; o corpo da resposta é descartado sem ser lido.
 */
export function noticeSender(production: boolean, post: typeof safePost = safePost): SendNotice {
  return (url, body, connectionToken) =>
    post(url, body, {
      production,
      timeoutMs: NOTICE_TIMEOUT_SECONDS * 1000,
      headers: {
        authorization: `Bearer ${connectionToken}`,
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": "imobiliaria-aberta",
      },
    });
}

export interface NoticeDeps {
  db: Database;
  /** AUTH_SECRET, que decifra o connection_token. */
  secret: string;
  send: SendNotice;
  log: { warn(message: string): void };
}

/** Oferta alterada depois da marca d'água, com a data da mudança mais recente dela. */
export interface ChangedOffer {
  id: string;
  changedAt: Date;
}

/**
 * O que o próximo aviso da conexão diz: as ofertas que dizem respeito a ela e
 * mudaram depois de `since`. Só as publicadas alguma vez (um rascunho nunca
 * esteve no feed) e de finalidade que o feed divulga. Junta:
 *
 * - as da seleção dela (ADR-024, #398) com a oferta ou o imóvel alterado. A
 *   retirada, a despublicação e a indisponibilidade também mudam updated_at,
 *   então entram: o marketplace busca o id, e o que não voltar sai;
 * - as marcadas ou desmarcadas nela. A escolha de outra conexão não aparece;
 * - as de feed_offer_changes (#375), que valem para todas: a apagada entra
 *   sempre (a seleção sumiu com ela, e não há como saber se esteve no feed); a
 *   que existe, pelo mesmo filtro da seleção.
 *
 * Cada oferta uma vez, com a data mais recente. Em ordem da mudança, do mais
 * antigo para o mais recente.
 */
export async function changedOffersSince(
  db: Database,
  connectionId: string,
  since: Date,
): Promise<ChangedOffer[]> {
  const changedAt = sql<Date>`greatest(${offers.updatedAt}, ${properties.updatedAt})`.mapWith(
    offers.updatedAt,
  );
  const inFeed = and(
    isNotNull(offers.publishedAt),
    inArray(offers.purpose, [...SHARED_PURPOSES]),
    inSelection({ destinationId: connectionId }),
  );
  const dated = await db
    .select({ id: offers.id, changedAt })
    .from(offers)
    .innerJoin(properties, eq(offers.propertyId, properties.id))
    .where(and(inFeed, or(gt(offers.updatedAt, since), gt(properties.updatedAt, since))));
  const recorded = await db
    .select({ id: feedOfferChanges.offerId, changedAt: feedOfferChanges.changedAt })
    .from(feedOfferChanges)
    .leftJoin(offers, eq(offers.id, feedOfferChanges.offerId))
    .where(and(gt(feedOfferChanges.changedAt, since), or(isNull(offers.id), inFeed)));
  const chosen = await choicesChangedSince(db, connectionId, since);
  const byId = new Map<string, ChangedOffer>();
  for (const item of [...dated, ...recorded, ...chosen]) {
    const known = byId.get(item.id);
    if (!known || item.changedAt > known.changedAt) byId.set(item.id, item);
  }
  return [...byId.values()].sort(
    (a, b) => a.changedAt.getTime() - b.changedAt.getTime() || (a.id < b.id ? -1 : 1),
  );
}

/** Espaço de nomes dos eventId (UUID v5, RFC 9562 §5.5), fixo. */
const EVENT_NAMESPACE = Buffer.from("6f1c7a52b3d84e0f9a2d5c8e1b4f7a90", "hex");

/**
 * eventId determinístico (UUID v5) do conteúdo do aviso: o mesmo conteúdo,
 * reenviado depois de uma falha, repete o eventId, e o marketplace descarta
 * a repetição; uma mudança nova (outra data ou outros ids) gera outro.
 */
export function noticeEventId(connectionId: string, content: string): string {
  const hash = createHash("sha1")
    .update(EVENT_NAMESPACE)
    .update(`${connectionId}\n${content}`, "utf8")
    .digest();
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Avisos explícitos pendentes na conexão (#375), com o momento da marcação. */
export interface PendingMarks {
  resetAt?: Date | null | undefined;
  advertiserAt?: Date | null | undefined;
}

/**
 * Avisos de uma rodada, na ordem do envio:
 *
 * - catalog.reset sozinho, quando marcado (importação, migração) ou acima de
 *   MAX_NOTICES_PER_ROUND lotes: a leitura completa cobre o anunciante e as
 *   ofertas. occurredAt é a mudança mais recente que ele cobre;
 * - senão, advertiser.changed, se marcado, e offers.changed com até
 *   MAX_NOTICE_OFFER_IDS ids cada, na ordem da mudança. occurredAt é a
 *   mudança mais recente do lote.
 */
export function buildChangeNotices(
  connectionId: string,
  changes: readonly ChangedOffer[],
  marks: PendingMarks = {},
): ChangeNotice[] {
  const batches: ChangedOffer[][] = [];
  for (let start = 0; start < changes.length; start += MAX_NOTICE_OFFER_IDS) {
    batches.push(changes.slice(start, start + MAX_NOTICE_OFFER_IDS));
  }
  // Sem Math.max(...): com dezenas de milhares de datas, espalhar estoura a pilha.
  const latest = (dates: readonly Date[]) =>
    new Date(dates.reduce((max, date) => Math.max(max, date.getTime()), 0)).toISOString();
  const { resetAt, advertiserAt } = marks;
  if (resetAt || batches.length > MAX_NOTICES_PER_ROUND) {
    const occurredAt = latest(
      changes
        .map((item) => item.changedAt)
        .concat([resetAt, advertiserAt].filter((date): date is Date => date instanceof Date)),
    );
    return [
      {
        version: PROTOCOL_VERSION,
        eventId: noticeEventId(connectionId, `catalog.reset\n${occurredAt}`),
        type: "catalog.reset",
        occurredAt,
      },
    ];
  }
  const site: ChangeNotice[] = [];
  if (advertiserAt) {
    const occurredAt = advertiserAt.toISOString();
    site.push({
      version: PROTOCOL_VERSION,
      eventId: noticeEventId(connectionId, `advertiser.changed\n${occurredAt}`),
      type: "advertiser.changed",
      occurredAt,
    });
  }
  return [...site, ...batches.map((batch) => offersChanged(connectionId, batch, latest))];
}

function offersChanged(
  connectionId: string,
  batch: readonly ChangedOffer[],
  latest: (dates: readonly Date[]) => string,
): ChangeNotice {
  const offerIds = batch.map((item) => item.id);
  const occurredAt = latest(batch.map((item) => item.changedAt));
  return {
    version: PROTOCOL_VERSION,
    eventId: noticeEventId(connectionId, `offers.changed\n${occurredAt}\n${offerIds.join(",")}`),
    type: "offers.changed",
    offerIds,
    occurredAt,
  };
}

/**
 * - `delivered`: todos os avisos receberam 2xx, e a marca d'água avançou;
 * - `nothing`: nenhuma oferta mudou desde a marca; a pendência foi limpa sem envio;
 * - `failed`: um aviso falhou; a próxima tentativa foi agendada;
 * - `skipped`: não era hora, outro envio tem a reserva ou a conexão mudou.
 */
export type NoticeOutcome = "delivered" | "nothing" | "failed" | "skipped";

/** Código curto da falha, para o log e para a tela (#376): nunca o erro bruto. */
function failureCode(error: unknown): string {
  return error instanceof SafeFetchError ? error.code : "error";
}

/**
 * Motivo da última falha em texto fixo para o painel (#376): "sem resposta",
 * "recusado" ou "endereço inválido". Nunca o erro bruto nem o endereço.
 */
export function noticeFailureLabel(code: string | null): string {
  if (code === "timeout" || code === "network" || code === "error") return "sem resposta";
  if (
    code === "invalid-url" ||
    code === "not-https" ||
    code === "private-address" ||
    code === "origin" ||
    code === "token"
  ) {
    return "endereço inválido";
  }
  return "recusado";
}

/**
 * Reserva a conexão, monta e envia os avisos e grava o resultado. O resultado
 * só é gravado com a reserva ainda desta rodada e o mesmo connection_token
 * cifrado: uma nova autorização no meio do envio troca o token e recomeça a
 * pendência, e o resultado da rodada antiga não vale para ela.
 */
export async function deliverNotices(
  deps: NoticeDeps,
  id: string,
  now: Date,
): Promise<NoticeOutcome> {
  const { db, secret, send, log } = deps;
  const claim = randomUUID();
  const [claimed] = await db
    .update(marketplaceConnections)
    .set({ noticeClaim: claim, noticeClaimedUntil: new Date(now.getTime() + NOTICE_CLAIM_MS) })
    .where(
      and(
        eq(marketplaceConnections.id, id),
        notifiable(),
        lte(marketplaceConnections.noticeDueAt, now),
        or(
          isNull(marketplaceConnections.noticeClaimedUntil),
          lte(marketplaceConnections.noticeClaimedUntil, now),
        ),
      ),
    );
  if (claimed.affectedRows === 0) return "skipped";

  const [row] = await db
    .select({
      origin: marketplaceConnections.origin,
      webhookEndpoint: marketplaceConnections.webhookEndpoint,
      connectionToken: marketplaceConnections.connectionToken,
      watermark: marketplaceConnections.noticeWatermark,
      attempts: marketplaceConnections.noticeAttempts,
      createdAt: marketplaceConnections.createdAt,
      resetAt: marketplaceConnections.noticeResetAt,
      advertiserAt: marketplaceConnections.noticeAdvertiserAt,
    })
    .from(marketplaceConnections)
    .where(and(eq(marketplaceConnections.id, id), eq(marketplaceConnections.noticeClaim, claim)))
    .limit(1);
  if (!row?.webhookEndpoint || !row.origin) return "skipped";
  const { origin, webhookEndpoint } = row;
  const sealed = row.connectionToken;
  const mine = and(
    eq(marketplaceConnections.id, id),
    eq(marketplaceConnections.noticeClaim, claim),
    sealed === null
      ? isNull(marketplaceConnections.connectionToken)
      : eq(marketplaceConnections.connectionToken, sealed),
  );

  const fail = async (code: string): Promise<NoticeOutcome> => {
    const delays = NOTICE_RETRY_DELAYS_SECONDS;
    const delay = delays[Math.min(row.attempts, delays.length - 1)] ?? 0;
    await db
      .update(marketplaceConnections)
      .set({
        noticeDueAt: new Date(now.getTime() + delay * 1000),
        noticeAttempts: Math.min(row.attempts + 1, 1000),
        noticeClaim: null,
        noticeClaimedUntil: null,
        noticeFailedAt: now,
        noticeFailure: code,
      })
      .where(mine);
    log.warn(`marketplace: aviso de mudança não entregue (${origin}: ${code})`);
    return "failed";
  };

  // O endereço foi conferido no consentimento; a origem é conferida de novo
  // porque o connection_token vai nele.
  if (originOf(webhookEndpoint) !== origin || !webhookEndpoint.startsWith("https:")) {
    return fail("origin");
  }
  const connectionToken = sealed === null ? null : decryptSecret(sealed, secret);
  if (connectionToken === null) return fail("token");

  const watermark = row.watermark ?? row.createdAt;
  // Momento da leitura: uma gravação com data até ele menos a margem já está
  // no banco, e a marca d'água pode passar dela (abaixo).
  const readAt = new Date(Math.min(Date.now(), now.getTime()));
  const changes = await changedOffersSince(db, id, watermark);
  const { resetAt, advertiserAt } = row;
  const notices = buildChangeNotices(id, changes, { resetAt, advertiserAt });
  for (const notice of notices) {
    let status: number;
    try {
      ({ status } = await send(
        webhookEndpoint,
        Buffer.from(JSON.stringify(notice)),
        connectionToken,
      ));
    } catch (error) {
      return fail(failureCode(error));
    }
    if (status < 200 || status >= 300) return fail(`http-${status}`);
  }

  // Sucesso: a pendência só sai se nada foi marcado depois da reserva. A
  // mudança marcada durante o envio fica para o aviso seguinte, com o prazo
  // contado dela e o teto contado da reserva. A ordem do SET segue a das
  // colunas: o prazo e o início da pendência leem notice_changed_at, que não muda.
  // As marcas explícitas só saem se não foram marcadas de novo durante o envio;
  // o catalog.reset cobre também o anunciante e as ofertas até ele.
  const { noticeChangedAt, noticeWatermark, noticeResetAt, noticeAdvertiserAt } =
    marketplaceConnections;
  const changedDuring = sql`${noticeChangedAt} is not null and ${noticeChangedAt} > ${now}`;
  const latest = [changes.at(-1)?.changedAt, resetAt]
    .filter((date): date is Date => date instanceof Date)
    .reduce<Date | undefined>((max, date) => (max && max > date ? max : date), undefined);
  // A marca avança até a leitura menos a margem, não até a mudança mais
  // recente: as ofertas avisadas por último voltariam em toda rodada
  // seguinte, mesmo sem mudança nova; e uma data no futuro (a importação
  // mantém as datas do pacote) levaria a marca para depois das próximas
  // edições, que não seriam avisadas. A oferta com data no futuro volta em
  // cada rodada até o relógio chegar nela, com o mesmo eventId.
  const watermarkTo = latest
    ? new Date(Math.max(readAt.getTime() - NOTICE_WATERMARK_MARGIN_MS, watermark.getTime()))
    : null;
  await db
    .update(marketplaceConnections)
    .set({
      noticeDueAt: sql`case when ${changedDuring} then least(${noticeChangedAt} + ${seconds(NOTICE_QUIET_SECONDS)}, ${now} + ${seconds(NOTICE_MAX_DELAY_SECONDS)}) else null end`,
      noticePendingSince: sql`case when ${changedDuring} then ${now} else null end`,
      ...(watermarkTo
        ? {
            noticeWatermark: sql`greatest(coalesce(${noticeWatermark}, ${watermarkTo}), ${watermarkTo})`,
          }
        : {}),
      noticeAttempts: 0,
      noticeClaim: null,
      noticeClaimedUntil: null,
      ...(notices.length > 0 ? { noticeDeliveredAt: now } : {}),
      ...(resetAt
        ? {
            noticeResetAt: sql`case when ${noticeResetAt} <= ${resetAt} then null else ${noticeResetAt} end`,
          }
        : {}),
      ...(advertiserAt
        ? {
            noticeAdvertiserAt: sql`case when ${noticeAdvertiserAt} <= ${advertiserAt} then null else ${noticeAdvertiserAt} end`,
          }
        : {}),
    })
    .where(mine);
  return notices.length > 0 ? "delivered" : "nothing";
}

/**
 * Conexão desligada pelo dono no painel com o connection.revoked pendente
 * (#375). A revogação vinda do marketplace não marca notice_revoke_at.
 */
const revoking = () =>
  and(
    eq(marketplaceConnections.connectedVia, "oauth"),
    isNotNull(marketplaceConnections.revokedAt),
    isNotNull(marketplaceConnections.noticeRevokeAt),
  );

const unclaimed = (now: Date) =>
  or(
    isNull(marketplaceConnections.noticeClaimedUntil),
    lte(marketplaceConnections.noticeClaimedUntil, now),
  );

/**
 * Envia o connection.revoked de uma conexão desligada pelo dono: uma
 * tentativa, depois da resposta do painel, e em seguida o connection_token é
 * apagado, entregue ou não. O marketplace confirma com 401 no feed, então um
 * aviso perdido só atrasa a retirada até a leitura seguinte. Uma reconexão da
 * mesma origem cria outra conexão, com o token novo: o aviso desta continua
 * valendo e sai com o token antigo, que o marketplace confere.
 */
export async function deliverRevocation(
  deps: NoticeDeps,
  id: string,
  now: Date,
): Promise<NoticeOutcome> {
  const { db, secret, send, log } = deps;
  const claim = randomUUID();
  const [claimed] = await db
    .update(marketplaceConnections)
    .set({ noticeClaim: claim, noticeClaimedUntil: new Date(now.getTime() + NOTICE_CLAIM_MS) })
    .where(and(eq(marketplaceConnections.id, id), revoking(), unclaimed(now)));
  if (claimed.affectedRows === 0) return "skipped";

  const [row] = await db
    .select({
      origin: marketplaceConnections.origin,
      webhookEndpoint: marketplaceConnections.webhookEndpoint,
      connectionToken: marketplaceConnections.connectionToken,
      revokedAt: marketplaceConnections.revokedAt,
    })
    .from(marketplaceConnections)
    .where(and(eq(marketplaceConnections.id, id), eq(marketplaceConnections.noticeClaim, claim)))
    .limit(1);
  if (!row?.revokedAt) return "skipped";
  const sealed = row.connectionToken;

  let failure: string | null = null;
  const { origin, webhookEndpoint } = row;
  if (
    !origin ||
    !webhookEndpoint ||
    originOf(webhookEndpoint) !== origin ||
    !webhookEndpoint.startsWith("https:")
  ) {
    failure = "origin";
  } else {
    const connectionToken = sealed === null ? null : decryptSecret(sealed, secret);
    if (connectionToken === null) {
      failure = "token";
    } else {
      const occurredAt = row.revokedAt.toISOString();
      const notice: ChangeNotice = {
        version: PROTOCOL_VERSION,
        eventId: noticeEventId(id, `connection.revoked\n${occurredAt}`),
        type: "connection.revoked",
        occurredAt,
      };
      try {
        const { status } = await send(
          webhookEndpoint,
          Buffer.from(JSON.stringify(notice)),
          connectionToken,
        );
        if (status < 200 || status >= 300) failure = `http-${status}`;
      } catch (error) {
        failure = failureCode(error);
      }
    }
  }

  // Depois da tentativa, o token sai: a conexão desligada não manda mais nada.
  await db
    .update(marketplaceConnections)
    .set({
      connectionToken: null,
      noticeRevokeAt: null,
      noticeDueAt: null,
      noticePendingSince: null,
      noticeClaim: null,
      noticeClaimedUntil: null,
      ...(failure === null
        ? { noticeDeliveredAt: now }
        : { noticeFailedAt: now, noticeFailure: failure }),
    })
    .where(
      and(
        eq(marketplaceConnections.id, id),
        eq(marketplaceConnections.noticeClaim, claim),
        eq(marketplaceConnections.revokedAt, row.revokedAt),
        sealed === null
          ? isNull(marketplaceConnections.connectionToken)
          : eq(marketplaceConnections.connectionToken, sealed),
      ),
    );
  if (failure !== null) {
    log.warn(`marketplace: aviso de desligamento não entregue (${origin ?? "?"}: ${failure})`);
    return "failed";
  }
  return "delivered";
}

/** Conexões com aviso de prazo vencido, ou com o desligamento a avisar, sem reserva válida. */
async function dueConnections(
  db: Database,
  now: Date,
): Promise<{ id: string; revoked: boolean }[]> {
  const rows = await db
    .select({ id: marketplaceConnections.id, revokedAt: marketplaceConnections.revokedAt })
    .from(marketplaceConnections)
    .where(
      and(
        or(and(notifiable(), lte(marketplaceConnections.noticeDueAt, now)), revoking()),
        unclaimed(now),
      ),
    );
  return rows.map((row) => ({ id: row.id, revoked: row.revokedAt !== null }));
}

/**
 * Apaga de feed_offer_changes o que todas as conexões com aviso já passaram:
 * mais antigo que a menor marca d'água (com a margem). Sem conexão com aviso,
 * nada ali serve mais: a conexão nova começa a marca no consentimento.
 */
export async function pruneOfferChanges(db: Database, now: Date): Promise<void> {
  const { noticeWatermark, createdAt } = marketplaceConnections;
  const [row] = await db
    .select({
      oldest: sql<Date | null>`min(coalesce(${noticeWatermark}, ${createdAt}))`.mapWith(
        noticeWatermark,
      ),
    })
    .from(marketplaceConnections)
    .where(notifiable());
  const oldest = row?.oldest ?? now;
  const cutoff = new Date(Math.min(oldest.getTime(), now.getTime()) - NOTICE_WATERMARK_MARGIN_MS);
  await db.delete(feedOfferChanges).where(lt(feedOfferChanges.changedAt, cutoff));
}

/**
 * Envia os avisos vencidos, em paralelo entre as conexões (cada envio espera
 * no máximo NOTICE_TIMEOUT_SECONDS). Uma conexão que falha não afeta as outras.
 * Depois, limpa feed_offer_changes.
 */
export async function dispatchNotices(deps: NoticeDeps, now: Date): Promise<NoticeOutcome[]> {
  const due = await dueConnections(deps.db, now);
  const outcomes = await Promise.all(
    due.map(({ id, revoked }) =>
      (revoked ? deliverRevocation(deps, id, now) : deliverNotices(deps, id, now)).catch(
        (error: unknown) => {
          deps.log.warn(
            `marketplace: envio do aviso interrompido (${error instanceof Error ? error.name : "erro"})`,
          );
          return "skipped" as const;
        },
      ),
    ),
  );
  await pruneOfferChanges(deps.db, now);
  return outcomes;
}

/**
 * Próximo momento em que alguma conexão terá aviso a enviar (o prazo, ou o
 * fim da reserva de outro processo), ou null se nada está pendente.
 */
export async function nextNoticeDue(db: Database): Promise<Date | null> {
  const { noticeDueAt, noticeRevokeAt, noticeClaimedUntil } = marketplaceConnections;
  const rows = await db
    .select({ due: noticeDueAt, revoke: noticeRevokeAt, claimedUntil: noticeClaimedUntil })
    .from(marketplaceConnections)
    .where(or(and(notifiable(), isNotNull(noticeDueAt)), revoking()));
  let next: number | null = null;
  for (const item of rows) {
    const at = item.revoke ?? item.due;
    if (!at) continue;
    const time = Math.max(at.getTime(), item.claimedUntil?.getTime() ?? 0);
    if (next === null || time < next) next = time;
  }
  return next === null ? null : new Date(next);
}

/** Temporizador injetável: os testes disparam o callback com o relógio deles. */
export interface NoticeTimers {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: NoticeTimers = {
  set(callback, delayMs) {
    const handle = setTimeout(callback, delayMs);
    // O temporizador não segura o processo: o desligamento não espera por ele.
    handle.unref();
    return handle;
  },
  clear(handle) {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

/** Maior espera aceita por setTimeout (cerca de 24 dias). */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Disparo dos avisos sem cron. Uma gravação no painel chama `touch` (marca a
 * pendência); o hook onResponse chama `trigger`, que roda uma rodada quando
 * há marcação nova, quando o prazo programado chegou ou, no máximo, a cada
 * NOTICE_POLL_INTERVAL_MS, para ver pendências marcadas por outro processo.
 * Ao fim de cada rodada, o temporizador é programado para o próximo prazo,
 * e o aviso sai mesmo sem novos acessos ao site.
 *
 * Uma rodada por vez no processo; a reserva no banco evita o envio repetido
 * entre processos. As rodadas correm em `background`, que o desligamento
 * espera, para não cortar um envio no meio.
 */
export class NoticeDispatcher {
  private running: Promise<void> | null = null;
  private touched = false;
  /** Marcação que falhou (banco fora do ar): a próxima rodada tenta gravá-la de novo. */
  private unmarked = false;
  private forced = false;
  private nextCheckAt = 0;
  private timer: unknown = null;
  private closed = false;

  constructor(
    private readonly deps: NoticeDeps,
    private readonly options: {
      clock?: () => Date;
      timers?: NoticeTimers;
      background?: BackgroundTasks;
    } = {},
  ) {}

  private now(): Date {
    return this.options.clock?.() ?? new Date();
  }

  private get timers(): NoticeTimers {
    return this.options.timers ?? realTimers;
  }

  /** Uma gravação no painel: a próxima rodada marca a pendência nas conexões com aviso. */
  touch(): void {
    this.touched = true;
  }

  /** Roda uma rodada se houver o que fazer; nunca espera por ela. */
  trigger(): void {
    if (this.closed || this.running) return;
    const now = this.now();
    if (!this.touched && !this.forced && now.getTime() < this.nextCheckAt) return;
    const touched = this.touched || this.unmarked;
    this.touched = false;
    this.forced = false;
    const round = this.round(now, touched)
      .catch((error: unknown) => {
        const { name } = error as { name?: string };
        this.deps.log.warn(`marketplace: falha ao preparar os avisos (${name ?? "erro"})`);
        // Banco fora do ar, por exemplo: tenta de novo no próximo intervalo,
        // pelo temporizador, para não depender de um novo acesso ao site.
        this.schedule(new Date(now.getTime() + NOTICE_POLL_INTERVAL_MS), now);
      })
      .finally(() => {
        this.running = null;
        // Gravação no painel durante a rodada: outra rodada logo em seguida.
        if (this.touched || this.forced) this.trigger();
      });
    this.running = round;
    this.options.background?.run(() => round);
  }

  private async round(now: Date, touched: boolean): Promise<void> {
    if (touched) {
      // A gravação no painel já deu certo: se a marcação falhar, ela não se
      // perde. Fica guardada no processo e volta na próxima rodada, que sai
      // no máximo em NOTICE_POLL_INTERVAL_MS (o catch de trigger).
      this.unmarked = true;
      await markNoticePending(this.deps.db, now);
      this.unmarked = false;
    }
    await dispatchNotices(this.deps, now);
    this.schedule(await nextNoticeDue(this.deps.db), now);
  }

  private schedule(next: Date | null, now: Date): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    const poll = now.getTime() + NOTICE_POLL_INTERVAL_MS;
    this.nextCheckAt = next ? Math.min(next.getTime(), poll) : poll;
    if (!next || this.closed) return;
    const delay = Math.min(Math.max(0, next.getTime() - now.getTime()), MAX_TIMER_MS);
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.forced = true;
      this.trigger();
    }, delay);
  }

  /** Espera a rodada em andamento, se houver (testes). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Desligamento: cancela o temporizador e espera a rodada em andamento. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    await this.idle();
  }
}
