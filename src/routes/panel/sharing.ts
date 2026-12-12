import { inArray } from "drizzle-orm";
import { Type } from "typebox";
import type { Database } from "../../db/client.js";
import { offers } from "../../db/schema.js";
import {
  chooseFor,
  type DestinationType,
  lockDestinations,
  type OfferChoice,
  setStartingPoint,
} from "../../destinations/selection.js";
import { markNoticePending } from "../../marketplace/notice-marks.js";

const OfferIds = (minItems: number) =>
  Type.Array(Type.String({ format: "uuid" }), { minItems, maxItems: 10_000 });

/** Campos comuns das escolhas de ofertas: o CSRF, as mostradas na tela e as marcadas. */
export const SHARING_FIELDS = {
  _csrf: Type.Optional(Type.String({ maxLength: 200 })),
  oferta: OfferIds(1),
  enviar: Type.Optional(OfferIds(0)),
};

/**
 * Corpo do formulário dos destinos novos e dos Agentes de IA: `oferta` traz as
 * ofertas que a tela mostrava e `enviar`, as marcadas. Um campo só chega como
 * texto e vira lista na validação.
 */
export const SharingBody = Type.Object(SHARING_FIELDS, { additionalProperties: false });

/**
 * As mostradas separadas em marcadas e desmarcadas; a oferta criada depois que
 * a página abriu não entra, nem a marcada que não estava na tela.
 */
export function choicesOf(shown: string[], marked: string[]): OfferChoice[] {
  const chosen = new Set(marked);
  return [
    { shared: true, offerIds: shown.filter((id) => chosen.has(id)) },
    { shared: false, offerIds: shown.filter((id) => !chosen.has(id)) },
  ];
}

/** "Ofertas para destinos novos" (ADR-024 §4): grava só o ponto de partida do tipo. */
export async function saveStartingPoint(
  db: Database,
  type: DestinationType,
  shown: string[],
  marked: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    // Com a trava, a escolha salva enquanto um destino nasce vale para ele.
    await lockDestinations(tx);
    await setStartingPoint(tx, type, choicesOf(shown, marked));
  });
}

/**
 * A escolha na tela de um destino (#400), que não muda os outros. Só o
 * marketplace em que ela mudou de fato fica com o aviso de mudança pendente.
 * Devolve false, sem gravar, se o destino já não está ligado.
 */
export async function saveDestinationChoice(
  db: Database,
  destinationId: string,
  choices: readonly OfferChoice[],
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockDestinations(tx);
    // Depois da trava: a data não fica antes de uma leitura que esperou por ela.
    const now = new Date();
    const saved = await chooseFor(tx, destinationId, choices, now);
    if (saved?.type === "marketplace" && saved.changed) {
      await markNoticePending(tx, now, [destinationId]);
    }
    return saved !== null;
  });
}

/** Escolha das ofertas que os agentes de IA recebem (#30); eles não são destinos. */
export async function saveAgentSharing(
  db: Database,
  shown: string[],
  marked: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const { shared, offerIds } of choicesOf(shown, marked)) {
      if (offerIds.length === 0) continue;
      await tx.update(offers).set({ shareWithAgents: shared }).where(inArray(offers.id, offerIds));
    }
  });
}
