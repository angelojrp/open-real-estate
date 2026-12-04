import { type Static, Type } from "typebox";
import { type Consent, isUf } from "../install-stats/consent.js";
import { UFS, type Uf } from "../install-stats/contract.js";
import type { LastSend } from "../install-stats/send.js";
import { CsrfField, formatDate } from "./forms.js";
import { Icon } from "./icons.js";

/**
 * Telas das estatísticas anônimas da instalação (ADR-014 §6 e §7, #205): a
 * escolha (passo final do /instalar, aviso único do Início e a página do
 * dono) e "Ver o que é enviado".
 */

/** Página do dono no painel. */
export const STATS_PANEL_PATH = "/painel/estatisticas-anonimas";
/** Rota da escolha no painel (aviso do Início e página). */
export const STATS_CHOICE_PATH = `${STATS_PANEL_PATH}/escolha`;

/** Corpo do formulário da escolha, igual no /instalar e no painel. */
export const StatsChoiceBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    escolha: Type.Union([Type.Literal("informar"), Type.Literal("agora-nao")]),
    informarUf: Type.Optional(Type.Literal("1")),
    uf: Type.Optional(Type.String({ maxLength: 2 })),
    voltar: Type.Optional(Type.Literal("inicio")),
  },
  { additionalProperties: false },
);
export type StatsChoiceBody = Static<typeof StatsChoiceBody>;

export const STATS_UF_ERROR = "Escolha a UF ou desmarque a caixa para não informar o estado.";

/** Escolha lida do formulário; a UF só vale com a caixa marcada. */
export function parseStatsChoice(
  body: StatsChoiceBody,
): { share: true; uf: Uf | null } | { share: false } | { error: string } {
  if (body.escolha === "agora-nao") return { share: false };
  if (body.informarUf !== "1") return { share: true, uf: null };
  return isUf(body.uf) ? { share: true, uf: body.uf } : { error: STATS_UF_ERROR };
}

/** O que vai e o que fica de fora, como no ADR-014 §6. */
export function StatsFieldList(): JSX.Element {
  return (
    <>
      <p>Uma vez por semana, a instalação envia ao projeto só estes dados:</p>
      <ul class="stats-fields" data-stats-fields>
        <li>a versão do Open Real Estate;</li>
        <li>
          o banco de dados (MySQL ou MariaDB) e a versão do Node.js, sem o número de correção;
        </li>
        <li>como o site foi instalado (assistente automático, guiado ou manual);</li>
        <li>a faixa de ofertas no ar (0, 1 a 10, 11 a 50 ou mais de 50), nunca o número exato;</li>
        <li>
          se usa o marketplace, o feed dos portais e mais de uma pessoa no painel (sim ou não);
        </li>
        <li>a UF, só se você marcar a caixa abaixo;</li>
        <li>
          um código aleatório desta instalação, para não contar o mesmo site duas vezes. Desligar
          apaga o código.
        </li>
      </ul>
      <p class="t2">
        Nunca saem o domínio, o nome do site, a cidade, contatos, e-mails, nomes, números exatos,
        dados de quem visita o site nem as estatísticas dos anúncios. Mesmo assim, uma versão rara
        somada a um estado pequeno pode ajudar a reconhecer um site: por isso a UF é opcional.
      </p>
    </>
  );
}

function UfChoice({ consent }: { consent: Consent | null }): JSX.Element {
  const current = consent?.choice === "share" ? consent.uf : null;
  return (
    <div class="stack">
      <label class="check">
        <input type="checkbox" name="informarUf" value="1" checked={current !== null} />{" "}
        <span>Informar também a UF do site</span>
      </label>
      <label class="label">
        {"UF "}
        <select class="select" name="uf">
          <option value="">Escolha</option>
          {UFS.map((uf) => (
            <option value={uf} selected={uf === current}>
              {uf}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/**
 * A escolha, sem opção pré-marcada: dois botões, "Informar" e "Agora não". A
 * caixa da UF começa desmarcada.
 */
export function StatsChoiceForm({
  csrf,
  action,
  consent = null,
  error,
  back,
  declineLabel = "Agora não",
}: {
  csrf: string;
  action: string;
  consent?: Consent | null;
  error?: string | undefined;
  /** Volta ao Início depois da escolha (aviso único). */
  back?: "inicio";
  declineLabel?: string;
}): JSX.Element {
  return (
    <form method="post" action={action} class="stack" data-stats-choice>
      <CsrfField token={csrf} />
      {back ? <input type="hidden" name="voltar" value={back} /> : ""}
      {error ? (
        <p class="alert alert-err" role="alert" safe>
          {error}
        </p>
      ) : (
        ""
      )}
      <UfChoice consent={consent} />
      <div class="row">
        <button type="submit" class="btn btn-primary" name="escolha" value="informar">
          Informar
        </button>
        <button type="submit" class="btn" name="escolha" value="agora-nao" safe>
          {declineLabel}
        </button>
      </div>
    </form>
  );
}

/** Aviso único no Início, só para o dono, até a escolha ser respondida. */
export function StatsNotice({ csrf }: { csrf: string }): JSX.Element {
  return (
    <section class="update" aria-label="Estatísticas anônimas" data-stats-notice>
      <h2>
        <Icon name="chart" />
        Ajude o projeto com estatísticas anônimas
      </h2>
      <p>
        O Open Real Estate não sabe quantos sites estão no ar nem em quais versões. Com esses
        números, o projeto sabe quantas instalações uma correção de segurança precisa alcançar e
        quais bancos e versões do Node.js manter. Você escolhe uma vez; dá para mudar depois em{" "}
        <a href={STATS_PANEL_PATH}>Estatísticas anônimas</a>.
      </p>
      <StatsFieldList />
      <StatsChoiceForm csrf={csrf} action={STATS_CHOICE_PATH} back="inicio" />
    </section>
  );
}

/** JSON legível (com recuo) do texto enviado; o texto exato fica num atributo. */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** "Ver o que é enviado": o último envio, exatamente como saiu, e a prévia do próximo. */
export function StatsSent({
  last,
  preview,
}: {
  last: LastSend | null;
  preview: string | null;
}): JSX.Element {
  return (
    <>
      <h3>Último envio</h3>
      {last ? (
        <>
          <p data-stats-last-result>
            <span safe>{`${formatDate(new Date(last.at))} · `}</span>
            {last.ok ? (
              <span>recebido pelo projeto</span>
            ) : (
              <span safe>
                {last.status === null
                  ? "sem resposta do serviço; nova tentativa em 1 hora"
                  : `recusado pelo serviço (status ${last.status}); nova tentativa em 1 hora`}
              </span>
            )}
          </p>
          <pre class="stats-json" data-stats-last data-stats-body={last.body} safe>
            {prettyJson(last.body)}
          </pre>
          <p class="hint">
            O texto enviado é este mesmo conteúdo numa linha só, sem os espaços de recuo.
          </p>
        </>
      ) : (
        <p class="t2" data-stats-last-empty>
          Nenhum envio desde que as estatísticas foram ligadas.
        </p>
      )}
      {preview ? (
        <>
          <h3>Próximo envio (prévia)</h3>
          <pre class="stats-json" data-stats-preview safe>
            {prettyJson(preview)}
          </pre>
        </>
      ) : (
        ""
      )}
    </>
  );
}
