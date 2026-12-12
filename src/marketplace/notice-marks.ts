import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { feedOfferChanges, marketplaceConnections, offers } from "../db/schema.js";
import { NOTICE_MAX_DELAY_SECONDS, NOTICE_QUIET_SECONDS } from "./protocol.js";

/**
 * Marcações do aviso de mudança ao marketplace (ADR-023 §6, #374 e #375).
 * Só gravam no banco, sem chamada de rede: o despachante
 * (src/marketplace/notices.ts) envia depois, em segundo plano.
 *
 * - **Pendência** (markNoticePending): um POST do painel que deu certo já a
 *   marca pelo hook onResponse. Toda escrita no catálogo fora de um POST em
 *   /painel (migração, tarefa em segundo plano) marca por chamada explícita;
 *   as funções abaixo já marcam.
 * - **Ofertas que a data não registra** (recordOfferChanges): a marca d'água
 *   vê offers.updated_at e properties.updated_at; o que muda o feed de todas as
 *   conexões sem mudar essas datas (oferta apagada, município ou bairro antigo
 *   ligado à lista) entra por feed_offer_changes. A oferta marcada ou
 *   desmarcada numa conexão não passa por aqui: o aviso dela lê a data da
 *   escolha (src/destinations/selection.ts, #398).
 * - **Avisos sem ids**: markCatalogReset (importação, migração) e
 *   markAdvertiserChanged (identidade do site). connection.revoked é marcado por
 *   revokeConnection (src/marketplace/credentials.ts).
 *
 * Aceitam o banco ou uma transação: dentro dela, a marca só vale se a
 * gravação confirmar.
 */

/** Banco ou transação aberta por db.transaction. */
export type Writer = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Conexão que recebe aviso: por OAuth, ativa e com o endereço guardado no consentimento. */
export const notifiable = () =>
  and(
    eq(marketplaceConnections.connectedVia, "oauth"),
    isNull(marketplaceConnections.revokedAt),
    isNotNull(marketplaceConnections.webhookEndpoint),
  );

export const seconds = (value: number) => sql.raw(`INTERVAL ${Math.trunc(value)} SECOND`);

/** Ids por INSERT em feed_offer_changes. */
const INSERT_CHUNK = 500;

/**
 * Marca a pendência do aviso em todas as conexões com aviso ou, com `only`, só
 * nas desses ids. Sem chamada de rede.
 *
 * O prazo fica em 60 s depois desta mudança, sem passar de 5 min desde a
 * primeira pendente. Durante as novas tentativas (falha anterior), o prazo
 * não muda: uma gravação nova não antecipa a tentativa agendada, e a
 * mudança vai junto nela.
 *
 * A ordem do SET importa: o MySQL e o MariaDB avaliam as atribuições da
 * esquerda para a direita, então o prazo é calculado antes de
 * notice_pending_since mudar (a ordem é a das colunas na tabela).
 */
export async function markNoticePending(
  db: Writer,
  now: Date,
  only?: readonly string[],
): Promise<number> {
  if (only?.length === 0) return 0;
  const { noticeAttempts, noticeDueAt, noticePendingSince } = marketplaceConnections;
  const quiet = new Date(now.getTime() + NOTICE_QUIET_SECONDS * 1000);
  const [result] = await db
    .update(marketplaceConnections)
    .set({
      noticeDueAt: sql`case when ${noticeAttempts} > 0 and ${noticeDueAt} is not null then ${noticeDueAt} else least(${quiet}, coalesce(${noticePendingSince}, ${now}) + ${seconds(NOTICE_MAX_DELAY_SECONDS)}) end`,
      noticePendingSince: sql`coalesce(${noticePendingSince}, ${now})`,
      noticeChangedAt: now,
    })
    .where(and(notifiable(), only ? inArray(marketplaceConnections.id, [...only]) : undefined));
  return result.affectedRows;
}

/** Alguma conexão recebe aviso? Sem nenhuma, as marcações não gravam nada. */
export async function hasNotifiableConnection(db: Writer): Promise<boolean> {
  const [row] = await db
    .select({ id: marketplaceConnections.id })
    .from(marketplaceConnections)
    .where(notifiable())
    .limit(1);
  return row !== undefined;
}

/**
 * Registra ofertas que mudaram o feed de todas as conexões sem mudar a data de
 * alteração: a apagada (o id vai no próximo offers.changed, e a busca por ids
 * não o devolve mais) e a do imóvel com o município ou o bairro antigo ligado.
 * Aceita id de oferta que não existe mais. Marca a pendência. Sem conexão com
 * aviso, não grava nada: a conexão criada depois começa a marca d'água dela no
 * consentimento.
 */
export async function recordOfferChanges(
  db: Writer,
  offerIds: readonly string[],
  now: Date = new Date(),
): Promise<void> {
  const ids = [...new Set(offerIds)];
  if (ids.length === 0 || !(await hasNotifiableConnection(db))) return;
  for (let start = 0; start < ids.length; start += INSERT_CHUNK) {
    await db
      .insert(feedOfferChanges)
      .values(
        ids.slice(start, start + INSERT_CHUNK).map((offerId) => ({ offerId, changedAt: now })),
      )
      .onDuplicateKeyUpdate({ set: { changedAt: now } });
  }
  await markNoticePending(db, now);
}

/** recordOfferChanges para as ofertas dos imóveis. */
export async function recordPropertyChanges(
  db: Writer,
  propertyIds: readonly string[],
  now: Date = new Date(),
): Promise<void> {
  const ids = [...new Set(propertyIds)];
  if (ids.length === 0 || !(await hasNotifiableConnection(db))) return;
  const rows = await db
    .select({ id: offers.id })
    .from(offers)
    .where(inArray(offers.propertyId, ids));
  await recordOfferChanges(
    db,
    rows.map((row) => row.id),
    now,
  );
}

/**
 * catalog.reset: muita coisa mudou de uma vez (importação de dados,
 * migração), e o marketplace deve fazer a leitura completa. O aviso cobre
 * também o anunciante e as ofertas alteradas até ele. Marca a pendência.
 */
export async function markCatalogReset(db: Writer, now: Date = new Date()): Promise<void> {
  const [result] = await db
    .update(marketplaceConnections)
    .set({ noticeResetAt: now })
    .where(notifiable());
  if (result.affectedRows > 0) await markNoticePending(db, now);
}

/**
 * advertiser.changed: o bloco advertiser do feed mudou (nome, CRECI, WhatsApp
 * ou e-mail do site). Marca a pendência.
 */
export async function markAdvertiserChanged(db: Writer, now: Date = new Date()): Promise<void> {
  const [result] = await db
    .update(marketplaceConnections)
    .set({ noticeAdvertiserAt: now })
    .where(notifiable());
  if (result.affectedRows > 0) await markNoticePending(db, now);
}
