import { createHash } from "node:crypto";
import type { PropsWithChildren } from "@kitajs/html";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PanelContext } from "../auth/fastify.js";
import type { ROLE_LABELS } from "../routes/panel/context.js";
import { CsrfField, ERRORS_SCRIPT, NOTICES_SCRIPT } from "./forms.js";
import { Icon, type IconName } from "./icons.js";
import { Layout } from "./layout.js";

/** Script que troca a página de confirmação por um <dialog> (melhoria progressiva). */
export const CONFIRM_SCRIPT = "/assets/confirmar.js";

/**
 * Avisos no celular (#234, ADR-022): ativa a notificação na tela "Avisos no
 * celular" e, em todo o painel, confere a inscrição do aparelho com a sessão
 * atual e a desfaz ao sair (melhoria progressiva).
 */
export const PUSH_SCRIPT = "/assets/avisos-celular.js";

/** Tela "Avisos no celular" (#234), aberta por Minha conta. */
export const PUSH_PATH = "/painel/avisos-no-celular";

/** Aviso fixo do painel e do instalador quando não há e-mail de envio (issue #106). */
export const EMAIL_MISSING_WARNING =
  "E-mail de envio não configurado: o cliente não recebe confirmação, o corretor não recebe aviso e o link de acesso não sai";

const EMAIL_PANEL_PATH = "/painel/email";

/** Dados comuns das telas do painel: papel de quem usa, token CSRF e avisos. */
export interface PanelShell {
  role: keyof typeof ROLE_LABELS;
  siteName: string;
  csrf: string;
  /** Mostra ao dono o aviso fixo de e-mail de envio não configurado. */
  emailMissing: boolean;
  /** Endereço da tela, sem a querystring. */
  path: string;
  /** Contatos novos que a pessoa vê; a consulta só roda quando o menu é montado (#249). */
  countNewContacts: () => Promise<number>;
  /** Site de demonstração (#224): perfil em uso e próxima restauração; null fora dele. */
  demo: { name: string; nextRestoreAt: number } | null;
  /**
   * Marca da sessão para a conferência dos avisos no celular (#234): o script
   * confere a inscrição do aparelho uma vez por sessão. Não é o id nem o token
   * da sessão. null para quem não recebe o aviso (assistente) e na demonstração.
   */
  pushSync: string | null;
}

export function panelShell(
  request: FastifyRequest,
  reply: FastifyReply,
  siteName: string,
): PanelShell {
  const panel = request.panel as PanelContext;
  return {
    role: panel.user.role,
    siteName,
    csrf: reply.generateCsrf(),
    // Na demonstração o e-mail fica desligado de propósito: o aviso só confundiria.
    emailMissing:
      panel.user.role === "owner" && !request.server.demo && !request.server.mailer.isConfigured(),
    path: request.url.split("?", 1)[0] ?? "",
    countNewContacts: () => request.server.countNewContacts(request),
    demo: request.server.demo
      ? { name: panel.user.name, nextRestoreAt: request.server.demo.nextRestoreAt() }
      : null,
    pushSync:
      panel.user.role === "assistant" || request.server.demo
        ? null
        : createHash("sha256").update(`push-sync:${panel.session.id}`).digest("hex").slice(0, 16),
  };
}

const ROLE_NAMES = { owner: "dono", assistant: "assistente", broker: "corretor" } as const;

