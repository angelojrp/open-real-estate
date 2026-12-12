import type { PropsWithChildren } from "@kitajs/html";
import { Type } from "typebox";
import { type PropertyWithOffers, propertyLocation } from "../catalog/catalog.js";
import type { FieldErrors, FormValues } from "../catalog/forms.js";
import {
  CONDITION_LABELS,
  conditionsFor,
  formatPrice,
  LOCATION_PRECISION_LABELS,
  monthlyCosts,
  OFFER_PURPOSE_LABELS,
  OFFER_PURPOSES,
  OFFER_STATUS_LABELS,
  type OfferPurpose,
  type OfferStatus,
  offerPriceLabel,
  seasonalFacts,
} from "../catalog/model.js";
import { MAX_PHOTOS_PER_PROPERTY } from "../catalog/photos.js";
import type { OfferDestination } from "../destinations/overview.js";
import type { TeamMember } from "../site/team.js";
import { characteristicsText, PriceInput, TermsFields } from "./catalog.js";
import { OfferDestinations } from "./destination.js";
import { ActionButton, CsrfField, formatDate, Section } from "./forms.js";
import { Icon, type IconName } from "./icons.js";
import { Chip } from "./panel.js";
import { availabilityTexts } from "./pending.js";

/**
 * Abas da edição do imóvel (#251). Cada uma tem endereço próprio
 * (`/painel/imoveis/:id/<aba>`; o Resumo é `/painel/imoveis/:id`), é montada no
 * servidor e grava só os próprios campos.
 */
export const PROPERTY_TABS = {
  resumo: "Resumo",
  preco: "Preço e condições",
  dados: "Dados",
  fotos: "Fotos e vídeo",
  localizacao: "Localização",
  proprietario: "Proprietário",
} as const;
export type PropertyTab = keyof typeof PROPERTY_TABS;
const TAB_KEYS = Object.keys(PROPERTY_TABS) as PropertyTab[];

export function propertyTabUrl(id: string, tab: PropertyTab = "resumo"): string {
  return tab === "resumo" ? `/painel/imoveis/${id}` : `/painel/imoveis/${id}/${tab}`;
}

export const offerTabUrl = (id: string, purpose: OfferPurpose) =>
  `${propertyTabUrl(id, "preco")}?finalidade=${purpose}`;

export function PropertyTabs({ id, current }: { id: string; current: PropertyTab }): JSX.Element {
  return (
    <nav class="tabs property-tabs" aria-label="Seções do imóvel" data-property-tabs>
      {TAB_KEYS.map((tab) => (
        <a
          class="tab"
          href={propertyTabUrl(id, tab)}
          aria-current={tab === current ? "page" : undefined}
        >
          {PROPERTY_TABS[tab]}
        </a>
      ))}
    </nav>
  );
}

/** Aba para abrir depois de salvar (`?ir=`, pelos passos); sem ela, a mesma aba. */
export const StepQuery = Type.Object(
  { ir: Type.Optional(Type.String({ maxLength: 20 })) },
  { additionalProperties: false },
);

export const isPropertyTab = (value: string): value is PropertyTab =>
  Object.hasOwn(PROPERTY_TABS, value);

/**
 * Passos no fim de cada aba (#274). São links; com alterações não salvas,
 * assets/edicao.js envia antes o formulário da aba (`data-step`), com `?ir=`.
 */
export function PropertySteps({ id, current }: { id: string; current: PropertyTab }): JSX.Element {
  const index = TAB_KEYS.indexOf(current);
  const previous = TAB_KEYS[index - 1];
  const next = TAB_KEYS[index + 1];
  const target = next ?? "resumo";
  return (
    <nav class="step-nav" aria-label="Passos do cadastro">
      {previous ? (
        <a class="btn btn-secondary" href={propertyTabUrl(id, previous)} data-step-to={previous}>
          <Icon name="chevron-left" size={18} />
          Anterior
          <span class="sr-only" safe>{`: ${PROPERTY_TABS[previous]}`}</span>
        </a>
      ) : (
        ""
      )}
      <span class="small t2 num" safe>{`${index + 1} de ${TAB_KEYS.length}`}</span>
      <a class="btn btn-secondary" href={propertyTabUrl(id, target)} data-step-to={target}>
        {next ? "Próximo" : "Concluir"}
        <span class="sr-only" safe>{`: ${PROPERTY_TABS[target]}`}</span>
        <Icon name={next ? "chevron-right" : "check"} size={18} />
      </a>
    </nav>
  );
}

type Offer = PropertyWithOffers["offers"][number];

/** O site mostra o anúncio? Só com oferta publicada e disponível. */
export const isOnAir = (offer: Pick<Offer, "status" | "available">) =>
  offer.status === "published" && offer.available;

