# Handbook infra

Guia prático para hospedagem, ambiente local e CI. Fonte normativa: [`../blueprint/blueprint-infra.yaml`](../blueprint/blueprint-infra.yaml). Leia este handbook **antes** de mexer em `compose.yaml`, `Makefile`, `docker/`, `.github/` ou `scripts/`.

---

## 1. Hospedagem da instalação

A instalação roda em hospedagem compartilhada com **Node.js gerenciado** e **MySQL** ou **MariaDB**. A documentação descreve requisitos e não cita provedores pelo nome. As exceções são o [plano de referência](../../docs/adr/adr-002-stack-da-aplicacao.md#plano-de-referência) do ADR-002 e a interface e os adaptadores do [wizard de instalação](#5-wizard-de-instalação) ([ADR-009](../../docs/adr/adr-009-wizard-de-instalacao.md)).

| Etapa | O que a hospedagem executa |
| --- | --- |
| Instalação de dependências | `npm install` ou `npm ci`, **com** as dependências de desenvolvimento (o build precisa do `tsc`). O `.npmrc` (`include=dev`) as mantém mesmo com `NODE_ENV=production` nas variáveis do site, que a hospedagem carrega no build. |
| Build | `npm run build` (gera `dist/`) |
| Inicialização | `npm start` (`node dist/server.js`) ou um carregador próprio que faz `require()` do arquivo de entrada `dist/server.js`. Em ambos os casos, a aplicação aplica as migrações e chama `listen()`. |

Configuração no painel da hospedagem:

- **Versão do Node.js:** 22 ou 24.
- **Arquivo de entrada:** `dist/server.js`. **Script de build:** `build`.
- **Variáveis obrigatórias:**
  - `DATABASE_URL`, no formato `mysql://usuario:senha@127.0.0.1:3306/banco`. Use `127.0.0.1`, e não `localhost`, que pode resolver para IPv6. O banco criado pelo painel não injeta as credenciais. Algumas hospedagens, quando o banco é criado pela API, gravam sozinhas `DB_*` e `DATABASE_URL` (com `localhost` e uma senha que não devolvem). Como a troca das variáveis costuma ser total, a instalação automática gera a senha do banco e grava todas as variáveis juntas.
  - `BASE_URL`: o endereço público do site, com `https://`. As passkeys ficam vinculadas a esse domínio.
  - `AUTH_SECRET`: pelo menos 32 caracteres aleatórios.
  - `INSTALL_CODE`: pelo menos 12 caracteres, exigido pelo instalador (`/instalar`) para criar o primeiro dono. Pode sair depois.
  - `MEDIA_DIR`: caminho absoluto de um diretório gravável **fora da pasta de deploy**, onde ficam as fotos (ex.: `/home/usuario/fotos-do-site`). Sem ele, ou com um caminho relativo ou dentro da pasta da aplicação, a aplicação não inicia em produção. O instalador confere a gravação e recusa diretório dentro da aplicação, inclusive por link simbólico. Inclua esse diretório no backup.
- **E-mail de envio (recomendado):** `SMTP_HOST`, `SMTP_PORT` (465 ou 587), `SMTP_USER`, `SMTP_PASSWORD` e `SMTP_FROM`. Sem os quatro obrigatórios (a porta tem padrão), a aplicação inicia em produção, mas não envia e-mail: o dono entra só com passkey, sem link de acesso nem recuperação por e-mail, e o painel mostra esse aviso a ele ([ADR-003](../../docs/adr/adr-003-autenticacao-do-painel.md)).
- **Variáveis opcionais:** `TRUST_PROXY` (proxies confiáveis para o IP do visitante, usado no limite de tentativas), `SITE_NAME` (nome exibido só antes da instalação), `UPDATE_CHECK_URL` (lista de versões publicadas; vazio desliga o aviso de versão nova), `UPDATE_WIZARD_URL` (página do assistente de atualização; vazio tira o link do aviso), `MARKETPLACE_URL` (endereço do marketplace para "Entrar com Google" e para a conexão do feed por redirecionamento, `https://` em produção; vazio, o padrão, desliga as duas, [ADR-003](../../docs/adr/adr-003-autenticacao-do-painel.md#atualização--entrar-com-google-pelo-marketplace-37) e [ADR-004](../../docs/adr/adr-004-conexao-com-o-marketplace.md#atualização--conexão-por-redirecionamento-206)), `NEWS_FEED_URL` (feed de Novidades do projeto) e `STATS_URL` (envio das estatísticas anônimas, só com a escolha do dono), as duas vazias por padrão até o serviço do projeto existir, `INSTALL_METHOD` (`automatic` ou `guided`, gravado pelo assistente, ou `manual`, pelo roteiro; [ADR-014](../../docs/adr/adr-014-novidades-e-estatisticas-da-instalacao.md)) e as que têm padrão em [`src/config.ts`](../../src/config.ts).

O que a validação mostrou ([ADR-002](../../docs/adr/adr-002-stack-da-aplicacao.md#validação-em-hospedagem-real)):

- **Cada deploy recria a pasta da aplicação e a pasta pública.** Tudo o que precisa sobreviver (fotos, arquivos enviados) fica num diretório fora delas.
- **Migrações que falham na inicialização** (banco errado, por exemplo) não derrubam o processo: a aplicação abre em modo de manutenção, com 503 em tudo menos `/instalar`, que mostra o que corrigir, e `/tema.css`. Num site já instalado (uma atualização cuja migração falhou), o `/instalar` mostra só a verificação do banco, sem o formulário. Depois de corrigir, reinicie a aplicação.
- **O carregador pode usar `require()`.** Por isso, nenhum módulo de execução pode ter top-level await. O `make require-check` confere isso.
- **O carregador intercepta o `listen()`.** A porta é ignorada, e o endereço remoto das requisições aparece como `127.0.0.1`.
- **O log do console** fica dentro da versão publicada e se perde com ela.
- **O banco encerra conexões ociosas em 20 s.** O pool fecha as dele antes disso.
- **SMTP (quando usado):** a porta 25 pode estar bloqueada. Use 465 ou 587 com autenticação.

### Tarefas periódicas sem cron

A hospedagem compartilhada não garante tarefa agendada, então o que é periódico roda no acesso, sem configuração na hospedagem:

- **Consolidação das estatísticas** (#154): ao abrir `/painel/estatisticas`.
- **Resumo semanal por e-mail** (#156): decisão registrada aqui. O primeiro acesso ao site (qualquer página, inclusive de robôs de busca) a partir de **segunda-feira às 7h**, no horário de Brasília, dispara o envio num hook `onResponse`, depois da resposta. Cada pessoa tem a semana reivindicada no banco (`weekly_digests`) antes do envio, então dois processos ou duas requisições ao mesmo tempo não duplicam o e-mail. Concluída a semana, o processo guarda isso em memória e não consulta mais o banco até a segunda seguinte. Sem e-mail de envio configurado, nada é reivindicado e o resumo sai assim que o dono configurar. Um site sem nenhum acesso na semana não manda o resumo dela.
- **Aviso do alerta de imóvel novo** (#175): mesma estratégia do resumo. O hook `onResponse` chama o disparo depois de cada resposta. Um `POST` do painel (publicar, editar, importar) faz a rodada sair logo; sem isso, ela sai no máximo a cada 15 minutos. Antes do envio, cada oferta é reivindicada por alerta em `search_alert_notifications` (chave única), então dois processos não mandam a mesma oferta duas vezes. Sem e-mail de envio, nada sai.
- **Novidades do projeto** (#204, [ADR-014](../../docs/adr/adr-014-novidades-e-estatisticas-da-instalacao.md)): o primeiro acesso do dia ao painel busca o feed num hook `onResponse`, depois da resposta; o feed guardado em `app_settings` continua valendo se a busca falhar, e uma nova tentativa só sai depois de uma hora.
- **Estatísticas anônimas da instalação** (#205, ADR-014): com a escolha do dono, o primeiro acesso da semana ao site (qualquer página) envia o resumo num hook `onResponse`, com a semana reivindicada em `app_settings` antes do envio para não duplicar; uma falha tenta de novo uma hora depois, na mesma semana. Com `STATS_URL` vazio, nada é enviado.
- A alternativa, um cron da hospedagem chamando uma rota protegida, foi descartada: exigiria um segredo novo e um passo a mais na instalação, e nem todo plano oferece cron.

O passo a passo para o corretor está no [roteiro de instalação](../../docs/guides/installation.md). O instalador (`/instalar`) confere Node.js, banco (versão e tabelas), gravação em `MEDIA_DIR` e `INSTALL_CODE` antes de liberar o formulário, e recomenda o e-mail de envio quando ele falta. Mudou um requisito? Atualize o roteiro, as verificações em [`src/installer/environment.ts`](../../src/installer/environment.ts) e o README no mesmo PR.

---

## 2. Ambiente local

### Pré-requisitos

- Docker Engine com o plugin Compose v2 (`docker compose version`).
- `make` e `git`. Node.js não é necessário no host: tudo roda nos contêineres.
- AMD64 ou ARM64. As imagens `node`, `mysql` e `mariadb` são multiarquitetura.

### Primeiro uso

```sh
git clone https://github.com/angelojrp/open-real-estate.git
cd open-real-estate
make env       # cria .env a partir de .env.example
make verify    # dependências, licenças, tipos, lint, XSS, build, migrações, testes e links
make up        # aplicação em http://localhost:3000
```

Com `make up` rodando, `curl http://localhost:3000/healthz` responde `{"status":"ok","database":"ok"}`.

O fim esperado de `make verify` inclui:

```text
Licenças: N pacotes conferidos, todos compatíveis com a Apache-2.0.
Test Files  N passed (N)
Documentação: N arquivos conferidos, nenhum link quebrado.
```

Para testar com MariaDB, defina `DB_IMAGE=mariadb:11.4` no `.env` e rode `make clean verify`.

### Comandos

| Comando | O que faz |
| --- | --- |
| `make up` / `make down` | Sobe e derruba `db` e `app` (com recarga automática do código). |
| `make install` | `npm ci` no contêiner. |
| `make migrate` | Aplica migrações. |
| `make typecheck` | `tsc --noEmit`. |
| `make lint` | Biome (lint e formatação). Para corrigir: `docker compose run --rm app npm run format`. |
| `make xss` | Procura conteúdo sem escape nos templates TSX. |
| `make test` | Testes contra o banco. |
| `make build` | Gera `dist/`. |
| `make require-check` | Carrega `dist/` com `require()`, como o carregador da hospedagem (pega top-level await). |
| `make license-check` | Licenças das dependências contra a lista aceita ([ADR-005](../../docs/adr/adr-005-licenca-do-projeto.md)). |
| `make version-check` | Mesma versão no `package.json`, no `package-lock.json` e no `.release-please-manifest.json`. |
| `make commit-check` | Padrão das mensagens de commit em `COMMIT_RANGE` (padrão `origin/develop..HEAD`) e em `PR_TITLE`, se definido. |
| `make release-notes` | Usado pelo `release.yml`: notas da release `TAG` (as do release-please, no arquivo `BODY`) com as seções Segurança, Migrações e Configuração. |
| `make docs-check` | Links, âncoras e caminhos da documentação. |
| `make verify` | Todas as verificações básicas. |
| `make shell` | Shell no contêiner da aplicação. |
| `make clean` | Remove contêineres **e o volume do banco**. |

### Armadilhas

- **Porta 3000 ocupada:** defina `APP_PORT` no `.env`.
- **Erro `defina no .env`:** o `.env` não existe ou faltam variáveis `DB_*`. Rode `make env`.
- **Senha do banco trocada depois do primeiro `up`:** o volume mantém a senha antiga. Rode `make clean` e suba de novo.
- **`Permission denied` em `node_modules` ou `dist`:** o contêiner roda com o seu uid/gid, que o `Makefile` exporta. Se chamar `docker compose` diretamente, rode antes `export HOST_UID=$(id -u) HOST_GID=$(id -g)`.
- **Script de inicialização do banco:** os arquivos em `docker/mysql-init/` **não** podem ter bit de execução. O entrypoint só carrega com `source` os scripts não executáveis.
- **Primeiro dono e link de acesso no ambiente local:** abra `/instalar` e use o `INSTALL_CODE` do `.env`; o instalador abre a sessão e pede a passkey, que funciona em `localhost` sem HTTPS. Sem `SMTP_*` no `.env`, o e-mail com o link de acesso aparece no log do `make up` (só em desenvolvimento; em produção, nada é registrado). O link aponta para o `BASE_URL` do `.env` (`http://localhost:3000`).
- **`make commit-check` e `make release-notes` usam o git do host:** o contêiner não tem git. O `scripts/git-input.sh` extrai os commits e as tags e os passa pela entrada padrão. A versão anterior é a maior tag `vX.Y.Z` abaixo da nova, e não a alcançável pelo histórico, porque as tags ficam em commits da `main`.
- **Banco "pronto" cedo demais:** o healthcheck testa via TCP (`127.0.0.1`), porque o servidor temporário da inicialização só aceita socket.

---

## 3. CI

- O [`ci.yml`](../../.github/workflows/ci.yml) roda `make verify` em PRs e em pushes para `main` e `develop`.
- Matriz: MySQL 8.4 em AMD64 e ARM64, e MariaDB 11.4 em AMD64.
- O [`commits.yml`](../../.github/workflows/commits.yml) roda `make commit-check` em cada PR: commits que não são merge e título no padrão `tipo(escopo opcional): descrição`. Nos PRs com origem em `wip/*` ou `develop`, que entram por merge commit, o título não é conferido.
- O [`release.yml`](../../.github/workflows/release.yml) roda a cada push na `main`: abre ou atualiza o PR de release e, quando ele é mesclado, publica a versão (seção 4).
- O [`wizard.yml`](../../.github/workflows/wizard.yml) publica o wizard de instalação no GitHub Pages a partir da `main` (seção 5).
- `main` e `develop` só aceitam código por PR, sem exceções, nem para os workflows. Os workflows abrem PRs (o de release e o de back-merge), mas não fazem push nessas branches. A opção do repositório que permite ao GitHub Actions criar PRs precisa estar ligada.
- PRs abertos pelo `GITHUB_TOKEN` não disparam o CI sozinhos. Dispare o workflow `CI` na branch do PR ou feche e reabra o PR.

---

## 4. Atualizações

O corretor atualiza pelo mesmo caminho da instalação (Git ou ZIP), seguindo o [roteiro de atualização](../../docs/guides/updating.md). Banco e `MEDIA_DIR` ficam fora da pasta recriada pelo deploy, e as migrações rodam na inicialização.

- **Versão instalada:** o `version` do `package.json`, lido por [`src/updates/releases.ts`](../../src/updates/releases.ts) e mostrado no rodapé do painel.
- **Aviso de versão nova:** quando o dono abre o painel, a aplicação consulta `UPDATE_CHECK_URL` (padrão: a lista pública de releases do projeto) se o resultado guardado em `app_settings` (`updates.check`) tiver mais de 24 h, ou 1 h depois de uma falha. Tempo limite de 3 s; a falha não bloqueia o painel nem apaga as versões já conhecidas.
- **Link do assistente:** com `UPDATE_WIZARD_URL` preenchida (padrão: o assistente publicado do projeto), o aviso, só para o dono, ganha **Atualizar com o assistente**, que abre o assistente em `?atualizar&dominio=<host de BASE_URL>&de=v<versão instalada>`. A URL não leva nenhum outro dado ([`updateWizardLink`](../../src/updates/releases.ts)). O assistente confere esses valores com a API da hospedagem antes de pular a escolha do site. Em forks, a variável aponta para o assistente do fork.
- **Segurança:** uma release cujas notas têm um título `Segurança` vira alerta no painel. Rascunhos, pré-releases e tags fora de `vX.Y.Z` são ignorados.
- **Número da versão:** SemVer, calculado pelo [release-please](../../release-please-config.json) a partir dos commits convencionais. `feat` sobe o número do meio, `fix` e `perf` sobem o último. Enquanto a versão for `0.x`, uma mudança incompatível (`!` ou `BREAKING CHANGE:`) também sobe o do meio (`bump-minor-pre-major`). A primeira versão é a `0.1.0` (`initial-version`).
- **Publicar uma versão:** siga o [guia de publicação](../../docs/guides/releasing.md). A `develop` vai para a `main` por PR. O [`release.yml`](../../.github/workflows/release.yml) abre o PR de release (versão no `package.json`, no `package-lock.json` e no manifest, mais o `CHANGELOG.md`). Mesclar esse PR cria a tag `vX.Y.Z` e a release em rascunho. No mesmo workflow:
  - o job `zip` monta o `open-real-estate-vX.Y.Z.zip` com os arquivos na raiz ([`scripts/release-zip.sh`](../../scripts/release-zip.sh)) e confere se ele passa no `npm ci`, no build e no `require()`;
  - o job `publicar` acrescenta às notas as seções Segurança (escopo `security`), Migrações (escopo `db` e `drizzle/*.sql` novos) e Configuração (escopo `config` e variáveis do `.env.example`), anexa o ZIP e tira a release do rascunho;
  - o job `back-merge` abre o PR da `main` para a `develop`, que deve ser mesclado com merge commit.
- **Atualização pelo assistente** ([#133](https://github.com/angelojrp/open-real-estate/issues/133)): o modo Atualizar do wizard (seção 5) atualiza sozinho só as versões cujo intervalo não tem as seções Migrações nem Configuração, pelas marcas do `release.json`. Nos outros casos, guia a atualização com backup obrigatório ([#136](https://github.com/angelojrp/open-real-estate/issues/136)); o `release.json` traz também o texto dessas seções (`notes`).
- **Pré-versões** não são geradas pelo fluxo. O disparo manual do `release.yml` numa branch monta o ZIP como artefato, para testar antes de publicar.

Nos testes, `createTestApp()` deixa `UPDATE_CHECK_URL`, `UPDATE_WIZARD_URL`, `NEWS_FEED_URL` e `STATS_URL` vazios e `INSTALL_METHOD` ausente; os testes de atualização, das Novidades e das estatísticas passam um `fetch` falso em `buildApp`.

---

### Checklist antes de mexer em infra

- [ ] Variável nova? `ConfigSchema`, `.env.example`, blueprint e, se o corretor precisar defini-la, o [roteiro de instalação](../../docs/guides/installation.md).
- [ ] Segredo? Só no `.env` local ou na hospedagem; nunca em arquivos versionados.
- [ ] Comando novo? Alvo no `Makefile` e, se for verificação, em `verify`.
- [ ] Dependência nova? Versão exata no `package.json`, `package-lock.json` atualizado, licença na lista `dependency_licenses` do blueprint (`make license-check`) e `make verify` verde.
- [ ] Mudança de build ou inicialização? Confira o contrato da seção 1 e rode `make build require-check`.
- [ ] Mudança no fluxo de versão (`release-please-config.json`, `scripts/release*`, `release.yml`, `commits.yml`)? Atualize o [guia de publicação](../../docs/guides/releasing.md) e teste o ZIP com o disparo manual do `release.yml` na branch.

---

## 5. Wizard de instalação

Decisão: [ADR-009](../../docs/adr/adr-009-wizard-de-instalacao.md). Uma página estática em [`wizard/`](../../wizard/README.md), fora de `src/` e do ZIP da release (`export-ignore` no [`.gitattributes`](../../.gitattributes)), que leva o corretor até o `/instalar` rodando só no navegador dele. A escolha do provedor e o caminho guiado vieram na issue [#108](https://github.com/angelojrp/open-real-estate/issues/108); o primeiro adaptador automático, o do provedor do plano de referência, na [#109](https://github.com/angelojrp/open-real-estate/issues/109).

- **Publicação:** <https://angelojrp.github.io/open-real-estate/wizard/>, pelo [`wizard.yml`](../../.github/workflows/wizard.yml), sempre com o conteúdo da `main`: a cada push na `main` que muda o wizard e ao fim do `release.yml`. O workflow grava o `release.json` com a versão mais recente, para o link direto do ZIP, e com a branch `dist` quando ela tem o ZIP dessa versão. O repositório precisa do Pages com a fonte "GitHub Actions" e do ambiente `github-pages` aceitando a `main` e a `develop`.
- **Sem build:** HTML, CSS e módulos JavaScript servidos como estão, sem dependências. A lógica pura (`wizard/lib/`, `wizard/providers/`) tem `// @ts-check` e entra no `make typecheck` (`allowJs`).
- **Etapas do guiado:** hospedagem (`BASE_URL`), banco (`DATABASE_URL`, com usuário, senha e nome codificados por `encodeURIComponent`), pasta das fotos (`MEDIA_DIR`, com aviso dentro de `public_html`), e-mail opcional (`SMTP_*`), configurações (todas as variáveis, `AUTH_SECRET` e `INSTALL_CODE` gerados, copiar e baixar `.env`) e publicar (ZIP, opções de build, código e link do `/instalar`).
- **Testes:** `test/wizard-config.test.ts` confere as variáveis geradas contra o `loadConfig` e o leitor de URL do mysql2, inclusive senhas com caracteres especiais, e o `.env` contra o `util.parseEnv` do Node. `test/wizard-ui.test.ts` percorre as etapas com happy-dom e confere que nada secreto vai para o armazenamento do navegador e que a única requisição é a do `release.json`.

- **Adaptadores** em `wizard/providers/<id>/`, `automatic` (API do provedor) ou `guided` (telas do painel). "Outro provedor" é o guiado genérico, sem imagens. Cada um declara `id`, `name`, `mode`, `requirements`, `steps`, `updateSteps` (backup, variáveis e envio do ZIP no roteiro guiado de atualização) e `checkedAt`; o automático implementa, por etapa, leitura do estado, plano, execução e desfazer.
- **Nomes de provedores:** permitidos só na interface do wizard e em `wizard/providers/`. README, guias, ADRs, blueprints e handbooks continuam genéricos.
- **Segredos:** token e senhas só na memória da página. O progresso salvo no navegador não guarda segredo. `AUTH_SECRET`, `INSTALL_CODE` e as senhas do banco e da caixa de e-mail são gerados com `crypto.getRandomValues`. Segredos saem só para a hospedagem.
- **CSP estrita:** `default-src 'self'`, `connect-src` limitado à própria página e às APIs dos adaptadores automáticos, `frame-ancestors 'none'`. Nenhum script, fonte ou estilo de terceiros, nenhum analytics. No GitHub Pages a CSP vai em `<meta>`, onde `frame-ancestors` não vale: a página se recusa a rodar dentro de frame por script. Nada de `style=` nem de script inline, que a CSP bloqueia.
- **Conta da hospedagem:** nunca substituir nem apagar um site ou uma caixa de e-mail existente; nada de "sobrescrever". O desfazer remove só o que o wizard criou, na ordem inversa, e **nunca o site principal da conta**, que pode levar a conta inteira junto.
- **E-mail de envio no automático** ([#120](https://github.com/angelojrp/open-real-estate/issues/120)): etapa opcional antes das configurações. Com domínio próprio e e-mail ativo, cria uma caixa com nome livre e grava `SMTP_*` na mesma troca das variáveis; servidor e porta ficam fixos no adaptador quando a API não os informa. Sem e-mail ativo, no endereço temporário ou com a criação recusada, a etapa é pulada sem falhar e a tela final orienta a configuração no painel do site.
- **Origem da versão:** o `open-real-estate-vX.Y.Z.zip` da release mais recente (seção 4), sem conectar o GitHub ao painel. No automático, o navegador não envia o ZIP: o `release.yml` grava o ZIP na branch pública `dist` (commit único, com o ZIP da versão anterior ao lado), a hospedagem a clona por HTTPS numa pasta do site e faz o build do ZIP clonado.
- **Caminho automático:** `wizard/auto.js` (telas), `wizard/lib/automatic.js` (execução, retomada e desfazer), `wizard/lib/api.js` (cliente preso à `apiOrigin` do adaptador) e `wizard/providers/<id>/` (etapas). Cada etapa lê a conta antes de criar, marca no progresso o que pediu para criar e roda de novo sem duplicar. Os segredos não ficam salvos: ao retomar numa página nova, a etapa de configurações troca a senha do banco criado pelo wizard e grava chaves novas, e a do e-mail troca a senha da caixa criada pelo wizard. Testes contra a API simulada em `test/wizard-automatic.test.ts`.
- **Modo Atualizar** ([#133](https://github.com/angelojrp/open-real-estate/issues/133)): `AutomaticAdapter.update` (`readSites`, `steps`, `details`), telas em `wizard/auto.js` e revisão das versões em `wizard/lib/releases.js`. A versão no ar sai do ZIP do último build **concluído** do site; site publicado pelo Git ou com build em andamento fica de fora. Se alguma versão do intervalo tiver `migrations` ou `config`, ou se a lista de versões não permitir conferir, o botão de atualizar não aparece. O build novo clona a `dist` numa pasta nova e copia as opções do último build concluído; nada é apagado nem desfeito, e banco, variáveis e e-mail não mudam. Antes de clonar, o adaptador relê o último build e para se a versão no ar mudou desde a revisão. Testes em `test/wizard-update.test.ts`.
- **Roteiro guiado de atualização** ([#136](https://github.com/angelojrp/open-real-estate/issues/136)): `wizard/guided-update.js` e `Adapter.updateSteps` (`backup`, `config`, `publish`, obrigatório em todo adaptador). Com `migrations` ou `config` no intervalo, ou sem como conferir, a revisão do automático leva ao backup (duas confirmações) e às variáveis (linha `NOME=valor` por variável de `configChanges`); só então o build sai pela API, e o passo de deploy recusa começar sem `backupConfirmed` no progresso. Sem token, o mesmo roteiro pede a versão no ar e o envio do ZIP. Valores das variáveis só na memória; variáveis removidas só na conferência. Testes em `test/wizard-guided-update.test.ts`.
- **Voltar à versão anterior** ([#135](https://github.com/angelojrp/open-real-estate/issues/135)): `update.rollbackSteps` e `update.rollbackDetails`, com `InstalledSite.assistant` e `InstalledSite.previous` vindos da lista de builds, e `reviewRollback` em `wizard/lib/releases.js`. A opção aparece na tela final da atualização e na revisão do modo Atualizar, só se a versão no ar foi montada pelo assistente (pasta `ore-release-…`) e nenhuma versão do intervalo tem `migrations`; com migração ou lista incompleta, a tela aponta o roteiro (backup do banco). O build usa o ZIP da pasta guardada (`toArchive`); se a hospedagem recusar o pedido ou o build falhar, o passo clona a `dist` numa pasta nova. O `mode` `rollback` do progresso segue a retomada da atualização. Testes em `test/wizard-update.test.ts`.
- **CORS:** se a API de um provedor recusar o navegador, o caminho automático dele vai para um executável local com o mesmo adaptador. Proxy do projeto não é opção.

### Checklist antes de mexer no wizard

- [ ] Algum segredo foi para `localStorage`, `sessionStorage`, IndexedDB, cookie, endereço da página ou log? Não pode.
- [ ] Alguma chamada nova altera a conta? Precisa ler o estado antes, pedir confirmação e ter o desfazer correspondente, que nunca toca no site principal.
- [ ] Dependência ou domínio novo? Empacotado no repositório, licença na lista aceita e, se for API, no `connect-src` da CSP.
- [ ] Adaptador novo ou alterado? `checkedAt` atualizado e evidência de instalação completa até o `/instalar` no PR.
