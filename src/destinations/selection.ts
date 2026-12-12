import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { SHARED_PURPOSES } from "../catalog/model.js";
import type { Database } from "../db/client.js";
import {
  appSettings,
  destinationOffers,
  marketplaceConnections,
  offers,
  portalFeedKeys,
} from "../db/schema.js";

/**
 * Seleção de ofertas por destino de divulgação (ADR-024, #398). Destino é cada
 * lugar que lê um feed do site com credencial própria: uma conexão de
 * marketplace ou um portal.
 *
 * - **Só a exceção é gravada** em destination_offers: par de destino e oferta
 *   sem linha vai ao destino. A oferta nova entra em todos sem gravar nada, e
 *   por isso esquecer a cópia de seedSelection num destino novo volta a
 *   divulgar o que o dono tirou.
 * - **Ponto de partida**: offers.share_on_marketplace e offers.share_on_portals
 *   dizem o que entra nos destinos novos de cada tipo. Não filtram feed.
 * - **Seleção guardada**: a do marketplace desligado que tem origem fica para a
 *   reconexão (recoverSelection). A dos outros é apagada ao desligar
 *   (forgetSelection), porque nada a recuperaria.
 *
 * Este é o único módulo que lê e grava destination_offers. Toda gravação
 * acontece numa transação que começou por lockDestinations.
 */

/** Transação aberta por db.transaction. */
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type DestinationType = "marketplace" | "portal";

/**
 * Linha de trava em app_settings, uma para todos os destinos. Ligar, desligar e
 * escolher as ofertas esperam um pelo outro: dois pedidos ao mesmo tempo não
 * passam do limite de destinos, e a escolha salva enquanto um destino nasce
 * vale para ele. Uma por tipo não basta: os dois tipos gravam em
 * destination_offers, e as travas de intervalo do InnoDB dão deadlock.
 */
const LOCK_KEY = "destinations.lock";

/**
 * Trava os destinos até o fim da transação. Chame antes de qualquer leitura: o
 * que vier depois enxerga o que o pedido anterior gravou.
 */
export async function lockDestinations(tx: Transaction): Promise<void> {
  await tx
    .insert(appSettings)
    .values({ key: LOCK_KEY, value: "1" })
    .onDuplicateKeyUpdate({ set: { value: "1" } });
}

/** Coluna do ponto de partida de cada tipo. */
const startingPoint = (type: DestinationType) =>
  type === "marketplace" ? offers.shareOnMarketplace : offers.shareOnPortals;

/** Marketplace desligado cuja seleção uma reconexão da mesma origem recupera. */
export interface StoredSelection {
  destinationId: string;
  revokedAt: Date;
}

/**
 * Qual seleção filtra as ofertas:
 * - `destinationId`: a de um destino ligado (os feeds);
 * - `stored`: a que um marketplace desligado vai recuperar (o consentimento);
 * - `startingPoint`: a de um destino novo do tipo.
 */
export type Selection =
  | { destinationId: string }
  | { stored: StoredSelection }
  | { startingPoint: DestinationType };

/** Há linha da oferta na seleção do destino; com `shared`, só com esse valor. */
const hasChoice = (destinationId: string, shared?: boolean): SQL =>
  sql`exists (select 1 from ${destinationOffers} where ${and(
    eq(destinationOffers.destinationId, destinationId),
    eq(destinationOffers.offerId, offers.id),
    shared === undefined ? undefined : eq(destinationOffers.shared, shared),
  )})`;

/**
 * Oferta criada com o marketplace desligado e fora do ponto de partida: a
 * seleção guardada não a conhece, então ela segue o ponto de partida.
 */
const unknownToStored = ({ destinationId, revokedAt }: StoredSelection): SQL | undefined =>
  and(
    eq(offers.shareOnMarketplace, false),
    gte(offers.createdAt, revokedAt),
    sql`not ${hasChoice(destinationId)}`,
  );

/**
 * O destino continua ligado. Vai na mesma consulta das ofertas: a chave é
 * conferida antes, e desligar no meio da leitura apaga a seleção. Como par sem
 * linha vai ao destino, sem esta condição o feed levaria o que o dono tirou.
 */