const clock = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * Faixa do painel da demonstração (#224): o perfil em uso, a troca, a saída, a
 * próxima restauração e o pedido de não digitar dados reais.
 */
function DemoPanelBar({ shell }: { shell: PanelShell }): JSX.Element {
  if (!shell.demo) return "";
  return (
    <aside class="demo-bar demo-panel-bar" aria-label="Demonstração">
      <p>
        <b
          safe
        >{`Demonstração · você está como ${ROLE_NAMES[shell.role]} (${shell.demo.name}).`}</b>{" "}
        <span safe>
          {`O que você muda, os outros visitantes veem até as ${clock.format(shell.demo.nextRestoreAt)}, quando tudo volta ao início. Não digite dados reais; fotos enviadas viram fotos de exemplo.`}
        </span>
      </p>
      <div class="demo-panel-actions">
        <a href="/demonstracao">Trocar de perfil</a>
        <form method="post" action="/painel/sair">
          <CsrfField token={shell.csrf} />
          <button type="submit" class="link-button">
            Sair
          </button>
        </form>
      </div>
    </aside>
  );
}

interface NavItem {
  id: string;
  href: string;
  label: string;
  icon: IconName;
  ownerOnly?: boolean;
}

/** Tela Portais e marketplaces (#321). */
export const DESTINATIONS_PANEL_PATH = "/painel/destinos";

/**
 * Menu do painel (#249): a rotina em grupos e, no rodapé, o que se usa pouco.
 * Os ajustes do dono ficam na página Configurações (src/routes/panel/settings.tsx).
 * Esconder um item não protege a rota: o papel é conferido no servidor.
 */
const NAV = [
  {
    id: "principal",
    title: null,
    items: [
      { id: "inicio", href: "/painel", label: "Início", icon: "house" },
      { id: "imoveis", href: "/painel/imoveis", label: "Imóveis", icon: "list" },
    ],
  },
  {
    id: "atendimento",
    title: "Atendimento",
    items: [
      { id: "contatos", href: "/painel/contatos", label: "Contatos", icon: "chat" },
      { id: "agenda", href: "/painel/agenda", label: "Agenda", icon: "calendar" },
      // Demandas de compra ou aluguel (#28): todos os papéis; o corretor vê só as dele.
      { id: "demandas", href: "/painel/demandas", label: "Demandas", icon: "users" },
    ],
  },
  {
    id: "divulgacao",
    title: "Divulgação",
    items: [
      // Aparecer no Google (#152) e Agentes de IA (#30).
      {
        id: "google",
        href: "/painel/google",
        label: "Google e Agentes de IA",
        icon: "search",
        ownerOnly: true,
      },
      // Todos os destinos de divulgação (ADR-024, #321).
      {
        id: "destinos",
        href: DESTINATIONS_PANEL_PATH,
        label: "Portais e marketplaces",
        icon: "share",
        ownerOnly: true,
      },
      { id: "estatisticas", href: "/painel/estatisticas", label: "Estatísticas", icon: "chart" },
    ],
  },
  {
    id: "rodape",
    title: null,
    items: [
      {
        id: "configuracoes",
        href: "/painel/configuracoes",
        label: "Configurações",
        icon: "settings",
        ownerOnly: true,
      },
      { id: "ver-site", href: "/", label: "Ver o site", icon: "external" },
      { id: "conta", href: "/painel/seguranca", label: "Minha conta", icon: "user" },
    ],
  },
] as const satisfies readonly {
  id: string;
  title: string | null;
  items: readonly NavItem[];
}[];

/** Item do menu que a tela marca como atual. */
export type PanelSection = (typeof NAV)[number]["items"][number]["id"] | "mais";

/** Contador do item Contatos; some com zero. */
async function NewContactsCount({ shell }: { shell: PanelShell }): Promise<string> {
  const total = await shell.countNewContacts();
  if (total === 0) return "";
  return (
    <b class="pn-count" data-new-contacts>
      {total > 99 ? "99+" : total}
      <span class="sr-only">{total === 1 ? " contato novo" : " contatos novos"}</span>
    </b>
  );
}

/** Itens que ficam na barra inferior do celular (#250); os demais, na página Mais. */
const BAR_ITEMS: readonly string[] = ["inicio", "imoveis", "contatos", "agenda"];

/** Grupos do menu com os itens do papel; `more` deixa só os que não estão na barra do celular. */
function NavGroups({
  shell,
  current,
  more = false,
}: {
  shell: PanelShell;
  current: PanelSection;
  more?: boolean;
}): JSX.Element {
  return (
    <>
      {NAV.map((group) => {
        const items = (group.items as readonly NavItem[]).filter(
          (item) =>
            (!item.ownerOnly || shell.role === "owner") && !(more && BAR_ITEMS.includes(item.id)),
        );
        if (items.length === 0) return "";
        // Grupo com um só item fica sem título.
        const titleId =
          group.title && items.length > 1 ? `${more ? "mais" : "menu"}-${group.id}` : undefined;
        return (
          // biome-ignore lint/a11y/useSemanticElements: <fieldset> é de formulário; aqui o grupo é de links.
          <div
            class={group.id === "rodape" ? "pn-group pn-foot" : "pn-group"}
            role="group"
            aria-labelledby={titleId}
          >
            {titleId ? (
              <span class="pn-group-title" id={titleId}>
                {group.title}
              </span>
            ) : (
              ""
            )}
            {items.map((item) => (
              <a
                class={BAR_ITEMS.includes(item.id) ? "pn-link pn-bar" : "pn-link"}
                href={item.href}
                aria-current={item.id === current ? "page" : undefined}
              >
                <Icon name={item.icon} />
                <span safe>{item.label}</span>
                {item.id === "contatos" ? <NewContactsCount shell={shell} /> : ""}
              </a>
            ))}
          </div>
        );
      })}
    </>
  );
}

/** Conteúdo da página Mais (#250): os itens fora da barra do celular, nos mesmos grupos. */
export function MoreMenu({ shell }: { shell: PanelShell }): JSX.Element {
  return (
    <nav class="box pn-more-list" aria-label="Mais opções">
      <NavGroups shell={shell} current="mais" more />
    </nav>
  );
}

/**
 * Página do painel (ADR-008, #69): menu lateral em grupos a partir de 880 px;
 * no celular, a mesma lista vira a barra inferior com os itens .pn-bar (#250).
 * O mesmo HTML serve as duas larguras.
 */
export function PanelPage({
  shell,
  title,
  current,
  scripts = [],
  children,
}: PropsWithChildren<{
  shell: PanelShell;
  title: string;
  current: PanelSection;
  scripts?: string[];
}>): JSX.Element {
  return (
    <Layout
      title={`${title} · ${shell.siteName}`}
      scripts={[
        ...scripts,
        CONFIRM_SCRIPT,
        ERRORS_SCRIPT,
        NOTICES_SCRIPT,
        ...(shell.pushSync ? [PUSH_SCRIPT] : []),
      ]}
      edgeToEdge
      appName={shell.siteName}
    >
      <a class="skip" href="#conteudo">
        Pular para o conteúdo
      </a>
      <div
        class="pn"
        data-push-sync={shell.pushSync ?? undefined}
        data-csrf={shell.pushSync ? shell.csrf : undefined}
      >
        <aside class="pn-side">
          <a class="brand" href="/painel">
            <span class="stack pn-brand">
              <span class="brand-name" safe>
                {shell.siteName}
              </span>
              <span class="brand-sub">Painel</span>
            </span>
          </a>
          <nav class="pn-nav" aria-label="Painel">
            <NavGroups shell={shell} current={current} />
            <a
              class="pn-link pn-bar pn-more"
              href="/painel/mais"
              aria-current={
                current === "mais" ? "page" : BAR_ITEMS.includes(current) ? undefined : "true"
              }
            >
              <Icon name="menu" />
              <span>Mais</span>
            </a>
          </nav>
        </aside>
        <main id="conteudo" class="pn-main">
          <DemoPanelBar shell={shell} />
          {shell.emailMissing ? (
            <div class="alert alert-warn" role="status" data-email-missing>
              <Icon name="alert" />
              <span>
                {`${EMAIL_MISSING_WARNING}.`}{" "}
                {shell.path === EMAIL_PANEL_PATH ? (
                  ""
                ) : (
                  <a href={EMAIL_PANEL_PATH}>Configurar o e-mail de envio</a>
                )}
              </span>
            </div>
          ) : (
            ""
          )}
          {children}
        </main>
      </div>
    </Layout>
  );
}

/** Link de volta das telas de ajuste, abertas pela página Configurações (#249). */
export const SETTINGS_BACK = { href: "/painel/configuracoes", label: "Configurações" };

/** Link de volta das telas abertas por Minha conta (#249). */
export const ACCOUNT_BACK = { href: "/painel/seguranca", label: "Minha conta" };

/** Abas de uma tela do painel: cada aba é um endereço. */
export function PanelTabs({
  label,
  tabs,
  current,
}: {
  label: string;
  tabs: readonly { href: string; label: string }[];
  /** Endereço da aba atual. */
  current: string;
}): JSX.Element {
  return (
    <nav class="tabs panel-tabs" aria-label={label}>
      {tabs.map((tab) => (
        <a
          class="tab"
          href={tab.href}
          aria-current={tab.href === current ? "page" : undefined}
          safe
        >
          {tab.label}
        </a>
      ))}
    </nav>
  );
}

/** Abas de Equipe e usuários (#249): quem aparece no site e quem acessa o painel. */
export function TeamTabs({ current }: { current: "equipe" | "usuarios" }): JSX.Element {
  const team = "/painel/site/equipe";
  const users = "/painel/seguranca/usuarios";
  return (
    <PanelTabs
      label="Equipe e usuários"
      tabs={[
        { href: team, label: "Equipe" },
        { href: users, label: "Usuários" },
      ]}
      current={current === "equipe" ? team : users}
    />
  );
}

/** Cabeçalho da tela: título, ação principal e um link de volta opcional. */
export function PanelHead({
  title,
  back,
  children,
}: PropsWithChildren<{ title: string; back?: { href: string; label: string } }>): JSX.Element {
  return (
    <div class="pn-head">
      <div class="stack pn-title">
        {back ? (
          <a class="back" href={back.href}>
            <Icon name="chevron-left" size={18} />
            <span safe>{back.label}</span>
          </a>
        ) : (
          ""
        )}
        <h1 safe>{title}</h1>
      </div>
      <div class="row">{children}</div>
    </div>
  );
}

/**
 * O que a confirmação diz (#274). Declare uma vez e espalhe no ConfirmLink e no
 * ConfirmContent: o diálogo e a página sem JavaScript mostram a mesma consequência.
 */
export interface Confirmation {
  /** A pergunta. */
  title: string;
  /** A consequência; "Não dá para desfazer." só quando for verdade. */
  text: string;
  confirmLabel?: string;
  /** Ícone da ação; lixeira só para o que apaga. */
  icon?: IconName;
}

/**
 * Ação destrutiva com confirmação (#69): sem JavaScript, o link leva à página
 * de confirmação; com assets/confirmar.js, abre um <dialog> com o foco em
 * "Cancelar" e envia o mesmo POST.
 */
export function ConfirmLink({
  href,
  action,
  csrf,
  title,
  text,
  label,
  confirmLabel = "Excluir",
  icon = "trash",
  ariaLabel,
  iconOnly = false,
}: Confirmation & {
  href: string;
  action: string;
  csrf: string;
  label: string;
  ariaLabel?: string;
  iconOnly?: boolean;
}): JSX.Element {
  return (
    <a
      class={iconOnly ? "icon-btn sq danger" : "btn btn-secondary btn-sm btn-danger-text"}
      href={href}
      data-confirm={title}
      data-confirm-text={text}
      data-confirm-action={action}
      data-confirm-label={confirmLabel}
      data-csrf={csrf}
      aria-label={ariaLabel}
    >
      <Icon name={icon} size={18} />
      {iconOnly ? "" : <span safe>{label}</span>}
    </a>
  );
}

/** Página de confirmação de uma ação destrutiva, para quem navega sem JavaScript. */
export function ConfirmContent({
  title,
  text,
  action,
  csrf,
  cancelHref,
  confirmLabel = "Excluir",
  icon = "trash",
}: Confirmation & {
  action: string;
  csrf: string;
  cancelHref: string;
}): JSX.Element {
  return (
    <section class="box stack confirm" aria-labelledby="confirmar">
      <h1 id="confirmar" safe>
        {title}
      </h1>
      <p safe>{text}</p>
      <div class="dlg-acts">
        <a class="btn btn-secondary" href={cancelHref}>
          Cancelar
        </a>
        <form method="post" action={action}>
          <CsrfField token={csrf} />
          <button type="submit" class="btn btn-danger">
            <Icon name={icon} />
            <span safe>{confirmLabel}</span>
          </button>
        </form>
      </div>
    </section>
  );
}

/** Selo com ícone e texto (estado nunca só por cor). */
export function Chip({
  tone,
  icon,
  children,
}: PropsWithChildren<{
  tone: "ok" | "warn" | "err" | "line" | "neutral" | "brand";
  icon: IconName;
}>) {
  const cls = tone === "neutral" ? "chip" : `chip chip-${tone}`;
  return (
    <span class={cls}>
      <Icon name={icon} size={16} />
      {children}
    </span>
  );
}
