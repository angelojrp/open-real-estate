import type { PropertyWithOffers } from "../catalog/catalog.js";
import { OFFER_PURPOSE_LABELS, type OfferPurpose, type OfferStatus } from "../catalog/model.js";
import { CsrfField } from "./forms.js";
import { Icon } from "./icons.js";

/**
 * Escolha das ofertas que os Agentes de IA recebem (#30, #274). Um formulário
 * só, com as ofertas agrupadas por situação; marcar várias e salvar uma vez. A
 * escolha dos destinos fica em offer-choice.tsx (#400).
 */

export interface SharingRow {
  id: string;
  propertyId: string;
  title: string;
  purpose: OfferPurpose;
  /** Escolha do dono: marcada, vai sozinha quando puder. */
  shared: boolean;
  /** Por que a oferta não está no site: rascunho, retirada ou indisponível. */
  offline: string | null;
}

/** Por que a oferta não está no site; null quando está. */
export function offlineLabel(offer: { status: OfferStatus; available: boolean }): string | null {
  if (offer.status === "draft") return "Rascunho";
  if (offer.status === "withdrawn") return "Retirada do site";
  return offer.available ? null : "Indisponível";
}

/** Uma linha por oferta, com a escolha dos agentes de IA; eles recebem a temporada (#364). */
export function sharingRows(properties: PropertyWithOffers[]): SharingRow[] {
  return properties.flatMap((property) =>
    property.offers.map((offer) => ({
      id: offer.id,
      propertyId: property.id,
      title: property.title,
      purpose: offer.purpose,
      shared: offer.shareWithAgents,
      offline: offlineLabel(offer),
    })),
  );
}

type Group = "ready" | "offline" | "removed";

export function sharingGroup(row: SharingRow): Group {
  if (!row.shared) return "removed";
  return row.offline ? "offline" : "ready";
}

/** Na ordem da tela. */
const GROUPS: { group: Group; title: string; hint: string | null }[] = [
  { group: "ready", title: "Prontas", hint: null },
  { group: "offline", title: "Fora do site agora", hint: "Vão sozinhas quando voltarem ao site." },
  { group: "removed", title: "Tiradas por você", hint: "Marque para voltar a enviar." },
];

function Row({ row }: { row: SharingRow }): JSX.Element {
  return (
    <li data-offer={row.id}>
      <input type="hidden" name="oferta" value={row.id} />
      <label class="check share-check">
        <input type="checkbox" name="enviar" value={row.id} checked={row.shared} />
        <span>
          <b safe>{row.title}</b>
          <span class="share-kind small t2" safe>
            {[OFFER_PURPOSE_LABELS[row.purpose], row.offline].filter(Boolean).join(" · ")}
          </span>
        </span>
      </label>
    </li>
  );
}

export function SharingForm({
  action,
  csrf,
  rows,
}: {
  action: string;
  csrf: string;
  rows: SharingRow[];
}): JSX.Element {
  if (rows.length === 0) {
    return <p class="t2">Nenhuma oferta para enviar ainda.</p>;
  }
  const groups = GROUPS.map((item) => ({
    ...item,
    rows: rows.filter((row) => sharingGroup(row) === item.group),
  })).filter((item) => item.rows.length > 0);
  return (
    <form method="post" action={action} class="share-form">
      <CsrfField token={csrf} />
      {groups.map(({ group, title, hint, rows: list }, index) => (
        <details class="share-group" data-group={group} open={index === 0}>
          <summary>
            <span safe>{title}</span>
            <span class="n num">{list.length}</span>
            <Icon name="chevron-down" size={18} />
          </summary>
          {hint ? (
            <p class="small t2" safe>
              {hint}
            </p>
          ) : (
            ""
          )}
          <ul class="share-list">
            {list.map((row) => (
              <Row row={row} />
            ))}
          </ul>
        </details>
      ))}
      <div class="row form-submit">
        <button type="submit" class="btn btn-primary">
          Salvar escolha
        </button>
      </div>
    </form>
  );
}