const isConnected = (destinationId: string): SQL =>
  sql`(exists (select 1 from ${marketplaceConnections} where ${and(
    eq(marketplaceConnections.id, destinationId),
    isNull(marketplaceConnections.revokedAt),
  )}) or exists (select 1 from ${portalFeedKeys} where ${and(
    eq(portalFeedKeys.id, destinationId),
    isNull(portalFeedKeys.revokedAt),
  )}))`;

/**
 * Condição sobre `offers`: a oferta está na seleção. Soma-se aos outros filtros
 * do feed. A de um destino desligado não tem oferta nenhuma.
 */
export function inSelection(selection: Selection): SQL | undefined {
  if ("startingPoint" in selection) return eq(startingPoint(selection.startingPoint), true);
  if ("destinationId" in selection) {
    const { destinationId } = selection;
    return and(isConnected(destinationId), sql`not ${hasChoice(destinationId, false)}`);
  }
  const { stored } = selection;
  return sql`not (${or(hasChoice(stored.destinationId, false), unknownToStored(stored))})`;
}

/**
 * Ofertas tiradas de cada destino ligado, numa consulta só: o mesmo critério de
 * inSelection({ destinationId }), para a tela contar vários destinos sem ler o
 * catálogo uma vez para cada um.
 */
export async function excludedOffers(
  db: Database,
  destinationIds: string[],
): Promise<Map<string, Set<string>>> {
  const excluded = new Map(destinationIds.map((id) => [id, new Set<string>()]));
  if (destinationIds.length === 0) return excluded;
  const rows = await db
    .select({
      destinationId: destinationOffers.destinationId,
      offerId: destinationOffers.offerId,
    })
    .from(destinationOffers)
    .where(
      and(
        inArray(destinationOffers.destinationId, destinationIds),
        eq(destinationOffers.shared, false),
      ),
    );
  for (const row of rows) excluded.get(row.destinationId)?.add(row.offerId);
  return excluded;
}

/**
 * Ofertas marcadas ou desmarcadas no destino depois de `since`, para o aviso de
 * mudança da conexão: só as publicadas alguma vez e de finalidade que o feed
 * divulga.
 */
export async function choicesChangedSince(
  db: Database,
  destinationId: string,
  since: Date,
): Promise<{ id: string; changedAt: Date }[]> {
  return db
    .select({ id: offers.id, changedAt: destinationOffers.changedAt })
    .from(destinationOffers)
    .innerJoin(offers, eq(offers.id, destinationOffers.offerId))
    .where(
      and(
        eq(destinationOffers.destinationId, destinationId),
        gt(destinationOffers.changedAt, since),
        isNotNull(offers.publishedAt),
        inArray(offers.purpose, [...SHARED_PURPOSES]),
      ),
    );
}

/** Grava "não vai" no destino para as ofertas da condição que ainda não têm linha nele. */
async function exclude(
  tx: Transaction,
  destinationId: string,
  which: SQL | undefined,
  now: Date,
): Promise<number> {
  const [result] = await tx.insert(destinationOffers).select(
    tx
      .select({
        destinationId: sql`${destinationId}`.as("destination_id"),
        offerId: offers.id,
        shared: sql`false`.as("shared"),
        changedAt: sql`${now}`.as("changed_at"),
      })
      .from(offers)
      .where(and(which, sql`not ${hasChoice(destinationId)}`)),
  );
  return result.affectedRows;
}

/** Destino novo: começa pelo ponto de partida do tipo, na transação que o cria. */
export async function seedSelection(
  tx: Transaction,
  destinationId: string,
  type: DestinationType,
  now: Date,
): Promise<void> {
  await exclude(tx, destinationId, eq(startingPoint(type), false), now);
}

/** Marcas do ponto de partida de uma oferta importada; ausente vale verdadeira, como na coluna. */
export interface ImportedOffer {
  id: string;
  shareOnMarketplace?: boolean | undefined;
  shareOnPortals?: boolean | undefined;
}

/**
 * Oferta importada (#399): o pacote traz só o ponto de partida, e a fora dele
 * não vai aos destinos do tipo que o site já tem. A seleção guardada também
 * recebe a linha: a oferta mantém a data de cadastro do pacote, então a
 * reconexão não a trataria como nova. Na transação que grava as ofertas.
 */
