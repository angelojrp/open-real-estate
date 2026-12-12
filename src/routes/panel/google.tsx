import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { PropsWithChildren } from "@kitajs/html";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import {
  listPublicNeighborhoods,
  listPublishedListings,
  listSitemapListings,
} from "../../catalog/catalog.js";
import type { Database } from "../../db/client.js";
import { SHORT_DESCRIPTION_CHARS } from "../../seo/listing.js";
import { SITEMAP_PATH, sitemapEntries } from "../../seo/sitemap.js";
import {
  parseSearchConsoleCode,
  type SiteIdentity,
  type SiteSettings,
  saveSearchConsoleCode,
} from "../../site/settings.js";
import {
  CsrfField,
  err,
  Notice,
  type NoticeMessage,
  noticeFor,
  ok,
  Section,
} from "../../views/forms.js";
import { Chip, PanelHead, PanelPage, panelShell } from "../../views/panel.js";
import { assetUrl } from "../assets.js";
import { requireOwner } from "./context.js";

/** Script que acrescenta o botão "Copiar" ao endereço do mapa (melhoria progressiva). */
export const COPY_SCRIPT = "/assets/copiar.js";

/** Maior código aceito no campo: a tag `<meta>` inteira cabe com folga. */
const CODE_FIELD_MAX = 400;
/** Anúncios listados com a descrição curta; o resto vira "e mais N". */
const SHORT_LIST_MAX = 10;

const NOTICES: Record<string, NoticeMessage> = {
  "codigo-salvo": ok("Código salvo. Ele já está na página inicial do site."),
  "codigo-removido": ok("Código removido da página inicial."),
};

const Query = Type.Object(
  { aviso: Type.Optional(Type.String({ maxLength: 40 })) },
  { additionalProperties: false },
);
const Body = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    code: Type.Optional(Type.String({ maxLength: CODE_FIELD_MAX })),
  },
  { additionalProperties: false },
);

export interface GooglePanelOptions {
  db: Database;
  site: SiteSettings;
  /** Endereço público do site, para o endereço absoluto do mapa. */
  baseUrl: string;
}

/** Anúncio publicado cuja descrição é curta demais para o Google. */
interface ShortListing {
  id: string;
  title: string;
}

interface GoogleStatus {
  sitemapUrl: string;
  urlCount: number;
  published: number;
  short: ShortListing[];
}

function StatusRow({
  tone,
  icon,
  label,
  text,
  children,
}: PropsWithChildren<{
  tone: "ok" | "warn";
  icon: "check-circle" | "alert";
  label: string;
  /** Explicação em texto simples; para algo com link, use os filhos. */
  text?: string;
}>): JSX.Element {
  return (
    <li class="row">
      <Chip tone={tone} icon={icon}>
        <span safe>{label}</span>
      </Chip>
      <span class="t2">
        <span safe>{text ?? ""}</span>
        {children}
      </span>
    </li>
  );
}

function GoogleContent({
  status,
  identity,
  csrf,
  codeValue,
  codeError,
}: {
  status: GoogleStatus;
  identity: SiteIdentity;
  csrf: string;
  codeValue: string;
  codeError: string | undefined;
}): JSX.Element {
  const more = status.short.length - SHORT_LIST_MAX;
  const listed = status.short.slice(0, SHORT_LIST_MAX);
  return (
    <>
      <Section title="Situação do site">
        <ul class="stack">
          <StatusRow
            tone="ok"
            icon="check-circle"
            label="Mapa do site publicado"
            text={`${status.urlCount} ${status.urlCount === 1 ? "endereço" : "endereços"} em `}
          >
            <a href={SITEMAP_PATH}>{SITEMAP_PATH}</a>
          </StatusRow>
          {status.published === 0 ? (
            <StatusRow
              tone="warn"
              icon="alert"
              label="Nenhum anúncio publicado"
              text="Publique um imóvel para ele entrar no mapa e poder aparecer no Google."
            />
          ) : status.short.length === 0 ? (
            <StatusRow
              tone="ok"
              icon="check-circle"
              label="Anúncios com descrição completa"
              text={`Todos os ${status.published} anúncios publicados têm descrição.`}
            />
          ) : (
            <StatusRow
              tone="warn"
              icon="alert"
              label={`${status.short.length} ${status.short.length === 1 ? "anúncio com descrição curta" : "anúncios com descrição curta"}`}
              text={`Descrições com menos de ${SHORT_DESCRIPTION_CHARS} caracteres dão pouco para o Google mostrar.`}
            />
          )}
          {identity.searchConsoleCode ? (
            <StatusRow
              tone="ok"
              icon="check-circle"
              label="Código de verificação no site"
              text="Está na página inicial."
            />
          ) : (
            <StatusRow
              tone="warn"
              icon="alert"
              label="Sem código de verificação"
              text="Cole o código do Search Console abaixo para o Google confirmar que o site é seu."
            />
          )}
        </ul>
        {status.short.length > 0 ? (
          <>
            <h3>Anúncios para completar</h3>
            <ul>
              {listed.map((listing) => (
                <li>
                  <a href={`/painel/imoveis/${listing.id}`} safe>
                    {listing.title}
                  </a>
                </li>
              ))}
              {more > 0 ? <li safe>{`e mais ${more}`}</li> : ""}
            </ul>
          </>
        ) : (
          ""
        )}
      </Section>
      <Section title="Endereço do mapa do site">
        <p>
          Informe este endereço no Search Console, em <b>Sitemaps</b>, para o Google conhecer todos
          os seus anúncios.
        </p>
        <p class="row" data-copy>
          <input
            id="endereco-mapa"
            class="input"
            readonly
            value={status.sitemapUrl}
            aria-label="Endereço do mapa do site"
            size="48"
          />
        </p>
      </Section>
      <Section title="Verificação do Search Console">
        <p>
          No Search Console, escolha verificar pela <b>tag HTML</b> e cole aqui o que ele mostrar. O
          código fica na página inicial do site. Deixe em branco para remover.
        </p>
        <Notice notice={codeError ? err(codeError) : undefined} />
        <form method="post" action="/painel/google" class="pn-form">
          <CsrfField token={csrf} />
          <p>
            <label>
              Código de verificação{" "}
              <input
                name="code"
                value={codeValue}
                maxlength={String(CODE_FIELD_MAX)}
                autocomplete="off"
                spellcheck="false"
                aria-invalid={codeError ? "true" : undefined}
                size="48"
              />
            </label>
          </p>
          <button type="submit" class="btn btn-primary">
            Salvar código
          </button>
        </form>
      </Section>
    </>
  );
}

