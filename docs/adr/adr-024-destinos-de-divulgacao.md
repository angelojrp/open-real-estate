# ADR-024 — Destinos de divulgação: vários portais e seleção por destino

- **Status:** Proposto · vários portais (§2 e §9) implementados na #320; seleção por destino nos dados, nos feeds e nos avisos (§3 a §6), na #398; a tela Portais e marketplaces (§1 e §10), na #321; a exportação e a importação (§8), na #399; a escolha, as pendências e a contagem na tela de cada destino, o ponto de partida (§4 e §7) e os destinos na tela do imóvel, na #400
- **Data:** 2026-12-12
- **Deciders:** angelojrp (dono do produto), nas cinco regras do produto listadas em [Decisão](#decisão) (épico #325 e issue #319). O resto é do agente autônomo na #319 e fica para confirmar na revisão do PR: a visão comum sem tabela (§1), o armazenamento dos portais e da seleção (§2 e §3), o ponto de partida por tipo (§4), a seleção guardada sem prazo (§5), o aviso por conexão (§6) e a versão da exportação sem mudança (§8).
- **Escopo:** backend
- **Relacionado:** [ADR-004](adr-004-conexao-com-o-marketplace.md) (este ADR substitui o endereço VRSync único e a seleção única dos portais), [ADR-019](adr-019-conexao-a-marketplaces-por-oauth.md) (substitui a seleção única do §6), [ADR-023](adr-023-feed-do-marketplace-v2.md) (acrescenta o filtro por conexão ao feed v2 e ao aviso), [ADR-012](adr-012-exportacao-e-importacao-dos-dados.md), [ADR-014](adr-014-novidades-e-estatisticas-da-instalacao.md), [guia do feed](../api/README.md#seleção-por-destino), épico #325, [blueprint-backend.yaml](../../architecture/blueprint/blueprint-backend.yaml) (`sharing_destinations`)

---

## Contexto

A instalação divulga as ofertas fora do site em dois tipos de lugar: **marketplaces**, que usam os padrões da Imobiliária Aberta (conexão por OAuth 2.0 e feed v2), e **portais**, que leem um formato de terceiros (hoje, só o VRSync). O corretor paga planos de portal que limitam a quantidade de anúncios, e por isso precisa escolher quais ofertas vão para cada um.

Este ADR trata do que é **comum a todos os destinos** e dos **portais**. A conexão de marketplace continua no [ADR-019](adr-019-conexao-a-marketplaces-por-oauth.md), e o feed v2 e o aviso de mudança, no [ADR-023](adr-023-feed-do-marketplace-v2.md).

### O que existe hoje (e por que não basta)

- **Um endereço para todos os portais.** `portal_feed_keys` tem no máximo uma linha ativa. Desligar ou trocar o endereço por causa de um portal derruba todos, e a última leitura não diz qual portal leu.
- **Uma seleção por tipo.** `offers.share_on_marketplace` vale para até 10 marketplaces, e `offers.share_on_portals`, para todos os portais. Não dá para mandar uma oferta a um e não a outro.
- **Aviso sem dono.** Marcar ou desmarcar uma oferta para o marketplace vai para `feed_offer_changes`, que não diz de qual conexão é a mudança. Com uma seleção por conexão, todas receberiam o aviso.
- **Duas telas sem relação.** O dono não vê em um lugar só onde as ofertas aparecem.

---

## Decisão

As cinco regras do produto, já decididas pelo dono:

1. A escolha atual de cada oferta vira o **ponto de partida** dos destinos novos: o que o dono já tirou não volta a ser divulgado.
2. Reconectar o mesmo marketplace recupera a seleção dele, pela origem. Portais e conexões manuais, que não têm origem, começam pelo ponto de partida.
3. O pacote de exportação leva só o ponto de partida.
4. O limite é de 10 portais, contados à parte das 10 conexões de marketplace.
5. A tela se chama **Portais e marketplaces**.

O XML VRSync e o contrato do feed v2 **não mudam**. Quem já lê um dos feeds continua lendo, com o mesmo endereço e a mesma chave.

### 1. Destino é uma visão comum, não uma tabela

**Destino** é cada lugar que lê um feed do site com credencial própria. A tela e o código tratam todos pela mesma visão:

| Campo | Marketplace | Portal |
| --- | --- | --- |
| `id` | `id` da conexão | `id` do portal |
| `type` (tipo) | `marketplace` | `portal` |
| `name` (nome) | o do documento do cliente ou o dado pelo dono | o dado pelo dono |
| `format` (formato) | `feed-v2` | `vrsync` |
| `active` (estado) | ligado enquanto a chave vale | ligado enquanto o endereço vale |
| `lastReadAt` (última leitura) | `last_used_at` | `last_read_at` |

- O status da aprovação, o último aviso e a última falha são só do marketplace e continuam como no ADR-019 e no ADR-023.
- A visão é montada na leitura, a partir das duas tabelas. Conexão e portal têm credenciais, ciclos de vida e regras diferentes, e continuam separados no banco.
- Enquanto o VRSync for o único formato de portal, `vrsync` é uma constante no código. A coluna do formato entra com o segundo formato, por uma migração que só a acrescenta, com `vrsync` como padrão.
- O MCP público e os agentes de IA ([ADR-018](adr-018-consultas-de-agentes-de-ia.md)) não são destinos. `offers.share_with_agents` não muda.

### 2. Portais: uma linha por portal, com a chave trocada na mesma linha

- `portal_feed_keys` passa a guardar **um portal por linha**, como `marketplace_credentials` fez com as conexões na #331. O nome da tabela fica; a migração só acrescenta colunas:
  - `name`: o nome dado pelo dono, de 1 a 100 caracteres, que pode ser mudado;
  - `key_id`: o UUID aleatório que entra no HMAC da chave do endereço, no lugar do `id`.
- O **`id` do portal não muda**. Trocar o endereço grava outro `key_id` na mesma linha e limpa `last_read_at`, para a tela mostrar se o portal já leu o endereço novo. O endereço antigo responde `404` na leitura seguinte.
- A chave continua derivada do `AUTH_SECRET` e não é guardada (ADR-004). A leitura compara a chave recebida com a de cada portal ligado, nos dois salts aceitos desde a #327. São no máximo 20 HMACs por leitura.
- Até **10 portais ligados**. Adicionar toma uma trava em `app_settings` antes de contar, para que dois pedidos ao mesmo tempo não passem do limite. Desde a #398, ela é a mesma das conexões de marketplace e de quem salva a escolha, porque todos gravam em `destination_offers`.
- Desligar grava `revoked_at` só naquele portal. O limite de 60 leituras por minuto continua por chave, então cada portal tem o próprio.
- **Migração.** A linha ativa vira o primeiro portal, com `key_id` igual ao `id` que ela já tem. Por isso o endereço atual, inclusive o gerado antes da #327, continua valendo sem ação do dono. O nome dela é **"Portais"**, porque o mesmo endereço pode estar em mais de um portal. O dono pode renomeá-la e criar um endereço para cada um, sem pressa. Se houver outra linha ligada mais antiga, que a leitura já não aceitava, a migração a encerra, para um endereço trocado não voltar a valer.

### 3. Seleção: só o que foge do padrão é guardado

Uma tabela nova, `destination_offers`, guarda a escolha do dono para um par de destino e oferta:

| Coluna | Significado |
| --- | --- |
| `destination_id` | `id` da conexão de marketplace ou do portal |
| `offer_id` | a oferta; chave estrangeira com exclusão em cascata |
| `shared` | `false`: não vai a este destino; `true`: voltou a ir |
| `changed_at` | quando a escolha mudou |

A chave primária é (`destination_id`, `offer_id`), com um índice por `offer_id`.

- **Par sem linha vai ao destino.** Assim a oferta nova entra em todos os destinos, como hoje, sem gravar nada, e uma instalação em que o dono nunca desmarcou nada não tem linha nenhuma.
- A seleção nunca substitui os outros filtros: a oferta continua precisando estar publicada, disponível e, no VRSync, sem pendência. A temporada continua fora dos feeds (#241).
- `destination_id` não tem chave estrangeira, porque aponta para duas tabelas. Os ids são UUIDs e não se repetem entre elas. As linhas de conexão e de portal não são apagadas, só revogadas, e quem desliga o destino cuida da seleção (§5).
- **Migração.** Para cada destino ligado, e para cada conexão desligada que tem origem (ou que ainda vai recebê-la: a conexão por redirecionamento por converter, [ADR-019 §9](adr-019-conexao-a-marketplaces-por-oauth.md)), entra uma linha com `shared = false` por oferta que hoje está desmarcada no tipo dele. Cada feed entrega as mesmas ofertas de antes, e reconectar um marketplace desligado antes da atualização não traz de volta o que estava desmarcado.

### 4. Ponto de partida: por oferta e por tipo de destino

O ponto de partida são as duas colunas que já existem, com outro sentido:

- `offers.share_on_marketplace`: a oferta entra nos **marketplaces** novos;
- `offers.share_on_portals`: a oferta entra nos **portais** novos.

Elas deixam de filtrar os feeds. O padrão continua verdadeiro. Separar por tipo preserva a escolha atual sem perda: quem tirou uma oferta só dos portais não a vê sumir dos marketplaces, nem o contrário.

- **Destino novo.** Ao criar o portal ou a conexão, a mesma transação grava `shared = false` para as ofertas desmarcadas no ponto de partida do tipo dele.
- **Como o dono o vê e o muda.** A tela Portais e marketplaces tem uma parte própria, **"Ofertas para destinos novos"**, com uma lista para marketplaces e outra para portais. Ela existe com ou sem destinos ligados e diz que vale só para o que for conectado dali em diante.
- **Mudar o ponto de partida não muda os destinos que já existem**, e mudar a seleção de um destino não muda o ponto de partida. Cada lista faz só o que o título dela diz.
- **Antes de ligar, o dono vê quantas ofertas vão.** O consentimento do marketplace conta as ofertas que ele vai receber: pela seleção atual, pela recuperada ou pelo ponto de partida. A adição de um portal mostra a contagem pelo ponto de partida, com o link para mudá-lo.
- **Transição.** Entre a #398 e a #400, as telas continuam com uma escolha por tipo. Salvar grava o ponto de partida e a mesma escolha em todas as seleções daquele tipo, inclusive as guardadas de marketplaces desligados. Nesse período, a confirmação de desligar ainda não fala da seleção apagada (§5): a escolha da tela é a do tipo e continua lá.

### 5. Seleção de um destino desligado

| Destino | O que acontece com a seleção ao desligar |
| --- | --- |
| Marketplace com origem | Fica guardada, **sem prazo**, até ele ser reconectado. |
| Conexão manual, migrada sem origem ou portal | É apagada na mesma transação, porque nada a recuperaria. A confirmação avisa. |

- Vale para todo desligamento: pelo dono, pelo marketplace (`/oauth/revoke`, `rejected`, `ended`) ou por reuso de código.
- **Reconexão da mesma origem.** Autorizar de novo um marketplace ligado mantém a linha da conexão, e com ela a seleção. Se ele estava desligado, nasce outra linha, e a transação que a cria passa para ela a seleção da conexão desligada mais recente daquela origem. O que restar das mais antigas é apagado.
- **Oferta criada enquanto ele estava desligado** segue o ponto de partida. A seleção guardada não a conhece, então a reconexão grava `shared = false` para as ofertas criadas depois do desligamento que estão fora do ponto de partida e não têm linha na seleção.
- **"Tirar da lista"** uma conexão encerrada só a esconde: limpa o `status`, que é o que a põe na lista, em vez de apagar a linha. Arrumar a tela não apaga a seleção.
- Não há prazo porque a seleção não tem dado pessoal nem segredo, ocupa pouco e some com a oferta. Um prazo exigiria uma limpeza periódica e faria ofertas retiradas voltarem sem aviso. O consentimento da reconexão diz que a escolha anterior foi recuperada e mostra a contagem.

### 6. Feed v2 e aviso de mudança por conexão

- **Leitura.** A conferência da chave passa a devolver a conexão dona dela. A leitura por páginas e a busca por ids usam o mesmo filtro, com a seleção **daquela** conexão. Uma oferta fora da seleção se comporta como retirada: não vem na página nem na busca. O contrato, o cursor e as respostas não mudam. O filtro também exige, na mesma consulta, que o destino continue ligado: se ele for desligado no meio da leitura, a resposta sai sem ofertas, e não com as que o dono tirou.
- **Conteúdo do aviso.** Para cada conexão, `offers.changed` junta:
  - as ofertas alteradas depois da marca d'água dela **e que estão na seleção dela**;
  - as ofertas cuja linha em `destination_offers`, daquela conexão, tem `changed_at` depois da marca d'água, marcadas ou desmarcadas;
  - as de `feed_offer_changes`, que fica só com o que vale para todas as conexões: oferta apagada, e município ou bairro antigo ligado à lista. A que ainda existe passa pelo filtro da seleção.
- **Um marketplace não recebe aviso de mudança na seleção de outro.** Marcar ou desmarcar deixa de gravar em `feed_offer_changes`. Só a escolha que mudou de fato atualiza `changed_at`.
- **Exceção registrada.** O id de uma oferta **apagada** vai a todas as conexões com aviso, mesmo às que não a recebiam, como no ADR-023: a seleção some junto com a oferta. O id é aleatório e não leva dado nenhum, e a busca por ele volta vazia.
- A seleção copiada ao conectar, ou recuperada ao reconectar, não gera aviso: a marca d'água começa no consentimento, e o marketplace faz a leitura completa ao conectar.

### 7. Pendências e contagem pelo formato do destino

- **Pendências.** São calculadas pelo formato. O VRSync tem as de hoje (`offerIssues` e `siteIssues`, usadas pela tela e pelo feed); o feed v2 não tem nenhuma. Uma pendência do VRSync não tira a oferta dos marketplaces. Um formato novo traz a própria função de pendências.
- **Contagem.** A unidade é a que o destino cobra ou mostra:

  | Formato | Unidade | O que conta |
  | --- | --- | --- |
  | `vrsync` | **anúncios** | Um por `Listing` do XML: venda e aluguel do mesmo imóvel contam **um**. |
  | `feed-v2` | **ofertas** | Uma por item do feed. |

- A tela mostra o que está **selecionado** e o que está **indo**, na mesma unidade. O segundo número sai da mesma função que monta o feed, então os dois não divergem. Sem o e-mail do site, o VRSync não leva nada, e a contagem do que está indo é zero.

### 8. Exportação e importação

- O pacote leva **só o ponto de partida**, nos campos que já existem em cada oferta: `shareOnMarketplace` e `shareOnPortals`. Não leva a lista de destinos, a seleção de cada um, endereços, chaves nem tokens.
- **A versão do formato não muda por isso** (continua 1.5). Os campos, os tipos e o efeito na importação são os mesmos: dizer se a oferta vai aos marketplaces e aos portais do site de destino. Uma instalação anterior, com uma seleção por tipo, lê o pacote novo corretamente. Muda só a descrição dos campos no JSON Schema e no guia.
- **Pacotes 1.x.** As duas marcas viram o ponto de partida.
- **Importação em um site que já tem destinos.** A oferta importada entra neles pelo ponto de partida: com a marca falsa, a transação do imóvel grava `shared = false` em todas as seleções daquele tipo, inclusive as guardadas. O `catalog.reset` da importação continua cobrindo o aviso.
- O guia da exportação avisa que a seleção de cada destino não vai no pacote.

### 9. Estatísticas anônimas e demonstração

- `features.portals` continua sim ou não e passa a indicar **ao menos um portal ligado**. O contrato e a versão das estatísticas não mudam, e a quantidade de portais não é enviada.
- A restauração da demonstração já apaga os portais e as conexões, e `destination_offers` sai com as ofertas.

### 10. Quem vê e quem muda

Só o dono vê os destinos, muda a seleção e o ponto de partida. As rotas usam `requireOwner` e CSRF, como hoje. A oferta cadastrada por corretor ou assistente entra em todos os destinos, como hoje.

A tela, em `/painel/destinos`, substitui o item de menu "Marketplace". Google e Agentes de IA ficam em um item próprio. `/painel/marketplace` e `/painel/portais` redirecionam para ela. `/painel/marketplace?voltou=1` faz parte do contrato publicado da conexão ([ADR-019 §7](adr-019-conexao-a-marketplaces-por-oauth.md#7-consentimento-na-instalação-aprovação-no-marketplace)) e continua funcionando.

---

## Alternativas consideradas

### A — Uma tabela `destinations` para marketplaces e portais — *rejeitada porque* a conexão de marketplace tem mais de trinta colunas que não fazem sentido num portal, e mover as chaves ativas para outra tabela arrisca parar o feed na atualização. A visão comum dá a mesma tela sem mover nada.

### B — Uma linha por oferta em cada destino, marcada ou não — *rejeitada porque* toda oferta nova precisaria gravar até 20 linhas, e um caminho de criação esquecido (formulário, importação, pedido de proprietário) deixaria a oferta fora dos feeds sem ninguém perceber.

### C — Guardar só as ofertas que vão (lista de inclusão) — *rejeitada pelo mesmo motivo da B*: a regra é que a oferta nova entra em todos os destinos. A lista de exceções dá isso sem gravar nada. O custo é que um erro na gravação divulga a oferta em vez de escondê-la, com o dado que o site já mostra.

### D — Um ponto de partida só, comum a marketplaces e portais — *rejeitada porque* juntar as duas colunas perde a escolha atual: exigir as duas esconderia ofertas, e aceitar qualquer uma divulgaria o que o dono tirou. Também mudaria o formato da exportação.

### E — Destino novo copia a seleção de outro destino — *rejeitada porque* o dono teria de escolher o modelo, e o primeiro destino não teria de onde copiar. Pode entrar depois como atalho na tela.

### F — Desmarcar em um destino muda também o ponto de partida — *rejeitada porque* tirar uma oferta de um portal por causa da cota do plano a tiraria também dos portais seguintes, sem o dono ver. A contagem antes de ligar e a lista própria deixam a regra visível.

### G — Prazo para a seleção guardada (por exemplo, 12 meses) — *rejeitada porque* depois dele as ofertas retiradas daquele marketplace voltariam sem aviso, e a instalação não tem tarefa periódica garantida para a limpeza.

### H — Reaproveitar a linha da conexão desligada ao reconectar — *rejeitada porque* a linha antiga pode ainda ter um `connection.revoked` a enviar, com o token antigo (ADR-023). Passar a seleção para a linha nova não mexe nesse estado.

### I — Uma linha de chave por troca, ligada ao portal — *rejeitada porque* pede uma tabela a mais para um histórico que ninguém usa. Trocar a chave na mesma linha é o que as conexões de marketplace já fazem.

### J — Identificar o portal no endereço (`?portal=<id>`) — *rejeitada porque* o endereço atual não tem esse parâmetro e precisa continuar valendo. Com até 10 portais, achar o dono da chave custa pouco.

### K — Coluna da conexão em `feed_offer_changes` — *rejeitada porque* a chave primária é a oferta, e a seleção precisaria ser gravada em dois lugares. A data na própria linha da seleção basta.

---

## Consequências

### Positivas

- Cada portal tem endereço, última leitura e seleção próprios. Desligar ou trocar um não afeta os outros.
- A mesma oferta pode ir a um destino e não a outro, inclusive entre dois marketplaces.
- A atualização não pede ação do dono: o endereço, as chaves e o conteúdo de cada feed continuam iguais.
- Quem lê os feeds não muda nada: a seleção só decide quais ofertas aparecem.
- O pacote de exportação continua compatível nos dois sentidos.

### Negativas / trade-offs

- A oferta nova entra sozinha em todos os destinos e pode passar da cota de um portal. A contagem por destino mostra isso, mas o site não conhece a cota.
- Tirar uma oferta de todos os destinos não a tira do ponto de partida. São duas ações.
- `destination_offers` não tem chave estrangeira para o destino. A limpeza depende do código que desliga.
- A seleção de cada destino não vai na exportação: em outra instalação, o dono a refaz.
- Desligar um portal apaga a seleção dele, mesmo que o dono o recrie com o mesmo nome.

---

## Plano de execução

| Issue | Entrega |
| --- | --- |
| #319 | Este ADR, as regras `planned` no blueprint, a seção do handbook e a seleção por destino no guia do feed. |
| #320 | Vários portais (§2), com a migração do endereço atual. |
| #398 | `destination_offers`, ponto de partida, feeds e avisos por conexão, reconexão (§3 a §6). |
| #321 | Tela Portais e marketplaces (§1 e §10). |
| #399 | Ponto de partida na exportação e na importação (§8). |
| #400 | Escolha, pendências e contagem na tela de cada destino, e o ponto de partida (§4 e §7). |
| #324 | Levantamento de outros formatos de portal. Pode correr em paralelo. |

Cada issue troca `planned` por `implemented` em `sharing_destinations`, no blueprint de backend, e atualiza as regras antigas que ela substitui.

As migrações da #320 e da #398 só acrescentam colunas e uma tabela, e não apagam a escolha atual. Voltar à versão anterior continua pedindo o backup do banco, como em toda versão com migração ([guia de atualização](../guides/updating.md#se-algo-der-errado)).

---

## Riscos

- **Oferta retirada que volta a ser divulgada.** É o erro mais provável de um caminho esquecido (destino novo, reconexão, importação), porque par sem linha vai ao destino. Mitigação: as funções que criam, desligam e reconectam destinos são o único lugar que grava a seleção inicial, e os testes da #398 e da #399 cobrem cada caminho.
- **Aviso para a conexão errada, ou aviso que falta.** Mitigação: o conteúdo sai da seleção da própria conexão, e `destination_offers` entra na varredura de `test/marketplace-notice-coverage.test.ts`. A leitura completa do marketplace cobre o aviso perdido.
- **Mesmo endereço em vários portais depois da migração.** Enquanto o dono não criar um endereço para cada um, eles continuam juntos. Mitigação: o nome "Portais" e a tela explicam a situação.
- **Confusão entre a seleção e o ponto de partida.** Mitigação: partes separadas na tela, com o efeito escrito em cada uma, e a contagem antes de ligar um destino.