export async function excludeImported(
  tx: Transaction,
  imported: readonly ImportedOffer[],
  now: Date,
): Promise<void> {
  for (const type of ["marketplace", "portal"] as const) {
    const mark = type === "marketplace" ? "shareOnMarketplace" : "shareOnPortals";
    const ids = imported.filter((offer) => offer[mark] === false).map((offer) => offer.id);
    if (ids.length === 0) continue;
    for (const destinationId of await destinationsWithSelection(tx, type)) {
      await exclude(tx, destinationId, inArray(offers.id, ids), now);
    }
  }
}

/** Destino desligado sem volta (portal ou conexão sem origem): a seleção sai. */
export async function forgetSelection(tx: Transaction, destinationId: string): Promise<void> {
  await tx.delete(destinationOffers).where(eq(destinationOffers.destinationId, destinationId));
}

/**
 * A seleção desta conexão fica guardada ao desligar? Só a que tem origem pode
 * ser reconectada. A "redirect" ainda não convertida também fica:
 * adoptLegacyConnections pode dar a origem dela depois.
 */
export const keepsSelection = (connection: {
  origin: string | null;
  connectedVia: string;
}): boolean => connection.origin !== null || connection.connectedVia === "redirect";

/** Conexões desligadas da origem, da mais recente para a mais antiga. */
async function revokedOf(db: Database | Transaction, origin: string): Promise<StoredSelection[]> {
  const rows = await db
    .select({
      destinationId: marketplaceConnections.id,
      revokedAt: marketplaceConnections.revokedAt,
    })
    .from(marketplaceConnections)
    .where(
      and(eq(marketplaceConnections.origin, origin), isNotNull(marketplaceConnections.revokedAt)),
    )
    .orderBy(desc(marketplaceConnections.revokedAt), desc(marketplaceConnections.createdAt));
  return rows.flatMap(({ destinationId, revokedAt }) =>
    revokedAt ? [{ destinationId, revokedAt }] : [],
  );
}

/**
 * Marketplace conectado de novo depois de desligado: a conexão nova fica com a
 * seleção da desligada mais recente da origem, e a das mais antigas sai.
 * Devolve false, sem gravar nada, se a origem nunca esteve conectada.
 */
export async function recoverSelection(
  tx: Transaction,
  destinationId: string,
  origin: string,
  now: Date,
): Promise<boolean> {
  const [stored, ...older] = await revokedOf(tx, origin);
  if (!stored) return false;
  await exclude(tx, stored.destinationId, unknownToStored(stored), now);
  await tx
    .update(destinationOffers)
    .set({ destinationId })
    .where(eq(destinationOffers.destinationId, stored.destinationId));
  if (older.length > 0) {
    await tx.delete(destinationOffers).where(
      inArray(
        destinationOffers.destinationId,
        older.map((item) => item.destinationId),
      ),
    );
  }
  return true;
}

/**
 * Seleção que o marketplace da origem vai receber se o dono autorizar agora: a
 * da conexão ligada, a que será recuperada ou o ponto de partida. Segue os
 * mesmos casos de activateConnectionKey.
 */
export async function selectionForOrigin(db: Database, origin: string): Promise<Selection> {
  const [active] = await db
    .select({ id: marketplaceConnections.id })
    .from(marketplaceConnections)
    .where(and(eq(marketplaceConnections.origin, origin), isNull(marketplaceConnections.revokedAt)))
    .limit(1);
  if (active) return { destinationId: active.id };
  const [stored] = await revokedOf(db, origin);
  return stored ? { stored } : { startingPoint: "marketplace" };
}

/**
 * Destinos do tipo que têm seleção: os ligados e, nos marketplaces, a conexão
 * desligada mais recente de cada origem sem conexão ligada, que guarda a dela.
 */
