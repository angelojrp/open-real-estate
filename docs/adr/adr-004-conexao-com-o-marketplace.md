# ADR-004 — Conexão com o marketplace

- **Status:** Proposto · lado da instalação implementado na #27 · feed para os portais (VRSync) na #174 · conexão por redirecionamento na #206
- **Data:** 2026-11-28
- **Deciders:** angelojrp (dono do produto)
- **Escopo:** backend
- **Relacionado:** [ADR-001](adr-001-instalacao-individual.md), [ADR-003](adr-003-autenticacao-do-painel.md), [padrões a estudar](../research/existing-standards.md)

---

## Contexto

O corretor administra a própria instalação e pode autorizar o marketplace a buscar seus imóveis para divulgação ([ADR-001](adr-001-instalacao-individual.md)). A hospedagem compartilhada não garante tarefas em segundo plano nem filas, e a instalação pode ficar fora do ar sem que o corretor perceba.

---

## Decisão

### 1. O marketplace busca, a instalação publica um feed

A instalação expõe um **feed autenticado** das ofertas autorizadas. O marketplace consulta esse feed periodicamente. Ao salvar uma oferta, a instalação pode avisar o marketplace com uma chamada HTTP simples, mas o feed continua sendo a fonte de verdade.

### 2. Autorização pelo corretor

