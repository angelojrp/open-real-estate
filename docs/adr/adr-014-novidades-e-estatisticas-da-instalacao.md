# ADR-014 — Novidades e estatísticas anônimas da instalação

- **Status:** Proposto
- **Data:** 2026-12-04
- **Deciders:** agente autônomo na issue #203, a confirmar pelo dono do produto (angelojrp) na revisão do PR
- **Escopo:** backend
- **Relacionado:** [ADR-002](adr-002-stack-da-aplicacao.md), [ADR-003](adr-003-autenticacao-do-painel.md), [ADR-004](adr-004-conexao-com-o-marketplace.md), [ADR-009](adr-009-wizard-de-instalacao.md), [ADR-010](adr-010-estatisticas-sem-rastrear-visitantes.md), [ADR-012](adr-012-exportacao-e-importacao-dos-dados.md), issue [#203](https://github.com/angelojrp/open-real-estate/issues/203), épico [#207](https://github.com/angelojrp/open-real-estate/issues/207), [blueprint-backend.yaml](../../architecture/blueprint/blueprint-backend.yaml)

---

## Contexto

A instalação vai passar a conversar com o projeto em dois sentidos:

- **Novidades (projeto → instalação):** avisos de segurança explicados, dicas de uso e comunicados que valem só para uma versão, uma região ou um papel. Hoje o dono só sabe do projeto pelo aviso de versão nova (#134).
- **Estatísticas anônimas (instalação → projeto):** quantas instalações estão em uso, em quais versões, com qual banco e quais recursos. Sem isso, o projeto não sabe quantas instalações uma correção de segurança precisa alcançar nem qual combinação de banco e Node.js manter na lista de compatibilidade.

Os dois fluxos mexem com a privacidade do dono e criam um contrato com um serviço externo. O princípio do [ADR-010](adr-010-estatisticas-sem-rastrear-visitantes.md) vale aqui também: **nada sai da instalação sem que o dono saiba e escolha**, e nada que identifique o site ou quem o visita sai em hipótese alguma.

Restrições:

- **Hospedagem compartilhada** ([ADR-002](adr-002-stack-da-aplicacao.md)): sem tarefa agendada garantida, sem fila e com o processo suspenso quando ocioso. O periódico roda no acesso, como a consulta de versões (#134) e o resumo semanal (#156).
- **CSP só com `'self'`:** o painel não carrega nada de fora; o conteúdo das Novidades chega pelo servidor e é renderizado como HTML próprio.
- **O serviço que publica as Novidades e recebe as estatísticas é outro sistema.** Este ADR decide o que a instalação faz e o que ela exige do serviço; o funcionamento interno do serviço fica fora deste repositório.

### O que existe hoje (e por que não basta)

- A consulta de versões (#134, `UPDATE_CHECK_URL`) busca a lista de releases uma vez por dia, quando o dono abre o painel. Ela serve só para versões: não tem texto livre, segmentação nem assinatura além do TLS.
- O link do assistente de atualização (`UPDATE_WIZARD_URL`) leva o domínio e a versão, mas só quando o dono clica nele.
- Nenhum mecanismo conta instalações. A única leitura de fora, o feed do marketplace ([ADR-004](adr-004-conexao-com-o-marketplace.md)), existe só nos sites que o dono conectou e serve a outro propósito.

---

## Decisão

### 1. Dois fluxos separados, cada um com seu endereço e sua regra

| | Novidades | Estatísticas anônimas |
| --- | --- | --- |
| Sentido | o serviço do projeto → a instalação | a instalação → o serviço do projeto |
| Ligado por padrão | sim, porque não envia nada do site | **não**: só depois da escolha explícita do dono |
| Endereço | `NEWS_FEED_URL` (vazio desliga) | `STATS_URL` (vazio desliga) |
| Frequência | no máximo uma busca bem-sucedida por dia | no máximo um envio bem-sucedido por semana |
| Disparo | primeiro acesso do dia ao **painel**, depois da resposta | primeiro acesso da semana a **qualquer página**, depois da resposta |
| O que leva | nada além do pedido HTTP | só a lista fechada da [seção 6](#6-estatísticas-lista-fechada-de-campos) |

**A busca das Novidades não serve para contar instalações.** Ela não leva identificador, e o serviço não a usa para contar (requisito da [seção 9](#9-o-que-a-instalação-exige-do-serviço-do-projeto)). Só as estatísticas opt-in contam instalações. Os dois fluxos ficam em módulos diferentes e não compartilham estado: a busca das Novidades não lê o id das estatísticas, e o envio das estatísticas não acompanha a busca das Novidades.

Os dois endereços começam **vazios** enquanto o serviço do projeto não estiver no ar. Quando ele existir, o padrão passa a ser o endereço dele numa versão nova, com a mudança registrada na seção Configuração das notas da versão ([guia de publicação](../guides/releasing.md#notas-da-versão)). Um fork aponta os dois para o próprio serviço ou os deixa vazios.

### 2. Novidades: a busca não leva nada do site

A requisição ao feed é um `GET` no endereço de `NEWS_FEED_URL` **exatamente como configurado**:

- sem querystring acrescentada pela aplicação, sem cookie, sem `Authorization` e sem `Referer`;
- `User-Agent: open-real-estate`, **sem a versão** (a segmentação por versão é local, [seção 4](#4-novidades-segmentação-local));
- sem `If-None-Match` nem `If-Modified-Since`: um `ETag` ou uma data escolhidos pelo servidor serviriam de identificador. O feed é pequeno e vem inteiro a cada busca;
- `redirect: "error"`, tempo-limite de 3 segundos e resposta de no máximo 256 KiB.

O servidor vê o IP do servidor da hospedagem (compartilhado com outros sites, no caso da hospedagem compartilhada), nunca o do dono nem o de quem visita. A busca roda **depois da resposta** do painel: o primeiro acesso do dia mostra o feed guardado e não espera a rede.

O último feed válido fica guardado em `app_settings`. Uma busca que falha (rede, tempo-limite, assinatura, formato) mantém o feed anterior, vai para o log sem o conteúdo e tenta de novo depois de uma hora. Com `NEWS_FEED_URL` vazio ou o serviço fora do ar, o painel funciona normalmente, sem Novidades novas.

### 3. Novidades: feed assinado com Ed25519

O feed chega num envelope:

```json
{
  "format": "ore-signed-json",
  "keyId": "2026-12",
  "payload": "{\"version\":\"1.0\",\"generatedAt\":\"2026-12-04T12:00:00Z\",\"expiresAt\":\"2026-12-18T12:00:00Z\",\"items\":[]}",
  "signature": "<assinatura Ed25519 de payload, em base64url>"
}
```

- `payload` é o feed em JSON **como texto**. A assinatura vale para os bytes UTF-8 desse texto, sem canonicalização: a instalação confere a assinatura antes de fazer o parse do conteúdo.
- A chave pública fica **na aplicação**, identificada por `keyId`. Há no máximo duas aceitas ao mesmo tempo, para trocar de chave sem parar o feed: uma versão acrescenta a nova, o serviço passa a assinar com ela, e uma versão seguinte retira a antiga. Se a chave privada vazar, uma versão com a marca de segurança retira a chave pública dela.
- A verificação usa o `node:crypto` (`verify` com chave Ed25519), sem dependência nova.
- **Feed sem assinatura válida é descartado** inteiro: `keyId` desconhecido, assinatura que não confere ou envelope fora do formato.
- Depois da assinatura, o `payload` passa pelo schema do contrato ([seção 8](#8-contratos-versionados-em-docsapi)). Um feed com `generatedAt` anterior ao do feed guardado, ou já vencido (`expiresAt` no passado), também é descartado: um feed antigo e legítimo, reenviado por quem está no caminho, não esconde um aviso de segurança mais novo.
- A chave privada fica com os mantenedores do serviço, fora deste repositório.

A chave pública e a lista de links permitidos ([seção 5](#5-novidades-conteúdo-escapado-e-links-permitidos)) ficam juntas no código, não em variável de ambiente. São as duas âncoras de confiança do feed: mudar uma delas é uma versão nova da aplicação, revisada como as outras. Um fork que aponta `NEWS_FEED_URL` para o próprio serviço troca as duas.

### 4. Novidades: segmentação local

Cada item pode trazer filtros de público. **A instalação aplica os filtros com os próprios dados**, e o serviço não sabe o que cada instalação mostra:

| Filtro | Compara com |
| --- | --- |
| Faixa de versão (mínima inclusiva, máxima exclusiva) | a versão instalada |
| UFs | as UFs dos municípios dos imóveis cadastrados |
| Municípios (código IBGE) | os municípios dos imóveis cadastrados |
| Papel (`owner`, `assistant`, `broker`) | o papel de quem abre o painel ([ADR-003](adr-003-autenticacao-do-painel.md)) |
| Conexão ao marketplace | se há conexão ativa ([ADR-004](adr-004-conexao-com-o-marketplace.md)) |

Filtros diferentes se somam (todos precisam combinar); os valores de um mesmo filtro são alternativas. Item sem filtro vale para todos. **Item com um filtro que a instalação não conhece fica escondido**: um filtro novo (MINOR do contrato) restringe o público, e uma instalação antiga que o ignorasse mostraria o item a quem não devia.

A marca de lida é por pessoa e fica só no banco da instalação; nada sobre leitura volta ao serviço.

### 5. Novidades: conteúdo escapado e links permitidos

- **Título** em texto simples, até 120 caracteres.
- **Texto** em Markdown limitado, até 4.000 caracteres: parágrafos, ênfase (`**negrito**`, `*itálico*`), listas e links. O renderizador é da própria aplicação: escapa todo o texto primeiro e só então gera `<p>`, `<strong>`, `<em>`, `<ul>`, `<ol>`, `<li>` e `<a>`. Não há HTML embutido, imagem, título, tabela, código nem atributo `style`. O que não for reconhecido aparece como texto.
- **Links** (no texto e o link do item) só com `https`, sem usuário e senha, e só para endereços que começam por um prefixo da lista permitida: a origem de `NEWS_FEED_URL` e as páginas do projeto (repositório e site da documentação). Um item com link fora da lista é descartado inteiro, não só o link. Os links saem com `rel="noopener noreferrer"`.
- No máximo 100 itens por feed. Tipos de item: `security`, `release`, `tip`, `marketplace`, `community`. Um item `security` aparece numa faixa no painel até ser lido.

### 6. Estatísticas: lista fechada de campos

O envio leva **só** estes campos:

| Campo | Valor | Para quê |
| --- | --- | --- |
| `version` | versão do contrato (`1.0`) | ler o envio |
| `installationId` | UUID v4 aleatório, gerado quando o dono liga as estatísticas; desligar apaga, e ligar de novo gera outro | contar sem duplicar |
| `week` | a segunda-feira da semana do envio (`AAAA-MM-DD`, horário de Brasília) | contar instalações ativas por semana, sem a hora exata |
| `app.version` | versão do Open Real Estate (`X.Y.Z`) | alcance das versões e das correções de segurança |
| `database.engine` e `database.version` | `mysql` ou `mariadb`, e `MAJOR.MINOR` | lista de compatibilidade |
| `node.version` | `MAJOR.MINOR` do Node.js | lista de compatibilidade |
| `installMethod` | `automatic`, `guided`, `manual` ou `unknown` | saber se o assistente de instalação ([ADR-009](adr-009-wizard-de-instalacao.md)) funciona |
| `publishedOffers` | faixa das ofertas no ar: `0`, `1-10`, `11-50` ou `51+` | separar teste de uso real |
| `features.marketplace` | sim/não: conexão ativa com o marketplace | uso dos recursos |
| `features.portals` | sim/não: feed dos portais ligado | uso dos recursos |
| `features.team` | sim/não: mais de uma pessoa com acesso ativo ao painel | uso dos recursos |
| `uf` | sigla da UF ou `null` | distribuição por estado |

- A **UF é opcional dentro do opcional**: o dono marca uma caixa à parte (desmarcada) e escolhe a UF. Sem a caixa, vai `null`.
- A **forma de instalação** vem da variável `INSTALL_METHOD`: o assistente grava `automatic` ou `guided`, e o [roteiro de instalação](../guides/installation.md) manual pede `manual`. Sem a variável (instalações anteriores), vai `unknown`.
- **Ficam de fora:** domínio, endereço do site, nome comercial, contatos, município, cidades de atuação, números exatos (de ofertas, imóveis, pessoas, visitas ou contatos), e-mails, nomes, qualquer dado de quem visita ou de terceiros ([ADR-011](adr-011-dados-pessoais-de-terceiros.md)) e as estatísticas dos anúncios ([ADR-010](adr-010-estatisticas-sem-rastrear-visitantes.md)).
- A lista é **fechada**: um campo novo exige emendar este ADR, além de subir o MINOR do contrato. A faixa das ofertas é calculada no momento do envio; o número exato não sai da instalação.

### 7. Estatísticas: escolha do dono, envio e transparência

**Escolha.** Só o dono decide (`requireOwner`):

- no `/instalar`, um passo final explica o fluxo, mostra a lista de campos e oferece "Informar" e "Agora não", **sem opção pré-marcada**;
- numa instalação que já existe, um aviso único no Início, só para o dono, com a mesma escolha; respondido, não volta;
- nas configurações, o dono liga e desliga a qualquer momento. Desligar interrompe o envio na hora e apaga o id.

Sem a escolha "Informar", **nenhuma requisição de estatística sai da instalação**. "Agora não" e "sem resposta" valem o mesmo que desligado.

**Envio.** Um `POST` em JSON para `STATS_URL`, no primeiro acesso da semana (a partir de segunda-feira, horário de Brasília), depois da resposta:

- sem cookie, sem `Authorization`, sem `Referer`, com `User-Agent: open-real-estate`, `redirect: "error"` e tempo-limite de 5 segundos;
- a semana é reivindicada no banco antes do envio (escrita condicional em `app_settings`), para dois processos não enviarem duas vezes;
- **a resposta é ignorada**, exceto o status: o serviço não manda instruções à instalação por esse canal. Uma falha vai para o log sem o conteúdo e é tentada de novo depois de uma hora, dentro da mesma semana;
- uma semana sem nenhum acesso ao site não tem envio. Uma falha nunca afeta o site.

**Transparência.** As configurações mostram "Ver o que é enviado": o JSON exato do último envio, com a data e o resultado, e uma prévia do próximo. O que aparece é o que foi enviado, byte a byte.

**Exportação** ([ADR-012](adr-012-exportacao-e-importacao-dos-dados.md)). A escolha, o id e o registro do último envio não entram no pacote, e a importação não os altera: o site que recebe os dados decide por conta própria. O mesmo vale para o feed guardado e as marcas de lida das Novidades.

### 8. Contratos versionados em `docs/api/`

Os dois formatos são contratos públicos, como o feed do marketplace e a exportação:

- schemas TypeBox no código, com o JSON Schema gerado e publicado em `docs/api/news-feed/` e `docs/api/install-stats/`, cada um com um guia; um teste falha se o arquivo publicado divergir do código;
- versão `MAJOR.MINOR` no corpo. Campo novo e opcional sobe o MINOR; a instalação ignora campos que não conhece (exceto os filtros de público, [seção 4](#4-novidades-segmentação-local)) e recusa um feed de MAJOR mais novo, mantendo o guardado;
- mudança incompatível no feed é um novo endereço (por exemplo, `/v2`), servido ao lado do anterior enquanto houver instalações antigas.

### 9. O que a instalação exige do serviço do projeto

O serviço fica fora deste repositório, mas o contrato publicado em `docs/api/` registra estes requisitos, e qualquer serviço que receba os dois fluxos precisa cumpri-los:

- não grava o IP nem os cabeçalhos das requisições das Novidades e das estatísticas, e não usa a busca das Novidades para contar instalações;
- guarda das estatísticas só os campos recebidos, por `installationId`, sem cruzar com outra base (por exemplo, a lista de sites conectados ao marketplace);
- publica os números só agregados.

---

## Alternativas consideradas

### A — Enviar o domínio do site junto com as estatísticas — *rejeitada porque* o domínio identifica o dono e o liga a todos os outros campos. Contar sem duplicar não precisa dele: o id aleatório basta, e desligar quebra o vínculo.

### B — O serviço buscar as estatísticas em cada site — *rejeitada porque* exigiria uma rota nova e pública em cada instalação, exporia a versão a qualquer um que a chamasse (um mapa de sites vulneráveis) e obrigaria o serviço a conhecer o domínio de cada site.

### C — Estatísticas ligadas por padrão (opt-out) — *rejeitada porque* contraria o princípio de que nada sai da instalação sem a escolha do dono. O número de instalações contadas fica menor, e isso é aceito.

### D — Feed sem assinatura, confiando só no TLS — *rejeitada porque* o feed vira texto e link no painel do dono: quem controlasse o endereço (domínio vencido, conta do serviço tomada, `NEWS_FEED_URL` trocado) poderia publicar um falso aviso de segurança com link para uma página de captura. A assinatura com a chave na aplicação limita o estrago a quem tem a chave privada.

### E — Segmentar no servidor, com a instalação enviando versão, UF e papel na busca — *rejeitada porque* transformaria a busca das Novidades num rastreador com quase os mesmos dados das estatísticas, sem o opt-in. Filtrar localmente custa baixar alguns itens a mais.

### F — Contar instalações pelas buscas das Novidades (IP ou id na URL) — *rejeitada porque* misturaria os dois fluxos: o dono que recusou as estatísticas seria contado do mesmo jeito.

### G — HTML livre ou Markdown completo no feed — *rejeitada porque* o conteúdo vira HTML no painel autenticado. Um subconjunto pequeno, com renderizador próprio e escape antes de tudo, cobre avisos e dicas.

### H — Biblioteca ou serviço de telemetria de terceiros — *rejeitada porque* traria um provedor a mais recebendo dados, campos que a instalação não controla e, em geral, envio ligado por padrão.

### I — Números exatos (ofertas, usuários) nas estatísticas — *rejeitada porque* números exatos, somados à UF e à versão, ajudam a identificar um site pequeno. A faixa responde à pergunta (teste ou uso real).

---

## Consequências

### Positivas

- O dono recebe avisos de segurança explicados e comunicados da região dele sem entregar nada do site.
- O projeto passa a saber o alcance das versões e a combinação de banco e Node.js em uso, com a escolha do dono e sem dado que identifique o site.
- Um feed comprometido sem a chave privada não chega ao painel, e um link fora da lista não aparece.
- O dono vê exatamente o que foi enviado e desliga quando quiser.

### Negativas / trade-offs

- O número de instalações é um piso: conta só quem escolheu informar e teve acesso na semana.
- Trocar a chave do feed exige uma versão nova da aplicação; instalações que não atualizam deixam de receber Novidades depois que a chave antiga sai.
- Cada instalação baixa o feed inteiro uma vez por dia, inclusive itens que não vai mostrar.
- O primeiro acesso do dia ao painel mostra o feed do dia anterior; o novo aparece no acesso seguinte.
- O serviço vê o IP do servidor da hospedagem nos dois fluxos. A instalação não tem como esconder isso; o requisito da [seção 9](#9-o-que-a-instalação-exige-do-serviço-do-projeto) proíbe guardá-lo.
- A consulta de versões (#134) continua mandando a versão no `User-Agent` para o serviço de código que publica as releases; ela fica fora desta decisão.

---

## Plano de execução

- [#204](https://github.com/angelojrp/open-real-estate/issues/204): Novidades no painel. Contrato, assinatura, âncoras de confiança e busca em `src/news/` (`contract.ts`, `trust.ts`, `fetch.ts`), renderizador do Markdown limitado, segmentação local, cartão no Início, página da lista, faixa de segurança, marcas de lida e itens no resumo semanal (#156); `NEWS_FEED_URL` em `src/config.ts`; contrato em `docs/api/news-feed/`.
- [#205](https://github.com/angelojrp/open-real-estate/issues/205): estatísticas anônimas. Contrato e envio em `src/install-stats/`, passo no `/instalar`, aviso único no Início, configurações com "Ver o que é enviado"; `STATS_URL` e `INSTALL_METHOD` em `src/config.ts`; contrato em `docs/api/install-stats/`; o assistente de instalação ([ADR-009](adr-009-wizard-de-instalacao.md)) e o roteiro passam a definir `INSTALL_METHOD`.
- Regras normativas no [blueprint backend](../../architecture/blueprint/blueprint-backend.yaml) (seções `news` e `install_stats`), passos no [handbook backend](../../architecture/handbook/handbook-backend.md#810-novidades-e-estatísticas-anônimas-da-instalação-adr-014) e no [checklist de segurança](../../architecture/handbook/handbook-backend.md#7-checklist-de-segurança). Para o dono, o guia [O que a instalação busca e envia](../guides/privacy.md).

---

## Riscos

- **Vazamento da chave privada do feed:** alguém publicaria Novidades assinadas. A lista de links permitidos e o escape limitam o conteúdo a texto e a links do projeto; a resposta é uma versão de segurança que retira a chave.
- **Campo novo "inofensivo" nas estatísticas:** a lista fechada só muda por emenda deste ADR, e o teste do contrato falha se o envio levar um campo fora do schema.
- **Reidentificação pela combinação de campos** (versão rara, UF pequena, banco incomum): a UF é opcional e desmarcada, as versões de banco e Node.js vão só até o MINOR e os números são faixas. O risco residual é aceito e explicado ao dono no texto da escolha.
- **Serviço fora do ar ou lento:** os dois fluxos rodam depois da resposta, com tempo-limite curto e uma nova tentativa só depois de uma hora.
