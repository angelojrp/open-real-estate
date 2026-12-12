import { OFFER_PURPOSE_LABELS, type OfferPurpose } from "../catalog/model.js";
import { CsrfField } from "./forms.js";

/**
 * Lista de ofertas com caixa de seleção, para a tela de cada destino e para
 * "Ofertas para destinos novos" (ADR-024, #400).
 */

/** O que falta na oferta, com a tela que resolve. */
export interface ChoiceIssue {
  message: string;
  href: string;
}

export interface ChoiceRow {
  id: string;
  title: string;
  purpose: OfferPurpose;
  checked: boolean;
  /** Vai depois da finalidade: a situação no destino ou por que não está no site. */
  status: string | null;
  issues: ChoiceIssue[];
}

/**
 * As mostradas vão escondidas em `oferta`, e as marcadas, em `enviar`: salvar
 * só muda o que está na lista.
 */
export function OfferChoiceForm({
  action,
  csrf,
  rows,
  submitLabel,
}: {
  action: string;
  csrf: string;
  rows: ChoiceRow[];
  /** Diz qual escolha salva, quando a tela tem mais de um formulário. */
  submitLabel: string;
}): JSX.Element {
  return (
    <form method="post" action={action} class="share-form">
      <CsrfField token={csrf} />
      <ul class="share-list">
        {rows.map((row) => (
          <li data-offer={row.id}>
            <input type="hidden" name="oferta" value={row.id} />
            <label class="check share-check">
              <input type="checkbox" name="enviar" value={row.id} checked={row.checked} />
              <span>
                <b safe>{row.title}</b>
                <span class="share-kind small t2" safe>
                  {[OFFER_PURPOSE_LABELS[row.purpose], row.status].filter(Boolean).join(" · ")}
                </span>
              </span>
            </label>
            {row.issues.length > 0 ? (
              <ul class="share-issues small">
                {row.issues.map((issue) => (
                  <li>
                    <a href={issue.href} safe>
                      {issue.message}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              ""
            )}
          </li>
        ))}
      </ul>
      <div class="row form-submit">
        <button type="submit" class="btn btn-primary">
          <span safe>{submitLabel}</span>
        </button>
      </div>
    </form>
  );
}