const STATUS_CHIPS: Record<OfferStatus, { tone: "ok" | "line" | "neutral"; icon: IconName }> = {
  published: { tone: "ok", icon: "check" },
  draft: { tone: "line", icon: "edit" },
  withdrawn: { tone: "neutral", icon: "eye-off" },
};

/** Situação da oferta com ícone e texto. */
export function OfferStatusChip({ status }: { status: OfferStatus }): JSX.Element {
  return (
    <Chip {...STATUS_CHIPS[status]}>
      <span safe>{OFFER_STATUS_LABELS[status]}</span>
    </Chip>
  );
}

/** Disponibilidade com ícone e texto. */
export function AvailabilityChip({ available }: { available: boolean }): JSX.Element {
  return available ? (
    <Chip tone="ok" icon="check-circle">
      Disponível
    </Chip>
  ) : (
    <Chip tone="warn" icon="clock">
      Indisponível
    </Chip>
  );
}

/** Resumo dos custos, das condições e, na temporada (#241), da hospedagem gravada. */
function termsSummary(offer: Offer): string {
  const parts: string[] =
    offer.purpose === "seasonal"
      ? seasonalFacts({
          maxGuests: offer.maxGuests,
          minNights: offer.minNights,
          cleaningFeeCents: offer.cleaningFeeCents,
          rules: offer.seasonalRules ?? "",
        })
      : [];
  const costs = monthlyCosts(offer);
  if (costs?.condoFeeCents != null)
    parts.push(`Condomínio ${formatPrice(costs.condoFeeCents)}/mês`);
  if (costs?.iptuMonthlyCents != null)
    parts.push(`IPTU ${formatPrice(costs.iptuMonthlyCents)}/mês`);
  if (costs?.monthlyTotalCents != null)
    parts.push(`Total ${formatPrice(costs.monthlyTotalCents)}/mês`);
  for (const condition of conditionsFor(offer.purpose)) {
    if (offer[condition]) parts.push(CONDITION_LABELS[condition]);
  }
  return parts.join(" · ");
}

/** Uma oferta no Resumo: situação, disponibilidade e as ações. */
function OfferCard({
  propertyId,
  offer,
  csrf,
  destinations,
}: {
  propertyId: string;
  offer: Offer;
  csrf: string;
  /** Em quais destinos a oferta está; só para o dono (#400). */
  destinations?: readonly OfferDestination[] | undefined;
}): JSX.Element {
  const url = `/painel/imoveis/${propertyId}/ofertas/${offer.id}`;
  const which = OFFER_PURPOSE_LABELS[offer.purpose].toLowerCase();
  const published = offer.status === "published";
  const checked = offer.availabilityCheckedAt
    ? `última confirmação em ${formatDate(offer.availabilityCheckedAt)}.`
    : "nunca confirmada.";
  const action = (path: string, label: string, variant: "primary" | "secondary" = "secondary") => (
    <ActionButton
      action={`${url}/${path}`}
      csrf={csrf}
      label={label}
      ariaLabel={`${label} (${which})`}
      variant={variant}
    />
  );
  // Na temporada (#241), a marca diz se o imóvel ainda é anunciado, não se há datas livres.
  const texts = availabilityTexts(offer.purpose);
  const available = action(
    "disponivel",
    offer.available ? texts.keep : "Marcar como disponível",
    published ? "primary" : "secondary",
  );
  return (
    <article class="box offer-card">
      <div class="offer-h">
        <h2 safe>{OFFER_PURPOSE_LABELS[offer.purpose]}</h2>
        <div class="row">
          <OfferStatusChip status={offer.status} />
          <AvailabilityChip available={offer.available} />
        </div>
      </div>
      <p class="offer-price num" safe>
        {offerPriceLabel(offer.purpose, offer.priceCents)}
      </p>
      <p class="small t2" data-terms-summary safe>
        {termsSummary(offer) || "Nenhum custo ou condição informado."}
      </p>
      {offer.purpose === "seasonal" && offer.maxGuests === null ? (
        <div class="alert alert-warn" role="status" data-missing-guests>
          <Icon name="alert" />
          <span>
            Para publicar,{" "}
            <a href={offerTabUrl(propertyId, "seasonal")}>informe o máximo de hóspedes</a>.
          </span>
        </div>
      ) : (
        ""
      )}
      <p class="small t2">
        {published ? <span safe>{`No site desde ${formatDate(offer.publishedAt)}. `}</span> : ""}
        {"Disponibilidade: "}
        <span safe>{checked}</span>
      </p>
      <OfferDestinations destinations={destinations} />
      <div class="offer-acts">
        {published ? available : action("publicar", "Publicar no site", "primary")}
        <details class="offer-more">
          <summary class="btn btn-secondary btn-sm">
            Mais ações
            <span class="sr-only" safe>{` (${which})`}</span>
            <Icon name="chevron-down" size={18} />
          </summary>
          <div class="offer-more-acts">
            {published ? "" : available}
            {offer.available
              ? action(
                  "indisponivel",
                  offer.purpose === "seasonal" ? texts.drop : "Marcar como indisponível",
                )
              : ""}
            {published ? action("retirar", "Retirar do site") : ""}
          </div>
        </details>
      </div>
    </article>
  );
}