- O dono clica em "Conectar ao marketplace", aprova na tela do marketplace e a instalação recebe uma credencial de **somente leitura**, guardada como hash.
- O dono escolhe quais ofertas divulgar (padrão: todas as publicadas e disponíveis).
- A conexão autoriza a **leitura do feed**. Quando e como as ofertas aparecem no marketplace é decisão do marketplace, informada ao dono na tela de aprovação ([atualização da #206](#atualização--conexão-por-redirecionamento-206)).
- Revogar a conexão na tela de Segurança invalida a credencial na hora. O marketplace remove as ofertas na próxima consulta recusada.

### 3. Conteúdo do feed

- Só ofertas publicadas, disponíveis e marcadas para divulgação, com a localização autorizada para o público.
- Sem dados internos: proprietário, observações, endereço oculto e usuários do painel.
- Fotos referenciadas por URL pública do site.
- Contrato versionado em JSON, documentado em OpenAPI, com os campos mapeados para VRSync e RESO conforme os [padrões a estudar](../research/existing-standards.md). O [mapeamento VRSync e RESO](../research/vrsync-reso-mapping.md) (#26) traz as equivalências, as perdas e a proposta dos campos mínimos.

---

## Atualização — implementação do lado da instalação (#27)

Esta seção registra como a #27 implementou a decisão. É uma proposta para revisão no PR; o status do ADR continua com o dono do produto.

### Conexão e credencial

Como o marketplace ainda não existe, a credencial nasce na instalação e o dono a leva até o marketplace:

1. O dono abre **Marketplace** no painel (`/painel/marketplace`, só o dono) e clica em "Conectar ao marketplace". Sem esse clique, não há credencial e o feed recusa toda consulta: a conexão começa desligada.
2. A instalação gera uma chave aleatória de 256 bits (`ore_feed_` + 43 caracteres base64url), mostra-a **uma única vez**, junto com o endereço do feed, e guarda só o SHA-256 (`marketplace_credentials`). A chave nunca vai para a URL nem para o log.
3. O dono cola o endereço do site e a chave no marketplace, que é onde aprova a conexão.
4. Há no máximo uma chave ativa. "Trocar a chave" revoga a anterior na mesma transação.
5. Revogar (em Marketplace ou na tela de Segurança) grava `revoked_at`; a consulta seguinte recebe 401, e o marketplace retira as ofertas.

Quando o marketplace existir, um fluxo com redirecionamento e troca de código pode substituir o copiar e colar sem mudar o feed: a instalação continua emitindo a chave e guardando o hash. A #206 fez isso ([atualização abaixo](#atualização--conexão-por-redirecionamento-206)); o copiar e colar ficou como alternativa.

O hash é SHA-256, sem sal nem custo, porque a chave é aleatória e longa; força bruta não é viável. O limite é de 60 consultas por minuto por chave (o balde usa o hash; sem chave, o IP).

### Escolha das ofertas

A oferta ganhou `share_on_marketplace` (padrão verdadeiro). O dono desmarca ou marca cada oferta na tela Marketplace. O feed usa `listPublishedOffers` com o filtro `marketplace`, que se soma a publicada e disponível; a localização passa por `publicLocation`, como no site.

### Contrato

- `GET /api/marketplace/v1/offers`, com `Authorization: Bearer <chave>`. A chave nunca é aceita na URL.
- Um item por oferta, com o `propertyId` para agrupar venda e aluguel, e os campos mínimos propostos no [mapeamento VRSync e RESO](../research/vrsync-reso-mapping.md#feed-próprio-do-marketplace-27--proposta), com os nomes do projeto.
- Versão no caminho (MAJOR) e no corpo (`version`, MAJOR.MINOR). Campo novo e opcional sobe o MINOR; tirar ou mudar um campo exige `/v2`, servido ao lado do `/v1`.
- Os schemas TypeBox de `src/marketplace/contract.ts` são a fonte única: o Fastify serializa a resposta por eles, e o [OpenAPI](../api/marketplace-feed-v1.openapi.json) é gerado a partir deles (`npm run feed:openapi`). Veja o [guia do feed](../api/README.md).
- O aviso ao salvar (§1) ficou para depois: o feed basta como fonte de verdade.

---

## Atualização — feed para os portais (#174)

Esta seção registra como a #174 aplicou a decisão ao feed VRSync, lido pelos portais imobiliários. É uma proposta para revisão no PR; o status do ADR continua com o dono do produto.

O corretor cadastra o mesmo imóvel no site e em cada portal, e a disponibilidade fica desatualizada em algum lugar. Os portais brasileiros aceitam a carga por um arquivo XML no padrão VRSync, que eles baixam de um endereço. O mecanismo é o mesmo do §1: o portal busca, a instalação publica.

### Endereço e chave

- **Os portais só aceitam um endereço.** Não enviam cabeçalho de autorização, então a chave vai na querystring: `GET /feed/vrsync.xml?chave=<chave>`. O log da aplicação já descarta a querystring.
- **A chave não é guardada.** Ela é o HMAC-SHA256 do id aleatório da linha ativa de `portal_feed_keys`, com uma chave derivada do `AUTH_SECRET` (HKDF), e é comparada em tempo constante. Assim a tela mostra o endereço com o botão "Copiar" sempre que o dono precisar, e quem lê só o banco não monta o endereço. Trocar o `AUTH_SECRET` muda o endereço; a tela mostra o novo.
- **Autorização revogável.** O feed começa desligado. O dono gera o endereço em **Google e portais › Publicar em portais** (`/painel/portais`, só o dono). "Trocar a chave" revoga a linha e cria outra na mesma transação: o endereço antigo responde **404** na leitura seguinte. "Desligar o feed" faz o mesmo sem criar outra.
- Chave errada, trocada, ausente ou feed desligado respondem 404, como um endereço que não existe. Limite de 60 leituras por minuto por chave. A tela mostra quando o feed foi lido pela última vez ("Ativo · lido há 3 h"); a leitura é gravada no máximo a cada 5 minutos.

### Ofertas e pendências

- Cada oferta tem a caixa "Enviar" (`offers.share_on_portals`, padrão: todas, como no §2). Entram as publicadas, disponíveis, marcadas **e sem pendência**. A indisponível, a retirada e a desmarcada saem na leitura seguinte, sem ação do corretor.
- **Pendências.** O VRSync exige o que o site não exige: bairro no anúncio, CEP, subtipo (no tipo Comercial), título de 10 a 100 caracteres, descrição de 50 a 3.000, 5 fotos em JPG, área e, conforme o tipo, quartos e banheiros. A tela mostra cada pendência por oferta ("Falta o CEP: os portais recusam sem ele"), e a oferta com pendência não entra. Uma função só calcula as pendências para a tela e para o feed. Sem o e-mail do site, que o portal exige do anunciante, nenhuma oferta entra.
- **Conversões.** Um `Listing` por imóvel, com venda e aluguel juntos (`Sale/Rent`). Preços em reais inteiros e áreas em m² inteiros. Condomínio e IPTU vêm do aluguel quando o imóvel tem as duas ofertas. Foto PNG, WebP ou JPEG acima de 7 MB vai pela variante JPEG de 1600 px. Os detalhes estão no [mapeamento VRSync e RESO](../research/vrsync-reso-mapping.md).
- **Esquema.** O XSD oficial do VRSync não é público. O projeto mantém um esquema escrito a partir da documentação pública ([`docs/api/vrsync/vrsync.xsd`](../api/vrsync/vrsync.xsd)), e os testes validam o feed contra ele.

### O que vai e o que nunca vai

O feed leva o que o anúncio do site mostra, cortado por `publicLocation`, com uma exceção registrada: **o CEP**. O VRSync o exige em todo anúncio, e a precisão mais comum, "bairro", não autoriza mostrar a rua que o CEP às vezes identifica. O CEP vai ao portal quando o anúncio mostra o bairro, sempre com `displayAddress="Neighborhood"` e sem rua nem número, para o portal mostrar só o bairro. O formulário do imóvel e a tela dos portais avisam isso. Com a precisão "só o município", a oferta fica com pendência e não vai. No site, o CEP só aparece a partir da precisão "referência".

Nunca vão: proprietário, interessados, usuários do painel, referência, campos adicionais e as condições sem equivalente no VRSync.

### Alternativas consideradas

- *Reaproveitar a credencial do marketplace (Bearer):* rejeitada. Os portais não enviam cabeçalho; e a chave do marketplace é mostrada uma vez só.
- *Guardar a chave cifrada com `encryptSecret`:* rejeitada. Derivar do `AUTH_SECRET` dá a mesma proteção sem guardar segredo nenhum no banco.
- *Responder 401 com a chave errada:* rejeitada. O critério da #174 pede 404, e um endereço que não existe não revela se há um feed.
- *Truncar título e descrição fora dos limites do VRSync:* rejeitada. O corretor deixaria de ver o texto que o portal mostra; a pendência pede o ajuste no cadastro.

### Riscos

- **Vazamento do endereço.** A chave aparece no log de acesso do servidor web à frente da aplicação e nas telas do portal. Mitigação: só leitura de dados que o site já mostra (mais o CEP), chave de 256 bits, troca imediata pela tela.
- **Esquema próprio desatualizado.** Se o portal mudar as regras, o XML pode ser recusado mesmo validando no esquema do projeto. Mitigação: o relatório de integração do portal e a atualização conjunta do XSD e de `src/portals/vrsync.ts`.

---

## Atualização — conexão por redirecionamento (#206)

Esta seção registra como a #206 trocou o copiar e colar da chave por um fluxo com redirecionamento, como o §2 previa. É uma proposta para revisão no PR; o status do ADR continua com o dono do produto.

O papel é o inverso do OAuth comum: aqui quem concede acesso é a instalação. O marketplace autentica o dono e mostra o que vai fazer com as ofertas; a instalação entrega a chave do feed ao marketplace numa chamada direta, depois da aprovação. O feed não muda.

### Fluxo

1. O dono clica em "Conectar ao marketplace" em **Marketplace** (`/painel/marketplace`, só o dono; `POST` com CSRF). A opção só existe com `MARKETPLACE_URL`.
2. A instalação lê no documento de descoberta do marketplace (`<MARKETPLACE_URL>/.well-known/openid-configuration`, o mesmo da [entrada com Google](adr-003-autenticacao-do-painel.md#o-que-o-marketplace-precisa-oferecer)) dois campos de extensão: `feed_authorization_endpoint` e `feed_credential_endpoint`. Os dois precisam estar na mesma origem de `MARKETPLACE_URL`. Sem eles, o painel avisa e o dono usa o copiar e colar.
3. A instalação grava um pedido pendente (`marketplace_connection_requests`): o hash do `state`, o `code_verifier` do PKCE, o dono que começou e a validade de 10 minutos. Leva o navegador a `feed_authorization_endpoint` pela página de passagem da #37, com `response_type=code`, `client_id` (o documento de metadados do site, que lista o novo `redirect_uri`), `redirect_uri=<site>/painel/marketplace/retorno`, `state`, `code_challenge` e `code_challenge_method=S256`.
4. No marketplace, o dono entra (#37), vê como as ofertas vão aparecer e aprova. O marketplace volta para o `redirect_uri` com `code`, `state` e, se quiser, `iss` (RFC 9207). Se o dono recusar, volta com `error=access_denied` e `state`.
5. No retorno (só o dono, com sessão), a instalação consome o pedido do `state` antes de tudo: a linha é apagada na primeira leitura. `state` desconhecido, já usado, vencido ou de outra pessoa é recusado, assim como um `iss` diferente do emissor configurado.
6. A instalação gera a chave e a entrega por `POST` (`application/x-www-form-urlencoded`) a `feed_credential_endpoint`, com `grant_type=authorization_code`, `code`, `code_verifier`, `client_id`, `redirect_uri`, `feed_url` e `feed_token`. A chamada não segue redirecionamentos e espera no máximo 10 segundos.
7. Com resposta `2xx`, a chave vira a única ativa (a anterior é revogada na mesma transação) e é marcada como conectada por redirecionamento (`connected_via`). Com `4xx`, o marketplace recusou o código; com erro, prazo vencido ou redirecionamento, ele não respondeu. Nos dois casos nada muda na instalação.

A chave nunca aparece na tela nem na URL, nunca vai para o log, e a instalação guarda só o SHA-256, como no copiar e colar. Revogar continua igual: a próxima consulta recebe `401`.

### O que o marketplace precisa oferecer

1. Os dois campos no documento de descoberta, na mesma origem de `MARKETPLACE_URL`.
2. Conferir o `redirect_uri` pelo documento de metadados do `client_id`, como na entrada com Google.
3. Código de **uso único e curta duração** (recomendação: até 1 minuto), ligado ao `client_id`, ao `redirect_uri` e ao `code_challenge`, conferido com o `code_verifier` na entrega (PKCE S256). Código reutilizado ou vencido recebe `400` com `{"error": "invalid_grant"}`.
4. Guardar a chave e o endereço do feed recebidos e responder `2xx` só depois de guardá-los.
5. Mostrar ao dono, na tela de aprovação, quando e como as ofertas vão aparecer.

### Regra de exibição

A conexão autoriza só a **leitura do feed**. Quando e como as ofertas aparecem no marketplace (prazo, moderação, ordem, destaque) é decisão do marketplace, que a informa ao dono na tela de aprovação. A instalação não promete exibição: a tela do painel diz isso antes do clique.

### Por que `state` e PKCE

- O **`state`**, ligado ao dono que começou e de uso único, impede que alguém leve o dono a concluir uma conexão iniciada por outra pessoa, o que ligaria o site à conta dela no marketplace.
- O **PKCE** impede que um código interceptado no caminho de volta seja usado para entregar ao marketplace a chave de outro site em nome do dono.

### Versão da instalação no feed

O feed passou à versão `1.1`, com o campo `installationVersion` (a versão instalada, `X.Y.Z`, ou `null` se desconhecida), para o marketplace saber se a instalação está atualizada. É um campo novo e opcional: o caminho continua `/v1`.

### Alternativas consideradas

- *Mostrar a chave na volta do marketplace, para o dono colar:* rejeitada. Mantém o passo de copiar e colar que a #206 tira.
- *Mandar a chave na URL de retorno ou de autorização:* rejeitada. A URL fica no histórico, nos logs e no `Referer`.
- *O marketplace gerar a chave e a instalação buscá-la:* rejeitada. A instalação deixaria de ser quem cria a credencial que ela própria confere; e a chave passaria a existir em texto no marketplace antes da aprovação.
- *Endereços fixos no marketplace, sem descoberta:* rejeitada. A descoberta deixa o marketplace escolher os caminhos e informa se ele oferece o fluxo; o documento já existe para a #37.
- *Guardar `state` e `code_verifier` num cookie assinado:* rejeitada. O cookie não garante uso único se o retorno for repetido; a linha apagada no retorno garante.

### Riscos

- **Marketplace comprometido.** Ele recebe a chave, como no copiar e colar. Mitigação: só leitura de ofertas que o site já mostra, revogação imediata e `MARKETPLACE_URL` vazio desliga o fluxo.
- **Resposta perdida.** Se o marketplace guardar a chave e a resposta não chegar, a instalação não a ativa: o feed responde `401` e o dono conecta de novo.

---

## Alternativas consideradas

### A — A instalação envia os dados ao marketplace — *rejeitada como mecanismo principal porque* depende de tarefas em segundo plano e de novas tentativas, que a hospedagem compartilhada não garante.

### B — Feed público sem autenticação — *rejeitada porque* tira do corretor o controle de quem consome os dados.

---

## Consequências

### Positivas

- Funciona em qualquer hospedagem, sem processos em segundo plano.
- O mesmo feed pode servir a outros portais no futuro, com outra credencial.

### Negativas / trade-offs

- Atualizações chegam ao marketplace com atraso, conforme a frequência de consulta (reduzido pelo aviso ao salvar).
- O contrato do feed precisa de versionamento cuidadoso, porque instalações antigas continuarão em uso.

---

## Plano de execução

Entrega prevista para P1 ([MVP](../product/mvp.md#próximas-etapas)). Antes de implementar, definir o contrato a partir de exemplos reais de ofertas coletados no piloto.

---

## Riscos

- Vazamento da credencial do feed. Mitigação: escopo de somente leitura, hash no banco, revogação imediata e limite de requisições.
