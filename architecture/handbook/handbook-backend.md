# Handbook backend

Guia prático para o código em `src/`, `test/` e `drizzle/`. Fonte normativa: [`../blueprint/blueprint-backend.yaml`](../blueprint/blueprint-backend.yaml). Leia este handbook **antes** de codificar.

> Itens marcados como *planejado* têm regra definida, mas ainda não têm código. Ao implementá-los, siga a regra e atualize o `status` no blueprint.

---

## 1. Layout

```text
src/
  server.ts        entrada: config → migrações → listen
  app.ts           buildApp(): registra os plugins; sem abrir porta
  config.ts        ConfigSchema (TypeBox) + loadConfig()
  db/              client.ts, schema.ts, migrate.ts
  auth/            Better Auth (auth.ts), ponte com o Fastify, e-mail, usuários e sessões
  agenda/          agenda de visitas (#169, ADR-011): vocabulário, formulário e horário de Brasília (model.ts), consultas, acesso, conflito e prazo (visits.ts), arquivo iCalendar (ical.ts), assinatura com chave (feeds.ts) e convite por e-mail (invite.tsx)
  catalog/         vocabulário (model.ts), formulários (forms.ts), consultas (catalog.ts), imóveis parecidos (similar.ts), fotos (photos.ts), UFs e municípios (places.ts), lista de bairros (neighborhoods.ts) e links de vídeo e tour 360° (media-links.ts) do catálogo, inclusive campos adicionais
  contacts/        dados pessoais de terceiros (ADR-011): vocabulário e formulário (model.ts), consultas, prazo e anonimização (contacts.ts), limpeza (retention.ts), proteção do formulário público (form-guard.ts), token dos links por e-mail (link-token.ts), e-mail de confirmação (confirmation.tsx, notify.ts), tarefas depois da resposta (background.ts) quem recebe o pedido: atribuição e rodízio (distribution.ts), e o pedido do proprietário (#210): vocabulário e formulário (owner-lead.ts), gravação e conversão em imóvel (owner-leads.ts) e e-mail (owner-lead-email.tsx)
  csp.ts           política de conteúdo (CSP) do HTML; a exceção da página do imóvel com vídeo
  destinations/    destinos de divulgação (ADR-024): seleção de ofertas por marketplace e por portal (selection.ts), visão comum (overview.ts), situação e contagem (situation.ts)
  installer/       verificações de ambiente do instalador (environment.ts)
  media/           conferência e limpeza das imagens (images.ts) e armazenamento das fotos (storage.ts)
  site/            identidade do site: nome, cidades, cor, contatos, logotipo e foto (settings.ts)
  seo/             título, descrição e JSON-LD do imóvel (listing.ts); mapa do site e robots.txt (sitemap.ts)
  print/           QR Code da placa (qr.ts) e endereço e texto da ficha para imprimir (flyer.ts)
  stats/           estatísticas dos anúncios: origem, robôs, dias e períodos (model.ts); gravação, consolidação e relatório (counters.ts)
  share/           divulgação nas redes (#172): textos por canal, link curto e dados das imagens (texts.ts)
  alerts/          alerta de imóvel novo (#175, ADR-011): critérios e formulário (model.ts), banco (alerts.ts), e-mails (emails.tsx), links e disparo sem fila (notify.ts)
  owners/          proprietário e autorização de venda (#171, ADR-011): vocabulário e formulário (model.ts), acesso e banco (owners.ts); relatório ao proprietário por link privado (#177): chave, validade e contagens (report.ts)
  pending/         pendências do Início e resumo semanal (#156): regras (model.ts), grupos e prazo (pending.ts), envio do resumo (digest.ts)
  updates/         versão instalada e consulta das versões publicadas (releases.ts)
  net/             busca de documentos JSON em endereços de terceiros, com proteção de rede (#337): `safeFetchJson`, erros tipados e conferência do IP (safe-fetch.ts); `safePost` envia bytes por POST com as mesmas proteções (#234)
  marketplace/     feed do marketplace (#27; v2 no ADR-023): contrato (contract.ts), conexões e a chave de cada uma (credentials.ts, #331), início da conexão pelo painel (discovery.ts, #333), montagem (feed.ts), OpenAPI (openapi.ts), schemas do protocolo de conexão a marketplaces (protocol.ts, ADR-019)
  portability/     exportação e importação dos dados do site (#25): formato (format.ts), ZIP (zip.ts), pacote (export.ts), importação (import.ts)
  demo/            site de demonstração (ADR-017): restauração (restore.ts), perfis fictícios (profiles.ts), movimento do painel (sample.ts) e gravações liberadas (policy.ts); o hook e a página de entrada ficam em routes/demo.tsx
  demands/         demandas de compra ou aluguel (#28): estados, visibilidade e projeção para compartilhar (model.ts), formulário (forms.ts), consultas e porta única de saída (demands.ts)
  pwa/             painel instalável (#233, ADR-021): manifesto, endereços e versão dos ícones (manifest.ts) e a inicial do nome desenhada em traços (initial.ts)
  push/            avisos no celular pela notificação do navegador (#234, ADR-022): VAPID e cifra da mensagem com `node:crypto` (webpush.ts), lista fechada de serviços de notificação (endpoints.ts), chaves de envio do site (keys.ts), aparelhos por sessão (devices.ts) e envio (service.ts)
  agents/          consultas de agentes de IA por MCP (#30, ADR-018): contrato das ferramentas (contract.ts), consultas (queries.ts), protocolo (mcp.ts) e acesso ligado pelo dono (settings.ts)
  portals/         feed VRSync para os portais (#174): endereço com a chave derivada (keys.ts), pendências e XML (vrsync.ts)
  routes/          um plugin por área (health.ts, theme.ts, identity.ts, installer.tsx, login.tsx, photos.ts, panel/, ...)
  views/           componentes TSX compartilhados (layout, formulários)
assets/            arquivos do navegador servidos por routes/assets.ts: scripts (passkey.js, photos.js, galeria.js, midia.js, municipios.js, copiar.js, divulgar.js, aplicativo.js, avisos-celular.js), CSS base (site.css), ícones (icones.svg) e fonte (fonts/); o service worker (painel-sw.js) sai por routes/pwa.ts
data/ibge/         UFs e municípios do IBGE em CSV, com fonte, data de referência e licença (README.md)
drizzle/           migrações SQL versionadas
test/              Vitest + app.inject() contra MySQL real
```

### Faça / não faça

- **Faça:** registre cada área como plugin em `buildApp` e passe dependências (`db`, `config`) pelas opções do plugin.
- **Faça:** termine imports relativos em `.js`, mesmo para arquivos `.ts`/`.tsx`.
- **Não faça:** use top-level await em `src/`. A hospedagem pode carregar a entrada com `require()`, que recusa esse tipo de módulo. Coloque a inicialização numa função `main()` async. O `make require-check` falha se algum módulo de `dist/` não carregar com `require()`.
- **Não faça:** importe o banco ou a configuração como singleton global dentro das rotas.
- **Não faça:** acesse `process.env` fora de `src/config.ts`.

---

## 2. Configuração

Variável nova:

1. Adicione ao `ConfigSchema` em [`src/config.ts`](../../src/config.ts), com `default` só se não for segredo.
2. Adicione ao [`.env.example`](../../.env.example) com valor fictício.
3. Adicione à lista `configuration.variables` do blueprint.