/** Item da conferência do anúncio; `missing` e `optional` dizem o que falta. */
interface CheckItem {
  label: string;
  detail: string;
  state: "ok" | "missing" | "optional";
  tab: PropertyTab;
}

function checkItems(property: PropertyWithOffers, photoCount: number): CheckItem[] {
  const features = characteristicsText(property);
  const location = propertyLocation(property);
  const media = [property.videoUrl ? "vídeo" : "", property.tourUrl ? "tour 360°" : ""].filter(
    Boolean,
  );
  return [
    ...(property.offers.length === 0
      ? [
          {
            label: "Preço",
            detail: "crie a oferta, com o preço",
            state: "missing",
            tab: "preco",
          } as const,
        ]
      : []),
    {
      label: "Fotos",
      detail:
        photoCount === 0 ? "nenhuma foto ainda" : `${photoCount} de ${MAX_PHOTOS_PER_PROPERTY}`,
      state: photoCount === 0 ? "missing" : "ok",
      tab: "fotos",
    },
    {
      label: "Descrição",
      detail: property.description ? "escrita" : "não informada",
      state: property.description ? "ok" : "missing",
      tab: "dados",
    },
    {
      label: "Características",
      detail: features || "não informadas",
      state: features ? "ok" : "missing",
      tab: "dados",
    },
    {
      label: "Localização",
      detail: !location.city
        ? "não informada"
        : property.place
          ? `o anúncio mostra ${LOCATION_PRECISION_LABELS[property.locationPrecision].toLowerCase()}`
          : "confirme o município",
      state: property.place ? "ok" : "missing",
      tab: "localizacao",
    },
    {
      label: "Vídeo e tour 360°",
      detail: media.length > 0 ? media.join(" e ") : "não informados (opcional)",
      state: media.length > 0 ? "ok" : "optional",
      tab: "fotos",
    },
  ];
}

const CHECK_ICONS = { ok: "check-circle", missing: "alert", optional: "info" } as const;

