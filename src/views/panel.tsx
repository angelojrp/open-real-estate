import type { PropsWithChildren } from "@kitajs/html";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PanelContext } from "../auth/fastify.js";
import { ROLE_LABELS } from "../routes/panel/context.js";
import { CsrfField } from "./forms.js";
import { Icon, type IconName } from "./icons.js";
import { Layout } from "./layout.js";

/** Script que troca a página de confirmação por um <dialog> (melhoria progressiva). */
export const CONFIRM_SCRIPT = "/assets/confirmar.js";

/** Aviso fixo do painel e do instalador quando não há e-mail de envio (issue #106). */
export const EMAIL_MISSING_WARNING =
  "E-mail de envio não configurado: sem link de acesso nem recuperação por e-mail";

/** Dados do cabeçalho do painel: quem está usando e o token para "Sair". */
export interface PanelShell {
  userName: string;
  role: keyof typeof ROLE_LABELS;
  siteName: string;
  csrf: string;
  /** Mostra ao dono o aviso fixo de e-mail de envio não configurado. */
  emailMissing: boolean;
}

export function panelShell(
  request: FastifyRequest,
  reply: FastifyReply,
  siteName: string,
): PanelShell {
  const panel = request.panel as PanelContext;
  return {
    userName: panel.user.name,
    role: panel.user.role,
    siteName,
    csrf: reply.generateCsrf(),
    emailMissing: panel.user.role === "owner" && !request.server.mailer.isConfigured(),
  };
}

/** Itens do menu do painel; os de dono somem para os outros papéis, e "Meu perfil" é só do corretor. */
const NAV: {
  id: string;
  href: string;
  label: string;
  icon: IconName;
  ownerOnly?: boolean;
  brokerOnly?: boolean;
}[] = [
  { id: "inicio", href: "/painel", label: "Início", icon: "house" },
  { id: "imoveis", href: "/painel/imoveis", label: "Imóveis", icon: "list" },
  { id: "contatos", href: "/painel/contatos", label: "Contatos", icon: "chat" },
  { id: "agenda", href: "/painel/agenda", label: "Agenda", icon: "calendar" },
  // Demandas de compra ou aluguel (#28): todos os papéis; o corretor vê só as dele.
  { id: "demandas", href: "/painel/demandas", label: "Demandas", icon: "search" },
  { id: "estatisticas", href: "/painel/estatisticas", label: "Estatísticas", icon: "chart" },
  {
    id: "campos",
    href: "/painel/imoveis/campos",
    label: "Campos adicionais",
    icon: "tag",
    ownerOnly: true,
  },
  {
    id: "bairros",
    href: "/painel/imoveis/bairros",
    label: "Bairros",
    icon: "pin",
    ownerOnly: true,
  },
  {
    id: "site",
    href: "/painel/site",
    label: "Identidade do site",
    icon: "palette",
    ownerOnly: true,
  },
  {
    id: "google",
    href: "/painel/google",
    // Aparecer no Google (#152) e Publicar em portais (#174).
    label: "Google e portais",
    icon: "search",
    ownerOnly: true,
  },
  {
    id: "marketplace",
    href: "/painel/marketplace",
    label: "Marketplace",
    icon: "share",
    ownerOnly: true,
  },
  {
    id: "dados",
    href: "/painel/dados",
    label: "Exportar e importar",
    icon: "download",
    ownerOnly: true,
  },
  {
    id: "estatisticas-anonimas",
    href: "/painel/estatisticas-anonimas",
    label: "Estatísticas anônimas",
    icon: "chart",
    ownerOnly: true,
  },
  { id: "perfil", href: "/painel/perfil", label: "Meu perfil", icon: "users", brokerOnly: true },
  { id: "seguranca", href: "/painel/seguranca", label: "Segurança", icon: "shield" },
  { id: "email", href: "/painel/email", label: "E-mail de envio", icon: "mail", ownerOnly: true },
];

/**
 * Página do painel (ADR-008, #69): menu lateral a partir de 880 px (no celular,
 * uma faixa que rola), quem está usando, "Ver o site" e "Sair". O mesmo HTML
 * serve as duas larguras.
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
  current: string;
  scripts?: string[];
}>): JSX.Element {
  const items = NAV.filter(
    (item) =>
      (!item.ownerOnly || shell.role === "owner") && (!item.brokerOnly || shell.role === "broker"),
  );
  return (
    <Layout title={`${title} · ${shell.siteName}`} scripts={[...scripts, CONFIRM_SCRIPT]}>
      <a class="skip" href="#conteudo">
        Pular para o conteúdo
      </a>
      <div class="pn">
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
            {items.map((item) =>
              item.id === current ? (
                <a class="pn-link" href={item.href} aria-current="page">
                  <Icon name={item.icon} />
                  <span safe>{item.label}</span>
                </a>
              ) : (
                <a class="pn-link" href={item.href}>
                  <Icon name={item.icon} />
                  <span safe>{item.label}</span>
                </a>
              ),
            )}
          </nav>
          <div class="pn-foot">
            <a class="pn-link" href="/">
              <Icon name="external" />
              Ver o site
            </a>
            <p class="pn-user">
              <b safe>{shell.userName}</b>
              <span class="xs muted">{ROLE_LABELS[shell.role]}</span>
            </p>
            <form method="post" action="/painel/sair">
              <CsrfField token={shell.csrf} />
              <button type="submit" class="pn-link pn-logout">
                <Icon name="logout" />
                Sair
              </button>
            </form>
          </div>
        </aside>
        <main id="conteudo" class="pn-main">
          {shell.emailMissing ? (
            <div class="alert alert-warn" role="status" data-email-missing>
              <Icon name="alert" />
              <span>
                {`${EMAIL_MISSING_WARNING}.`}{" "}
                {current === "email" ? (
                  ""
                ) : (
                  <a href="/painel/email">Configurar o e-mail de envio</a>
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
 * Ação destrutiva com confirmação (#69): sem JavaScript, o link leva à página
 * de confirmação; com assets/confirmar.js, abre um <dialog> com o foco em
 * "Cancelar" e envia o mesmo POST.
 */
export function ConfirmLink({
  href,
  action,
  csrf,
  message,
  label,
  confirmLabel = "Excluir",
  ariaLabel,
  iconOnly = false,
}: {
  href: string;
  action: string;
  csrf: string;
  message: string;
  label: string;
  confirmLabel?: string;
  ariaLabel?: string;
  iconOnly?: boolean;
}): JSX.Element {
  return (
    <a
      class={iconOnly ? "icon-btn sq danger" : "btn btn-secondary btn-sm btn-danger-text"}
      href={href}
      data-confirm={message}
      data-confirm-action={action}
      data-confirm-label={confirmLabel}
      data-csrf={csrf}
      aria-label={ariaLabel}
    >
      <Icon name="trash" size={18} />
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
}: {
  title: string;
  text: string;
  action: string;
  csrf: string;
  cancelHref: string;
  confirmLabel?: string;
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
            <Icon name="trash" />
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
