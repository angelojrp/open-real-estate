# ADR-019 — Conexão a marketplaces por OAuth 2.0

- **Status:** Proposto · especificação na issue #329; implementação nas #331, #323, #332 e #333 · aviso de mudança e feed v2 acrescentados pelo [ADR-023](adr-023-feed-do-marketplace-v2.md) (#371) · seleção única de ofertas (§6) substituída pelo [ADR-024](adr-024-destinos-de-divulgacao.md) (implementado na #398)
- **Data:** 2026-12-09
- **Deciders:** angelojrp (dono do produto), no conceito, nos papéis, no consentimento separado da aprovação, nos limites e na migração (épico #328 e issue #329); detalhes técnicos (§5, §11 e §12) pelo agente autônomo na #329, a confirmar na revisão do PR
- **Escopo:** backend
- **Relacionado:** [ADR-004](adr-004-conexao-com-o-marketplace.md) (substitui a conexão da #206 e a regra de chave única), [ADR-023](adr-023-feed-do-marketplace-v2.md) (aviso de mudança e feed v2), [ADR-024](adr-024-destinos-de-divulgacao.md) (seleção de ofertas por conexão), [ADR-003](adr-003-autenticacao-do-painel.md), [ADR-015](adr-015-identidade-do-projeto.md), [ADR-018](adr-018-consultas-de-agentes-de-ia.md), [especificação do protocolo](../api/marketplace/README.md), épico #328, [blueprint-backend.yaml](../../architecture/blueprint/blueprint-backend.yaml)

---

## Contexto

O corretor autoriza um marketplace a ler as ofertas do site dele por um feed autenticado ([ADR-004](adr-004-conexao-com-o-marketplace.md)). A instalação publica o feed, o marketplace busca, e a credencial é uma chave de somente leitura que a instalação guarda como hash. Essa parte continua valendo.

Este ADR trata de **como a conexão nasce, quantas podem existir e como o dono acompanha cada uma**.

### O que existe hoje (e por que não basta)

- **Um marketplace só.** A instalação conhece um marketplace, o de `MARKETPLACE_URL`, e tem no máximo uma chave ativa. Gerar outra revoga a anterior, então dois serviços não conseguem ler o feed ao mesmo tempo (#294).
- **Papéis misturados.** O mesmo `MARKETPLACE_URL` liga a entrada com Google pelo marketplace (#37). Login no painel e divulgação de ofertas são funções diferentes, com riscos diferentes.
- **Fluxo com papéis invertidos (#206).** A instalação leva o dono ao marketplace, que o autentica e aprova; depois a instalação entrega a chave ao marketplace por `POST`. A instalação age como cliente OAuth do marketplace, mas é ela quem concede o acesso. Na prática:
  - cada marketplace precisa escrever à mão dois endpoints fora de padrão (`feed_authorization_endpoint` e `feed_credential_endpoint`), um deles para **receber** uma credencial. Nenhuma biblioteca OAuth faz isso;
  - o consentimento acontece no marketplace, longe dos dados e fora do controle da instalação;
  - a descoberta depende do `openid-configuration` da entrada com Google;
  - o dono não tem como saber se o marketplace aprovou a conexão ou se as ofertas aparecem.
- **Sem contrato publicado.** O fluxo está descrito no ADR-004 e no guia do feed, mas não há um documento que baste para outro projeto implementar um marketplace, nem esquemas para conferir a implementação.

---

## Decisão

A conexão a marketplaces passa a seguir o **OAuth 2.0 padrão**, com a instalação como servidor de autorização. A instalação pode se conectar a **vários marketplaces**, com uma conexão por origem. O contrato é publicado como especificação própria em [`docs/api/marketplace/`](../api/marketplace/README.md), que é a referência normativa dos detalhes.

### 1. O que é um marketplace

**Marketplace** é um portal ou hub que usa os padrões da Imobiliária Aberta para receber as ofertas das instalações. Ele se conecta pelo protocolo deste ADR e lê o feed v1 (o feed v2 desde o [ADR-023](adr-023-feed-do-marketplace-v2.md), #371).

Não são marketplaces, e não usam este protocolo:

| O quê | Por quê | Onde |
| --- | --- | --- |
| Portais que leem formatos de terceiros | Leem um arquivo VRSync por endereço com chave, sem OAuth | [ADR-004](adr-004-conexao-com-o-marketplace.md#atualização--feed-para-os-portais-174), épico #325 |
| MCP público | Agentes de IA consultam o que o site já mostra, sem conexão nem chave | [ADR-018](adr-018-consultas-de-agentes-de-ia.md) |
| Provedor de identidade | Permite entrar no painel com Google; não lê ofertas | [ADR-003](adr-003-autenticacao-do-painel.md), #330 |

### 2. O marketplace não fornece login

O marketplace não autentica ninguém no painel. A entrada com Google passa a ser do **provedor de identidade**, com configuração própria (#330). Um mesmo serviço pode cumprir os dois papéis, mas a instalação os trata como independentes: desligar um não afeta o outro.

### 3. OAuth 2.0 padrão, com papéis definidos

| Papel OAuth | Quem |
| --- | --- |
| Servidor de autorização | A instalação. Publica metadados ([RFC 8414](https://www.rfc-editor.org/rfc/rfc8414)) em `/.well-known/oauth-authorization-server`, mostra o consentimento e emite a chave. |
| Servidor do recurso | A instalação. Serve o feed v1 com a chave, como hoje. |
| Cliente | O marketplace, **cliente público**: sem segredo, com PKCE S256. Identificado por um **documento de metadados do cliente**: o `client_id` é o endereço `https` do documento. |
| Dono do recurso | O dono da instalação, que consente na tela da instalação. |

O perfil é deliberadamente pequeno:

- só o fluxo de código de autorização, com PKCE S256, `state` e `iss` na resposta ([RFC 9207](https://www.rfc-editor.org/rfc/rfc9207));
- um escopo, `feed.read`;
- o token de acesso é a **chave do feed v1**: opaco, sem expiração e sem refresh token, guardado na instalação só como SHA-256;
- revogação pelo marketplace pela [RFC 7009](https://www.rfc-editor.org/rfc/rfc7009);
- no `/oauth/token`, o marketplace manda o parâmetro de extensão `connection_token`, a credencial que a instalação usa para consultar o status da conexão (§7).

Com isso, o marketplace usa qualquer biblioteca de cliente OAuth 2.0, sem código próprio de autorização. A especificação mostra o uso com uma delas.

O feed não muda: mesmo caminho, mesmo contrato, mesmas respostas.

### 4. O fluxo da #206 é substituído

O fluxo com papéis invertidos sai (#333), com `feed_authorization_endpoint`, `feed_credential_endpoint`, o retorno `/painel/marketplace/retorno` e a tabela de pedidos pendentes. Os motivos:

- **Padrão em vez de protocolo próprio.** No OAuth com a instalação como servidor de autorização, o marketplace é um cliente comum. Implementar o lado dele passa a ser configurar uma biblioteca.
- **Consentimento onde estão os dados.** O dono vê, na própria instalação, a origem do marketplace, o que será lido e quantas ofertas, e decide ali.
- **Vários marketplaces sem configuração.** O documento do cliente identifica cada marketplace; não há variável de ambiente nem lista na instalação.
- **A chave não sai por iniciativa da instalação.** Ela só é entregue como resposta a um pedido com código e PKCE, e a instalação não precisa conhecer endpoints do marketplace para isso.

A conexão também pode começar no painel: o dono informa o endereço do marketplace, a instalação lê `/.well-known/imobiliaria-aberta` nele (`client_id` e `connect_uri`) e leva o navegador a `connect_uri?site=<origem do site>`. Dali em diante, o fluxo é o mesmo (#333).

**Implementado na #333.** O fluxo da #206 foi retirado e o início pelo painel entrou, assim:

- **Início.** Em `/painel/marketplace`, o dono informa o endereço (`POST /painel/marketplace/iniciar`, só o dono, com CSRF). A instalação reduz o texto à origem (sem esquema, vale `https://`; `http` e endereço com usuário e senha são recusados), busca `<origem>/.well-known/imobiliaria-aberta` pelas mesmas proteções de rede da busca do documento do cliente (`safeFetchJson`: só `https`, sem redirecionamento, IP público conferido depois do DNS, 5 s, 16 KiB, JSON) e confere o documento pelo schema, a versão `"1"` e a origem de `client_id` e `connect_uri`. Conferido, leva o navegador a `connect_uri` com `site=<origem do site>` (uma querystring existente é mantida), pela página de passagem, por causa do `form-action 'self'` da CSP. Recusado, a tela do painel mostra o motivo em texto fixo, sem repetir o erro bruto, e nada é gravado.
- **Nada se grava no início.** A conexão só nasce no consentimento (#323). Por isso não há tabela de pedidos pendentes: a migração `0039` a apaga. Como a #206 só gravava ali o `state` e o `code_verifier` de um pedido de até 10 minutos, perder a tabela não perde conexão nenhuma.
- **Limite.** Com 10 conexões, o início só segue para uma origem que já tem conexão (a chave dela é trocada); para outra, o painel avisa o limite antes de levar o dono ao marketplace.
- **Retirada.** Saem `feed_authorization_endpoint`, `feed_credential_endpoint` (a instalação não lê mais campos de extensão do `openid-configuration`), a rota `/painel/marketplace/retorno`, a tabela `marketplace_connection_requests` e o retorno da #206 do documento de metadados do site, que passa a existir só com a entrada com Google.
- **Conexão migrada.** Continua lendo o feed, sem ação do dono. A tela sugere reconectar pelo marketplace para ganhar o status da aprovação; com a origem conhecida, o botão leva direto a ele, e a chave só é trocada quando o dono aprova lá (uma conexão por origem).

### 5. Implementação própria mínima do servidor de autorização

A instalação implementa o servidor de autorização com código próprio, restrito ao perfil do §3, usando só as primitivas de `node:crypto` (números aleatórios, SHA-256 e comparação em tempo constante). Não há assinatura, JWT nem chave privada.

- O perfil cabe em três rotas e uma tabela de códigos. Bibliotecas de servidor de autorização (provedores OpenID completos, servidores OAuth genéricos) trazem refresh token, expiração, registro de clientes em banco, introspecção e telas próprias, que seria preciso desligar ou adaptar. Elas também teriam de aprender o documento de metadados do cliente, o `connection_token`, a conexão por origem e a chave do feed que já existe.
- A versão fixada da biblioteca de autenticação do painel não traz provedor OAuth. A regra "nenhum fluxo criptográfico escrito no projeto" ([ADR-003](adr-003-autenticacao-do-painel.md)) continua valendo para a **autenticação do painel**. Aqui não há fluxo criptográfico novo: a chave é aleatória e conferida por hash, como desde a #27, e o PKCE é um SHA-256.
- A conformidade é provada por testes que conectam um cliente feito com uma biblioteca comum de OAuth 2.0 (dependência só de desenvolvimento, #323) e pelo checklist de segurança do handbook, com as boas práticas da [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700).
- **Revisar esta escolha** se o perfil crescer: refresh token, tokens assinados, DPoP, introspecção ou outro fluxo.

### 6. Uma conexão por origem do `client_id`

- A instalação guarda uma conexão por **origem** do `client_id` (esquema, host e porta). Autorizar de novo o mesmo marketplace **troca a chave** da conexão existente; a anterior deixa de valer na mesma transação em que a nova é emitida.
- Cada conexão tem a própria chave, o próprio status e a própria revogação. Revogar uma não afeta as outras.
- Os endereços do documento do cliente que a instalação usa ou mostra (`redirect_uris`, `client_uri`, `logo_uri`, endpoint de status, `action_url`, `connect_uri`) precisam estar na origem do `client_id`. Só a política de privacidade pode estar em outra origem `https`. Assim a origem mostrada no consentimento é a que recebe o código e a que fala com o dono.
- A seleção de ofertas continua uma só para todos os marketplaces até o épico #325. *(Substituído pelo [ADR-024](adr-024-destinos-de-divulgacao.md): cada conexão tem a própria seleção, e reconectar a mesma origem a recupera. Implementado na #398.)*

### 7. Consentimento na instalação, aprovação no marketplace

- **Consentimento.** Só o dono autoriza, na tela da instalação. A tela mostra o nome (marcado como informado pelo marketplace), a origem em destaque, a região, a política de privacidade, o que será lido e quantas ofertas. A **chave vale desde o consentimento**.
- **Aprovação.** O marketplace aprova do lado dele e decide **só a exibição**: se, quando e como as ofertas aparecem. Um marketplace aberto aprova na hora; um com moderação pode deixar a conexão pendente.
- **Status.** O marketplace publica um endpoint de status, declarado no documento do cliente e obrigatório na versão 1. A instalação o consulta com `Authorization: Bearer <connection_token>` e recebe `{status, updated_at, message?, action_url?}`. Os valores são `pending`, `approved`, `suspended`, `rejected` e `ended`, fechados na versão 1. Com `rejected` ou `ended`, a instalação revoga a chave. `message` é texto livre do marketplace, até 500 caracteres, mostrado como texto simples.
- **Sem tarefa em segundo plano.** A consulta acontece quando o dono abre a tela do marketplace (no máximo a cada 5 minutos por conexão), quando volta do marketplace (o marketplace leva o dono a `/painel/marketplace?voltou=1`, com piso de 30 segundos) e no botão "Verificar agora" (#332). Falha na consulta não muda a conexão, e a conexão recusada ou encerrada continua visível, com a mensagem, até o dono retirá-la da lista.
- O `connection_token` é guardado **cifrado**, como a senha SMTP, e nunca vai para a tela nem para o log.

### 8. Limites

| Limite | Valor | Por quê |
| --- | --- | --- |
| Conexões ativas | 10 por instalação, contando as manuais | Limita leituras simultâneas numa hospedagem compartilhada e o tamanho da tela. |
| Leituras do feed | 60 por minuto por chave | O mesmo da #27, agora por conexão. |
| Autorizações pendentes | 3 por dono e por origem do `client_id` (#350) | Uma página maliciosa não enche a tabela de códigos nem a fila de consentimentos. Por origem, para que os pedidos abertos com o documento de outro cliente não bloqueiem o marketplace legítimo; o total fica limitado pelos pedidos por minuto do `/oauth/authorize`. |
| Código de autorização | até 1 minuto, uso único | O marketplace troca o código logo no retorno; código reutilizado revoga a chave emitida com ele. |
| `/oauth/token` e `/oauth/revoke` | 10 pedidos por minuto com o mesmo código (`/oauth/token`) ou a mesma chave (`/oauth/revoke`); sem eles, por IP (#350) | Limita tentativas repetidas com o mesmo código ou chave. Não por IP: sem proxy confiável, todos chegam com o mesmo IP, e pedidos inválidos de terceiros esgotariam o limite do marketplace na troca do código. |
| `/oauth/authorize` | 30 pedidos por minuto por sessão do dono (#323) | Cada pedido busca um documento externo; uma página maliciosa aberta pelo dono não faz a instalação buscar sem parar. Por sessão, porque na hospedagem compartilhada sem proxy confiável todos chegam com o mesmo IP. |

### 9. `MARKETPLACE_URL` deixa de configurar marketplace

- Nenhum fluxo de marketplace depende de `MARKETPLACE_URL`. A variável fica só como nome antigo do provedor de identidade durante a transição (#330). Desde a #333, o único uso que sobra dela como marketplace é a conversão da conexão da #206 na inicialização, que lhe dá a origem; não abre nem inicia conexão alguma.
- **Migração sem ação do dono (#331):** a chave ativa atual vira a primeira conexão, marcada como migrada. Ela recebe a origem de `MARKETPLACE_URL` (ou, vazia, de `IDENTITY_PROVIDER_URL`, o mesmo serviço antes da #330) se foi conectada pela #206, e fica sem origem se foi manual. Sem nenhuma das duas, a conexão da #206 espera uma inicialização com o endereço (#350). Não tem `client_id` nem status até o marketplace refazer a conexão pelo OAuth, e continua lendo o feed.

### 10. Copiar e colar continua, sem `client_id`

O dono pode criar uma **conexão manual**, com um nome, para serviços que não implementam o protocolo. A instalação mostra a chave e o endereço do feed uma única vez, como na #27. A conexão manual não tem `client_id`, consentimento pelo OAuth nem status, e conta no limite de 10.

### 11. Contrato publicado como especificação própria

- A especificação fica em [`docs/api/marketplace/`](../api/marketplace/README.md): papéis, fluxo, metadados, documento do cliente, descoberta, status, revogação, erros, limites e segurança, com exemplos fictícios.
- Os documentos trocados têm **JSON Schema** (metadados da instalação e do recurso, documento do cliente, descoberta, resposta do token e status), gerados dos schemas TypeBox de `src/marketplace/protocol.ts`, a fonte única que a instalação usa ao implementar. Os esquemas também servem para conferir o que um marketplace publica e responde. Um teste confere os esquemas, os exemplos e os blocos JSON do guia.
- **Extensões agrupadas.** Nos documentos de metadados, os campos próprios da Imobiliária Aberta ficam num objeto `imobiliaria_aberta` (por exemplo, `protocol_versions`, `feed_endpoint`, `capabilities`, `connection_status_endpoint` e `region`), para não colidir com nomes que venham a ser registrados para o OAuth. A presença do objeto identifica uma instalação da Imobiliária Aberta.
- **Capacidades.** O marketplace declara o que implementa (hoje, `feed.read`). A instalação ignora capacidades desconhecidas. Capacidades futuras (aviso ao salvar, aviso ao desligar, retorno de contatos) entram como campos opcionais. *(O aviso ao salvar e o aviso ao desligar viraram a capacidade `feed.notify`, com o `webhook_endpoint` no documento do cliente e o documento `change-notice`, no [ADR-023](adr-023-feed-do-marketplace-v2.md#5-aviso-de-mudança). A versão do protocolo continua `"1"`.)*
- **Versionamento.** A versão do protocolo é um inteiro (`"1"`), anunciada pelos dois lados em `protocol_versions`. Campos novos e opcionais não mudam a versão; mudança incompatível (campo obrigatório novo, campo removido, sentido alterado, valor novo de `status`) abre a versão `"2"`, anunciada ao lado da `"1"` enquanto houver quem só fale a anterior. O feed mantém a versão própria (ADR-004).
- **Implementações conhecidas.** A especificação lista o [vitrine-imobiliaria-aberta](https://github.com/angelojrp/vitrine-imobiliaria-aberta) como implementação de exemplo de um marketplace.

### 12. Prefixo das chaves novas

As chaves emitidas a partir da #331 usam o prefixo `imobiliaria_aberta_feed_`, seguido de 43 caracteres base64url (256 bits), sem a sigla antiga ([ADR-015](adr-015-identidade-do-projeto.md), #327). As chaves `ore_feed_` já emitidas continuam aceitas. O marketplace trata a chave como opaca: não confere prefixo nem formato, e ela tem até 255 caracteres.

---

## Alternativas consideradas

### A — Manter o fluxo da #206 e só permitir várias chaves — *rejeitada porque* mantém o protocolo próprio que cada marketplace precisa escrever à mão, o consentimento fora da instalação e a dependência do `openid-configuration` da entrada com Google.

### B — Registro dinâmico de clientes (RFC 7591) — *rejeitada porque* exige um endpoint aberto de registro em cada instalação, com abuso a controlar, e uma tabela de clientes registrados. O documento de metadados do cliente dá a mesma identificação, presa a um endereço `https`, sem registro prévio.

### C — Lista de marketplaces conhecidos na instalação — *rejeitada porque* cada marketplace novo dependeria de uma versão da instalação, e o projeto escolheria quem pode se conectar. A instalação é neutra: qualquer marketplace que siga a especificação se conecta, e o dono decide.

### D — Instalação como provedor OpenID Connect — *rejeitada porque* não há identidade a compartilhar. O marketplace não autentica o dono pela instalação e não precisa de `id_token` nem de dados pessoais; precisa só da chave do feed.

### E — Token com expiração e refresh token — *rejeitada porque* a renovação falha de jeitos novos (rotação perdida, relógio, instalação fora do ar no momento da renovação) sem ganho real: a chave só lê o que o site já mostra, a revogação já vale na leitura seguinte e a instalação guarda só o hash.

### F — Biblioteca de servidor de autorização — *rejeitada por ora* pelos motivos do §5. Volta a ser avaliada se o perfil crescer.

### G — Chave só depois da aprovação do marketplace — *rejeitada porque* o marketplace com moderação precisa ler o feed para moderar, e a instalação teria de receber um aviso do marketplace para ativar a chave, o que pede um endpoint de entrada na instalação e a instalação no ar no momento certo.

### H — Status empurrado pelo marketplace (webhook na instalação) — *rejeitada porque* exige um endpoint de entrada autenticado na instalação e entrega garantida, que a hospedagem compartilhada não oferece. A consulta pela instalação segue a mesma ideia do feed (ADR-004 §1). *(O aviso de mudança do [ADR-023](adr-023-feed-do-marketplace-v2.md) vai no sentido contrário: a instalação chama o marketplace, e nada entra na instalação.)*

### I — Campos de extensão soltos no nível de cima dos metadados — *rejeitada porque* nomes genéricos como `capabilities` ou `region` podem colidir com nomes registrados no futuro. O objeto `imobiliaria_aberta` evita a colisão e identifica a instalação.

---

## Consequências

### Positivas

- Um marketplace se implementa com uma biblioteca comum de cliente OAuth 2.0, a partir de uma especificação com esquemas e exemplos testados.
- O dono conecta vários marketplaces, consente na própria instalação e vê o status de cada conexão, com a mensagem do marketplace.
- Revogar uma conexão não afeta as outras.
- A entrada com Google deixa de depender de marketplace.
- O feed não muda: quem já lê continua lendo, inclusive a conexão migrada.

### Negativas / trade-offs

- A instalação passa a ter um servidor de autorização próprio, com código que precisa de revisão de segurança cuidadosa.
- A instalação busca documentos em endereços informados por terceiros (documento do cliente, descoberta, status), o que exige proteções de rede (só `https`, sem redirecionamento, IP público, prazo e tamanho).
- O marketplace precisa publicar o endpoint de status mesmo sem moderação (responde `approved`).
- A chave não expira: um vazamento dura até a revogação.
- Por um tempo convivem três formas de conexão (OAuth, manual e migrada), com textos diferentes no painel.

---

## Plano de execução

| Issue | Entrega |
| --- | --- |
| #329 | Este ADR, a [especificação](../api/marketplace/README.md), os esquemas e `src/marketplace/protocol.ts`. |
| #330 | Provedor de identidade com configuração própria (`IDENTITY_PROVIDER_URL`), separado do marketplace. Pode correr em paralelo. |
| #331 | Tabela de conexões, uma chave por origem, migração da chave atual, limite de 10 e prefixo novo. |
| #323 | Servidor de autorização: metadados, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` e o consentimento. |
| #332 | Consulta e exibição do status da aprovação. |
| #333 | Início pelo painel (`/.well-known/imobiliaria-aberta`) e retirada do fluxo da #206. |

O blueprint de backend registra as regras como `planned` em `marketplace_connections`; cada issue atualiza o status ao implementar. A #319 decidiu como as conexões entram na visão de destinos de divulgação, no [ADR-024](adr-024-destinos-de-divulgacao.md).

---

## Riscos

- **Consentimento enganoso.** Um marketplace mal-intencionado pode usar um nome parecido com o de outro. Mitigação: a origem aparece em destaque, o nome é marcado como informado pelo marketplace, só o dono consente e a tela não pode ser embutida em outra página (`frame-ancestors 'none'`).
- **Busca de endereços internos (SSRF).** O `client_id` e o endereço do marketplace vêm de fora. Mitigação: só `https`, IP público conferido depois da resolução do DNS, sem redirecionamento, prazo curto e resposta limitada; o conteúdo é tratado como texto e os links, só `https`.
- **Chave vazada.** Mitigação: só leitura do que o site já mostra, hash no banco, revogação imediata por conexão e limite de leituras.
- **`connection_token` vazado.** Só permite consultar o status no marketplace. Mitigação: guardado cifrado, fora da tela e do log, e trocado a cada nova autorização.
- **Rascunho do documento de metadados do cliente.** A especificação do IETF ainda pode mudar. Mitigação: o protocolo fixa o que usa (o `client_id` é o endereço `https` do documento, com campos da RFC 7591) e tem versão própria.
- **Erros no código próprio do servidor de autorização.** Mitigação: perfil mínimo, testes com uma biblioteca comum de cliente, casos de erro da especificação cobertos por teste e o checklist de segurança do handbook.
- **Marketplace sem resposta no status.** Mitigação: a falha não muda a conexão; o painel mostra a data da última verificação.