/** Aba Resumo: ofertas, o que falta no anúncio e, em `children`, o responsável. */
export function SummaryTab({
  property,
  photoCount,
  csrf,
  destinations,
  children,
}: PropsWithChildren<{
  property: PropertyWithOffers;
  photoCount: number;
  csrf: string;
  /** Destinos de cada oferta, por id; só para o dono (#400). */
  destinations?: ReadonlyMap<string, OfferDestination[]> | undefined;
}>): JSX.Element {
  const items = checkItems(property, photoCount);
  const missing = items.filter((item) => item.state === "missing").length;
  return (
    <>
      {property.offers.length === 0 ? (
        <div class="alert alert-warn" role="status">
          <Icon name="alert" />
          <span>
            Este imóvel ainda não tem oferta.{" "}
            <a href={propertyTabUrl(property.id, "preco")}>Crie uma, com o preço</a>, para publicar.
          </span>
        </div>
      ) : (
        <div class="offer-cards">
          {property.offers.map((offer) => (
            <OfferCard
              propertyId={property.id}
              offer={offer}
              csrf={csrf}
              destinations={destinations?.get(offer.id)}
            />
          ))}
        </div>
      )}
      <div class="offer-cards">
        <Section title={missing > 0 ? "O que falta no anúncio" : "Anúncio completo"}>
          <ul class="check-list">
            {items.map((item) => (
              <li class={`check-${item.state}`}>
                <Icon name={CHECK_ICONS[item.state]} />
                <span>
                  <a href={propertyTabUrl(property.id, item.tab)} safe>
                    {item.label}
                  </a>
                  <span class="small t2" safe>{`: ${item.detail}`}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
        {children}
      </div>
    </>
  );
}

/** Corretor responsável (#71). O corretor não troca o responsável (#139): só vê quem é. */
export function ResponsibleSection({
  property,
  team,
  role,
  csrf,
}: {
  property: PropertyWithOffers;
  team: TeamMember[];
  role: "owner" | "assistant" | "broker";
  csrf: string;
}): JSX.Element {
  const responsible = team.find((member) => member.id === property.responsibleMemberId);
  const responsibleText = responsible
    ? `Responsável: ${responsible.name}.`
    : "Sem corretor responsável.";
  return (
    <Section title="Corretor responsável">
      <p class="small t2">
        Recebe o WhatsApp do anúncio enquanto estiver visível no site. Sem ninguém, vale o WhatsApp
        do site.
      </p>
      {responsible && !responsible.isPublic ? (
        <div class="alert alert-warn" role="status">
          <Icon name="alert" />
          <span safe>
            {`${responsible.name} está oculta no site: o anúncio usa o WhatsApp do site.`}
          </span>
        </div>
      ) : (
        ""
      )}
      {role === "broker" ? (
        <p data-responsible-readonly safe>
          {responsibleText}
        </p>
      ) : team.length === 0 ? (
        <p class="small">
          Ninguém na equipe ainda.
          {role === "owner" ? (
            <>
              {" "}
              <a href="/painel/site/equipe">Acrescentar pessoas à equipe</a>
            </>
          ) : (
            ""
          )}
        </p>
      ) : (
        <form
          method="post"
          action={`/painel/imoveis/${property.id}/responsavel`}
          class="price-form"
          data-unsaved
          data-step
        >
          <CsrfField token={csrf} />
          <p>
            <label>
              Corretor responsável
              <select name="memberId">
                <option value="" selected={!responsible}>
                  Ninguém (WhatsApp do site)
                </option>
                {team.map((member) => (
                  <option value={member.id} selected={member.id === responsible?.id} safe>
                    {member.isPublic ? member.name : `${member.name} (oculta no site)`}
                  </option>
                ))}
              </select>
            </label>
          </p>
          <button type="submit" class="btn btn-secondary">
            Salvar responsável
          </button>
        </form>
      )}
    </Section>
  );
}

/**
 * Aba Preço e condições: uma oferta por vez, escolhida pela finalidade na URL,
 * para salvar uma não perder o que foi digitado na outra. Sem a oferta da
 * finalidade, o mesmo formulário a cria, em rascunho.
 */
export function OfferTab({
  property,
  purpose,
  values,
  errors,
  unsaved,
  csrf,
  destinations,
}: {
  property: PropertyWithOffers;
  purpose: OfferPurpose;
  values: FormValues;
  errors: FieldErrors;
  unsaved: boolean;
  csrf: string;
  /** Destinos da oferta mostrada; só para o dono (#400). */
  destinations?: readonly OfferDestination[] | undefined;
}): JSX.Element {
  const offer = property.offers.find((item) => item.purpose === purpose);
  const url = `/painel/imoveis/${property.id}/ofertas`;
  const label = OFFER_PURPOSE_LABELS[purpose];
  return (
    <>
      <nav class="view-switch" aria-label="Oferta">
        {OFFER_PURPOSES.map((item) => {
          const exists = property.offers.some((other) => other.purpose === item);
          return (
            <a
              href={offerTabUrl(property.id, item)}
              aria-current={item === purpose ? "page" : undefined}
            >
              {exists ? "" : <Icon name="plus" size={18} />}
              <span safe>{OFFER_PURPOSE_LABELS[item]}</span>
              {exists ? "" : <span class="sr-only"> (criar oferta)</span>}
            </a>
          );
        })}
      </nav>
      <Section title={offer ? label : `Nova oferta de ${label.toLowerCase()}`}>
        {offer ? (
          <div class="row">
            <OfferStatusChip status={offer.status} />
            <AvailabilityChip available={offer.available} />
          </div>
        ) : (
          <p class="small t2">A oferta nasce em rascunho. Publique no Resumo quando quiser.</p>
        )}
        <form
          method="post"
          action={offer ? `${url}/${offer.id}` : url}
          class="pn-form"
          data-unsaved={unsaved ? "1" : ""}
          data-step
        >
          <CsrfField token={csrf} />
          {offer ? "" : <input type="hidden" name="purpose" value={purpose} />}
          {purpose === "seasonal" ? (
            <PriceInput
              values={values}
              errors={errors}
              label="Diária a partir de (R$)"
              hint="O menor valor da diária. O anúncio mostra “a partir de” e pede para consultar datas e valores."
            />
          ) : (
            <PriceInput values={values} errors={errors} />
          )}
          <TermsFields values={values} errors={errors} purposes={[purpose]} />
          <button type="submit" class="btn btn-primary">
            {offer ? "Salvar oferta" : "Criar oferta"}
          </button>
        </form>
        <OfferDestinations destinations={destinations} />
      </Section>
    </>
  );
}