`DEMO_MODE` e `DEMO_RESTORE_TOKEN` são a exceção ao passo 2: só serve ao [site de demonstração](handbook-infra.md#8-site-de-demonstração), e uma variável nova no `.env.example` tira todos os sites da atualização automática.

---

## 3. Rotas

Modelo de rota com schema (veja [`src/routes/health.ts`](../../src/routes/health.ts)):

```ts
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";

const Params = Type.Object({ id: Type.String({ format: "uuid" }) }, { additionalProperties: false });

export const offerRoutes: FastifyPluginAsyncTypebox<{ db: Database }> = async (app, { db }) => {
  app.get("/ofertas/:id", { schema: { params: Params } }, async (request, reply) => {
    // request.params.id já validado e tipado
  });
};
```

- Toda rota declara `params`, `querystring`, `body` e `response` quando existirem.
- Objetos de entrada usam `additionalProperties: false`.
- Registre o plugin em [`src/app.ts`](../../src/app.ts).

---

## 4. Views (TSX)

- Componentes em `.tsx`, sem React: o `@kitajs/html` transforma TSX em string.
- **Todo conteúdo dinâmico usa `safe`:** `<h1 safe>{offer.title}</h1>`. O `make xss` falha se faltar.
- Atributos são escapados automaticamente. Conteúdo entre tags, não.
- Componentes com filhos usam `PropsWithChildren` de `@kitajs/html` (veja [`src/views/layout.tsx`](../../src/views/layout.tsx)).
- Interatividade do painel com atributos `hx-*` do htmx. Sem `<script>` inline.
- Responda HTML com `reply.type("text/html; charset=utf-8").send(html)`.
- Formulário recusado (#274): o aviso fica no topo da página (ou a `action` leva a âncora do formulário, como no pedido do anúncio), e cada campo recusado tem `aria-invalid` e `FieldError` (no painel, por `invalidAttrs`). [`assets/erros.js`](../../assets/erros.js) leva o foco ao primeiro deles; o painel já o carrega, e a página pública o inclui com `ERRORS_SCRIPT`. Não use âncora na `action` quando o sucesso redireciona: o navegador a mantém e esconde o aviso.
- Página de erro (#274): responda com `reply.errorPage("not-found")` (ou `session-ended`, `owner-only`...) de [`src/routes/errors.ts`](../../src/routes/errors.ts), nunca com `text/plain`. Erro não tratado, CSRF vencido, limite de tentativas e endereço inválido já caem nela. Os textos são fixos, sem mensagem do erro nem valor da URL. JSON só para programas (`/api`, `/oauth`, feeds, `/healthz`, listas de municípios ou `Accept: application/json`). Com o banco fora do ar, sai a versão simples.
- Retorno de uma ação (#274): `<Notice notice={...}>` de [`src/views/forms.tsx`](../../src/views/forms.tsx), com o tom obrigatório por `ok()`, `warn()` ou `err()`. O mapa `NOTICES` da tela é `Record<string, NoticeMessage>` e é lido só por `noticeFor(NOTICES, request.query.aviso)`. Formulário recusado usa `FORM_ERROR`, `INVALID_FORM`, `NOT_SAVED` ou `NOT_SAVED_FIELDS`.
- Nome do site: leia de `site.identity()` ([`src/site/settings.ts`](../../src/site/settings.ts)), recebido nas opções do plugin. Não use `config.SITE_NAME`, que só vale antes da instalação.
- Página do site público: envolva o conteúdo em `PublicPage` de [`src/views/site.tsx`](../../src/views/site.tsx), que monta o cabeçalho (faixa com as cidades, logotipo, menu e WhatsApp), o `<main id="conteudo">` e o rodapé com os contatos, já validados por `loadSiteIdentity`. Use `AgentBand` para o convite ao WhatsApp com a foto profissional e `EmptyState` para estados vazios. O menu vem de `sitePages()`: uma página nova só entra lá quando tem dados (a lista de bairros, #176, entra com `identity.hasNeighborhoods`; "Anuncie seu imóvel", #210, é um formulário e existe sempre). O `NavLinks` acrescenta no fim o link "Área do corretor" (`STAFF_LINK`, para `/painel`), sem depender de sessão: a página pública é igual para todos. Para o WhatsApp de um anúncio, o botão aponta para `contactPath()` de [`src/routes/listing.tsx`](../../src/routes/listing.tsx), que conta o clique e redireciona ([§8.2](#82-estatísticas-dos-anúncios-154)).
- Cartão de oferta: `OfferCard` de [`src/views/offer-card.tsx`](../../src/views/offer-card.tsx), dentro de `<ul class="cards">`.
- Cor e estilo: a CSP proíbe `style` inline. O [`Layout`](../../src/views/layout.tsx) liga a folha `/tema.css` ([`src/routes/theme.ts`](../../src/routes/theme.ts)), com as variáveis da paleta, e o CSS base [`assets/site.css`](../../assets/site.css), com os componentes. Use as classes do CSS base.

### Sistema visual ([ADR-008](../../docs/adr/adr-008-identidade-visual.md))

Os tokens, os componentes, os pontos de quebra e o checklist de acessibilidade estão no [guia de identidade visual](../../docs/design/identidade-visual.md). As regras abaixo valem para toda tela nova ou redesenhada. As telas atuais usam elementos sem classe, estilizados no fim do `site.css`; cada redesenho (#65, #69) troca a marcação e apaga o que deixar de ser usado.

- **Cor:** use os apelidos `--ink` (texto e ícones da cor), `--soft` (fundos de destaque) e `--focus`, e `--brand-fill` com `--brand-contrast` em botões principais. Não use `--brand` para texto: ela pode não ter contraste. Nunca calcule cor na view; a paleta vem de `src/site/palette.ts`, pelo `/tema.css`.
- **Componentes:** monte a tela com as classes do guia (`.btn`, `.chip`, `.field`, `.card`, `.alert`, `.empty`...). Variação de estado é classe ou atributo (`aria-current`, `aria-invalid`, `data-*`), nunca `style=`.
- **Ícones:** `<Icon name="bed" />` de [`src/views/icons.tsx`](../../src/views/icons.tsx). Botão só de ícone leva `aria-label`. Ícone novo: `<symbol>` em `assets/icones.svg` e o nome em `ICON_NAMES`.
- **Arquivo estático novo** (CSS, script, imagem): registre em `SOURCES` de [`src/routes/assets.ts`](../../src/routes/assets.ts) e ligue com `assetUrl()`, que acrescenta o hash do conteúdo e libera o cache longo. Arquivo de terceiros vai com a licença ao lado e o aviso no `NOTICE` (`make license-check` confere).
- **Layout:** o mesmo HTML no celular e no desktop; o CSS muda a partir de 560 px e 880 px (só o menu do cabeçalho abre em linha a partir de 1100 px). Não renderize marcação diferente por dispositivo.
- **JavaScript:** só melhoria progressiva, em arquivo de `assets/` com `defer`, registrado em [`src/routes/assets.ts`](../../src/routes/assets.ts). Toda ação funciona por link ou form POST sem ele.
- **Imagens:** toda `<img>` com `width`, `height` e `alt` (vazio se for decorativa); `srcset` e `sizes` quando houver variantes (#64); `loading="lazy"` fora da primeira dobra.
- **Vídeo e tour 360°:** só pelos links de `properties.video_url` e `tour_url`, classificados por `resolveMediaLink` ([`src/catalog/media-links.ts`](../../src/catalog/media-links.ts)). Nunca ponha `<iframe>` nem recurso do serviço no HTML: o iframe nasce no toque, em `assets/midia.js`, com o `data-embed` montado pelo servidor. Serviço novo na lista: acrescente o provedor (expressão estrita do identificador, origem e `allow`) e um teste; a CSP da página (`frame-src`) acompanha pela mesma lista. Veja o [ADR-008 §11](../../docs/adr/adr-008-identidade-visual.md#11-vídeo-e-tour-360-por-link-com-incorporação-após-o-toque).
- **Mapa:** nunca iframe nem tiles de terceiros; use link web de mapas aberto e link `geo:`, com a localização já cortada por `publicLocation`.
- **Página institucional nova** (Sobre, Equipe, Contato): sem dados, responde 404 com `NotFoundContent` e não aparece no menu do cabeçalho nem do rodapé. A regra de quando ela existe fica em `sitePages()` ([`src/views/site.tsx`](../../src/views/site.tsx)); veja [`src/routes/about.tsx`](../../src/routes/about.tsx).
- **Antes do PR:** passe a tela pelo [checklist WCAG AA](../../docs/design/identidade-visual.md#checklist-wcag-aa) em 360 px e em 1280 px, sem JavaScript, com a cor padrão e uma cor clara.

---

## 5. Banco e migrações

1. Altere o schema em [`src/db/schema.ts`](../../src/db/schema.ts).
2. Gere a migração: `docker compose -f compose.dev.yaml run --rm app npm run db:generate -- --name <descricao>`.
3. Revise o SQL gerado em `drizzle/` e rode `make migrate test`.

Regras:

- Nunca edite uma migração já publicada. Crie outra.
- Use só recursos comuns a MySQL 8.4 e MariaDB 11.4. O CI testa os dois.
- Coordenadas: `decimal("latitude", { precision: 9, scale: 6 })` e `decimal("longitude", { precision: 9, scale: 6 })`, opcionais.
- Consultas pelo Drizzle. **Proibido** `sql.raw` com dado vindo do usuário. Use o template `sql\`...\``, que parametriza.
- Dados de referência (UFs e municípios do IBGE, #163) entram por migração gerada de arquivos versionados em `data/`, com `INSERT ... ON DUPLICATE KEY UPDATE` pela chave natural, para rodar de novo sem duplicar. Uma mudança da lista é uma migração nova, nunca a edição da antiga: veja [`data/ibge/README.md`](../../data/ibge/README.md).

---

## 6. Autenticação e painel ([ADR-003](../../docs/adr/adr-003-autenticacao-do-painel.md))

A autenticação usa o **Better Auth** (adaptador Drizzle, plugins de link por e-mail, de passkey e `genericOAuth` para o marketplace), configurado em [`src/auth/auth.ts`](../../src/auth/auth.ts). Não escreva fluxo de autenticação nem criptografia à mão: mude a configuração da biblioteca ou use `auth.api.*`.

| Peça | Onde |
| --- | --- |
| Endpoints do Better Auth (`/api/auth/*`) | rota-ponte em [`src/auth/fastify.ts`](../../src/auth/fastify.ts) |
| Instalador (`/instalar`) | [`src/routes/installer.tsx`](../../src/routes/installer.tsx), com as verificações de ambiente em [`src/installer/environment.ts`](../../src/installer/environment.ts) |
| Entrada (`/entrar`, `/entrar/link`, `/entrar/confirmar`) | [`src/routes/login.tsx`](../../src/routes/login.tsx) |
| Volta à página pedida depois do login (`?voltar=`, #274) | [`src/auth/return-to.ts`](../../src/auth/return-to.ts) |
| Painel (`/painel/*`) | [`src/routes/panel/`](../../src/routes/panel/index.tsx) |
| Minha conta (`/painel/seguranca`, todos os papéis): perfil do corretor, passkeys, sessões, avisos de contato novo, resumo semanal e Sair | [`src/routes/panel/security.tsx`](../../src/routes/panel/security.tsx) |
| Usuários (`/painel/seguranca/usuarios`, só o dono), aberta por Configurações › Equipe e usuários | [`src/routes/panel/users.tsx`](../../src/routes/panel/users.tsx) |
| Configurações (`/painel/configuracoes`, só o dono): leva a cada ajuste | [`src/routes/panel/settings.tsx`](../../src/routes/panel/settings.tsx) |
| Usuários, sessões e passkeys no banco, convite do corretor (`inviteBroker`) | [`src/auth/users.ts`](../../src/auth/users.ts) |
| E-mail do convite (#274): sem token, diz quem convidou e leva a `/entrar`; "Reenviar convite" só para quem nunca entrou | [`src/auth/invite.ts`](../../src/auth/invite.ts) |
| Próprio perfil do corretor na Equipe (`/painel/perfil`) | [`src/routes/panel/profile.tsx`](../../src/routes/panel/profile.tsx) |
| Script de passkey no navegador | [`assets/passkey.js`](../../assets/passkey.js) |
| Sessão do dono aberta pelo instalador (endpoint só de servidor) | [`src/auth/installer-session.ts`](../../src/auth/installer-session.ts) |
| Envio de e-mail (opcional): configuração ativa, SMTP_* ou painel | [`src/auth/mailer.ts`](../../src/auth/mailer.ts) |
| Configuração do e-mail de envio no banco, com a senha cifrada | [`src/auth/email-settings.ts`](../../src/auth/email-settings.ts) |
| Etapa "E-mail de envio" (`/painel/email` e `/instalar/email`) | [`src/routes/email-settings.tsx`](../../src/routes/email-settings.tsx) e [`src/routes/panel/email.tsx`](../../src/routes/panel/email.tsx) |
| Avisos no celular (#234): `/painel/avisos-no-celular`, para o dono e o corretor | [`src/routes/panel/push.tsx`](../../src/routes/panel/push.tsx), [`assets/avisos-celular.js`](../../assets/avisos-celular.js) e [`src/push/`](../../src/push/service.ts) |
| Código no e-mail do link (#233): `/entrar/codigo`, plugin `emailOTP` | `sendMagicLink` e `emailOTP` em [`src/auth/auth.ts`](../../src/auth/auth.ts), rotas em [`src/routes/login.tsx`](../../src/routes/login.tsx) |
| "Entrar com Google" pelo provedor de identidade (#37, #330): provider OIDC, vínculo e desvínculo | [`src/auth/identity-provider.ts`](../../src/auth/identity-provider.ts), `/entrar/google` em [`src/routes/login.tsx`](../../src/routes/login.tsx) e `/painel/seguranca/google/*` em [`src/routes/panel/security.tsx`](../../src/routes/panel/security.tsx) |

**Entrar com Google (#37, #330).** Só existe com `IDENTITY_PROVIDER_URL` ou, vazia, com o nome antigo `MARKETPLACE_URL` (regra em `identityProviderSetting`). O provedor de identidade não é marketplace: não use "marketplace" em texto do painel sobre a entrada com Google. A conta Google entra no painel apenas depois que a própria pessoa a vincula em Minha conta (sessão de até 1 dia); nunca cria usuário nem é ligada pelo e-mail. Para mexer no fluxo, mude a configuração do provider em `identity-provider.ts` ou do `accountLinking` em `auth.ts`; não reabra os endpoints HTTP do Better Auth listados em `disabledPaths`. Não troque `IDENTITY_PROVIDER_ID` (`"marketplace"`): é o `providerId` dos vínculos gravados e define o retorno que o provedor confere ([ADR-003](../../docs/adr/adr-003-autenticacao-do-painel.md#revisão-de-2026-12-09)). Leve o navegador à autorização com `sendExternalRedirect` ([`src/views/external-redirect.tsx`](../../src/views/external-redirect.tsx)), nunca com `reply.redirect`: o `form-action` da CSP é só `'self'` e o navegador o confere em cada salto do formulário. Os testes ([`test/identity-provider.test.ts`](../../test/identity-provider.test.ts)) usam o provedor falso de [`test/fake-identity-provider.ts`](../../test/fake-identity-provider.ts), com id_token assinado de verdade. Ele não faz papel de marketplace: o marketplace da conexão do feed é um cliente OAuth de verdade (`openid-client`).

**Código no e-mail (#233).** O e-mail do link leva também um código de 8 algarismos, para o painel instalado no iPhone, que não recebe a sessão aberta pelo link no Safari ([ADR-003](../../docs/adr/adr-003-autenticacao-do-painel.md#revisão-de-2026-12-10)). O código sai de `auth.api.createVerificationOTP` dentro de `sendMagicLink`, só para quem tem acesso, e a entrada é só por `POST /entrar/codigo`, com `auth.api.signInEmailOTP`. Não reabra os endpoints HTTP do plugin (`disabledPaths`), não troque a guarda cifrada (`storeOTP: "encrypted"`) por hash e mantenha a mesma mensagem para toda recusa. Os testes leem o código do e-mail com o padrão `1234 5678` ([`test/auth-code.test.ts`](../../test/auth-code.test.ts)).

### Painel instalável ([ADR-021](../../docs/adr/adr-021-painel-instalavel.md), #233)

- Só o painel e a entrada são instaláveis: `PanelPage` e as telas de `/entrar` passam `appName` ao `Layout`, que liga o manifesto, o ícone do iPhone e `assets/aplicativo.js`. Página pública nunca passa `appName`.
- Manifesto, ícones e service worker ficam em `/aplicativo/*` ([`src/routes/pwa.ts`](../../src/routes/pwa.ts)), sem sessão: o navegador os busca sem cookie. Só mostram o que o site já mostra (nome, cor, logotipo).
- **Não faça:** guarde qualquer coisa no service worker ([`assets/painel-sw.js`](../../assets/painel-sw.js)): nada de Cache Storage, IndexedDB ou `importScripts`. Ele só busca na rede as navegações de `/painel` e `/entrar`, sem rede mostra o aviso fixo e, desde a #234, mostra a notificação do aviso recebido. Os testes rodam o arquivo com o armazenamento vigiado, pelo simulador de [`test/service-worker-harness.ts`](../../test/service-worker-harness.ts).
- Ícone novo ou de outro tamanho: acrescente a variante em `LOGO_VARIANTS` (tipo `icon`, sempre PNG) e o nome em `APP_ICONS` ([`src/pwa/manifest.ts`](../../src/pwa/manifest.ts)). Sem logotipo, o ícone é a inicial desenhada por `initialIcon` ([`src/pwa/initial.ts`](../../src/pwa/initial.ts)).
- A tela Instalar no celular (`/painel/aplicativo`) abre por Minha conta, para todos os papéis. O botão de instalar nasce com `hidden`; só o script o mostra.

### Avisos no celular ([ADR-022](../../docs/adr/adr-022-avisos-no-celular.md), #234)

O aviso de contato novo sai também como notificação do navegador (Web Push), nos aparelhos em que a pessoa tocou em "Receber avisos neste celular".

| Peça | Onde |
| --- | --- |
| VAPID (RFC 8292) e cifra `aes128gcm` (RFC 8291), só com `node:crypto` | [`src/push/webpush.ts`](../../src/push/webpush.ts) |
| Serviços de notificação aceitos (`parsePushEndpoint`) | [`src/push/endpoints.ts`](../../src/push/endpoints.ts) |
| Chaves de envio do site (`ensurePushKeys`, `readPushKeys`) | [`src/push/keys.ts`](../../src/push/keys.ts) |
| Aparelhos: ativar, conferir, listar, remover (`saveDevice`, `syncDevice`...) | [`src/push/devices.ts`](../../src/push/devices.ts) |
| Envio (`app.push.notifyUsers`, `notifyDevice`) | [`src/push/service.ts`](../../src/push/service.ts) |
| POST com proteção de rede (`safePost`) | [`src/net/safe-fetch.ts`](../../src/net/safe-fetch.ts) |
| Tela, aviso de teste e conferência (`/painel/avisos-no-celular`) | [`src/routes/panel/push.tsx`](../../src/routes/panel/push.tsx) |
| Script do navegador e notificação no service worker | [`assets/avisos-celular.js`](../../assets/avisos-celular.js) e [`assets/painel-sw.js`](../../assets/painel-sw.js) |
| Texto da notificação do pedido (`buildNewContactPush`) | [`src/contacts/new-contact-alert.tsx`](../../src/contacts/new-contact-alert.tsx) |
| Testes: vetores das RFCs, tela, envio, sessão, service worker e script | [`test/push.test.ts`](../../test/push.test.ts) e [`test/push-script.test.ts`](../../test/push-script.test.ts) |

- **Faça:** envie um aviso novo por `app.push.notifyUsers(userIds, mensagem)`, dentro de `app.backgroundTasks.run`. A função não lança, apaga o aparelho inativo (404 e 410) e registra só o status ou o código da falha.
- **Faça:** monte a mensagem só com dados do catálogo e listas fechadas, em poucas palavras: ela aparece na tela bloqueada. O caminho (`path`) é sempre uma página de `/painel`, que pede login.
- **Faça:** confira todo endereço de aparelho por `parsePushEndpoint` e envie só pelo transporte de `app.push` (`safePost`). Serviço de notificação novo: uma linha em `endpoints.ts`, com a fonte, e um teste.
- **Faça:** nos testes, passe `pushTransport` a `createTestApp()` com um `CapturingPush` e leia a mensagem com `FakeDevice.read()` ([`test/push-helpers.ts`](../../test/push-helpers.ts)): ele decifra como o navegador.
- **Não faça:** use `fetch` no endereço do aparelho, nem aceite endereço fora da lista: ele vem do navegador de quem está no painel.
- **Não faça:** acrescente biblioteca de Web Push (a usual é MPL-2.0, fora do [ADR-005](../../docs/adr/adr-005-licenca-do-projeto.md)) nem troque o módulo `crypto` do Node por código próprio de curva ou de cifra. Ao mexer em `webpush.ts`, os vetores das RFCs em `test/push.test.ts` têm de continuar passando.
- **Não faça:** ative um aparelho sem o toque da pessoa. A conferência (`POST /conferir`, `syncDevice`) só religa à sessão atual o aparelho que já era da mesma pessoa.
- **Não faça:** solte o aparelho da sessão (`push_subscriptions.session_id`, em cascata): é o que faz sair da conta, encerrar a sessão e remover o acesso encerrarem os avisos.
- **Não faça:** ponha o endereço do aparelho, as chaves ou a chave privada de envio na tela, na URL, no log ou na exportação.

### Tela nova do painel ([ADR-008](../../docs/adr/adr-008-identidade-visual.md), #69)

- Envolva a tela em `PanelPage` com `panelShell(request, reply, siteName)` e use `PanelHead` para o título, o link de volta e a ação principal ([`src/views/panel.tsx`](../../src/views/panel.tsx)). O item do menu vem de `current`.
- O menu (`NAV`, em `panel.tsx`) tem só a rotina, em grupos (#249). Ajuste novo do dono não entra no menu: acrescente-o à lista de [`settings.tsx`](../../src/routes/panel/settings.tsx), com `onRequest: requireOwner` na rota, `current="configuracoes"` e `back={SETTINGS_BACK}` no `PanelHead`. O que é da própria pessoa fica em Minha conta.
- No celular, o mesmo menu vira a barra inferior (#250) com os itens de `BAR_ITEMS`; os demais aparecem sozinhos em `/painel/mais`.
- O contador de contatos novos do menu roda em toda tela: só por `countNewContacts`, que segue a matriz de acesso dos contatos e lê o índice da etapa.
- Use `shell.csrf` em todos os formulários da tela. Um segundo `reply.generateCsrf()` na mesma resposta, sem o cookie ainda gravado, invalida o primeiro token.
- Ação destrutiva (excluir, remover acesso, remover imagem): `ConfirmLink` aponta para uma rota GET de confirmação, que responde com `ConfirmContent`, e leva o POST real em `data-confirm-action`. Sem JavaScript, a pessoa confirma na página; com `assets/confirmar.js`, num `<dialog>`. Os dois dizem a mesma consequência (#274): declare uma `Confirmation` e espalhe-a nos dois componentes. "Não dá para desfazer" só quando for verdade; lixeira só para o que apaga (`refresh` para trocar, `x-circle` para desligar ou revogar).
- Estado sempre com ícone e texto: `Chip`. Sessões aparecem por `describeUserAgent` ([`src/auth/user-agent.ts`](../../src/auth/user-agent.ts)), nunca pelo User-Agent bruto.
- Confira a tela em 360 px, sem rolagem horizontal.

### Rota nova do painel

Registre dentro de `panelRoutes` (ou de um plugin registrado por ele). O plugin confere a sessão no `onRequest` e o CSRF no `preValidation`, então toda rota nova já nasce protegida:

```ts
// src/routes/panel/index.tsx
await app.register(offerPanelRoutes, { db, prefix: "/imoveis" });

// dentro de offerPanelRoutes
app.get("/", async (request, reply) => {
  const { user } = panelOf(request); // usuário e sessão já conferidos
});
app.post("/:id/remover", { schema: { params, body }, onRequest: requireOwner }, handler);
```

- Papéis: `owner` (dono), `assistant` (assistente) e `broker` (corretor, #139). Ação restrita ao dono usa `onRequest: requireOwner`; ação do catálogo vedada ao corretor, `onRequest: denyBroker`. O corretor mantém só parte do catálogo: veja [Escopo do corretor](#escopo-do-corretor-139).
- A pessoa da Equipe do corretor vem em `panelOf(request).memberId`, lida do banco a cada requisição pelo hook do painel. Para o catálogo, monte o ator com `catalogActorOf(request)`. Nunca leia a pessoa do corretor de um id da URL.
- Formulário POST inclui `<CsrfField token={shell.csrf} />`. Com htmx, envie o token no cabeçalho `x-csrf-token`. No schema, `_csrf` é `Type.Optional`.
- Depois de uma ação, redirecione com `303` e um código de aviso fixo (`?aviso=...`). Nunca reflita texto da URL na página.
- Formulário público (fora do painel) com efeito colateral: `preValidation: app.csrfProtection` e `config: { rateLimit: { max, timeWindow } }`.
- Para mudar quem recebe e-mail ou o texto do link, altere `sendMagicLink` em `auth.ts`. Testes recebem o e-mail pelo `CapturingMailer`.
- O e-mail de envio é opcional. Antes de prometer um e-mail na tela (convite, link), confira `request.server.mailer.isConfigured()` na hora da requisição, nunca na montagem do plugin: o dono pode configurar o e-mail pelo painel sem reiniciar a aplicação. O aviso fixo ao dono sem e-mail sai do `PanelPage` (`shell.emailMissing`), com o link para `/painel/email`; não o repita nas telas.
- E-mail de envio pelo painel (#107): as variáveis `SMTP_*` completas têm precedência e deixam a tela só para leitura. A configuração só é gravada depois que o e-mail de teste sai (`submitEmailSettings`). A senha vai cifrada com `encryptSecret` (AES-256-GCM, chave HKDF do `AUTH_SECRET`), é só de escrita e nunca vai para o HTML nem para o log. O campo em branco reaproveita a senha gravada só para o mesmo servidor e usuário (`storedPassword(host, user)`), conferidos depois de deduzir os campos em branco de "Avançado" (#274). Falhas de SMTP viram `SmtpError` só com o código; mostre a mensagem fixa de `smtpErrorMessage`.
- Precisa abrir sessão no servidor? Use um endpoint do Better Auth declarado com `createAuthEndpoint.serverOnly` (fora do roteador HTTP), como `src/auth/installer-session.ts`, e nunca grave a linha da sessão nem assine o cookie no projeto.

## 7. Checklist de segurança

Use em toda mudança que envolva autenticação, formulários, upload, dados pessoais, o feed do marketplace ou a comunicação com o projeto (Novidades e estatísticas).

**Sessão e acesso**

- [ ] Sessão no banco, revogável; cookie `HttpOnly`, `Secure`, `SameSite=Lax`; ID novo a cada login.
- [ ] Limite de tentativas em login e envio de link. Na hospedagem, o endereço remoto da conexão é sempre `127.0.0.1`: confirme a origem do IP real (cabeçalho de proxy confiável) antes de limitar por IP ([ADR-002](../../docs/adr/adr-002-stack-da-aplicacao.md#validação-em-hospedagem-real)).
- [ ] Rota do painel registrada dentro do plugin com hook de autenticação.
- [ ] Ação restrita ao dono confere o papel no servidor.
- [ ] Rota nova do catálogo com o imóvel na URL fica dentro de `catalogRoutes` (ou de um plugin registrado por ele), para passar por `canManageProperty`, e entra na lista de rotas de `test/broker.test.ts`.
- [ ] Instalador exige o código de instalação, e as mensagens das verificações de ambiente não expõem erros brutos, caminhos nem o `Host` da requisição. Só a requisição que criou o primeiro dono, ou a retomada com o código (antes da primeira passkey e nas 24 horas seguintes), abre a sessão dele.
- [ ] Link de acesso de uso único, com validade curta, guardado como hash e sem o token no log (nem o texto do e-mail, quando o envio está desligado em produção).
- [ ] Destino depois do login (`?voltar=`, #274) lido só por `safeReturnTo`: caminho de `/painel/` ou o pedido de autorização de um marketplace (`/oauth/authorize`, #323), nunca outra origem.
- [ ] Código no e-mail (#233): só para quem tem acesso, junto com o link; 8 algarismos, 15 minutos, uso único, 3 tentativas, guardado cifrado; entrada só por `/entrar/codigo` com CSRF e limite por IP; mesma mensagem para toda recusa; endpoints HTTP do `emailOTP` desligados.
- [ ] Painel instalável (#233): o service worker não guarda páginas, fotos nem dados (teste com o armazenamento vigiado); manifesto e ícones sem dado além do que o site já mostra.
- [ ] Avisos no celular (#234): aparelho preso à sessão (sair, encerrar a sessão e remover o acesso o apagam); a conferência nunca ativa um aparelho; cada pessoa lista, testa e remove só os próprios; chave privada de envio e segredo do aparelho cifrados com `encryptSecret`, fora da tela, do log e da exportação.
- [ ] Entrada por provedor de identidade (#37, #330): só conta vinculada explicitamente, sem cadastro nem vínculo pelo e-mail; id_token conferido pelas chaves do provedor, com nonce e PKCE; o acesso local não depende do provedor estar no ar.

**Entrada e saída**

- [ ] Schema TypeBox com `additionalProperties: false`.
- [ ] Formulário com proteção CSRF (o htmx envia o token no cabeçalho).
- [ ] Conteúdo dinâmico em TSX com `safe`; `make xss` verde.
- [ ] Nenhum `sql.raw` com dado do usuário.
- [ ] Erro em produção sem stack trace; log sem dados pessoais nem segredos.
- [ ] Página pública não guarda nada de quem visita: só os contadores agregados de `countEvent`, sem IP, User-Agent, Referer, cookie ou identificador ([ADR-010](../../docs/adr/adr-010-estatisticas-sem-rastrear-visitantes.md)).
- [ ] Segredo de terceiro guardado no banco (ex.: a senha do e-mail de envio) cifrado com `encryptSecret`, em campo só de escrita, nunca devolvido ao HTML nem ao log.

**Upload**

- [ ] Limites de tamanho e quantidade.
- [ ] Tipo conferido pelo conteúdo (JPEG, PNG, WebP); SVG recusado.
- [ ] Metadados removidos antes de publicar, inclusive geolocalização.
- [ ] Nome aleatório, arquivo fora da pasta pública, `Content-Type` fixo.
- [ ] Envio grande (importação, #25) só com `uploadToDisk` e limite próprio em `multipartOptions`; o temporário é apagado antes da resposta ([§8.7](#87-exportação-e-importação-25)).

**Dados pessoais de terceiros ([ADR-011](../../docs/adr/adr-011-dados-pessoais-de-terceiros.md))**: contatos, pedidos de proprietários, visitas, alertas e proprietários. Detalhes em [§11](#11-dados-pessoais-de-terceiros-adr-011).

- [ ] Só os dados da tabela do ADR, em tabela própria (`contacts`, `owner_leads`, `visits`, `search_alerts`, `property_owners`); nada de CPF, RG, dados bancários ou dado sensível, e nada de IP, user-agent ou identificador de quem só visita.
- [ ] Consentimento conferido no servidor, com a versão do texto e o momento gravados; sem a caixa, nada é gravado.
- [ ] Acesso conferido no servidor pela matriz do ADR (corretor: `canManageProperty` ou contato atribuído a ele), com 404 igual para alheio, inexistente e id malformado.
- [ ] Nenhuma resposta pública (página, busca, sitemap, dados estruturados, feeds, ficha, relatório) lê ou junta essas tabelas; só contagens. O teste-sentinela cobre a resposta nova.
- [ ] Prazo aplicado pela função de limpeza e escondido nas consultas do painel; apagar um contato anonimiza a linha e o nome nas visitas.
- [ ] Pedido do proprietário (#210): sem endereço completo, matrícula ou documentos; o corretor vê só o atribuído a ele; converter em imóvel move o titular para `property_owners` e anonimiza o contato na mesma transação.
- [ ] Link por e-mail com token HMAC na querystring, página de confirmação sem dado pessoal e ação só no POST; link inválido ou usado cai na página neutra.
- [ ] Endereço com chave (agenda, relatório ao proprietário): chave aleatória guardada como hash, só o mínimo para o uso, revogável pelo painel; o relatório também vence em 30 dias.
- [ ] Formulário público com CSRF, campo isca, carimbo de tempo assinado, limite por IP só em memória e teto global.
- [ ] Log e e-mail sem nome, telefone, e-mail, mensagem, token, chave nem destinatário.
- [ ] Aviso a quem atende (#232) só com dados do catálogo e listas fechadas (tipo, imóvel, finalidade, código) e o link do painel; nada do titular, com teste-sentinela.
- [ ] Notificação no celular (#234) com ainda menos: tipo do pedido, título do imóvel e o bairro só quando a precisão pública do anúncio o mostra; o teste-sentinela decifra a mensagem enviada.

**Feed do marketplace**

- [ ] Credencial de somente leitura, guardada como hash, revogável por conexão sem afetar as outras; até 10 conexões, uma por origem, ativadas só por `activateConnectionKey` ([§8.5](#85-feed-do-marketplace-27)).
- [ ] Início da conexão pelo painel (#333, `POST /painel/marketplace/iniciar`): só o dono, com CSRF; o endereço digitado vira origem `https` (sem usuário e senha) e o documento de descoberta vem só por `safeFetchJson`, conferido pelo schema, pela versão e pela origem de `client_id` e `connect_uri`; o navegador sai só pela página de passagem; nada é gravado nem enviado do site ao marketplace nesse passo; o erro na tela é a mensagem fixa de `discoveryRefusalMessage`.
- [ ] Conexões por OAuth ([ADR-019](../../docs/adr/adr-019-conexao-a-marketplaces-por-oauth.md), #323): sessão do dono conferida antes de ler o pedido e a equipe recusada sem voltar ao marketplace; consentimento com CSRF, `frame-ancestors 'none'` e `no-store`; volta ao marketplace só pela página de passagem; código de uso único, até 1 minuto, guardado como hash e ligado ao `client_id`, `redirect_uri`, `code_challenge` e dono; reuso revoga a chave emitida com ele; `redirect_uri` idêntico ao do documento do cliente; uma chave por origem; `connection_token` cifrado e fora da tela e do log; limites de pendentes (por origem), de conexões e de pedidos por código, por chave e por sessão, nunca só pelo IP, que sem `TRUST_PROXY` é o mesmo para todos (#350) ([§8.5](#conexões-a-marketplaces-adr-019)).
- [ ] Endereço de aparelho dos avisos no celular (#234): vem do navegador, então só entra se passar por `parsePushEndpoint` (`https`, porta padrão, serviço da lista fechada), e o envio é só por `safePost`, que confere o IP na conexão e não segue redirecionamento. O log leva o status ou o código, nunca o endereço.
- [ ] Documento buscado em endereço que um terceiro informa (cliente OAuth, marketplace, status da aprovação, descoberta; #337): só por `safeFetchJson` de [`src/net/safe-fetch.ts`](../../src/net/safe-fetch.ts), nunca por `fetch` direto. O módulo recusa o que não é `https`, o redirecionamento e IP privado, local ou reservado (conferido depois do DNS, na conexão), e limita tempo (5 s), tamanho (256 KiB) e tipo (JSON). Trate `SafeFetchError` pelo `code` e mostre `safeFetchMessage(code)`, nunca o erro bruto. `localDoubles` é só para teste: passe `production: config.NODE_ENV === "production"` e a busca falha em produção. O conteúdo é conferido pelo schema de `src/marketplace/protocol.ts` e mostrado como texto.
- [ ] Status da aprovação (#332): o `connection_token` só é decifrado dentro de `refreshConnectionStatus` e só vai no `Authorization` de `safeFetchJson`, para o endereço de status da própria origem da conexão (conferida de novo, `https`); `message` como texto e `action_url` só por `safeActionUrl`; a falha não muda a conexão; o resultado de uma autorização antiga não revoga a chave nova; nem o token nem a chave vão para a tela, a URL ou o log.
- [ ] Só ofertas autorizadas e sem dados internos nem dados de terceiros (proprietário, contatos, visitas, alertas): leitura por `listPublishedOffers({ marketplace: true })` e resposta pelo schema do contrato. No v2 (#373), a página e a busca por ids usam o mesmo filtro, a chave só pelo cabeçalho e o mesmo limite por chave; a chave é conferida primeiro (401), e `limit`, `cursor` e `ids` são validados depois dela e antes da consulta; o cursor é assinado, e um cursor adulterado responde `400` em vez de uma página; id desconhecido, retirado ou não divulgado simplesmente não volta na busca.
- [ ] Aviso de mudança ([ADR-023](../../docs/adr/adr-023-feed-do-marketplace-v2.md), #374, #375): só para conexão por OAuth com `feed.notify` e `webhook_endpoint` `https` na origem do `client_id`; envio só por `safePost`, depois da resposta e nunca dentro da requisição do painel; `connection_token` decifrado só dentro da chamada e fora da tela e do log; corpo só com ids e sem a chave do feed; a reserva da conexão no banco impede envio duplicado entre processos; a falha não perde mudança, e a marca d'água só avança com `2xx`; escrita nova nas tabelas do feed atualiza `updated_at` ou registra o aviso explícito e entra no registro do teste de cobertura; o `connection_token` da conexão desligada sai depois da tentativa do `connection.revoked`, e o de qualquer outra conexão revogada sai na mesma gravação do `revoked_at` (#383) ([§8.5](#feed-v2-e-aviso-de-mudança-adr-023)).
- [ ] Limite de requisições por credencial.
- [ ] Demandas (#28): leitura para fora do painel só por `listShareableDemands`, que exige a conexão ativa, a demanda ativa e a visibilidade `marketplace`, e nunca leva nome, contato, observações nem autor ([§8.8](#88-demandas-de-compra-ou-aluguel-28)).
- [ ] Feed dos portais (#174, #320): uma chave por portal, só na querystring, nunca guardada nem no log, revogável pela tela sem afetar os outros portais; até 10 portais, contados depois da trava; resposta 404 para chave errada ou trocada; leitura só por `listPortalOffers` e pendências por `offerIssues` ([§8.6](#86-feed-para-os-portais-174)).

**Agentes de IA ([ADR-018](../../docs/adr/adr-018-consultas-de-agentes-de-ia.md))**

- [ ] Acesso desligado por padrão; desligado, `/mcp` responde 404 ([§8.11](#811-consultas-de-agentes-de-ia-30)).
- [ ] Ferramenta só de leitura e só com o que o site mostra: ofertas por `listPublishedOffers({ agents: true })`, sem dados internos nem de terceiros. O teste-sentinela chama toda ferramenta.
- [ ] Mesma recusa para a oferta oculta, fora do ar e inexistente.

**Site de demonstração ([ADR-017](../../docs/adr/adr-017-site-de-demonstracao.md))**: só com `DEMO_MODE`. Operação no [handbook de infra](handbook-infra.md#8-site-de-demonstração).

- [ ] Rota nova de gravação (POST e outros métodos que não leem) entra em `DEMO_ALLOWED_WRITES` ou em `DEMO_CLOSED_WRITES` de [`src/demo/policy.ts`](../../src/demo/policy.ts), com o motivo; `test/demo-panel.test.ts` acusa a que faltar. Libere só o que não envia mensagem, não mexe no acesso de outra pessoa, não leva dados para fora e não chama serviço externo.
- [ ] `GET` que grava, gera arquivo, mostra segredo ou chama serviço externo entra em `DEMO_CLOSED_READS`, ou fica sem efeito porque a gravação que o alimenta está fechada.
- [ ] A entrada por perfil abre sessão só para as contas fixas de `src/demo/profiles.ts`, só com `DEMO_MODE`; sem ele, a rota é 404 e o endpoint recusa.
- [ ] Tabela nova com dado que o visitante cria sai na restauração (`RESTORED_TABLES` ou cascata); arquivo novo no armazenamento sai por `removeVisitorFiles`, que apaga toda chave que o pacote não usa.

**Comunicação com o projeto ([ADR-014](../../docs/adr/adr-014-novidades-e-estatisticas-da-instalacao.md))**: Novidades e estatísticas anônimas. Detalhes em [§8.10](#810-novidades-e-estatísticas-anônimas-da-instalação-adr-014).

- [ ] Feed das Novidades descartado inteiro sem assinatura Ed25519 válida sobre os bytes de `payload`, com `keyId` de uma chave pública do código; também descartado se for mais antigo que o guardado ou estiver vencido.
- [ ] Conteúdo das Novidades escapado antes de qualquer marcação: título em texto simples, texto só com o Markdown limitado (parágrafos, ênfase, listas, links), sem HTML, imagem nem `style`; `make xss` verde.
- [ ] Links das Novidades só `https`, sem usuário e senha, com prefixo da lista permitida de `trust.ts` e `rel="noopener noreferrer"`; item com link fora da lista é descartado.
- [ ] Busca das Novidades sem querystring acrescentada, cookie, `Authorization`, versão no `User-Agent` nem cabeçalho condicional; com `redirect: "error"`, tempo-limite e limite de tamanho. Teste confere a requisição.
- [ ] Nenhuma estatística sai sem a escolha "Informar" do dono, e o envio tem só os campos da lista fechada (schema com `additionalProperties: false`). Teste confere os dois.
- [ ] Log das duas tarefas sem o conteúdo do feed, sem o corpo enviado e sem o id da instalação.

---

## 8. Catálogo ([ADR-006](../../docs/adr/adr-006-modelo-do-catalogo.md))

Um **imóvel** (`properties`) descreve o bem; cada **oferta** (`offers`) traz finalidade, preço e estado de publicação. Um imóvel tem no máximo uma oferta por finalidade.

| Peça | Onde |
| --- | --- |
| Tipos, finalidades (`SHARED_PURPOSES`, as dos feeds), estados, precisão da localização, rótulos, preço (centavos ↔ texto, `formatOfferPrice`, `offerPriceLabel`), coordenadas, condições da oferta, custos mensais (`monthlyCosts`) e hospedagem da temporada (`SeasonalTerms`, `seasonalFacts`) | [`src/catalog/model.ts`](../../src/catalog/model.ts) |
| Schemas e validação dos formulários | [`src/catalog/forms.ts`](../../src/catalog/forms.ts) |
| Consultas e gravações (painel e site) | [`src/catalog/catalog.ts`](../../src/catalog/catalog.ts) |
| Telas do painel (`/painel/imoveis/*`) | [`src/routes/panel/catalog.tsx`](../../src/routes/panel/catalog.tsx) |
| Abas da edição do imóvel (`PROPERTY_TABS`, `propertyTabUrl`), Resumo e Preço e condições | [`src/views/property-tabs.tsx`](../../src/views/property-tabs.tsx) |
| Aviso de alterações não salvas (melhoria progressiva) | [`assets/edicao.js`](../../assets/edicao.js) |
| Catálogo público e busca (`/?finalidade=&tipo=&local=&financiamento=&animais=&bairro=&preco_min=&preco=&quartos=&vagas=&hospedes=&ordem=`) | [`src/routes/home.tsx`](../../src/routes/home.tsx) |
| Campos e resumo das características | [`src/views/catalog.tsx`](../../src/views/catalog.tsx) |
| Links de vídeo e tour 360° (validação, lista fechada, endereço do iframe) | [`src/catalog/media-links.ts`](../../src/catalog/media-links.ts) |
| Campos adicionais por tipo (`/painel/imoveis/campos`, só o dono): lista com `ItemList`, `/novo` e página do campo (#274) | [`src/routes/panel/attributes.tsx`](../../src/routes/panel/attributes.tsx) |
| Quem mantém cada imóvel (`canManageProperty`, `managedPropertiesFilter`) | [`src/catalog/access.ts`](../../src/catalog/access.ts) |
| UFs e municípios do IBGE (`listStates`, `listCities`, `findCity`), ligação dos imóveis antigos (`linkLegacyCities`) e pendentes (`pendingCityFilter`) | [`src/catalog/places.ts`](../../src/catalog/places.ts) |
| Lista de municípios que muda com a UF, com busca (melhoria progressiva) | [`assets/municipios.js`](../../assets/municipios.js) |
| Carga das listas do IBGE (`npm run ibge -- baixar` e `sql`) | [`scripts/ibge-localidades.ts`](../../scripts/ibge-localidades.ts) |
| Lista de bairros (`listNeighborhoods`, `findNeighborhood`, `createNeighborhood`...), ligação do texto antigo (`linkLegacyNeighborhoods`) e filtro das páginas (`neighborhoodOfferFilter`, `hasPublicNeighborhoods`) | [`src/catalog/neighborhoods.ts`](../../src/catalog/neighborhoods.ts) |
| Bairros com página e contagens (`listPublicNeighborhoods`, `findPublicNeighborhood`) | [`src/catalog/catalog.ts`](../../src/catalog/catalog.ts) |
| Tela da lista de bairros (`/painel/imoveis/bairros`, só o dono) | [`src/routes/panel/neighborhoods.tsx`](../../src/routes/panel/neighborhoods.tsx) |
| Páginas públicas `/bairros` e `/bairros/:slug` | [`src/routes/neighborhoods.tsx`](../../src/routes/neighborhoods.tsx) |

### Busca na lista do painel (#255)

`GET /painel/imoveis?q=` combina com `situacao`. `matchesSearch` ([`src/routes/panel/catalog.tsx`](../../src/routes/panel/catalog.tsx)) compara título, bairro, referência e código do anúncio sobre a lista que `managedPropertiesFilter` já limitou, sem `LIKE`.

- **Não faça:** inclua dados do proprietário na busca.

### Cadastro do rascunho (#253)

`/painel/imoveis/novo` pede só finalidade, tipo, preço, título, UF, município e bairro (opcional), com `DraftFields`, `DraftBody` e `parseDraft`. O imóvel nasce em rascunho e abre a aba Preço e condições, o primeiro passo depois do Resumo (#274). A precisão inicial é o bairro, se houver, ou o município.

- **Não faça:** acrescente campo ao cadastro; ponha na aba certa da edição. Nunca grave a precisão `reference` ou `point` sem escolha da pessoa.
- **Testes:** use `createListingByPanel` ([`test/auth-helpers.ts`](../../test/auth-helpers.ts)) para cadastrar e preencher as abas.

### Abas da edição (#251)

No fim de cada aba, `PropertySteps` mostra Anterior e Próximo (#274). São links; com alterações não salvas, `assets/edicao.js` envia antes o formulário marcado com `data-step`, com `?ir=<aba>` (`StepQuery`), e o servidor só aceita o nome de uma aba. Formulário novo numa aba: use `data-unsaved` e, se a rota aceita `?ir=`, `data-step`.

| Aba | Tela | Grava |
| --- | --- | --- |
| Resumo | `GET /painel/imoveis/:id` | publicação, disponibilidade e responsável, cada um no próprio POST |
| Preço e condições | `GET …/:id/preco?finalidade=sale\|rent` | `POST …/ofertas` (nova) e `POST …/ofertas/:offerId` (`updateOffer`) |
| Dados | `GET …/:id/dados` | `POST …/dados` (`parseDetails`, `updateDetails`), com os campos adicionais no mesmo envio |
| Fotos e vídeo | `GET …/:id/fotos` | as rotas de fotos e `POST …/midia` (`parseMedia`) |
| Localização | `GET …/:id/localizacao` | `POST …/localizacao` (`parseLocation`) |
| Proprietário | `GET …/:id/proprietario` | `POST …/proprietario` e o relatório |

- **Faça:** grave só os campos da aba. `updateProperty` recebe só as colunas enviadas; o schema de cada rota descarta os campos das outras abas.
- **Faça:** em erro, responda com `showTab(reply, id, aba, { form }, 400)`; em sucesso, redirecione para a mesma aba com `?aviso=`. Link para uma aba, só por `propertyTabUrl`, nunca por âncora.
- **Faça:** ponha `data-unsaved` no formulário novo de uma aba, para o aviso de alterações não salvas.
- **Não faça:** leia os dados do proprietário fora da aba Proprietário ([ADR-011](../../docs/adr/adr-011-dados-pessoais-de-terceiros.md)).

### Bairros e páginas por bairro (#176)

O bairro do imóvel vem da lista que o dono mantém (`neighborhoods`, por município). Regras e porquê no [ADR-006](../../docs/adr/adr-006-modelo-do-catalogo.md#atualização--bairro-padronizado-e-páginas-por-bairro-176).

- **Formulário:** o campo é `neighborhoodId` (vazio = sem bairro). A rota o lê com `readNeighborhoodField` e o passa a `parseLocation` (no cadastro, `parseDraft`), que confere se ele é do município escolhido; com o formulário aceito, `save()` devolve o id para gravar. A tela usa `NeighborhoodSelect`, com a lista em `places.neighborhoods` (`listNeighborhoods`).
- **Campo com erro:** `aria-invalid` já dá a borda vermelha no painel, e `FieldError` fica numa linha própria.
- **Bairro que falta (#274):** quem passa em `canCreateNeighborhoods` ([`src/catalog/access.ts`](../../src/catalog/access.ts)) escreve o nome em `newNeighborhood`; o servidor aproveita o igual ou cria. Para os outros papéis, o campo não aparece e é ignorado. Mude a regra só nessa função.
- **Gravar:** `PropertyInput.neighborhoodId`. Escolher um bairro apaga o texto antigo (`properties.neighborhood`); sem bairro, o texto fica e `linkLegacyNeighborhoods` o leva para a lista quando o imóvel tiver município. Não grave texto novo em `properties.neighborhood`.
- **Exibir:** o nome sai de `neighborhoods` (`propertyLocation` no painel, `listPublishedOffers` no site). `publicLocation` devolve `neighborhoodSlug` só junto do bairro autorizado; use-o para ligar à página do bairro (`neighborhoodPath`).
- **Páginas e contagens:** só por `listPublicNeighborhoods`/`findPublicNeighborhood` e `listPublishedListings({ neighborhoodSlug })`. Elas aplicam `neighborhoodOfferFilter`: oferta publicada, disponível e de imóvel com precisão que mostra o bairro (`NEIGHBORHOOD_PRECISIONS`). Nunca conte imóvel com precisão `city` num bairro: revelaria o bairro escondido.
- **Endereço:** o `slug` vem de `slugify` e tem até 100 caracteres (`NEIGHBORHOOD_SLUG_MAX`), o limite de parâmetro de rota do Fastify. Renomear muda o endereço, e o antigo fica em `neighborhood_slugs`.
- **Endereço antigo (#274):** rota pública nova com o `slug` do bairro tenta `currentNeighborhoodSlug` antes do 404 e redireciona com 301 e `no-cache`.
- **Unir (#274):** só por `mergeNeighborhoods`. Tabela nova que aponte para `neighborhoods` entra nessa transação, em `neighborhoodLinks` e nos textos de unir e excluir.
- **Município inicial (#274):** formulário novo do painel começa com `initialPlace`: o município do último imóvel da pessoa, depois a primeira cidade de atuação da Identidade.

### Lista de ajustes com página própria (#274)

Bairros é o modelo: a lista usa `ItemList` ([`src/views/item-list.tsx`](../../src/views/item-list.tsx)), com uma linha por item; criar e editar têm página própria; salvar volta à lista com `?aviso=salvo&item=<id>#item-<id>`, que abre na página do item e o marca.

- **Não faça:** ponha um formulário aberto para cada item da lista.

### CEP e subtipo (#174)

Regras e porquê no [ADR-006](../../docs/adr/adr-006-modelo-do-catalogo.md#atualização--cep-e-subtipo-174).

- **CEP:** campo `postalCode` do formulário, lido por `parsePostalCode` (8 dígitos, com ou sem hífen) e guardado sem hífen em `properties.postal_code`. Mostre-o no site só pelo que `publicLocation` devolve (a partir da precisão `reference`); nos portais, só por `listPortalOffers`, que o solta quando o anúncio mostra o bairro.
- **Subtipo:** campo `subtype`, vazio para o padrão do tipo. `parseProperty` recusa o subtipo de outro tipo (`isSubtypeOf`). Para ler o subtipo em vigor, use `effectiveSubtype(tipo, subtipo)`; não compare o código gravado direto. Um subtipo novo entra em `PROPERTY_SUBTYPES` e `PROPERTY_SUBTYPE_LABELS` (`model.ts`) e em `VRSYNC_KINDS` (`src/portals/vrsync.ts`), que o TypeScript obriga a completar.

### Custos e condições da oferta (#153)

Condomínio, IPTU e as condições (venda: financiamento, FGTS, permuta; aluguel: animais, mobiliado, seguro-fiança, caução; as duas: documentação em dia) são **colunas de `offers`**, não campos adicionais por tipo.

- **Formulário:** `parseTerms(body, finalidade)` em [`src/catalog/forms.ts`](../../src/catalog/forms.ts). Valores em reais no formato brasileiro, opcionais; as caixas de marcação chegam como `"1"`. Só as condições da finalidade são lidas, as outras viram `false`. `parseOffer` já inclui os custos.
- **Gravar:** `createListing` e `addOffer` recebem `terms` dentro de `OfferInput`; a oferta existente usa `updateOffer`, com o preço, pela rota `POST .../ofertas/:offerId`.
- **Exibir:** use `monthlyCosts` (total só no aluguel; `null` sem condomínio e sem IPTU, e então não se mostra o bloco) e `markedConditions`, que `listPublishedOffers` já entrega em `terms`. Não recalcule o total na tela nem o grave em coluna.
- **Nova condição:** acrescente o código à lista de `model.ts`, o rótulo, a coluna (migração com `DEFAULT false`) e a entrada de `termsFields` em `forms.ts`.

### Temporada (#241)

Regras e porquê no [ADR-006](../../docs/adr/adr-006-modelo-do-catalogo.md#atualização--temporada-241). A finalidade `seasonal` divide o imóvel com venda e aluguel; o preço é a diária "a partir de". O site não controla calendário, reservas nem pagamento.

- **Formulário:** `parseTerms(body, "seasonal")` lê a hospedagem (`maxGuests`, `minNights`, `cleaningFee`, `seasonalRules`) e descarta condomínio, IPTU e as condições que não são `acceptsPets`. `parseOffer(body, { draft: true })` aceita a temporada sem hóspedes: só o cadastro do rascunho usa essa opção.
- **Gravar:** `OfferInput.terms.seasonal` (`SeasonalTerms`); `termsColumns` deixa a hospedagem nula fora da temporada. Publicar só por `publishOffer`, que recusa a temporada sem `max_guests` e devolve `incomplete`.
- **Exibir:** a diária só com a unidade (`formatOfferPrice`) e, sozinha, com o "A partir de" (`offerPriceLabel`). No anúncio, `SeasonalNotice` e `StayBlock` ([`src/views/offer-card.tsx`](../../src/views/offer-card.tsx)); a hospedagem chega em `terms.seasonal` de `listPublishedOffers`. Textos de disponibilidade por finalidade em `availabilityTexts` ([`src/views/pending.tsx`](../../src/views/pending.tsx)).
- **Buscar:** `minGuests` (`?hospedes=`) só encontra temporada. A faixa de preço compara a diária só quando `purpose` ou `pricePurpose` é `seasonal`; sem isso, `priceRange` tira a temporada da faixa. Na ordem por preço sem finalidade, `listPublishedListings` põe os imóveis com a temporada em destaque depois dos demais. Os chips da faixa levam "/diária" quando a finalidade é a temporada (#364).
- **Agentes de IA:** recebem a temporada desde o contrato 1.1 (#364), com `priceUnit: "day"` e a hospedagem em `stay`; veja a [seção 8.11](#811-consultas-de-agentes-de-ia-30).
- **Não faça:** mostre a diária sem a unidade, some a diária a outro preço ou acrescente campo de data, calendário ou reserva. Não mande a temporada aos feeds do marketplace e dos portais: os contratos deles usam `SHARED_PURPOSES`.

### Escopo do corretor (#139)

O dono e o assistente mantêm todos os imóveis. O corretor mantém um imóvel se o **cadastrou** (`properties.created_by_user_id`) ou se a pessoa da Equipe ligada a ele (`team_members.user_id`) é a **responsável** (`properties.responsible_member_id`). A regra vale para tudo o que é do imóvel: ofertas, fotos, campos adicionais, localização e disponibilidade.

- **Checagem única:** `canManageProperty(ator, imóvel)` em [`src/catalog/access.ts`](../../src/catalog/access.ts). O hook `onRequest` de `catalogRoutes` a chama em toda rota com `:id`, antes de ler o corpo; o corretor recebe 404 para o imóvel alheio, para o inexistente e para um id fora do formato de UUID, sem revelar que ele existe. A checagem falha fechado: não a pule quando o id não parecer válido. Dono e assistente seguem para a rota, que trata o imóvel inexistente como antes.
- **Listas e contadores:** `listProperties(db, managedPropertiesFilter(ator))`, a mesma regra em SQL. Não filtre a lista em memória nem escreva outra condição.
- **Cadastro:** `createListing` recebe o autor (`ListingAuthor`); o corretor também vira o responsável. Ele não troca o responsável: o campo não aparece e a rota responde 403 (`denyBroker`). Não há exclusão de imóvel para ninguém.
- **Remoção do acesso:** `ON DELETE SET NULL` limpa o autor e a ligação com a Equipe; os imóveis e a pessoa continuam, e o responsável segue as regras de quando a pessoa é ocultada ou excluída.

**Campos adicionais** ([ADR-007](../../docs/adr/adr-007-campos-adicionais-por-tipo.md)): o dono define campos por tipo de imóvel em `property_attributes` (texto ou número, com unidade opcional); os valores ficam em `property_attribute_values`, um por imóvel e campo. Na aba Dados, cada campo se chama `campo_<id>`. Trocar o tipo do imóvel ignora os campos do tipo anterior, que continuam gravados.

### Faça / não faça

- **Faça:** toda rota nova do painel com o imóvel na URL fica dentro de `catalogRoutes` (ou de um plugin registrado por ele, como `photoRoutes`), para passar pela checagem do corretor. Acrescente a rota à lista de `test/broker.test.ts`, que falha se faltar alguma.
- **Faça:** leia ofertas para o site público só por `listPublishedOffers` ou por uma consulta nova em `src/catalog/catalog.ts` que mantenha `status = 'published'` e `available = true` e selecione só campos públicos.
- **Faça:** acrescente um tipo, finalidade ou estado em `model.ts`, com o rótulo. O banco guarda o código em `varchar` e não precisa de migração.
- **Faça:** guarde o município do imóvel só como `city_code`, um código da tabela `cities` (#163). O formulário envia `state` e `cityCode`; a rota lê o município com `findCity` e o passa a `parseLocation`, que confere se ele é da UF enviada. O nome e a UF exibidos vêm da tabela: no painel, por `propertyLocation`; no site, pelo `leftJoin` de `listPublishedOffers`. O texto em `properties.city` é só o de imóveis antigos ainda por confirmar (`pendingCityFilter`): mostre "Confirme o município" no painel e não o use para nada novo.
- **Faça:** formulário com UF e município usa `LocationFields` ou `CityFields` com `places` (as UFs e os municípios da UF de `values.state`, que começa na UF padrão do site, `identity.defaultState`). O botão `acao=municipios` remonta a tela com status 200, sem gravar; trate-o antes de validar o formulário.
- **Faça:** passe a localização por `publicLocation` antes de mandá-la ao site ou ao feed. O imóvel guarda município, bairro, referência e ponto, mas o anúncio mostra só até a precisão escolhida pelo corretor (`location_precision`). Uma consulta pública nunca devolve as colunas de localização cruas.
- **Faça:** para a busca e os cartões, use `listPublishedListings` (um item por imóvel, com todas as ofertas no ar e a da finalidade filtrada em `featured`, #74); para a página do imóvel, `findPublicListing` (devolve `"gone"` para responder 410). As duas partem de `listPublishedOffers`. As páginas do imóvel (200, 404 e 410, inclusive `/imoveis/:id/fotos`) saem com `Cache-Control: no-cache`, para o navegador não guardar um 410 de uma oferta que volta ao ar (#90).
- **Faça:** filtre a busca pública pelos parâmetros de `listPublishedOffers` (`purpose`, `type`, `locality`, `neighborhoodSlug`, `neighborhoodSlugs`, `minBedrooms`, `minParkingSpaces`, `minGuests`, `minPriceCents`, `maxPriceCents`, com `pricePurpose` quando `purpose` não restringe as linhas). O bairro (`?bairro=<slug>`, #176; repetido para mais de um, #235), como a localidade, só filtra depois do corte de precisão. A localidade é comparada com `matchesLocality` sobre a localização já cortada, sem acento nem maiúscula: município, bairro e, nos níveis `reference` e `point`, a referência. Buscar por um bairro ou uma referência que o anúncio não mostra não encontra a oferta.
- **Faça:** guarde preço em centavos (`priceCents`) e formate com `formatOfferPrice` (venda: total; aluguel: `/mês`; temporada: `/diária`) ou, para o preço sozinho, `offerPriceLabel` ("A partir de" na temporada).
- **Faça:** quando um formulário falhar, responda 400 com a página de novo, os valores digitados e as mensagens fixas de `forms.ts`.
- **Não faça:** mude o estado da oferta por outro caminho que não `publishOffer` e `withdrawOffer`. Editar preço ou dados do imóvel não muda o estado.
- **Faça:** registre a verificação de disponibilidade só por `publishOffer` (publicar ou republicar uma oferta disponível grava `availabilityCheckedAt`, #75) ou por `setOfferAvailability` (confirmar ou marcar indisponível). A oferta indisponível publicada mantém a data anterior.
- **Não faça:** apague imóveis ou ofertas. Retirar do site cobre o MVP.
- **Faça:** leve campos adicionais ao site só pelos que `listPublishedOffers` devolve em `attributes` (públicos, preenchidos e do tipo atual do imóvel).
- **Faça:** para o WhatsApp de um anúncio, use `offerWhatsapp(offer, identity.whatsapp)`: ele usa o corretor responsável (`offer.responsible`, só se visível no site) ou o WhatsApp do site (#71). Na página, o botão leva a `contactPath(offerId, origem)`, nunca direto ao `wa.me` ([§8.2](#82-estatísticas-dos-anúncios-154)).
- **Não faça:** acrescente colunas em `properties` para uma informação que só vale para um tipo. Use um campo adicional; se ele precisar de um formato novo, acrescente o código em `ATTRIBUTE_VALUE_TYPES` (`model.ts`).
- **Não faça:** mude o tipo do imóvel ou o formato de um campo existente, nem exclua um campo com valores.

---

## 8.1. Aparecer no Google (#152)

| Peça | Onde |
| --- | --- |
| `/sitemap.xml` e `/robots.txt` | [`src/routes/seo.ts`](../../src/routes/seo.ts), com a montagem em [`src/seo/sitemap.ts`](../../src/seo/sitemap.ts) |
| Título, descrição e JSON-LD da página do imóvel | [`src/seo/listing.ts`](../../src/seo/listing.ts) |
| Imóveis do mapa (`listSitemapListings`) | [`src/catalog/catalog.ts`](../../src/catalog/catalog.ts) |
| Título e descrição escritos pelo corretor | `seoTitle` e `seoDescription` em `properties` e no formulário do imóvel ([`forms.ts`](../../src/catalog/forms.ts)) |
| Tela `/painel/google` e o código do Search Console | [`src/routes/panel/google.tsx`](../../src/routes/panel/google.tsx) e `saveSearchConsoleCode` em [`src/site/settings.ts`](../../src/site/settings.ts) |

### Faça / não faça

- **Faça:** monte os dados estruturados e a descrição só de `PublicListing` (já cortado por `publicLocation`). Coordenada só sai com a precisão `point`; um teste confere que `city`, `neighborhood` e `reference` não levam nenhuma.
- **Faça:** mande o JSON-LD pelo `meta.jsonLd` do `Layout`, com `serializeJsonLd`. É um bloco `application/ld+json`: dado, não script, então a CSP só com `'self'` continua valendo. Nunca use `<script>` inline executável nem `'unsafe-inline'`.
- **Faça:** ao incluir uma página pública nova, acrescente-a ao mapa em `sitemapEntries` (as institucionais e a lista de bairros já entram por `sitePages()`; as páginas de bairro, por `listPublicNeighborhoods`). Página que responde 404 sem dados não pode estar no mapa.
- **Faça:** leia os imóveis do mapa por `listSitemapListings`, que mantém `status = 'published'` e `available = true`.
- **Não faça:** guarde o mapa em arquivo ou em cache: ele é montado a cada leitura, e quem sai do ar sai dele na hora.
- **Não faça:** emita a meta de verificação fora da página inicial sem filtros, nem grave o código sem passar por `parseSearchConsoleCode`.

---

## 8.2. Estatísticas dos anúncios (#154)

Regras e porquê no [ADR-010](../../docs/adr/adr-010-estatisticas-sem-rastrear-visitantes.md): só contadores agregados por oferta, dia (ou mês) e origem, sem nada de quem visitou.

| Peça | Onde |
| --- | --- |
| Origens (`TRAFFIC_SOURCES`, `trafficSource`), robôs (`isBot`), quem conta (`shouldCount`), dia (`localDay`), retenção e períodos (`periodRanges`), alertas | [`src/stats/model.ts`](../../src/stats/model.ts) |
| Gravação (`countEvent`), consolidação dos dias antigos (`rollupDailyStats`) e relatório (`loadStatsReport`) | [`src/stats/counters.ts`](../../src/stats/counters.ts) |
| Visualização em `/imoveis/:id` e clique em `/whatsapp/:offerId` (`contactPath`) | [`src/routes/listing.tsx`](../../src/routes/listing.tsx) |
| Tela `/painel/estatisticas` | [`src/routes/panel/stats.tsx`](../../src/routes/panel/stats.tsx) |
| Tabelas `offer_daily_stats` e `offer_monthly_stats` | [`src/db/schema.ts`](../../src/db/schema.ts) |

### Faça / não faça

- **Faça:** confirme a disponibilidade só por `setOfferAvailability` ou `publishOffer`: além de `offers.availability_checked_at`, eles gravam o dia em `offer_availability_checks` (uma linha por oferta e dia, `INSERT IGNORE`), que o relatório ao proprietário (#177) mostra.
- **Faça:** some um evento só por `countEvent`, depois de `shouldCount(request)`. É uma escrita (`INSERT … ON DUPLICATE KEY UPDATE`); envolva-a em `try/catch` e registre a falha no log sem dados da visita, para o contador nunca derrubar a página.
- **Faça:** calcule a origem com `trafficSource({ param: query.o, referer, siteHost })`. Uma origem nova entra em `TRAFFIC_SOURCES` com o rótulo, o teste e a tabela do ADR-010.
- **Faça:** um link novo para o anúncio vindo de fora (placa, ficha impressa, rede social) leva `?o=<origem>` com um valor da lista. Não acrescente outro parâmetro de rastreio.
- **Faça:** leia os números por `loadStatsReport` com o `managedPropertiesFilter` do ator: o corretor soma e vê só as próprias ofertas, inclusive nos totais.
- **Faça:** um período novo no painel cabe nos dias guardados (`STATS_DAILY_RETENTION_DAYS`) junto com o anterior, ou começa no primeiro dia de um mês para somar os totais mensais.
- **Não faça:** guarde IP, User-Agent, Referer, cookie, hora exata ou qualquer identificador do visitante, nem num campo "temporário", nem no log. Não grave cookie para contar.
- **Não faça:** conte por JavaScript, por script de terceiros ou por pixel. O clique é contado pela rota com redirecionamento, que funciona sem JavaScript.
- **Não faça:** leia a sessão do painel nas páginas públicas para decidir se conta: `shouldCount` olha só a presença do cookie.
- **Não faça:** some dias na tabela mensal por outro caminho que não `rollupDailyStats`: ela trava as linhas antes de somar, para nenhum dia contar duas vezes.

## 8.3. Pendências do Início e resumo semanal (#156)

O Início do painel lista o que fazer hoje, e quem quiser recebe toda segunda um resumo por e-mail com os números da semana e as mesmas pendências.

| Peça | Onde |
| --- | --- |
| Prazo, semana do resumo (`digestWeek`, `isDigestDue`, `digestRanges`) e padrão por papel | [`src/pending/model.ts`](../../src/pending/model.ts) |
| Grupos de pendências (`loadPending`, `PENDING_LOADERS`) e prazo em `app_settings` (`readStaleDays`) | [`src/pending/pending.ts`](../../src/pending/pending.ts) |
| Preferência, texto (`digestMessage`) e envio (`sendWeeklyDigests`, `WeeklyDigestScheduler`) | [`src/pending/digest.ts`](../../src/pending/digest.ts) |
| Lista no Início | [`src/views/pending.tsx`](../../src/views/pending.tsx) e [`src/routes/panel/index.tsx`](../../src/routes/panel/index.tsx) |
| "Receber o resumo semanal", de cada pessoa, em Minha conta (`DigestSection`), e prazo de reconfirmação, do dono, em E-mails e avisos (`StaleDaysSection`) (#254) | [`src/views/pending.tsx`](../../src/views/pending.tsx) |
| Tabela `weekly_digests` | [`src/db/schema.ts`](../../src/db/schema.ts) |

### Faça / não faça

- **Faça:** deixe no Início só as visitas de hoje (`listTodayVisits`), o "Deixe o site pronto" da instalação nova (`setupSteps`, só para o dono), avisos, pendências, números e Novidades, nesta ordem (#254, #274). Preferência da pessoa vai para Minha conta; ajuste do dono, para Configurações.
- **Faça:** ordene a pendência por quem espera há mais tempo, mostre até `PENDING_LIMIT` itens e leve aos outros com `MoreLink` (`/painel?ver=<grupo>`): "e mais N" é sempre um link (#274).
- **Faça:** o passo do "Deixe o site pronto" é conferido pelo estado do sistema (contato, imóvel, publicação, e-mail de envio), sem nada gravado, e a lista some com todos feitos. O telefone na visita de hoje vem de `contactPhones`, pela matriz do contato: quem só faz a visita em imóvel alheio não o recebe (#274).
- **Faça:** um tipo novo de pendência de oferta é um carregador a mais em `PENDING_LOADERS`, que recebe `scope` (o `managedPropertiesFilter` do ator) e devolve um `PendingGroup`. A tela e o resumo o mostram sem outra mudança; a ação da linha fica em `ItemAction`.
- **Faça:** contatos sem resposta (#166) e autorizações perto de vencer (#171) não são ofertas e seguem a matriz de acesso do próprio módulo (o corretor atribuído também vê o contato), então ficam fora de `PENDING_LOADERS`: o Início mostra os blocos `NewContactsPending` e `ExpiringAuthorizationsPending` dentro de `#pendencias`, soma as duas contagens na frase do topo e as passa em `others` ao `PendingList`, que só diz "Nenhuma pendência" quando tudo está zerado. O resumo semanal recebe `newContacts` (só a contagem, nunca nome ou telefone) e `authorizations` (título do imóvel e validade) pelas mesmas consultas, `countContacts` e `listExpiringAuthorizations`, com o ator da pessoa.
- **Faça:** a ação que resolve uma pendência de imóvel usa a rota do catálogo (dentro de `catalogRoutes`, com `canManageProperty`) e volta ao Início por um parâmetro fixo (`voltar=inicio`), nunca por um endereço vindo do formulário.
- **Faça:** envie o resumo só por `sendWeeklyDigests`, que reivindica a semana de cada pessoa em `weekly_digests` antes de mandar. É essa escrita condicional, e não a memória do processo, que impede o envio duplicado.
- **Faça:** nos testes, o disparo pelo acesso vem desligado (`createTestApp`); para testá-lo, passe `weeklyDigest: { clock }` e espere `app.weeklyDigest.idle()`.
- **Não faça:** ponha dado cadastrado (título do imóvel, nome) no assunto do e-mail nem mande HTML: o resumo é texto simples.
- **Não faça:** segure a resposta da requisição para mandar o resumo: o hook só dispara e não espera.

---

## 8.4. Ficha para imprimir e QR Code da placa (#155)

| Peça | Onde |
| --- | --- |
| Codificador de QR (`encodeQr`, `qrSvg`, `qrPng`) | [`src/print/qr.ts`](../../src/print/qr.ts) |
| Endereço do QR (`qrTarget`) e descrição da ficha (`flyerDescription`) | [`src/print/flyer.ts`](../../src/print/flyer.ts) |
| Página da ficha (`Ficha`) | [`src/views/ficha.tsx`](../../src/views/ficha.tsx), com [`assets/ficha.css`](../../assets/ficha.css) e [`assets/ficha.js`](../../assets/ficha.js) |
| Rotas `/painel/imoveis/:id/ofertas/:offerId/ficha`, `qr.png` e `qr.svg` | [`src/routes/panel/print.tsx`](../../src/routes/panel/print.tsx) |

### Faça / não faça

- **Faça:** monte o endereço do QR só por `qrTarget`: o anúncio com `o=qr` (valor da lista do [§8.2](#82-estatísticas-dos-anúncios-154)). O QR é gerado no servidor por `src/print/qr.ts`; nenhuma imagem de QR vem de serviço externo.
- **Faça:** alimente a ficha só com `PublicListing` (já cortado por `publicLocation`). O endereço exato e as coordenadas nunca entram nela.
- **Faça:** registre rota nova de impressão dentro de `catalogRoutes`, para herdar o hook de escopo do corretor, e acrescente-a à lista de `test/broker.test.ts`.
- **Faça:** mantenha a ficha em preto no branco, sem `style=` (CSP) e dentro de uma folha A4. Estilo novo vai em `assets/ficha.css`.
- **Não faça:** troque `src/print/qr.ts` por uma biblioteca sem checar a licença (ADR-005, `make license-check`) e sem registrá-la no `NOTICE`. O codificador próprio cobre as versões 1 a 10 em nível M (até 213 bytes); um endereço maior lança `RangeError`.
- **Não faça:** gere ficha ou QR de oferta que não esteja publicada e disponível.

---

## 8.5. Feed do marketplace (#27)

Regras e porquê no [ADR-004](../../docs/adr/adr-004-conexao-com-o-marketplace.md#atualização--implementação-do-lado-da-instalação-27). Contrato para quem consome em [`docs/api/`](../../docs/api/README.md). A forma de conectar muda com o [ADR-019](../../docs/adr/adr-019-conexao-a-marketplaces-por-oauth.md): vários marketplaces pelo OAuth 2.0, uma chave por origem ([abaixo](#conexões-a-marketplaces-adr-019)). O contrato do feed muda com o [ADR-023](../../docs/adr/adr-023-feed-do-marketplace-v2.md): feed v2 paginado, busca por ids e aviso de mudança ([abaixo](#feed-v2-e-aviso-de-mudança-adr-023)). A seleção única de ofertas deu lugar a uma por conexão, com o [ADR-024](../../docs/adr/adr-024-destinos-de-divulgacao.md) ([§8.12](#812-destinos-de-divulgação-adr-024)).

| Peça | Onde |
| --- | --- |
| Schemas do contrato (`FeedOffer`, `FeedAdvertiser`, `FeedPage`, `FeedLookup`, `FeedV2Error`), `FEED_V2_*` e o limite (#372; o v1 saiu na #373) | [`src/marketplace/contract.ts`](../../src/marketplace/contract.ts) |
| Conexões e chaves (`listConnections`, `hasActiveConnection`, `activateConnectionKey`, `createManualConnection`, `revokeConnection`, `adoptLegacyConnections`, `verifyToken`, `bearerToken`) | [`src/marketplace/credentials.ts`](../../src/marketplace/credentials.ts) |
| Início pelo painel (#333): endereço do marketplace (`marketplaceOrigin`), descoberta (`discoverMarketplace`, `checkDiscovery`), `connectUrl` e as mensagens de recusa (`discoveryRefusalMessage`) | [`src/marketplace/discovery.ts`](../../src/marketplace/discovery.ts) |
| Montagem do feed v2 (`loadFeedPage`, `loadFeedLookup`, `buildFeed`, `feedOffer`) | [`src/marketplace/feed.ts`](../../src/marketplace/feed.ts) |
| OpenAPI e exemplos (`feedV2OpenApi`, `FEED_V2_*_EXAMPLE`, `FEED_V2_ERROR_EXAMPLES` e `CHANGE_NOTICE_EXAMPLES`, #372); saída em `docs/api/` por `npm run feed:openapi` | [`src/marketplace/openapi.ts`](../../src/marketplace/openapi.ts) |
| Cursor da paginação (`encodeCursor`, `decodeCursor`): último id entregue, assinado por HMAC com chave derivada do `AUTH_SECRET` (#373) | [`src/marketplace/cursor.ts`](../../src/marketplace/cursor.ts) |
| Rotas `GET /api/marketplace/v2/offers` e `GET /api/marketplace/v2/offers/lookup` (#373) | [`src/routes/marketplace-feed.ts`](../../src/routes/marketplace-feed.ts) |
| Tela Portais e marketplaces (`/painel/destinos`, só o dono; [§8.12](#812-destinos-de-divulgação-adr-024)): lista das conexões (`ConnectionList`), conexão manual com nome e Desligar por conexão; a mesma lista na tela Usuários | [`src/routes/panel/marketplace.tsx`](../../src/routes/panel/marketplace.tsx) e [`src/routes/panel/users.tsx`](../../src/routes/panel/users.tsx) |
| Escolha das ofertas: na tela de cada conexão, e o ponto de partida em "Ofertas para destinos novos" (#400, [§8.12](#812-destinos-de-divulgação-adr-024)) | [`src/routes/panel/destination-offers.tsx`](../../src/routes/panel/destination-offers.tsx) e [`src/routes/panel/sharing.ts`](../../src/routes/panel/sharing.ts) |
| Tabela das conexões (`marketplaceConnections`, sobre `marketplace_credentials`), `marketplace_authorizations` e coluna `offers.share_on_marketplace` | [`src/db/schema.ts`](../../src/db/schema.ts) |
| Conversão da chave de antes da #331 em conexão migrada e limpeza do `connection_token` das conexões revogadas (`purgeRevokedConnectionTokens`, #383), a cada inicialização | `runMigrations` em [`src/db/migrate.ts`](../../src/db/migrate.ts) |
| Schemas do protocolo de conexão (`ClientMetadata`, `InstallationMetadata`, `ConnectionStatus`, `ChangeNotice`...), constantes e limites (inclusive os do aviso, `NOTICE_*`); JSON Schema em `docs/api/marketplace/` por `npm run marketplace:schema` | [`src/marketplace/protocol.ts`](../../src/marketplace/protocol.ts) |
| Documento do cliente (#323): busca (`loadClientMetadata`), conferência (`checkClientMetadata`: schema, versão, `client_id` idêntico, cliente público, origens, `redirect_uri` idêntico), escopo concedido (`grantedScope`) e mensagens da tela (`clientRefusalMessage`) | [`src/marketplace/client-metadata.ts`](../../src/marketplace/client-metadata.ts) |
| Servidor de autorização (#323): metadados (`installationMetadata`, `protectedResourceMetadata`), pedidos (`openAuthorization`, `findOpenAuthorization`, `denyAuthorization`), código (`issueAuthorizationCode`), troca (`exchangeAuthorizationCode`, `pkceMatches`) e revogação (`revokeByMarketplace`) | [`src/marketplace/authorization.ts`](../../src/marketplace/authorization.ts) |
| Rotas `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`, `/oauth/authorize` (GET e POST), `/oauth/token` e `/oauth/revoke`; tela de consentimento e recusas | [`src/routes/oauth.tsx`](../../src/routes/oauth.tsx) e [`src/views/marketplace-consent.tsx`](../../src/views/marketplace-consent.tsx) |
| Tabela dos pedidos de autorização (`marketplaceAuthorizations`, migração 0037) | [`src/db/schema.ts`](../../src/db/schema.ts) |
| Status da aprovação (#332): consulta e gravação (`refreshConnectionStatus`, `refreshDueStatuses`), o cliente HTTP (`statusFetcher`), as recusadas ou encerradas (`listEndedConnections`, `dismissEndedConnection`) e os textos da tela (`ageLabel`, `safeActionUrl`) | [`src/marketplace/status.ts`](../../src/marketplace/status.ts) |

### Faça / não faça

- **Faça:** leia as ofertas do feed só por `listPublishedOffers(db, { selection: { destinationId } })`, com o id da conexão dona da chave (`verifyToken`), que soma a seleção dela ([§8.12](#812-destinos-de-divulgação-adr-024)) ao filtro de publicada e disponível, tira a temporada (#241) e já corta a localização. `feedOffer` recebe só `SharedOffer` (venda ou aluguel).
- **Faça:** um campo novo no feed entra primeiro no schema de `contract.ts`, como opcional (`null` quando sem valor), sobe o MINOR de `FEED_V2_VERSION` e regenera o OpenAPI (`npm run feed:openapi`). O teste falha se o arquivo de `docs/api/` ficar diferente.
- **Faça:** ative uma chave só por `activateConnectionKey` (ou `createManualConnection`) e desligue só por `revokeConnection(db, id)`. A ativação toma a trava das conexões, confere o limite de 10 e troca a chave da conexão da mesma origem na mesma linha; revogar mexe só na conexão do id. Não há regra de chave única entre marketplaces (ADR-019). No copiar e colar, a chave em texto só existe na resposta do `POST /painel/marketplace/conectar`, que renderiza a página (o painel manda `no-store`). No OAuth, só existe na resposta do `/oauth/token`.
- **Faça:** para saber se o site está conectado (estatísticas, Novidades, demandas), use `hasActiveConnection`: qualquer conexão ativa conta.
- **Não faça:** renomeie ou apague colunas de `marketplace_credentials`: as chaves ativas são lidas pelo hash, e o feed não pode parar numa atualização. Coluna nova entra anulável ou com valor padrão.
- **Faça:** conte que voltar a uma versão anterior a uma migração exige restaurar o backup do banco ([guia de atualização](../../docs/guides/updating.md#se-algo-der-errado)); a volta sem o backup não é garantida. Na volta da versão das várias conexões (#331, #333) para a 0.7, por exemplo, a 0.7 só aceita chaves `ore_feed_`, e a migração 0039 apagou a tabela que o fluxo da #206 lia (#350). As conexões feitas depois do backup se perdem e precisam ser refeitas.
- **Não faça:** aceite a chave pela URL, grave-a no banco ou no log, nem a compare em texto: o banco guarda e consulta o SHA-256.
- **Não faça:** tire campo, troque o tipo ou o sentido de um campo no `/v2`. Mudança incompatível abre o `/v3`, servido ao lado do `/v2` se houver marketplace em produção (ADR-023 §1).
- **Não faça:** devolva no feed algo que o anúncio do site não mostra.
- **Faça:** declare as versões reduzidas de uma foto só por `reducedPhotoVariants` ([`src/media/variants.ts`](../../src/media/variants.ts)), que usa a mesma conta da geração (`variantSize`) e corta as larguras que ampliariam e as fotos acima de `VARIANT_MAX_PIXELS` (#387). Não monte o nome da variante à mão no feed.

### Conexões a marketplaces (ADR-019)

Regras e porquê no [ADR-019](../../docs/adr/adr-019-conexao-a-marketplaces-por-oauth.md); regra normativa em `marketplace_connections` do blueprint. A [especificação](../../docs/api/marketplace/README.md) é o contrato com o marketplace: o código segue o que ela diz, e uma mudança de comportamento muda a especificação no mesmo PR. As várias conexões, o limite, a migração e o prefixo novo vêm da #331, e o servidor de autorização, da #323; o status da aprovação, da #332 (`src/marketplace/status.ts`); o início pelo painel, da #333 (`src/marketplace/discovery.ts`); o fluxo da #206 saiu nela.

- **Faça:** confira todo documento que vem do marketplace (documento do cliente, descoberta, status) pelos schemas de [`src/marketplace/protocol.ts`](../../src/marketplace/protocol.ts) e, depois, as regras entre campos da especificação (`client_id` idêntico ao endereço, origens, `redirect_uri` idêntico). A resposta do status passa por `readConnectionStatus`, que descarta só um `action_url` inválido e mantém o resto: um `rejected` ou `ended` com link ruim ainda revoga a chave.
- **Faça:** busque esses documentos só por `https`, sem seguir redirecionamentos, com IP público conferido depois da resolução do DNS, prazo curto e tamanho limitado. Mostre o conteúdo como texto e os links só se forem `https`.
- **Faça:** emita a chave só no `/oauth/token`, por `exchangeAuthorizationCode`, que confere código, `code_verifier`, `client_id` e `redirect_uri`, consome o código num `UPDATE` condicional e ativa a chave com `activateConnectionKey` (`kind: "oauth"`, origem do `client_id` e o retrato do documento do cliente guardado no consentimento): ela troca a chave da conexão da mesma origem na mesma transação, assume a conexão migrada dessa origem e cifra o `connection_token`. Com `"limit"`, nada foi gravado.
- **Faça:** confira a sessão do dono antes de ler o pedido de autorização (o `onRequest` das rotas de `/oauth/authorize`): sem sessão, o `GET` vai à entrada e volta pelo `safeReturnTo`; a equipe recebe a recusa sem buscar o documento. O erro de `client_id` ou `redirect_uri` fica na tela; os outros voltam ao marketplace, sempre pela página de passagem (`sendExternalRedirect`), nunca por `303`, por causa do `form-action 'self'`.
- **Faça:** nos testes, passe `safeFetch` a `createTestApp()` para levar os endereços `https` de exemplo a um servidor local (por `safeFetchJson` com `localDoubles`), e use o `openid-client` com `customFetch` sobre o `app.inject` para fazer o papel do marketplace ([`test/marketplace-oauth.test.ts`](../../test/marketplace-oauth.test.ts)).
- **Faça:** um campo novo num documento do protocolo entra como opcional em `protocol.ts`, com o exemplo em `docs/api/marketplace/examples/` e o JSON Schema regenerado (`npm run marketplace:schema`). O teste falha se o arquivo de `docs/api/` ou o guia ficarem diferentes.
- **Faça:** consulte o status só por `refreshConnectionStatus` (ou `refreshDueStatuses`), que reserva a tentativa antes de chamar, decifra o `connection_token` só dentro da chamada, usa `safeFetchJson` e grava o resultado apenas se o token cifrado da linha ainda for o mesmo. Rejeitar ou encerrar revoga e apaga o `connection_token` na mesma gravação. Nos testes, o marketplace é um servidor local, com `safeFetch` levando o endereço `https` de exemplo a ele ([`test/marketplace-status.test.ts`](../../test/marketplace-status.test.ts)).
- **Faça:** mostre a `message` com `safe` (texto) e o link só depois de `safeActionUrl`, com `rel="noopener noreferrer"`.
- **Não faça:** consulte o status a cada abertura da tela sem o limite de 5 minutos, nem grave o resultado de uma falha: ela só atualiza `status_attempted_at`.
- **Faça:** comece a conexão pelo painel só por `POST /painel/marketplace/iniciar`: o endereço do marketplace vem do que o dono digita, nunca de variável de ambiente, e a descoberta passa por `discoverMarketplace` com `fetchDiscovery` (em produção, `safeFetchJson`). Nos testes, passe `safeFetch` a `createTestApp()` e sirva `/.well-known/imobiliaria-aberta` do servidor local ([`test/marketplace-start.test.ts`](../../test/marketplace-start.test.ts)).
- **Não faça:** use `MARKETPLACE_URL` em fluxo de marketplace (a variável, ou `IDENTITY_PROVIDER_URL` quando ela está vazia, só dá a origem da conexão da #206 na conversão de `runMigrations`), nem limite a instalação a uma chave ativa, nem reabra `feed_authorization_endpoint`, `feed_credential_endpoint` ou uma rota de retorno por redirecionamento.
- **Faça:** a conexão migrada (da #206 ou chave copiada) continua lendo o feed e mostra a sugestão de reconectar pelo marketplace (`ReconnectHint`); só o consentimento da #323 troca a chave dela.
- **Não faça:** registre no log o código, o `state`, o `code_verifier`, a chave ou o `connection_token`, nem mostre o `connection_token` na tela. A origem do marketplace pode ir para o log.
- **Não faça:** acrescente refresh token, expiração, outro fluxo OAuth ou valor de `status` sem emendar o ADR-019 e a versão do protocolo.

### Feed v2 e aviso de mudança (ADR-023)

Regras e porquê no [ADR-023](../../docs/adr/adr-023-feed-do-marketplace-v2.md); regra normativa em `marketplace_feed_v2` do blueprint. A especificação está no [guia do feed](../../docs/api/README.md), no [OpenAPI do v2](../../docs/api/marketplace-feed-v2.openapi.json) e em [Aviso de mudança](../../docs/api/marketplace/README.md#aviso-de-mudança). A #372 publicou o contrato, os schemas e os exemplos. As rotas e a retirada do v1 vieram na #373; o endereço do aviso, o despachante e a marca d'água, da #374; os avisos explícitos e a cobertura dos caminhos de escrita, da #375; e a tela, da #376.

| Peça | Onde |
| --- | --- |
| `webhook_endpoint` conferido na origem do `client_id` e guardado só com `feed.notify` (`AuthorizedClient.webhookEndpoint`) | [`src/marketplace/client-metadata.ts`](../../src/marketplace/client-metadata.ts) |
| Endereço e estado do aviso por conexão (`webhook_endpoint`, `notice_*`, migração 0043), recomeçados a cada consentimento por `activateConnectionKey` | [`src/db/schema.ts`](../../src/db/schema.ts), [`src/marketplace/credentials.ts`](../../src/marketplace/credentials.ts) |
| Pendência (`markNoticePending`), conteúdo (`changedOffersSince`, `buildChangeNotices`, `noticeEventId`), reserva e envio (`deliverNotices`, `dispatchNotices`, `noticeSender` sobre `safePost`) e o despachante (`NoticeDispatcher`) | [`src/marketplace/notices.ts`](../../src/marketplace/notices.ts) |
| Ligação: `touch` nos POST do painel que deram certo, `trigger` no `onResponse` e no `onReady`, rodadas em `backgroundTasks` | [`src/app.ts`](../../src/app.ts) |
| Marcações sem rede: pendência, ofertas que a data não registra (`recordOfferChanges`, `recordPropertyChanges`), `markCatalogReset` e `markAdvertiserChanged` | [`src/marketplace/notice-marks.ts`](../../src/marketplace/notice-marks.ts) |
| `connection.revoked` (`deliverRevocation`) e a limpeza de `feed_offer_changes` (`pruneOfferChanges`) | [`src/marketplace/notices.ts`](../../src/marketplace/notices.ts) |
| Testes com dublê local de marketplace | [`test/marketplace-notices.test.ts`](../../test/marketplace-notices.test.ts) |
| Último aviso entregue, última falha e pendência por conexão na tela Portais e marketplaces (#376); `noticeFailureLabel` mostra só um de três motivos fixos, nunca o código bruto nem o endereço | [`src/routes/panel/marketplace.tsx`](../../src/routes/panel/marketplace.tsx), [`src/marketplace/notices.ts`](../../src/marketplace/notices.ts) |
| Avisos explícitos e rede de segurança: varredura das escritas nas tabelas do feed e o registro de cada função | [`test/marketplace-notice-coverage.test.ts`](../../test/marketplace-notice-coverage.test.ts), [`test/feed-writers.ts`](../../test/feed-writers.ts) |

- **Faça:** sirva as duas rotas do v2 pelos schemas `FeedPage` e `FeedLookup` (o Fastify descarta o que não está neles) e monte cada oferta por `feedOffer`, sobre `listPublishedOffers` com a `selection` da conexão dona da chave: o filtro da página e da busca é um só (`loadFeedPage` e `loadFeedLookup` só acrescentam `orderById`, `afterOfferId`, `limit` ou `offerIds`).
- **Faça:** pagine por keyset sobre `offers.id` (`id > cursor`, ordem crescente, `limit + 1` linhas para saber se há próxima). Não use `OFFSET` nem a data da mudança: a garantia de "cada oferta exatamente uma vez" depende do `id`, que não muda.
- **Faça:** recuse com `400` em vez de ajustar: `limit` fora de 1 a 500 e `ids` vazio, acima de 100 ou fora do formato UUID são `invalid_request`; cursor fora do formato do contrato é `invalid_request`, e o que não confere (`decodeCursor` devolve `null`: adulterado, de outro formato ou de outro `AUTH_SECRET`) é `invalid_cursor`. Confira a chave antes de validar o pedido e de consultar o banco (401 primeiro). A chave só vem do cabeçalho, e as duas rotas dividem o balde de 60 pedidos por minuto da chave: um limitador só (`app.rateLimit`) no `onRequest` das duas, porque o `config.rateLimit` de cada rota teria um balde próprio.
- **Faça:** a escrita que muda o feed só marca pendência na conexão (#374, #375). O envio sai pelo despachante depois da resposta, nunca dentro da requisição do painel, e só por `safePost`, com o `connection_token` decifrado dentro da chamada e o corpo conferido por `ChangeNotice`.
- **Faça:** um tipo novo de aviso entra com uma capacidade nova em `KNOWN_CAPABILITIES`, o exemplo em `docs/api/marketplace/examples/`, o JSON Schema e o OpenAPI regenerados e a especificação no mesmo PR.
- **Não faça:** ponha dado de oferta, a chave do feed ou qualquer coisa além de `{version, eventId, type, offerIds?, occurredAt}` no aviso. Ele é uma pista: o marketplace busca tudo no feed.
- **Não faça:** mande aviso a conexão manual ou migrada, nem a conexão cujo último consentimento não trouxe `feed.notify` e o `webhook_endpoint` na origem do `client_id`.
- **Não faça:** avance a marca d'água antes de um `2xx` do marketplace, nem descarte mudanças pendentes depois de muitas falhas: as tentativas espaçam até 6 horas, mas continuam enquanto houver pendência.
- **Faça:** marque a pendência por `markNoticePending` (sem rede) e deixe o envio para o `NoticeDispatcher`. Ele reserva a conexão por UPDATE condicional antes de enviar e grava o resultado só com a reserva e o `connection_token` cifrado ainda iguais; nunca envie fora dessa reserva.
- **Faça:** num UPDATE que lê uma coluna que ele mesmo muda, confira a ordem das colunas na tabela: o MySQL e o MariaDB avaliam o SET da esquerda para a direita, e o Drizzle monta o SET na ordem das colunas (o prazo do aviso é calculado antes de `notice_pending_since` mudar).
- **Faça:** uma gravação nova no catálogo precisa mudar o `updated_at` da oferta ou do imóvel: é dele que sai o conteúdo do aviso (`changedOffersSince`). Mudou uma definição que vários imóveis mostram (bairro, campo adicional, pessoa da Equipe)? Toque o `updated_at` dos imóveis afetados na mesma transação.
- **Faça:** quando a gravação muda o feed sem mudar a data (apaga a oferta ou o imóvel, liga dado antigo sem tocar a data), chame `recordOfferChanges` ou `recordPropertyChanges` com os ids, na mesma transação. Eles valem para todas as conexões: a escolha das ofertas de uma conexão não passa por aqui, o aviso dela sai do `changed_at` da escolha (#398). Para muita coisa de uma vez (importação, migração), chame `markCatalogReset`, e não um aviso por oferta.
- **Faça:** registre a função nova no teste de cobertura ([`test/marketplace-notice-coverage.test.ts`](../../test/marketplace-notice-coverage.test.ts)) com um cenário. Ele varre `src/` atrás de escritas nas tabelas do feed e falha com a função que não está no registro.
- **Faça:** fora de um POST em `/painel` (migração, tarefa em segundo plano), a escrita marca a pendência por chamada explícita. As funções de `notice-marks.ts` já marcam; um `updated_at` gravado fora do painel precisa de `markNoticePending`.
- **Não faça:** apague o `connection_token` de uma conexão desligada pelo dono antes da tentativa do `connection.revoked`: `revokeConnection` grava `notice_revoke_at`, e o despachante apaga o token depois de tentar.
- **Faça:** todo caminho novo que grava `revoked_at` apaga o `connection_token` na mesma atualização (#383), como `endConnectionByMarketplace`, `revokeConnectionByTokenHash` e `refreshConnectionStatus`. A conexão encerrada não usa mais o token, e ele não deve ficar num dump ou backup do banco. A exceção é só a de cima, a do `connection.revoked` pendente.
- **Não faça:** limpe dados guardados com uma migração SQL só por limpeza: toda migração nova marca `catalog.reset` nas conexões com aviso (`runMigrations`). Use um passo idempotente em `runMigrations`, como `purgeRevokedConnectionTokens`.

---

## 8.6. Feed para os portais (#174)

Regras e porquê no [ADR-004](../../docs/adr/adr-004-conexao-com-o-marketplace.md#atualização--feed-para-os-portais-174). Guia para quem lê o feed e esquema em [`docs/api/vrsync/`](../../docs/api/vrsync/README.md). Cada portal tem o próprio endereço desde a #320 ([ADR-024 §2](../../docs/adr/adr-024-destinos-de-divulgacao.md#2-portais-uma-linha-por-portal-com-a-chave-trocada-na-mesma-linha)). Cada um recebe só as ofertas da seleção dele (#398, [§8.12](#812-destinos-de-divulgação-adr-024)).

| Peça | Onde |
| --- | --- |
| Portais e chaves (`createPortalKeys`: `list`, `add`, `rename`, `rotate`, `disable`, `verify`), `PORTAL_FEED_PATH`, `MAX_PORTALS` e o limite de leituras | [`src/portals/keys.ts`](../../src/portals/keys.ts) |
| Pendências (`offerIssues`, `siteIssues`), foto aceita (`portalPhotoKey`), classificação (`VRSYNC_KINDS`) e o XML (`buildVrsyncFeed`, `loadVrsyncFeed`) | [`src/portals/vrsync.ts`](../../src/portals/vrsync.ts) |
| Ofertas para os portais (`listPortalOffers`) | [`src/catalog/catalog.ts`](../../src/catalog/catalog.ts) |
| Rota `GET /feed/vrsync.xml?chave=` | [`src/routes/portal-feed.ts`](../../src/routes/portal-feed.ts) |
| Tela Portais e marketplaces (`/painel/destinos`, só o dono; [§8.12](#812-destinos-de-divulgação-adr-024)): a parte dos portais e as ações em `/painel/portais` | [`src/routes/panel/portals.tsx`](../../src/routes/panel/portals.tsx) |
| Esquema VRSync (XSD) validado nos testes | [`docs/api/vrsync/vrsync.xsd`](../../docs/api/vrsync/vrsync.xsd) |
| Tabela `portal_feed_keys` e colunas `offers.share_on_portals`, `properties.postal_code` e `properties.subtype` | [`src/db/schema.ts`](../../src/db/schema.ts) |

### Faça / não faça

- **Faça:** leia as ofertas dos portais só por `listPortalOffers` (com `portalId` no feed, o id que `verify` devolve), que parte de `listPublishedOffers`, tira a temporada (#241) e acrescenta só o CEP com o bairro autorizado, o subtipo em vigor, o nome da UF e os arquivos das fotos.
- **Faça:** uma regra nova do VRSync vira uma pendência em `offerIssues`, com mensagem fixa em linguagem do painel e a aba que a resolve (`ISSUE_TABS` em `portals.tsx`, lida por `portalIssuesOf` em `destination-offers.tsx`), e entra no XSD de `docs/api/vrsync/`. A tela e o feed usam a mesma função: nunca filtre o feed por outra regra.
- **Faça:** crie, troque e desligue um portal só por `add`, `rotate` e `disable`, que mexem em uma linha só. A chave sai do `key_id` pelo HMAC, e o `id` do portal não muda; não a grave no banco, não a escreva no log e não a mande para outra página (o feed responde com `Referrer-Policy: no-referrer`).
- **Faça:** escreva texto livre no XML por `cdata` e valores por `xmlEscape`, que tiram os caracteres que o XML 1.0 não aceita.
- **Não faça:** responda 401 ou uma mensagem diferente para a chave errada: o feed responde 404, como um endereço que não existe.
- **Não faça:** mande ao portal rua, número, referência ou coordenadas fora da precisão `point`, nem `0` em condomínio ou IPTU (o VRSync lê como isento).
- **Não faça:** acrescente ao XML um dado que o anúncio do site não mostra, além do CEP já registrado no ADR-004.

---

## 8.7. Exportação e importação (#25)

Regras e porquê no [ADR-012](../../docs/adr/adr-012-exportacao-e-importacao-dos-dados.md). Formato em [`docs/api/site-export/`](../../docs/api/site-export/README.md).

| Peça | Onde |
| --- | --- |
| Schemas do pacote (`ExportData`, `ExportManifest`...), `EXPORT_VERSION` e `exportJsonSchema` | [`src/portability/format.ts`](../../src/portability/format.ts) |
| ZIP em fluxo (`writeZip`) e leitura com limites (`ZipReader`) | [`src/portability/zip.ts`](../../src/portability/zip.ts) |
| Montagem do pacote (`exportEntries`) | [`src/portability/export.ts`](../../src/portability/export.ts) |
| Importação com relatório (`importArchive`, `ImportRejected`) | [`src/portability/import.ts`](../../src/portability/import.ts) |
| Tela `/painel/dados` (só o dono) | [`src/routes/panel/data.tsx`](../../src/routes/panel/data.tsx) |
| Envio para o disco (`uploadToDisk`, `saveToDisk`, `cleanUploads`) | [`src/routes/panel/upload.ts`](../../src/routes/panel/upload.ts) |

### Faça / não faça

- **Faça:** um campo novo entra primeiro em `format.ts`, como opcional, sobe o MINOR de `EXPORT_VERSION` e regenera o schema (`npm run export:schema`). O teste falha se o arquivo de `docs/api/site-export/` ficar diferente. A 1.5 trouxe a temporada e a hospedagem da oferta (#241); a oferta de temporada publicada sem hóspedes é pulada na importação.
- **Faça:** grave `EXPORT_FORMAT` (`imobiliaria-aberta/site-export`) e aceite na importação os `IMPORT_FORMATS`, que incluem o formato anterior à #327 (`open-real-estate/site-export`).
- **Faça:** valide cada registro importado com as regras do painel (`parseMember`, `parseSiteProfile`, limites de `forms.ts`) e pule o inválido com uma mensagem fixa no relatório, sem recusar o pacote.
- **Faça:** passe toda imagem do pacote por `sanitizeImage` e grave com `newStorageKey`; nunca use o nome da entrada como caminho.
- **Não faça:** exporte usuários, sessões, passkeys, segredos (e-mail de envio, chaves do marketplace e dos portais, chaves de envio e aparelhos dos avisos no celular), estatísticas nem dados de terceiros do [ADR-011](../../docs/adr/adr-011-dados-pessoais-de-terceiros.md) (contatos, visitas, alertas e proprietários).
- **Não faça:** apague ou sobrescreva dados na importação: o que já existe é pulado.
- **Não faça:** exporte os destinos ou a seleção de cada um. O pacote leva só o ponto de partida (`shareOnMarketplace` e `shareOnPortals`), e a importação o aplica também aos destinos que já existem ([§8.12](#812-destinos-de-divulgação-adr-024)).
- **Não faça:** extraia o ZIP para o disco; leia só as entradas esperadas, com limite.

---

## 8.8. Demandas de compra ou aluguel (#28)

Regras e porquê no [ADR-013](../../docs/adr/adr-013-demandas-de-compra-ou-aluguel.md).

| Peça | Onde |
| --- | --- |
| Estados, visibilidade, limites, `isShareable` e a projeção `shareableDemand` | [`src/demands/model.ts`](../../src/demands/model.ts) |
| Schema e validação do formulário (`DemandBody`, `parseDemand`, `demandValues`) | [`src/demands/forms.ts`](../../src/demands/forms.ts) |
| Consultas e gravações com o ator (`listDemands`, `findDemand`, `createDemand`, `updateDemand`, `setDemandStatus`), escopo (`managedDemandsFilter`, `canManageDemand`) e a saída `listShareableDemands` | [`src/demands/demands.ts`](../../src/demands/demands.ts) |
| Tela `/painel/demandas` (todos os papéis) | [`src/routes/panel/demands.tsx`](../../src/routes/panel/demands.tsx) |
| Tabela `demands` | [`src/db/schema.ts`](../../src/db/schema.ts) |

### Faça / não faça

- **Faça:** leia e grave demandas só pelas funções de `demands.ts`, sempre com o ator de `catalogActorOf(request)`. O corretor vê e muda só as que cadastrou; a de outro responde 404, como a inexistente.
- **Faça:** leve demandas para fora do painel (feed, marketplace, e-mail a terceiros) só por `listShareableDemands`. Um canal novo usa a `ShareableDemand` como está; um campo a mais na projeção é decisão de ADR. A demanda de temporada (#241) não sai: `shareableDemand` devolve `null`.
- **Faça:** compare demanda e oferta só por `offerMatches` ([`src/demands/matches.ts`](../../src/demands/matches.ts), #274), sobre `listPublishedOffers`: a página da demanda mostra o que o site já mostra, e o imóvel que esconde o bairro não aparece na demanda por bairro. Nada é enviado sozinho: o corretor toca em "Enviar".
- **Faça:** mude o estado só por `setDemandStatus`: encerrar grava `closedAt` e tira a demanda de qualquer compartilhamento.
- **Faça:** um campo novo da demanda entra em `parseDemand`, na coluna (migração) e, como opcional, em `ExportDemand` com o MINOR da exportação ([§8.7](#87-exportação-e-importação-25)).
- **Não faça:** mostre fora do painel o nome, o contato ou as observações do cliente, nem os grave no log.
- **Não faça:** mude o padrão da visibilidade (`private`) nem compartilhe demanda sem a conexão do marketplace ligada pelo dono.
- **Não faça:** exclua demandas: encerrar cobre o caso.

---

## 8.9. Divulgar nas redes (#172)

| Peça | Onde |
| --- | --- |
| Textos por canal (`shareTexts`), link curto (`shortLink`, `shortCode`) e dados das imagens (`shareImageData`) | [`src/share/texts.ts`](../../src/share/texts.ts) |
| Tela "Divulgar este imóvel" (`ShareContent`) | [`src/views/share.tsx`](../../src/views/share.tsx) |
| Rota `/painel/imoveis/:id/divulgar`, que também traz a ficha e o QR Code (#155) da oferta | [`src/routes/panel/share.tsx`](../../src/routes/panel/share.tsx) |
| Link curto `/i/<código>` e a consulta `findShortLinkProperty` | [`src/routes/listing.tsx`](../../src/routes/listing.tsx) e [`src/catalog/catalog.ts`](../../src/catalog/catalog.ts) |
| Abas, copiar, Web Share e imagens no canvas | [`assets/divulgar.js`](../../assets/divulgar.js) |

### Faça / não faça

- **Faça:** monte o link de cada canal só por `shortLink`, com a origem de `SHARE_CHANNEL_SOURCES` (valores da lista do [§8.2](#82-estatísticas-dos-anúncios-154)). O `/i/<código>` só repassa a origem e a finalidade e não conta nada: a visita conta na página do imóvel.
- **Faça:** alimente os textos e as imagens só com `PublicListing`. A referência e as coordenadas nunca entram no texto.
- **Faça:** monte as imagens no navegador, com a foto do próprio site (`/fotos`, mesma origem) e os dados em atributos `data-*`. Nada de script inline, imagem de terceiros nem processamento no servidor.
- **Não faça:** grave o texto editado: ele fica no navegador de quem divulga.
- **Não faça:** abra a tela ou o link curto para rascunho: a tela pede oferta publicada e disponível, e o link curto, imóvel já publicado.

---

## 8.10. Novidades e estatísticas anônimas da instalação ([ADR-014](../../docs/adr/adr-014-novidades-e-estatisticas-da-instalacao.md))

Novidades implementadas na #204; estatísticas anônimas na #205. Regras no blueprint (seções `news` e `install_stats`); para o dono, o guia [O que a instalação busca e envia](../../docs/guides/privacy.md); para quem publica o feed, o [guia do contrato](../../docs/api/news-feed/README.md); para quem recebe as estatísticas, o [guia do envio](../../docs/api/install-stats/README.md).

| Peça | Onde |
| --- | --- |
| Contrato do feed (schemas TypeBox) | [`src/news/contract.ts`](../../src/news/contract.ts) |
| Chaves públicas e prefixos de link permitidos | [`src/news/trust.ts`](../../src/news/trust.ts) |
| Busca, assinatura, feed guardado e disparo depois da resposta | [`src/news/fetch.ts`](../../src/news/fetch.ts) |
| Markdown limitado | [`src/news/markdown.ts`](../../src/news/markdown.ts) |
| Segmentação local e o que cada pessoa vê | [`src/news/audience.ts`](../../src/news/audience.ts), [`src/news/news.ts`](../../src/news/news.ts) |
| Marcas de lida (`news_reads`) | [`src/news/reads.ts`](../../src/news/reads.ts) |
| Cartão e faixa no Início, página `/painel/novidades` | [`src/routes/panel/index.tsx`](../../src/routes/panel/index.tsx), [`src/routes/panel/news.tsx`](../../src/routes/panel/news.tsx), [`src/views/news.tsx`](../../src/views/news.tsx) |
| Novidades da semana no resumo | [`src/pending/digest.ts`](../../src/pending/digest.ts) |
| Contrato das estatísticas (schema fechado, faixas) | [`src/install-stats/contract.ts`](../../src/install-stats/contract.ts) |
| Escolha do dono, id e chaves de `app_settings` | [`src/install-stats/consent.ts`](../../src/install-stats/consent.ts) |
| Coleta dos campos no momento do envio | [`src/install-stats/collect.ts`](../../src/install-stats/collect.ts) |
| Reivindicação da semana, envio e último envio | [`src/install-stats/send.ts`](../../src/install-stats/send.ts) |
| Passo final do `/instalar`, aviso único no Início e `/painel/estatisticas-anonimas` | [`src/routes/installer.tsx`](../../src/routes/installer.tsx), [`src/routes/panel/index.tsx`](../../src/routes/panel/index.tsx), [`src/routes/panel/install-stats.tsx`](../../src/routes/panel/install-stats.tsx), [`src/views/install-stats.tsx`](../../src/views/install-stats.tsx) |
| Contratos publicados | [`docs/api/news-feed/`](../../docs/api/news-feed/README.md) e [`docs/api/install-stats/`](../../docs/api/install-stats/README.md) (`npm run news:schema`, `npm run install-stats:schema`) |
| Variáveis | `NEWS_FEED_URL`, `STATS_URL` e `INSTALL_METHOD` em [`src/config.ts`](../../src/config.ts) |

### Faça / não faça

- **Faça:** confira a assinatura Ed25519 sobre os bytes de `payload` **antes** do parse, e só depois valide o schema, a versão, `generatedAt` e `expiresAt`. Qualquer falha descarta o feed inteiro e mantém o guardado, que deixa de aparecer quando passa do `expiresAt` dele.
- **Faça:** renderize o texto das Novidades só pelo renderizador do Markdown limitado, que escapa tudo antes de gerar as tags permitidas. Título é texto simples. Todo link passa pela lista de prefixos de `trust.ts`; item com link fora dela é descartado.
- **Faça:** aplique os filtros de público na instalação, com os dados dela; filtro desconhecido esconde o item.
- **Faça:** monte o envio das estatísticas só pelo schema do contrato, com `additionalProperties: false`, e calcule as faixas no momento do envio. Guarde o JSON enviado byte a byte para "Ver o que é enviado".
- **Faça:** dispare as duas tarefas no hook `onResponse`, sem segurar a resposta, com tempo-limite curto e nova tentativa só depois de uma hora; reivindique a semana das estatísticas no banco antes de enviar.
- **Não faça:** acrescente querystring, cookie, `Authorization`, versão no `User-Agent` ou cabeçalho condicional (`If-None-Match`, `If-Modified-Since`) na busca das Novidades.
- **Não faça:** leia o id das estatísticas, ou qualquer dado do site, no módulo das Novidades, nem use a busca delas para contar instalações.
- **Não faça:** acrescente um campo às estatísticas sem emendar a lista fechada do ADR-014. Domínio, nome, contatos, município e números exatos nunca entram.
- **Não faça:** envie estatística sem a escolha "Informar" do dono, nem leia o corpo da resposta do envio como instrução.
- **Não faça:** ponha a chave pública ou a lista de links em variável de ambiente: as duas ficam no código, revisadas como o resto.
- **Faça:** confira cada item à parte (`acceptItem`): o item fora do schema ou com link fora da lista sai sozinho, e o resto do feed vale. Revalide o feed guardado ao ler do banco, como a consulta de versões.
- **Faça:** mostre o texto pela variável `safeBody` de `renderNewsMarkdown`, nunca com `safe` desligado em outra string. O renderizador só gera `p`, `strong`, `em`, `ul`, `ol`, `li` e `a`.

---

## 8.11. Consultas de agentes de IA (#30)

Regras e porquê no [ADR-018](../../docs/adr/adr-018-consultas-de-agentes-de-ia.md). Contrato e exemplos em [`docs/api/agents/`](../../docs/api/agents/README.md).

| Peça | Onde |
| --- | --- |
| Ferramentas (`AGENT_TOOLS`), entradas, saídas e limites | [`src/agents/contract.ts`](../../src/agents/contract.ts) |
| Consultas (`runAgentTool`) | [`src/agents/queries.ts`](../../src/agents/queries.ts) |
| Protocolo MCP, versão atual e anteriores (`handleMcp`) | [`src/agents/mcp.ts`](../../src/agents/mcp.ts) |
| Acesso ligado ou desligado (`agents.enabled` em `app_settings`) | [`src/agents/settings.ts`](../../src/agents/settings.ts) |
| Rota `POST /mcp` | [`src/routes/agents.ts`](../../src/routes/agents.ts) |
| Tela `/painel/agentes` (só o dono), no item de menu "Google e Agentes de IA" | [`src/routes/panel/agents.tsx`](../../src/routes/panel/agents.tsx) |
| Coluna `offers.share_with_agents`, gravada por `saveAgentSharing`; a escolha usa `SharingForm` ([`src/views/sharing.tsx`](../../src/views/sharing.tsx)) | [`src/db/schema.ts`](../../src/db/schema.ts) e [`src/routes/panel/sharing.ts`](../../src/routes/panel/sharing.ts) |

### Faça / não faça

- **Faça:** leia as ofertas só por `listPublishedOffers(db, { agents: true })` e monte a saída a partir de `publicOfferData`. Desde o contrato 1.1 (#364), a temporada entra: toda oferta leva `priceUnit` (`total`, `month`, `day`), e `maxPrice` só compara a diária com `purpose: "seasonal"`.
- **Faça:** um campo novo entra em `contract.ts`, sobe o MINOR de `AGENT_CONTRACT_VERSION` e regenera o arquivo com `npm run agents:schema`. Copie campo a campo em `queries.ts`, sem espalhar o objeto do feed.
- **Faça:** recuse com `AgentQueryError` e mensagem fixa; ela volta ao agente como `isError`.
- **Não faça:** crie ferramenta que grave, ou que leia contatos, visitas, proprietários, demandas ou estatísticas. O endereço é público: isso pede autenticação e um ADR novo.
- **Não faça:** valide o corpo pelo schema do Fastify, que converte tipos e mudaria o `id` do JSON-RPC.
- **Não faça:** guarde quem consultou, nem conte a consulta como visita.

---

## 8.12. Destinos de divulgação (ADR-024)

Regras e porquê no [ADR-024](../../docs/adr/adr-024-destinos-de-divulgacao.md); regra normativa em `sharing_destinations` do blueprint. O épico está entregue: vários portais (#320), a seleção por destino nos dados, nos feeds e nos avisos (#398), a tela Portais e marketplaces (#321), o ponto de partida na exportação e na importação (#399) e a tela de cada destino (#400).

| Peça | Onde entra | Issue |
| --- | --- | --- |
| Vários portais: `name` e `key_id` em `portal_feed_keys`, limite de 10 e trava (`lockDestinations`) | [`src/portals/keys.ts`](../../src/portals/keys.ts), [`src/db/schema.ts`](../../src/db/schema.ts) | #320 (entregue) |
| Seleção por destino: tabela `destination_offers`, trava (`lockDestinations`), filtro (`Selection`, `inSelection`), cópia do ponto de partida (`seedSelection`), guarda e recuperação pela origem (`keepsSelection`, `forgetSelection`, `recoverSelection`, `selectionForOrigin`), a das ofertas importadas (`excludeImported`), a escolha de um destino (`chooseFor`) e o ponto de partida (`setStartingPoint`) | [`src/destinations/selection.ts`](../../src/destinations/selection.ts), chamado por [`src/marketplace/credentials.ts`](../../src/marketplace/credentials.ts), [`src/portals/keys.ts`](../../src/portals/keys.ts) e [`src/routes/panel/sharing.ts`](../../src/routes/panel/sharing.ts) | #398 (entregue) |
| Filtro por destino nos dois feeds e na contagem do consentimento | [`src/catalog/catalog.ts`](../../src/catalog/catalog.ts), [`src/marketplace/feed.ts`](../../src/marketplace/feed.ts), [`src/portals/vrsync.ts`](../../src/portals/vrsync.ts), [`src/routes/oauth.tsx`](../../src/routes/oauth.tsx) | #398 (entregue) |
| Aviso de mudança por conexão (`changedOffersSince`, `choicesChangedSince`) | [`src/marketplace/notices.ts`](../../src/marketplace/notices.ts) | #398 (entregue) |
| Testes da seleção: migração, feeds, reconexão, avisos, escolha por destino e ponto de partida | [`test/destination-selection.test.ts`](../../test/destination-selection.test.ts) | #398 e #400 (entregues) |
| Tela Portais e marketplaces (`/painel/destinos`): visão dos destinos (`listDestinations`), quantidade enviada (`excludedOffers`, `countVrsyncListings`), estado de cada um (`DestinationState`) e redirecionamento das telas antigas | [`src/routes/panel/destinations.tsx`](../../src/routes/panel/destinations.tsx), [`src/destinations/overview.ts`](../../src/destinations/overview.ts) e [`src/views/destination.tsx`](../../src/views/destination.tsx) | #321 (entregue) |
| Ponto de partida no pacote e na importação (`excludeImported`) | [`src/portability/`](../../src/portability/import.ts) | #399 (entregue) |
| Tela de cada destino (`/painel/destinos/:id`): contagem, filtro por situação, seleção em massa e pendências; "Ofertas para destinos novos" na tela principal; situação da oferta (`offerSituation`) e contagem (`countSent`) | [`src/routes/panel/destination-offers.tsx`](../../src/routes/panel/destination-offers.tsx), [`src/destinations/situation.ts`](../../src/destinations/situation.ts), [`src/views/offer-choice.tsx`](../../src/views/offer-choice.tsx) e [`src/routes/panel/sharing.ts`](../../src/routes/panel/sharing.ts) | #400 (entregue) |
| Em quais destinos a oferta está, na tela do imóvel, só para o dono (`destinationsOfOffers`) | [`src/destinations/overview.ts`](../../src/destinations/overview.ts) e [`src/views/property-tabs.tsx`](../../src/views/property-tabs.tsx) | #400 (entregue) |
| Testes das telas por destino | [`test/destination-screen.test.ts`](../../test/destination-screen.test.ts) | #400 (entregue) |

### Termos

| Termo | Significado |
| --- | --- |
| Destino | Marketplace conectado ou portal: cada lugar que lê um feed do site com credencial própria. |
| Seleção | As ofertas que vão a **um** destino. Só as exceções são gravadas: par sem linha em `destination_offers` vai. |
| Ponto de partida | As ofertas que entram nos destinos **novos** de um tipo: `share_on_marketplace` e `share_on_portals`. Não filtra feed. |
| Seleção guardada | A de um marketplace desligado que tem origem. Volta quando ele é reconectado. |

### Faça / não faça

- **Faça:** leia e grave `destination_offers` só por [`src/destinations/selection.ts`](../../src/destinations/selection.ts), e comece toda transação que liga ou desliga um destino ou muda a escolha por `lockDestinations`. Sem a trava, a escolha salva enquanto um destino nasce não chega a ele.
- **Faça:** filtre cada feed pela seleção do destino dono da chave, com `selection` em `listPublishedOffers`. A página, a busca por ids, o XML e a contagem do consentimento (`selectionForOrigin`) usam o mesmo filtro. Ele exige, na mesma consulta, que o destino continue ligado: a seleção some ao desligar, e uma leitura em andamento levaria o que o dono tirou.
- **Faça:** grave a seleção inicial na mesma transação que cria o destino (`seedSelection`, ou `recoverSelection` na reconexão da mesma origem). Como par sem linha vai ao destino, esquecer a cópia volta a divulgar o que o dono tirou.
- **Faça:** quem cria oferta já fora do ponto de partida (hoje, só a importação) chama `excludeImported` na mesma transação, depois de `lockDestinations`: os destinos que já existem, e a seleção guardada, não a conhecem.
- **Faça:** ao desligar, apague a seleção do portal e da conexão sem origem, e mantenha a do marketplace com origem, em **todos** os caminhos que gravam `revoked_at` (painel, `/oauth/revoke`, status `rejected` ou `ended`, reuso de código).
- **Faça:** atualize `changed_at` só na escolha que mudou. É dele que sai o aviso daquela conexão; uma gravação sem mudança avisaria à toa.
- **Faça:** registre em `test/marketplace-notice-coverage.test.ts` a função nova que grava `destination_offers`: a tabela entra na varredura.
- **Faça:** calcule a pendência e a contagem pelo formato do destino, com a mesma função que monta o feed. No VRSync, a unidade é o anúncio (`Listing`), não a oferta.
- **Faça:** registre a ação nova de um destino dentro de `destinationPanelRoutes`, que exige o dono, e volte para `/painel/destinos` (a escolha de ofertas volta para a tela do destino).
- **Faça:** grave a escolha de um destino só por `saveDestinationChoice`, que confere que ele continua ligado dentro da trava. O ponto de partida (`saveStartingPoint`) não muda destino que já existe. Não mude o redirecionamento de `/painel/marketplace?voltou=1`: ele faz parte do contrato publicado da conexão.
- **Não faça:** grave marcação ou desmarcação em `feed_offer_changes`: a mudança de uma conexão avisaria todas.
- **Não faça:** apague linhas de `marketplace_credentials` ou de `portal_feed_keys` ao desligar ou ao tirar da lista: `destination_offers` não tem chave estrangeira para elas, e a seleção guardada depende da conexão.
- **Não faça:** mude o XML VRSync, o contrato do feed v2, `features.portals` ou a versão da exportação por causa da seleção por destino.

---

## 9. Fotos ([ADR-002 §3](../../docs/adr/adr-002-stack-da-aplicacao.md#3-fotos))

As fotos pertencem ao **imóvel** (`property_photos`), não à oferta. A posição 1 é a **foto principal**; as demais formam a galeria, na ordem salva.

| Peça | Onde |
| --- | --- |
| Conferência do tipo pelo conteúdo e remoção de metadados | [`src/media/images.ts`](../../src/media/images.ts) |
| Interface de armazenamento e disco local (`MEDIA_DIR`) | [`src/media/storage.ts`](../../src/media/storage.ts) |
| Gravação, ordem, troca, exclusão e leitura pública | [`src/catalog/photos.ts`](../../src/catalog/photos.ts) |
| Telas e ações do painel (`/painel/imoveis/:id/fotos/*`) | [`src/routes/panel/photos.tsx`](../../src/routes/panel/photos.tsx) |
| Foto no site (`/fotos/:arquivo`) | [`src/routes/photos.ts`](../../src/routes/photos.ts) |
| Versões reduzidas (geração, nomes, exclusão) | [`src/media/variants.ts`](../../src/media/variants.ts) |
| Geração das versões em segundo plano depois de salvar (#388) | [`src/media/pregenerate.ts`](../../src/media/pregenerate.ts) |
| Endereços das versões para as views (`srcset`) | [`src/views/images.ts`](../../src/views/images.ts) |
| Fotos da equipe (`/painel/site/equipe/:id/foto`, `/equipe/fotos/:arquivo`) | [`src/routes/panel/team.tsx`](../../src/routes/panel/team.tsx), [`src/routes/team.tsx`](../../src/routes/team.tsx) e [`src/site/team.ts`](../../src/site/team.ts) |
| Logotipo e foto profissional (`/painel/site` e `/painel/site/canais`, `/identidade/:arquivo`) | [`src/routes/panel/site.tsx`](../../src/routes/panel/site.tsx), [`src/routes/identity.ts`](../../src/routes/identity.ts) e [`src/site/settings.ts`](../../src/site/settings.ts) |
| Redução no navegador antes do envio | [`assets/photos.js`](../../assets/photos.js) |
| Limites do multipart | [`src/routes/panel/index.tsx`](../../src/routes/panel/index.tsx) |

Fluxo de um envio: o navegador reduz cada foto (lado maior até 2048 px, JPEG) → o multipart lê os arquivos com os limites (10 MB, 10 por envio) → o CSRF é conferido → `sanitizeImage` confere cada arquivo e reescreve só os blocos de imagem → `addPhotos` grava os arquivos e as linhas (todas ou nenhuma, até 20 por imóvel) → a resposta sai, e `app.photoVariants` gera as versões reduzidas em segundo plano, uma foto por vez.

### Faça / não faça

- **Faça:** passe todo arquivo enviado por `sanitizeImage` antes de gravar. Ela decide o formato pelo conteúdo; o nome e o `Content-Type` enviados não contam.
- **Faça:** grave e leia arquivos só pela interface `MediaStorage`, com chaves de `newStorageKey`. Nunca monte caminho com dado do usuário.
- **Faça:** mude a galeria só pelas funções de `src/catalog/photos.ts`: elas travam o imóvel e renumeram as posições.
- **Faça:** mostre fotos no site só pelas URLs de `PublicPhoto` (`/fotos/:arquivo`). A rota pública aplica o mesmo filtro de `listPublishedOffers`.
- **Faça:** responda erro de envio com a aba Fotos e vídeo de novo e mensagens fixas por arquivo. O nome do arquivo só aparece escapado (`safe`).
- **Faça:** mostre fotos, logotipo e retrato pelas versões reduzidas: `responsivePhoto`, `logoImage` e `portraitImage` de `src/views/images.ts`, com `sizes` do espaço em que a imagem aparece. A variante é gerada na primeira leitura ([ADR-008 §8](../../docs/adr/adr-008-identidade-visual.md#8-versões-reduzidas-das-imagens-geradas-no-servidor)).
- **Faça:** num caminho novo que grave fotos de imóvel, passe `app.photoVariants` (`VariantPregenerator`) e chame `schedule` só depois que a transação confirmar a foto: as variantes saem em segundo plano, sem atrasar a resposta (#388).
- **Faça:** apague imagens só por `deleteWithVariants`, para não deixar variantes órfãs.
- **Faça:** para uma variante nova, acrescente o nome no conjunto de `src/media/variants.ts`; a rota já aceita o padrão do conjunto.
- **Não faça:** acrescente uma biblioteca nativa de imagem sem um ADR: o build da hospedagem compartilhada pode não ter os binários.
- **Não faça:** sirva fotos de dentro da pasta pública nem com o tipo enviado pelo navegador.
- **Não faça:** registre outro parser multipart no painel. O atual roda antes do hook de CSRF, para o token do formulário ser lido do corpo.

---

## 10. Testes

- Rode `make test`. O [`test/global-setup.ts`](../../test/global-setup.ts) aplica as migrações no banco de testes.
- Monte a aplicação com `createTestApp()` de [`test/helpers.ts`](../../test/helpers.ts) e use `app.inject()`.
- Toda rota nova tem teste do caso feliz e de um caso de erro. Rotas do painel também testam acesso sem sessão e, nas ações do dono, a recusa ao assistente e ao corretor.
- Para autenticação, use [`test/auth-helpers.ts`](../../test/auth-helpers.ts): `seedUsers()` cria dono e assistente, `seedBroker()` cria um corretor com uma pessoa nova na Equipe, `loginWithLink()` entra pelo link por e-mail e devolve os cookies, `browse()` faz a requisição com os cookies, `SoftAuthenticator` gera respostas WebAuthn reais, `registerPasskey()` cadastra uma passkey com a sessão do navegador simulado e `loginWithPasskey()` entra com ela. Para simular a instalação sem e-mail de envio, passe `{ emailConfigured: false }` a `createTestApp()`; para usar o envio real da configuração (por exemplo, produção sem `SMTP_*`), `{ configMailer: true }`. Depois de um pedido com e-mail, espere `await app.backgroundTasks.settled()` antes de olhar o `CapturingMailer`. Para testar o e-mail de envio do painel, passe `{ smtpTransport: transport.factory }` com um `CapturingTransport` (guarda as mensagens; `fail` simula a recusa do servidor) e, para conferir o log, `logStream` com `LOG_LEVEL: "info"`. O `createTestApp()` ignora as `SMTP_*` do ambiente; passe-as nas opções quando o teste precisar delas. Limpe o banco com `resetAuthData()` no `beforeEach` (nos testes do catálogo, chame `resetCatalogData()` antes; ele também apaga as fotos, os campos adicionais, as demandas, os contatos dos anúncios e as visitas).
- `createTestApp()` grava as fotos num diretório temporário (`config.MEDIA_DIR`). Imagens mínimas e metadados fictícios para enxertar ficam em [`test/fixtures/images.ts`](../../test/fixtures/images.ts); o corpo multipart de um envio é montado por `multipart()` de [`test/fixtures/multipart.ts`](../../test/fixtures/multipart.ts).
- Os arquivos de teste rodam um por vez, porque compartilham o banco de testes.
- Páginas públicas que contam visitas (#154): mande um User-Agent de navegador quando o teste conferir os contadores (veja [`test/stats.test.ts`](../../test/stats.test.ts)); robôs, `HEAD` e o cookie de sessão do painel não contam.
- Dados fictícios: "Imobiliária Exemplo", telefones e e-mails inventados. O município do imóvel é um código real da lista do IBGE (ex.: `2925303`, Porto Seguro – BA); no formulário, envie `state` e `cityCode`, e num `PropertyInput`, `cityCode` e `city: ""`.
- Antes de abrir PR, rode `make verify`.

---

## 11. Dados pessoais de terceiros ([ADR-011](../../docs/adr/adr-011-dados-pessoais-de-terceiros.md))

> *Implementado.* O caso do interessado existe desde a #166 (tabela `contacts`), com o e-mail opcional, a confirmação e o "Apagar meus dados" da #167, a atribuição ao corretor e o rodízio da #168 e as visitas da agenda da #169 (tabela `visits`). As etapas do funil e o motivo da perda vêm da #170, e o proprietário com a autorização de venda (tabela `property_owners`), da #171. O alerta de imóvel novo (tabelas `search_alerts` e `search_alert_notifications`) vem da #175, e o relatório ao proprietário por link privado (tabela `owner_report_links`, só contagens), da #177. O pedido do proprietário pelo site (tabela `owner_leads`) vem da #210.

O site guarda dados de três tipos de terceiro: o **interessado** que pede visita ou informação no anúncio, o **inscrito** num alerta de imóvel novo e o **proprietário**, que pede pelo site para anunciar ou já tem o imóvel captado. O dono da instalação é o controlador desses dados (LGPD).

| Caso | Tabela | Base legal | Prazo |
| --- | --- | --- | --- |
| Interessado | `contacts` (e `visits`) | consentimento | 6 meses depois do encerramento; aberto sem alteração por 6 meses também sai |
| Proprietário pelo site (#210) | `contacts` (tipo `owner`) e `owner_leads` | consentimento | o do interessado, se não virar imóvel; convertido, o do proprietário |
| Visita com nome avulso | `visits` | procedimentos preliminares a pedido do titular | nome sai 6 meses depois da data |
| Inscrito no alerta | `search_alerts` | consentimento, com confirmação por e-mail | não confirmado: 7 dias; confirmado: até o descadastro |
| Proprietário | `property_owners` (1:1 com o imóvel) | execução de contrato | enquanto o imóvel existir, ou até "Apagar dados do proprietário" |

| Peça | Onde |
| --- | --- |
| Vocabulário, texto e versão do consentimento, prazo e conferência do formulário | [`src/contacts/model.ts`](../../src/contacts/model.ts) |
| Gravação, repetição em 24 h, consultas do painel com a matriz de acesso, situação, anonimização e limpeza | [`src/contacts/contacts.ts`](../../src/contacts/contacts.ts) |
| Limpeza na inicialização e no máximo uma vez por hora (`app.retention`) | [`src/contacts/retention.ts`](../../src/contacts/retention.ts) |
| Campo isca, carimbo assinado e teto global | [`src/contacts/form-guard.ts`](../../src/contacts/form-guard.ts) |
| Origem da visita: a mesma lista fechada das estatísticas (`trafficSource`, `TRAFFIC_SOURCES`, ADR-010) | [`src/stats/model.ts`](../../src/stats/model.ts) |
| Formulário do anúncio e `POST /imoveis/:id/pedido` | [`src/views/contact-form.tsx`](../../src/views/contact-form.tsx) e [`src/routes/listing.tsx`](../../src/routes/listing.tsx) |
| Pedido do proprietário (#210): vocabulário, consentimento (`owner-lead-v1`) e conferência do formulário; gravação, repetição e `convertOwnerLead` | [`src/contacts/owner-lead.ts`](../../src/contacts/owner-lead.ts) e [`src/contacts/owner-leads.ts`](../../src/contacts/owner-leads.ts) |
| Pedido do proprietário: página `/anuncie-seu-imovel`, lista de municípios e e-mail de confirmação | [`src/routes/owner-lead.tsx`](../../src/routes/owner-lead.tsx), [`src/views/owner-lead-form.tsx`](../../src/views/owner-lead-form.tsx) e [`src/contacts/owner-lead-email.tsx`](../../src/contacts/owner-lead-email.tsx) |
| Pedido do proprietário: formulário, acesso, conversão, prazo e teste-sentinela | [`test/owner-lead.test.ts`](../../test/owner-lead.test.ts) |
| Moldura dos e-mails com a marca do site (`emailShell`, `EmailButton`) | [`src/contacts/email-shell.tsx`](../../src/contacts/email-shell.tsx) |
| Aviso de contato novo a quem atende (#232): destinatários, preferência por pessoa, mensagem sem dado do titular e envio; notificação no celular (#234) | [`src/contacts/new-contact-alert.tsx`](../../src/contacts/new-contact-alert.tsx), [`test/contact-alert.test.ts`](../../test/contact-alert.test.ts) e [`test/push.test.ts`](../../test/push.test.ts) |
| Contatos no painel (`/painel/contatos/*`), lista, quadro por etapa e a pendência do início | [`src/routes/panel/contacts.tsx`](../../src/routes/panel/contacts.tsx) e [`src/views/contacts.tsx`](../../src/views/contacts.tsx) |
| Etapas (#170): vocabulário, motivos da perda, `setContactStage` e `monthSummary` | [`src/contacts/model.ts`](../../src/contacts/model.ts) e [`src/contacts/contacts.ts`](../../src/contacts/contacts.ts) |
| Arrastar os cartões do quadro (melhoria progressiva) | [`assets/etapas.js`](../../assets/etapas.js) |
| E-mail de confirmação do pedido (assunto, texto e HTML com a marca do site) e quem retorna | [`src/contacts/confirmation.tsx`](../../src/contacts/confirmation.tsx) e [`src/contacts/notify.ts`](../../src/contacts/notify.ts) |
| Imóveis parecidos (mesma finalidade e tipo, preço a até 30%) | [`src/catalog/similar.ts`](../../src/catalog/similar.ts) |
| Token HMAC dos links por e-mail (`contact-erase`, `alert-confirm`, `alert-cancel`) | [`src/contacts/link-token.ts`](../../src/contacts/link-token.ts) |
| Alerta (#175): critérios, texto e versão do consentimento (`alert-v1`), prazo e conferência do formulário | [`src/alerts/model.ts`](../../src/alerts/model.ts) |
| Alerta: gravação serializada pela trava `alerts.intake_lock` (sem alerta duplicado), limite de uma confirmação por endereço em 24 h, confirmação, descadastro, limpeza e reivindicação dos avisos | [`src/alerts/alerts.ts`](../../src/alerts/alerts.ts) |
| Alerta: e-mails de confirmação e de aviso, com `List-Unsubscribe` (RFC 8058) | [`src/alerts/emails.tsx`](../../src/alerts/emails.tsx) |
| Alerta: links, envio da confirmação, rodada de avisos (`dispatchAlerts`) e disparo sem fila (`app.alertDispatcher`) | [`src/alerts/notify.ts`](../../src/alerts/notify.ts) |
| Bloco do alerta na busca sem resultado e rotas `POST /alertas`, `/alertas/confirmar` e `/alertas/cancelar` | [`src/views/alert-form.tsx`](../../src/views/alert-form.tsx), [`src/routes/home.tsx`](../../src/routes/home.tsx) e [`src/routes/alerts.tsx`](../../src/routes/alerts.tsx) |
| "Apagar meus dados" (`GET`/`POST /privacidade/apagar`) | [`src/routes/erasure.tsx`](../../src/routes/erasure.tsx) |
| Quem recebe o pedido (#168): atribuição, fila do rodízio, trava dos pedidos e contagem do mês | [`src/contacts/distribution.ts`](../../src/contacts/distribution.ts) |
| Tela Configurações › Distribuição de contatos (`/painel/site/contatos`, só o dono) | [`src/routes/panel/distribution.tsx`](../../src/routes/panel/distribution.tsx) |
| Envio depois da resposta (`app.backgroundTasks`) | [`src/contacts/background.ts`](../../src/contacts/background.ts) |
| Aviso de privacidade (`/privacidade`) | [`src/routes/privacy.tsx`](../../src/routes/privacy.tsx) |
| Agenda de visitas (`/painel/agenda/*`): de hoje em diante, marcar (`/nova`), remarcar (`/:id/remarcar`), situação e retorno | [`src/routes/panel/agenda.tsx`](../../src/routes/panel/agenda.tsx) e [`src/views/agenda.tsx`](../../src/views/agenda.tsx) |
| Visitas: matriz de acesso, conflito de horário, nome do interessado no prazo e limpeza do nome avulso | [`src/agenda/visits.ts`](../../src/agenda/visits.ts) |
| Dia e hora de Brasília, situações e formulário da visita | [`src/agenda/model.ts`](../../src/agenda/model.ts) |
| Arquivo iCalendar (escape, dobra de linha, UTC) | [`src/agenda/ical.ts`](../../src/agenda/ical.ts) |
| Assinatura no celular (`/agenda.ics?chave=`) e a chave por usuário | [`src/routes/calendar.ts`](../../src/routes/calendar.ts) e [`src/agenda/feeds.ts`](../../src/agenda/feeds.ts) |
| Convite da visita por e-mail, com o `.ics` | [`src/agenda/invite.tsx`](../../src/agenda/invite.tsx) |
| Proprietário e autorização de venda (#171): vocabulário, conferência do formulário, dias até a validade e selo | [`src/owners/model.ts`](../../src/owners/model.ts) |
| Proprietário: matriz de acesso, gravar, "Apagar dados do proprietário" e a consulta das pendências | [`src/owners/owners.ts`](../../src/owners/owners.ts) |
| Aba Proprietário do imóvel (`GET` e `POST /painel/imoveis/:id/proprietario`, `GET`/`POST …/apagar`) e a pendência do início | [`src/routes/panel/owner.tsx`](../../src/routes/panel/owner.tsx) e [`src/views/owner.tsx`](../../src/views/owner.tsx) |
| Teste-sentinela, prazos e matriz de acesso | [`test/contacts.test.ts`](../../test/contacts.test.ts) e [`test/agenda.test.ts`](../../test/agenda.test.ts) |
| Etapas, motivo da perda, quadro e resumo do mês | [`test/stages.test.ts`](../../test/stages.test.ts) |
| Proprietário, autorização, pendência de vencimento e teste-sentinela | [`test/owners.test.ts`](../../test/owners.test.ts) |
| Relatório ao proprietário (#177): link com chave por imóvel (`renewReportLink`, `revokeReportLink`, `readReportLink`, `findReportLink`) e conteúdo só com contagens (`buildOwnerReport`) | [`src/owners/report.ts`](../../src/owners/report.ts) |
| Relatório: botão, link, atalhos de envio e revogação na aba Proprietário (`POST …/proprietario/relatorio`, `GET`/`POST …/relatorio/revogar`) | [`src/routes/panel/owner.tsx`](../../src/routes/panel/owner.tsx) e [`src/views/owner.tsx`](../../src/views/owner.tsx) |
| Relatório: página pública `GET /relatorio?chave=` | [`src/routes/owner-report.tsx`](../../src/routes/owner-report.tsx) e [`src/views/owner-report.tsx`](../../src/views/owner-report.tsx) |
| Relatório: link, validade, revogação, números e teste-sentinela | [`test/owner-report.test.ts`](../../test/owner-report.test.ts) |
| Alerta: busca por preço, inscrição, dupla adesão, avisos sem repetir, descadastro, prazos e teste-sentinela | [`test/alerts.test.ts`](../../test/alerts.test.ts) |

- A rota com o contato na URL carrega o registro por `findContact(db, ator, id)`, que já aplica a matriz e esconde o apagado e o vencido. `null` responde o 404 da tela; não carregue o contato por outro caminho.
- Os testes montam a aplicação com a limpeza desligada (`createTestApp` passa `retention: false`) e chamam `purgeExpiredContacts(db, agora)` com o relógio que precisarem. Para enviar o formulário, gere o carimbo com `signFormStamp(config.AUTH_SECRET, data)` recuado alguns segundos.

### Faça / não faça

- **Faça:** mude a etapa do contato só por `setContactStage` (#170). As etapas são `new`, `talking`, `visit_scheduled`, `proposal`, `closed` (Fechado) e `lost` (Perdido); `lost` exige um dos cinco motivos de `LOST_REASONS` (`price`, `sold`, `gave_up`, `other_broker`, `no_reply`) e sem ele nada muda. Fechado e perdido iniciam o prazo de 6 meses (`closedAt`); reabrir limpa o prazo e o motivo. A visita marcada na agenda passa o contato Novo ou Em conversa a `visit_scheduled` (`createVisit`). Etapa nova entra em `CONTACT_STATUSES`, com rótulo, chip, aba, coluna e `nextStep`.
- **Faça:** registre a resposta pelo "Responder no WhatsApp" (#274): `POST /painel/contatos/:id/responder` passa de Novo para Em conversa (`setContactStage` com `from`) e leva a `GET …/whatsapp`, a página de passagem com o cabeçalho `Refresh`, porque o `form-action` da CSP é só `'self'`. `assets/responder.js` só troca o botão por um link direto e envia o mesmo POST. Na volta, o contato oferece "Desfazer" (`POST …/desfazer`), lembrado por um cookie de 15 minutos só com o id do contato.
- **Faça:** ao fechar, ofereça "Tirar do site" só com `canManageProperty` e a oferta no ar, pelo POST `indisponivel` do catálogo, que confere o acesso de novo.
- **Faça:** busque por dado de cliente (nome, telefone) com `PrivateSearch`, de [`src/views/panel-search.tsx`](../../src/views/panel-search.tsx), e `sealSearchTerm` (#274): o termo chega por POST e vai para a URL cifrado e preso ao usuário, porque a hospedagem registra o endereço das páginas.
- **Não faça:** ponha nome, telefone ou e-mail de cliente em `?q=` nem registre o termo da busca no log.
- **Faça:** ofereça a mudança de etapa por botões (`StageButtons`), num formulário POST para `/painel/contatos/:id/etapa` (teclado, sem JavaScript); "Perdido" abre `?etapa=lost`, com um botão por motivo. O arrastar do quadro (`assets/etapas.js`) só acrescenta o atalho, envia o token no cabeçalho `x-csrf-token` e, ao soltar em Perdido, abre a página para o motivo. O próximo passo sugerido (`nextStep`) é só texto: sem tarefa, meta nem automação.
- **Faça:** o resumo do mês (`monthSummary`) e os totais do quadro devolvem só contagens, pela mesma matriz de acesso do painel, no mês de Brasília. O contato apagado continua contado: a linha mantém etapa e motivo, e o aberto apagado ou vencido vira `lost` por `no_reply`.
- **Faça:** guarde só os campos da tabela do [ADR §1](../../docs/adr/adr-011-dados-pessoais-de-terceiros.md#1-o-que-cada-caso-guarda-para-quê-e-com-qual-base). Campo de texto livre leva a orientação "Não anote documentos, dados bancários nem informações de saúde, religião ou política".
- **Faça:** grave o consentimento com a versão do texto (`contact-v1`, `alert-v1`) e o momento. Texto novo é versão nova; não reescreva a versão das linhas antigas.
- **Faça:** confira o acesso no servidor, falhando fechado. Contatos e visitas: dono e assistente veem todos; o corretor, os de imóveis que `canManageProperty` libera e os atribuídos a ele. Alertas: só dono e assistente. Proprietário: dono, assistente e corretor com `canManageProperty`.
- **Faça:** leia e grave o proprietário só por `findOwner`, `saveOwner` e `eraseOwner` (`src/owners/owners.ts`): cada uma confere `canManageProperty` e falha fechado (imóvel inexistente ou alheio devolve `null`, `"not-found"` ou `false`). As rotas ficam dentro do plugin do catálogo, cujo hook já responde o 404 comum ao corretor sem acesso. Nenhum outro módulo importa `propertyOwners`: o teste confere isso, e a consulta pública nunca junta a tabela.
- **Faça:** converta o pedido do proprietário (#210) só por `convertOwnerLead`. Ele trava o contato, cria o imóvel com o bairro e a oferta conferidos em `GET /painel/contatos/:id/converter` (#274; sem preço, nasce sem oferta), grava o titular por `insertOwner` e anonimiza o contato, tudo numa transação. Não copie o titular para `property_owners` por outro caminho: ele ficaria em dois lugares, com dois prazos.
- **Faça:** trate `contact.propertyId` como opcional: o contato de captação não tem imóvel, e `contact.lead` traz o imóvel descrito. Consulta nova dos contatos usa `leftJoin` com `offers` e `properties`; o que exige imóvel (agenda) filtra com `isListingContact`.
- **Não faça:** ponha o bairro ou a mensagem do pedido do proprietário no e-mail de confirmação: é texto livre, e o endereço pode ser de um terceiro.
- **Faça:** trate a autorização como opcional. Sem tipo, início, validade e comissão ficam `null`; com o tipo, início e validade são obrigatórios e a validade não vem antes do início. As datas são dias de calendário de Brasília (`date`, sem hora); `daysUntil` e o selo (`expiryBadge`) contam a partir de `dateToBrasilia(agora).day`.
- **Faça:** alimente as pendências do início por `listExpiringAuthorizations` (aviso ligado, validade em até `EXPIRY_NOTICE_DAYS` = 15 dias, a vencida também, pela matriz de acesso). A pendência mostra só o título do imóvel e a validade, nunca o nome nem o telefone do proprietário. O resumo semanal (#156, `sendWeeklyDigests`) reaproveita a mesma consulta.
- **Faça:** apague pelo módulo de dados de terceiros, nunca com `DELETE` solto: apagar um contato anonimiza a linha numa transação (some nome, telefone, e-mail, mensagem, texto livre e o nome nas visitas; ficam oferta, corretor, tipo, origem, etapa, motivo e os dias de chegada e de encerramento, sem hora). Alerta e proprietário saem de vez.
- **Faça:** filtre o vencido em toda consulta do painel e deixe a remoção com a função de limpeza idempotente (inicialização e no máximo uma vez por hora, disparada por requisição; a tarefa da #156 só a chama).
- **Faça:** monte link por e-mail com id e token HMAC-SHA256 (chave HKDF do `AUTH_SECRET`, finalidade `contact-erase`, `alert-confirm` ou `alert-cancel`) na querystring. Derive a chave por `deriveKey` de [`src/auth/derived-keys.ts`](../../src/auth/derived-keys.ts) e confira com `acceptedKeys`, que inclui a chave do salt anterior à #327 ([ADR-015](../../docs/adr/adr-015-identidade-do-projeto.md#troca-dos-identificadores-antigos-327)). O GET responde uma página de confirmação sem dado pessoal, com `noindex` e `Cache-Control: no-store`; só o POST age. Link inválido ou já usado cai na mesma página neutra.
- **Faça:** no formulário público, além do CSRF e do `config.rateLimit`, use o campo isca (preenchido: resposta de sucesso, nada gravado), o carimbo de horário assinado (menos de 3 s, mais de 24 h ou assinatura inválida: a página volta com os dados e a mensagem fixa) e o teto global por hora, que troca o formulário pelo link do WhatsApp.
- **Faça:** no e-mail ao interessado (#167), reserve o envio com `claimConfirmation` (no máximo um por endereço a cada 24 h), monte o link com `eraseLink`, envie por `app.backgroundTasks.run` (a resposta não espera o SMTP) e, na falha, devolva a reserva e registre só o código. Sem e-mail de envio configurado (`app.mailer.isConfigured()`), nada é reservado nem enviado e o pedido já está gravado. O corpo é fixo, sem IA, e diz que não foi escrito pelo corretor.
- **Faça:** na assinatura da agenda (`/agenda.ics?chave=`), mostre só as visitas do usuário, de 30 dias atrás a 180 à frente, com o primeiro nome do interessado, o imóvel, a referência e a `publicLocation`. A chave é guardada como hash SHA-256 e cifrada com `encryptSecret` (`calendar_feeds`, uma linha por usuário, apagada em cascata com o acesso); "Trocar endereço" revoga na hora.
- **Faça:** carregue a visita da URL por `findVisit(db, ator, id)`, que aplica a matriz (o corretor vê as visitas dos imóveis que mantém e as que ele faz) e responde `null` para alheia e inexistente. Antes de gravar, passe o formulário por `parseVisitForm` e `checkVisitDraft`: o corretor marca só para si, em imóvel que mantém ou no imóvel de um pedido que ele vê.
- **Faça:** na página da visita (#274), mostre o telefone só com o contato lido por `findContact` e o local só por `findVisitPlace`: completo para quem mantém o imóvel, o do anúncio para quem só faz a visita. "Como chegar" exige ponto ou referência. Para listar visitas de um período em outra tela, use `listVisits`.
- **Faça:** leia o nome do interessado da visita ligada pelo contato (junção com `activeContact`), nunca copie para `visits`: apagar o contato já tira o nome da agenda, e a anonimização limpa o retorno das visitas ligadas. Só a visita com nome avulso guarda `guest_name`, apagado por `purgeExpiredVisits` 6 meses depois da data ou na hora pelo "Apagar agora" da visita (`eraseVisitName`, com confirmação). O aviso de horário ocupado só mostra hora e imóvel da outra visita se o ator a vê.
- **Faça:** digite e mostre dia e hora no horário de Brasília (`brasiliaToDate`, `dateToBrasilia`) e grave em UTC. O `.ics` vai em UTC, com o mesmo `UID` em todas as versões e `SEQUENCE` que sobe quando a visita muda de horário ou de imóvel.
- **Faça:** o convite da visita sai só para o contato com e-mail, por `app.backgroundTasks.run`, com o link `eraseLink`; sem e-mail de envio configurado, a visita é gravada e o aviso diz que o convite não saiu.
- **Faça:** atribua o pedido novo só por `chooseAssignee`, dentro da transação de `saveContactRequest` (#168): o responsável do imóvel, sempre; sem responsável e com o rodízio ligado, o próximo da fila (`nextInQueue`); senão, ninguém (o número do site). A fila segue a ordem da Equipe a partir do ponteiro `contacts.rotation_last` e pula quem não cabe (`isEligible`: marcada, visível no site e com WhatsApp válido). Quem é desmarcado, ocultado ou excluído sai da fila na hora; se a última pessoa saiu, a fila recomeça pela primeira.
- **Faça:** comece toda transação que grava pedido por `lockIntake`: ela serializa a entrada dos pedidos. Sem ela, duas transações com `SELECT … FOR UPDATE` no mesmo intervalo de `contacts` e depois `INSERT` caem em deadlock, e dois pedidos simultâneos poderiam pegar a mesma vez do rodízio. Mude a Equipe (marcar, desmarcar) só travando `team_members`, como `saveDistribution`.
- **Faça:** deixe o contato atribuído visível ao corretor atribuído (`accessFilter`), mesmo de imóvel que ele não mantém. A atribuição fica depois da anonimização, para a contagem do mês; excluir a pessoa a limpa (`ON DELETE SET NULL`).
- **Não faça:** prometa rodízio no botão de WhatsApp do anúncio: o toque é um link, sem registro. O rodízio vale para os pedidos do formulário, e o botão do anúncio sem responsável segue no número do site.
- **Faça:** no alerta (#175), avise só o que a busca mostraria: `dispatchAlerts` passa os critérios a `listPublishedOffers`, com `publishedSince` = confirmação, e reivindica cada par (alerta, oferta) por `claimNotification` antes do envio. Sem confirmação, nada sai; a falha de envio devolve as reservas por `releaseNotifications`.
- **Faça:** monte os links do alerta com `confirmLink` e `cancelLink` e ponha os cabeçalhos de `unsubscribeHeaders` em todo e-mail do alerta. O `POST /alertas/cancelar` é a única rota pública que age sem CSRF: o token do link autentica o pedido, e o descadastro de um clique chega sem cookie.
- **Faça:** monte o relatório ao proprietário (#177) só por `buildOwnerReport`, que lê contagens: os contadores do ADR-010 (`loadRangeTotals` com o imóvel como escopo), `countVisitRequests` (contatos), `countDoneVisits` (visitas) e os dias de `offer_availability_checks`. Um número novo entra como função que devolve só o total, no módulo dono da tabela; o relatório nunca lê `property_owners` nem um campo de contato ou visita.
- **Faça:** trate o link do relatório como a assinatura da agenda: chave de 32 bytes guardada como hash e cifrada (`owner_report_links`, uma linha por imóvel), na querystring, válida por `REPORT_LINK_DAYS` (30) dias. Gerar de novo troca a chave, revogar apaga a linha, e toda chave que não vale responde a mesma página 404. A página leva `Cache-Control: private, no-store`, `X-Robots-Tag: noindex` e `Referrer-Policy: no-referrer` e não conta visualização.
- **Faça:** acrescente ao teste-sentinela toda resposta pública nova e todo dado de terceiro novo.
- **Não faça:** coloque dado de terceiro em colunas de `properties` ou `offers`, nem leia `contacts`, `owner_leads`, `visits`, `search_alerts` ou `property_owners` numa consulta pública. Relatório, estatística, feed e ficha recebem só contagens.
- **Não faça:** guarde IP, user-agent ou identificador de quem visita. O limite por IP é só o da memória do `@fastify/rate-limit`.
- **Faça:** avise quem atende só pelo pedido novo (`saved.outcome === "created"`), com `sendNewContactAlert` dentro de `app.backgroundTasks.run`. A função escolhe quem atende (a pessoa atribuída com acesso ao painel ou, sem ela, os donos), envia o e-mail a quem não o desligou (`alertRecipients`) e a notificação aos aparelhos ativados (#234, `buildNewContactPush`), lê do banco só o que o aviso pode dizer e registra só o código da falha ([emenda #232 do ADR-011](../../docs/adr/adr-011-dados-pessoais-de-terceiros.md#emenda--aviso-de-contato-novo-a-quem-atende-232)).
- **Não faça:** ponha no aviso a quem atende (#232), nem na notificação do celular (#234), nome, telefone, e-mail, mensagem, bairro digitado ou outro texto do titular, nem no assunto. O botão "Ver contato" e o toque na notificação levam ao painel, que pede login. O bairro do imóvel só entra na notificação pela precisão pública do anúncio.
- **Não faça:** registre no log nome, telefone, e-mail, mensagem, critério de alerta, token, chave ou destinatário de e-mail.
- **Não faça:** use captcha ou qualquer serviço de terceiros no formulário.
- **Não faça:** torne o prazo configurável.
