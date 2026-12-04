import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import type { Database } from "../../db/client.js";
import { NEWS_ID_PATTERN } from "../../news/contract.js";
import type { NewsFeedService } from "../../news/fetch.js";
import { loadPanelNews } from "../../news/news.js";
import { markRead } from "../../news/reads.js";
import type { SiteSettings } from "../../site/settings.js";
import { NewsList } from "../../views/news.js";
import { PanelHead, PanelPage, panelShell } from "../../views/panel.js";
import { panelOf } from "./context.js";

const ReadBody = Type.Object(
  {
    _csrf: Type.Optional(Type.String({ maxLength: 200 })),
    id: Type.String({ pattern: NEWS_ID_PATTERN }),
  },
  { additionalProperties: false },
);

/**
 * Novidades do projeto (/painel/novidades, #204): a lista completa, filtrada
 * para a instalação e o papel de quem vê. Abrir a página marca como lidos os
 * itens mostrados. Todos os papéis veem; cada um, os itens do seu papel.
 */
export const newsPanelRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  site: SiteSettings;
  news: NewsFeedService;
}> = async (app, { db, site, news }) => {
  app.get("/", async (request, reply) => {
    const { user } = panelOf(request);
    const [identity, panelNews] = await Promise.all([
      site.identity(),
      loadPanelNews(db, news, user),
    ]);
    if (!panelNews) return reply.redirect("/painel", 303);
    const unread = panelNews.entries.filter((entry) => entry.unread).map((entry) => entry.id);
    await markRead(db, user.id, unread);
    const shell = panelShell(request, reply, identity.name);
    const html = (
      <PanelPage shell={shell} title="Novidades" current="inicio">
        <PanelHead title="Novidades do projeto" back={{ href: "/painel", label: "Início" }} />
        <p class="t2">
          Avisos de segurança, versões, dicas e comunicados do projeto Open Real Estate. Quem decide
          o que aparece aqui é o seu site: a busca não leva nenhum dado dele.
        </p>
        <NewsList news={panelNews} />
      </PanelPage>
    );
    return reply.type("text/html; charset=utf-8").send(await html);
  });

  // Marca um aviso como lido pela faixa de segurança do Início.
  app.post("/lida", { schema: { body: ReadBody } }, async (request, reply) => {
    const { user } = panelOf(request);
    const panelNews = await loadPanelNews(db, news, user);
    const entry = panelNews?.entries.find((item) => item.id === request.body.id);
    if (entry) await markRead(db, user.id, [entry.id]);
    return reply.redirect("/painel", 303);
  });
};
