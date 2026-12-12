import type { OfferDestination } from "../destinations/overview.js";
import type { DestinationType } from "../destinations/selection.js";
import { countLabel, type OfferSituation } from "../destinations/situation.js";
import { Chip } from "./panel.js";

/** Partes comuns aos destinos na tela Portais e marketplaces (ADR-024, #321). */

/** "lido há 3 h": quanto tempo faz a última leitura do feed. */
export function readAgo(lastReadAt: Date | null, now = new Date()): string {
  if (!lastReadAt) return "ainda não lido";
  const minutes = Math.max(0, Math.floor((now.getTime() - lastReadAt.getTime()) / 60_000));
  if (minutes < 10) return "lido há poucos minutos";
  if (minutes < 60) return `lido há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `lido há ${hours} h`;
  const days = Math.floor(hours / 24);
  return `lido há ${days} ${days === 1 ? "dia" : "dias"}`;
}

const TYPE_LABELS: Record<DestinationType, string> = {
  marketplace: "Marketplace",
  portal: "Portal",
};

/** Tela de um destino (#400), com a escolha das ofertas dele. */
export const destinationPath = (id: string) => `/painel/destinos/${id}`;

/** Link para a tela do destino, na lista de destinos. */
export function ChooseOffersLink({ id, name }: { id: string; name: string }): JSX.Element {
  return (
    <a
      class="btn btn-secondary btn-sm"
      href={destinationPath(id)}
      aria-label={`Escolher as ofertas de ${name}`}
    >
      Escolher as ofertas
    </a>
  );
}

/** Estado, última leitura, tipo e, quando contada, a quantidade enviada. */
export function DestinationState({
  type,
  lastReadAt,
  sent,
  now,
}: {
  type: DestinationType;
  lastReadAt: Date | null;
  sent?: number | undefined;
  now?: Date | undefined;
}): JSX.Element {
  return (
    <span class="row" data-destination-state>
      <Chip tone="ok" icon="check-circle">
        <span safe>{`Ligado · ${readAgo(lastReadAt, now)}`}</span>
      </Chip>
      <span class="small t2" safe>
        {[TYPE_LABELS[type], sent === undefined ? null : `Envia ${countLabel(type, sent)}`]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </span>
  );
}

/** A situação de uma oferta num destino, em palavras. */
export const SITUATION_LABELS: Record<OfferSituation, string> = {
  sent: "No feed",
  excluded: "Fora",
  offline: "Indisponível",
  pending: "Com pendência",
};

/** Em quais destinos a oferta está (#400), na tela do imóvel. Só o dono vê. */
export function OfferDestinations({
  destinations = [],
}: {
  destinations?: readonly OfferDestination[] | undefined;
}): JSX.Element {
  if (destinations.length === 0) return "";
  return (
    <div class="small" data-offer-destinations>
      <p class="t2">Portais e marketplaces:</p>
      <ul>
        {destinations.map((destination) => (
          <li data-destination={destination.id} data-situation={destination.situation}>
            <a href={destinationPath(destination.id)} safe>
              {destination.name}
            </a>
            <span safe>{`: ${SITUATION_LABELS[destination.situation].toLowerCase()}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Antes de ligar um destino, quantas ofertas vão pelo ponto de partida
 * (ADR-024 §4), com o link para mudá-lo.
 */
export function StartingCount({
  type,
  total,
}: {
  type: DestinationType;
  total: number | undefined;
}): JSX.Element {
  if (total === undefined) return "";
  return (
    <p class="small t2" data-starting-count={type}>
      <span safe>
        {`${type === "portal" ? "Um portal novo" : "Um marketplace novo"} começa enviando ${countLabel(type, total)}.`}
      </span>{" "}
      <a href="#destinos-novos">Mudar o que entra</a>
    </p>
  );
}
