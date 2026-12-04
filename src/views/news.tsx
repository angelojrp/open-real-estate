import { NEWS_TYPE_LABELS, type NewsType } from "../news/contract.js";
import { renderNewsMarkdown } from "../news/markdown.js";
import type { NewsEntry, PanelNews } from "../news/news.js";
import { CsrfField } from "./forms.js";
import { Icon, type IconName } from "./icons.js";
import { Chip } from "./panel.js";

/**
 * Novidades do projeto no painel (ADR-014, #204). O título sai escapado como
 * texto; o texto passa só pelo renderizador do Markdown limitado, que escapa
 * tudo antes de gerar as tags permitidas.
 */

/** Itens mostrados no cartão do Início; o resto fica na página. */
export const HOME_NEWS_ITEMS = 3;

const NEWS_ICONS: Record<NewsType, IconName> = {
  security: "shield",
  release: "tag",
  tip: "star",
  marketplace: "share",
  community: "users",
};

const dayFormat = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeZone: "America/Sao_Paulo",
});

/** Âncora do item na página da lista. */
export function newsAnchor(id: string): string {
  return `novidade-${id}`;
}

function TypeChip({ type }: { type: NewsType }): JSX.Element {
  return (
    <Chip tone={type === "security" ? "err" : "neutral"} icon={NEWS_ICONS[type]}>
      <span safe>{NEWS_TYPE_LABELS[type]}</span>
    </Chip>
  );
}

function UnreadChip({ entry }: { entry: NewsEntry }): JSX.Element {
  if (!entry.unread) return "";
  return (
    <Chip tone="brand" icon="info">
      <span data-news-unread>Nova</span>
    </Chip>
  );
}

/**
 * Faixa dos avisos de segurança não lidos, no Início, até a pessoa abrir a
 * página das Novidades ou marcar o aviso como lido.
 */
export function NewsSecurityBanner({
  news,
  csrf,
}: {
  news: PanelNews | null;
  csrf: string;
}): JSX.Element {
  if (!news || news.security.length === 0) return "";
  return (
    <>
      {news.security.map((entry) => (
        <section class="update update-security" role="alert" data-news-security>
          <h2>
            <Icon name="shield" />
            <span safe>{entry.title}</span>
          </h2>
          <p class="small" safe>
            {`Aviso de segurança do projeto, de ${dayFormat.format(new Date(entry.date))}.`}
          </p>
          <div class="row">
            <a class="btn btn-primary btn-sm" href={`/painel/novidades#${newsAnchor(entry.id)}`}>
              Ler o aviso
            </a>
            <form method="post" action="/painel/novidades/lida">
              <CsrfField token={csrf} />
              <input type="hidden" name="id" value={entry.id} />
              <button type="submit" class="btn btn-secondary btn-sm">
                Marcar como lido
              </button>
            </form>
          </div>
        </section>
      ))}
    </>
  );
}

/** Cartão "Novidades" do Início: as mais recentes e a marca de não lidas. */
export function NewsCard({ news }: { news: PanelNews | null }): JSX.Element {
  if (!news) return "";
  const recent = news.entries.slice(0, HOME_NEWS_ITEMS);
  return (
    <aside class="box digest stack" aria-labelledby="novidades" data-news-card>
      <div class="pending-h">
        <h2 id="novidades">Novidades</h2>
        {news.unread > 0 ? (
          <Chip tone="brand" icon="info">
            <span safe>{`${news.unread} ${news.unread === 1 ? "nova" : "novas"}`}</span>
          </Chip>
        ) : (
          ""
        )}
      </div>
      {recent.length === 0 ? (
        <p class="small t2">Nenhuma novidade do projeto por enquanto.</p>
      ) : (
        <ul class="pending-list">
          {recent.map((entry) => (
            <li class="pending-item" data-news-item={entry.id}>
              <span class="stack">
                <a class="pending-title" href={`/painel/novidades#${newsAnchor(entry.id)}`}>
                  <span safe>{entry.title}</span>
                </a>
                <span class="small t2" safe>
                  {`${NEWS_TYPE_LABELS[entry.type]} · ${dayFormat.format(new Date(entry.date))}`}
                </span>
              </span>
              <UnreadChip entry={entry} />
            </li>
          ))}
        </ul>
      )}
      <p class="small">
        <a href="/painel/novidades">Ver todas as Novidades</a>
      </p>
    </aside>
  );
}

/** Lista completa, na página /painel/novidades. */
export function NewsList({ news }: { news: PanelNews }): JSX.Element {
  if (news.entries.length === 0) {
    return (
      <div class="box empty-pending" data-news-empty>
        <Icon name="info" />
        <p>Nenhuma novidade do projeto por enquanto.</p>
      </div>
    );
  }
  return (
    <div class="stack">
      {news.entries.map((entry) => {
        const safeBody = renderNewsMarkdown(entry.body, news.prefixes);
        return (
          <article class="box stack news-item" id={newsAnchor(entry.id)} data-news-item={entry.id}>
            <div class="row">
              <TypeChip type={entry.type} />
              <UnreadChip entry={entry} />
              <span class="small t2" safe>
                {dayFormat.format(new Date(entry.date))}
              </span>
            </div>
            <h2 safe>{entry.title}</h2>
            <div class="news-body">{safeBody}</div>
            {entry.link ? (
              <p>
                <a href={entry.link} rel="noopener noreferrer" target="_blank">
                  Saiba mais
                  <Icon name="external" size={16} />
                </a>
              </p>
            ) : (
              ""
            )}
          </article>
        );
      })}
    </div>
  );
}