async function destinationsWithSelection(
  tx: Transaction,
  type: DestinationType,
): Promise<string[]> {
  if (type === "portal") {
    const rows = await tx
      .select({ id: portalFeedKeys.id })
      .from(portalFeedKeys)
      .where(isNull(portalFeedKeys.revokedAt));
    return rows.map((row) => row.id);
  }
  const rows = await tx
    .select({
      id: marketplaceConnections.id,
      origin: marketplaceConnections.origin,
      connectedVia: marketplaceConnections.connectedVia,
      revokedAt: marketplaceConnections.revokedAt,
    })
    .from(marketplaceConnections)
    .orderBy(desc(marketplaceConnections.revokedAt), desc(marketplaceConnections.createdAt));
  const active = rows.filter((row) => row.revokedAt === null);
  const origins = new Set(active.map((row) => row.origin));
  const stored = rows.filter((row) => {
    if (row.revokedAt === null || !keepsSelection(row)) return false;
    // "redirect" sem origem: cada linha ainda pode receber a dela.
    if (row.origin === null) return true;
    if (origins.has(row.origin)) return false;
    origins.add(row.origin);
    return true;
  });
  return [...active, ...stored].map((row) => row.id);
}

/**
 * Grava a escolha das ofertas num destino. Só a que mudou de fato recebe
 * changed_at, de onde sai o aviso de mudança da conexão. Devolve se algo mudou.
 */
async function applyChoice(
  tx: Transaction,
  destinationId: string,
  offerIds: string[],
  shared: boolean,
  now: Date,
): Promise<boolean> {
  const [updated] = await tx
    .update(destinationOffers)
    .set({ shared, changedAt: now })
    .where(
      and(
        eq(destinationOffers.destinationId, destinationId),
        inArray(destinationOffers.offerId, offerIds),
        eq(destinationOffers.shared, !shared),
      ),
    );
  // Sem linha, a oferta já vai ao destino: só a retirada precisa de uma.
  const added = shared ? 0 : await exclude(tx, destinationId, inArray(offers.id, offerIds), now);
  return updated.affectedRows + added > 0;
}

/** Ofertas marcadas e desmarcadas de uma vez: as que a tela mostrava. */
export interface OfferChoice {
  shared: boolean;
  offerIds: string[];
}

/** Tipo do destino ligado com o id, ou null: desligado, encerrado ou inexistente. */
async function connectedType(tx: Transaction, id: string): Promise<DestinationType | null> {
  const [portal] = await tx
    .select({ id: portalFeedKeys.id })
    .from(portalFeedKeys)
    .where(and(eq(portalFeedKeys.id, id), isNull(portalFeedKeys.revokedAt)));
  if (portal) return "portal";
  const [connection] = await tx
    .select({ id: marketplaceConnections.id })
    .from(marketplaceConnections)
    .where(and(eq(marketplaceConnections.id, id), isNull(marketplaceConnections.revokedAt)));
  return connection ? "marketplace" : null;
}

/**
 * Grava a escolha das ofertas num destino ligado, sem tocar os outros nem o
 * ponto de partida (ADR-024 §4). Devolve o tipo dele e se algo mudou, ou null,
 * sem gravar, se o destino já não está ligado.
 */
export async function chooseFor(
  tx: Transaction,
  destinationId: string,
  choices: readonly OfferChoice[],
  now: Date,
): Promise<{ type: DestinationType; changed: boolean } | null> {
  const type = await connectedType(tx, destinationId);
  if (!type) return null;
  let changed = false;
  for (const { shared, offerIds } of choices) {
    if (offerIds.length === 0) continue;
    if (await applyChoice(tx, destinationId, offerIds, shared, now)) changed = true;
  }
  return { type, changed };
}

/**
 * Grava o ponto de partida: o que entra nos destinos **novos** do tipo. Não
 * muda nenhum destino que já existe nem a seleção guardada. Sem tocar
 * updated_at: é uma escolha do dono, não uma mudança do anúncio.
 */
export async function setStartingPoint(
  tx: Transaction,
  type: DestinationType,
  choices: readonly OfferChoice[],
): Promise<void> {
  for (const { shared, offerIds } of choices) {
    if (offerIds.length === 0) continue;
    await tx
      .update(offers)
      .set(type === "marketplace" ? { shareOnMarketplace: shared } : { shareOnPortals: shared })
      .where(inArray(offers.id, offerIds));
  }
}