/**
 * Tela "Aparecer no Google" (/painel/google, #152), só do dono: situação do
 * mapa e dos anúncios, o endereço do mapa para copiar e o código de verificação
 * do Search Console, gravado nas configurações e emitido como meta na página
 * inicial.
 */
export const googlePanelRoutes: FastifyPluginAsyncTypebox<GooglePanelOptions> = async (
  app,
  { db, site, baseUrl },
) => {
  app.addHook("onRequest", requireOwner);

  async function render(
    request: FastifyRequest,
    reply: FastifyReply,
    state: { notice?: NoticeMessage | undefined; codeValue?: string; codeError?: string },
  ) {
    const [identity, listings, sitemap, neighborhoods] = await Promise.all([
      site.identity(),
      listPublishedListings(db),
      listSitemapListings(db),
      listPublicNeighborhoods(db),
    ]);
    const status: GoogleStatus = {
      sitemapUrl: new URL(SITEMAP_PATH, baseUrl).href,
      urlCount: sitemapEntries(baseUrl, identity, sitemap, neighborhoods).length,
      published: listings.length,
      short: listings
        .filter(
          (listing) =>
            listing.property.description.replace(/\s+/g, " ").trim().length <
            SHORT_DESCRIPTION_CHARS,
        )
        .map((listing) => ({ id: listing.id, title: listing.property.title })),
    };
    const shell = panelShell(request, reply, identity.name);
    return (
      <PanelPage
        shell={shell}
        title="Aparecer no Google"
        current="google"
        scripts={[assetUrl(COPY_SCRIPT)]}
      >
        <PanelHead title="Aparecer no Google">
          <a class="btn btn-secondary btn-sm" href="/painel/agentes">
            Agentes de IA
          </a>
        </PanelHead>
        <Notice notice={state.notice} />
        <GoogleContent
          status={status}
          identity={identity}
          csrf={shell.csrf}
          codeValue={state.codeValue ?? identity.searchConsoleCode ?? ""}
          codeError={state.codeError}
        />
      </PanelPage>
    );
  }

  app.get("/", { schema: { querystring: Query } }, async (request, reply) => {
    const { aviso } = request.query;
    const notice = noticeFor(NOTICES, aviso);
    const html = await render(request, reply, { notice });
    return reply.type("text/html; charset=utf-8").send(html);
  });

  app.post("/", { schema: { body: Body } }, async (request, reply) => {
    const raw = (request.body.code ?? "").trim();
    if (raw === "") {
      await saveSearchConsoleCode(db, undefined);
      return reply.redirect("/painel/google?aviso=codigo-removido", 303);
    }
    const code = parseSearchConsoleCode(raw);
    if (!code) {
      const html = await render(request, reply, {
        codeValue: raw,
        codeError:
          "Nada foi salvo. O código tem de 20 a 100 letras, números, hífens ou sublinhados. Copie-o de novo do Search Console.",
      });
      return reply.code(400).type("text/html; charset=utf-8").send(html);
    }
    await saveSearchConsoleCode(db, code);
    return reply.redirect("/painel/google?aviso=codigo-salvo", 303);
  });
};
