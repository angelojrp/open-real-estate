# ADR-023 — Feed do marketplace v2: aviso de mudança, busca por ids e paginação

- **Status:** Proposto · especificação na issue #372; implementação nas #373, #374, #375 e #376
- **Data:** 2026-12-11
- **Deciders:** angelojrp (dono do produto), no conceito, nos três mecanismos, no envio agrupado em segundo plano, nos limites e na retirada do v1 (épico #371 e issue #372). Os detalhes técnicos (§4, a validação do §2, a retirada por marcação do §3, as novas tentativas do §6 e o versionamento do §10) são do agente autônomo na #372 e ficam para confirmar na revisão do PR.
- **Escopo:** backend
- **Relacionado:** [ADR-004](adr-004-conexao-com-o-marketplace.md) (este ADR substitui o contrato do feed dele), [ADR-019](adr-019-conexao-a-marketplaces-por-oauth.md) (este ADR o complementa com o aviso de mudança), [ADR-024](adr-024-destinos-de-divulgacao.md) (seleção de ofertas por conexão no feed e no aviso, implementada na #398), [guia do feed](../api/README.md), [especificação do protocolo](../api/marketplace/README.md#aviso-de-mudança), épico #371, [blueprint-backend.yaml](../../architecture/blueprint/blueprint-backend.yaml)

---

## Contexto

O marketplace lê as ofertas de cada instalação por um feed autenticado ([ADR-004](adr-004-conexao-com-o-marketplace.md)). A conexão segue o OAuth 2.0, com a instalação como servidor de autorização, e cada marketplace tem a própria chave ([ADR-019](adr-019-conexao-a-marketplaces-por-oauth.md)). Essas partes continuam valendo.

Este ADR trata de **como o marketplace fica sabendo das mudanças e quanto ele precisa ler para isso**.

### O que existe hoje (e por que não basta)

- **Feed numa resposta só.** `GET /api/marketplace/v1/offers` devolve todas as ofertas divulgadas de uma vez, sem paginação. O tamanho da resposta e o trabalho da instalação crescem com o catálogo.
- **O marketplace lê tudo, mesmo sem mudança.** Para descobrir que um imóvel mudou num catálogo de 1.000, o marketplace baixa os 1.000. O custo de cada leitura acompanha o tamanho do catálogo, não o volume de mudanças.
- **Atraso igual ao intervalo de leitura.** A instalação não tem como avisar. Um imóvel vendido continua no marketplace até a leitura seguinte, e encurtar o intervalo multiplica as leituras completas.
- **O aviso ao salvar ficou para depois.** O ADR-004 (§1) previa que a instalação pudesse avisar o marketplace ao salvar uma oferta, e a #27 adiou essa parte. O ADR-019 (§11) reservou capacidades futuras para isso.
- **O v1 não está em uso em produção.** Nenhum marketplace em produção lê o v1, então o contrato pode mudar sem período de convivência.

---

## Decisão

O feed passa à **versão 2**, que **substitui o v1 sem compatibilidade**. A instalação deixa de ser passiva na integração, com três mecanismos, todos com a chave do feed:

1. o **aviso de mudança**, que a instalação manda ao marketplace com os ids das ofertas que mudaram;
2. a **busca por ids**, para o marketplace buscar só as ofertas avisadas;
3. a **leitura completa paginada por cursor**, para a reconciliação, que cobre os avisos perdidos.

O contrato é publicado no [guia do feed](../api/README.md), no [OpenAPI do v2](../api/marketplace-feed-v2.openapi.json) e na seção [Aviso de mudança](../api/marketplace/README.md#aviso-de-mudança) da especificação do protocolo, que são a referência normativa dos detalhes.

### 1. O v2 substitui o v1, sem convivência

- O v1 sai na #373, junto com o OpenAPI e o teste dele. A regra do ADR-004 de servir o `/v2` ao lado do `/v1` "enquanto houver instalações antigas" não se aplica a esta troca, porque nenhum marketplace em produção lê o v1.
- O item de oferta do v2 é o mesmo do v1.1 (`FeedOffer`), e o bloco `advertiser` também. Mudam o envelope, a paginação e as rotas. `installationVersion` passa a ser obrigatório, com valor `null` quando a versão é desconhecida.
- `version` no corpo é `"2.0"`. Campo novo e opcional sobe o MINOR; mudança incompatível abre o `/v3`, que precisa conviver com o `/v2` se houver marketplace em produção. O cliente aceita qualquer `2.x` e ignora campos que não conhece.
- **Nota de versão (2.1, #387):** cada foto ganhou `variants`, opcional, com as versões reduzidas pela largura. As regras estão no [guia do feed](../api/README.md#fotos-e-versões-reduzidas).
- O `feed_endpoint` dos metadados da instalação passa a apontar para o v2 na #373.

### 2. Leitura completa paginada por cursor

- `GET /api/marketplace/v2/offers?limit=&cursor=`, com as ofertas publicadas, disponíveis e marcadas para divulgação, em **ordem crescente de `id`**.
- `limit` vai de 1 a 500, com padrão 100, e pode mudar de uma página para outra.
- `cursor` é **opaco** para o marketplace: um texto base64url de até 512 caracteres, devolvido como veio. Ele não expira, mas pode deixar de valer depois de uma atualização da instalação.
- `nextCursor` vem `null` na última página. Uma página pode vir vazia.
- **Toda página traz o bloco `advertiser`** (e `installationVersion`); vale o da página mais recente.
- Erros: `limit` fora da faixa, ou `cursor` fora do formato, responde `400` com `{"error": "invalid_request"}`. Cursor que não vale mais responde `400` com `{"error": "invalid_cursor"}`, e o marketplace recomeça a leitura do início. A instalação recusa em vez de ajustar o valor: o erro aparece logo na implementação do marketplace, e não vira um tamanho de página diferente do pedido.
- **Garantia:** o cursor marca o último `id` entregue, e o `id` da oferta não muda. Assim, uma oferta que existe do começo ao fim da leitura vem **exatamente uma vez**, mesmo com edições durante a leitura. Uma oferta criada ou retirada durante a leitura pode vir ou não; o aviso ou a leitura seguinte a acerta.

### 3. Retirada por ausência só depois da leitura completa

A regra "o que não veio foi retirado" continua, mas vale **só depois da última página**. Uma leitura interrompida (erro, `429`, prazo, `invalid_cursor`) não retira nada. O marketplace pode publicar ou atualizar as ofertas que já leu.

A especificação define a retirada **por marcação**: o marketplace anota o momento em que a passada começou e, depois da última página, retira só as ofertas que não confirmou desde esse momento, seja por uma página, seja por uma busca por ids. Sem essa regra, uma oferta trazida por um aviso durante a passada, com `id` anterior ao cursor, não viria em nenhuma página e seria retirada por engano.

### 4. Busca por ids, em rota própria

- `GET /api/marketplace/v2/offers/lookup?ids=<id>,<id>`, com **até 100 ids** por pedido, separados por vírgula.
- **O filtro é o mesmo do feed:** publicada, disponível e marcada para divulgação. As ofertas voltam em ordem crescente de `id`, cada uma uma vez, com o mesmo envelope da página e sem `nextCursor`.
- **Um id que não volta foi retirado**, ficou indisponível, deixou de ser divulgado ou nunca existiu. Não há registro de remoção: a ausência basta.
- Lista vazia, mais de 100 ids ou id fora do formato UUID respondem `400` com `{"error": "invalid_request"}`.
- A rota é própria, e não o mesmo endpoint com `ids` excluindo `cursor` ([alternativa H](#alternativas-consideradas)): a ausência tem sentidos opostos nos dois casos, e a validação, o exemplo e a resposta de cada um ficam separados no OpenAPI.

### 5. Aviso de mudança

- **Declaração.** O marketplace declara o endereço em `imobiliaria_aberta.webhook_endpoint`, no documento do cliente, e a capacidade `feed.notify` em `imobiliaria_aberta.capabilities`. O endereço precisa estar na origem do `client_id`, como os outros endereços do documento ([ADR-019 §6](adr-019-conexao-a-marketplaces-por-oauth.md#6-uma-conexão-por-origem-do-client_id)). A instalação só avisa quando o último consentimento trouxe os dois. Ela lê o documento a cada autorização, então quem passa a declarar o aviso precisa de uma nova autorização.
- **Formato.** `POST` ao `webhook_endpoint`, com `Authorization: Bearer <connection_token>` (o mesmo que a instalação já usa no status) e corpo JSON `{version, eventId, type, offerIds?, occurredAt}`. `offerIds` só existe em `offers.changed`, com 1 a 100 ids, o que cabe numa busca. O aviso **nunca leva a chave do feed**.
- **Tipos**, fechados na versão 1:

  | Tipo | Quando | O que o marketplace faz |
  | --- | --- | --- |
  | `offers.changed` | Ofertas criadas, editadas, retiradas, despublicadas, desmarcadas ou apagadas. | Busca os `offerIds` pela busca por ids; publica o que voltou e retira o que não voltou. |
  | `advertiser.changed` | O bloco `advertiser` mudou (nome, contatos, CRECI). | Lê uma página do feed (por exemplo, `limit=1`) e atualiza o anunciante. |
  | `connection.revoked` | O dono desligou a conexão. | Lê o feed e só retira as ofertas se ele responder `401`. |
  | `catalog.reset` | Muita coisa mudou de uma vez: importação, restauração ou mudanças demais para listar. | Faz a leitura completa. |

  Um tipo novo entra com uma capacidade nova, para a instalação só mandá-lo a quem o declarou.
- **O aviso é só uma pista.** O marketplace nunca publica nem retira nada com base no conteúdo do aviso: ele sempre busca os dados no feed. Também descarta avisos repetidos pelo `eventId`. Um aviso falso, repetido ou fora de ordem só provoca buscas, limitadas pelo limite de leituras da chave.
- **`connection.revoked` pede confirmação.** O marketplace só retira as ofertas depois de receber `401` do feed. Assim, um aviso falso não derruba as ofertas de um site.
- **Expectativas sobre o marketplace.** Ele responde `2xx` em até 5 segundos, antes de buscar os dados, e faz o processamento depois. A instalação ignora o corpo da resposta. Qualquer outra resposta conta como falha: redirecionamento, `4xx`, `5xx`, erro de rede ou prazo vencido.

### 6. Envio em segundo plano, agrupado

O assistente de cadastro grava a cada passo, então o aviso não sai na hora em que o dono salva.

- A escrita no painel só **marca uma pendência** na conexão. O envio nunca atrasa a resposta do painel.
- Um **despachante**, no mesmo padrão do alerta de imóvel novo (disparo depois da resposta e por temporizador, sem cron; [handbook de infra](../../architecture/handbook/handbook-infra.md#tarefas-periódicas-sem-cron)), envia depois de **60 segundos sem mudanças**, com **teto de 5 minutos** desde a primeira mudança pendente.
- Antes de enviar, o despachante **reserva a conexão no banco**, para dois processos não mandarem o mesmo aviso.
- O conteúdo sai de uma **marca d'água por conexão**: o aviso leva tudo o que mudou desde o último aviso entregue *(com o [ADR-024](adr-024-destinos-de-divulgacao.md#6-feed-v2-e-aviso-de-mudança-por-conexão), só o que diz respeito à seleção daquela conexão)*, e a marca só avança quando o envio dá certo. Uma falha não perde mudança: a tentativa seguinte leva as mudanças acumuladas. Mais de 100 ofertas viram vários avisos `offers.changed` ou um `catalog.reset`.
- **Novas tentativas** esperam 1, 5, 15 e 60 minutos e depois 6 horas, repetindo as 6 horas enquanto houver mudança pendente. Um reenvio com o mesmo conteúdo repete o `eventId`; um aviso com mudanças novas ganha outro. Como não há tarefa garantida em segundo plano, esses prazos valem com a instalação no ar.
- O envio passa pelas mesmas proteções de rede da busca de documentos de terceiros (#337), pelo envio por `POST` que os avisos no celular já usam (#234): só `https`, sem redirecionamento, IP público conferido na conexão, depois do DNS, e prazo de 5 segundos. O corpo da resposta é descartado sem ser lido.
- O painel mostra, por conexão, o último aviso entregue e a última falha (#376).

O ADR-004 rejeitou "a instalação envia os dados ao marketplace" como mecanismo principal, porque a hospedagem compartilhada não garante segundo plano nem novas tentativas. O aviso não muda essa decisão: ele não carrega dados, e o feed continua sendo a fonte de verdade. Se a instalação dormir ou o aviso se perder, a reconciliação cobre.

### 7. Reconciliação

- A frequência da leitura completa é **escolha do marketplace**. A especificação recomenda **no máximo 6 horas** entre duas leituras completas.
- **Efeito no tempo até a retirada.** Com o aviso entregue, um imóvel retirado sai do marketplace minutos depois: o agrupamento leva de 1 a 5 minutos, e o marketplace ainda precisa buscar. Sem o aviso (perdido, instalação fora do ar ou conexão manual), o imóvel sai na leitura completa seguinte, então o intervalo escolhido é o atraso máximo.
- Uma leitura completa custa `ceil(ofertas / limit)` pedidos, que contam no limite de 60 por minuto da chave.

### 8. Conexões manuais

A conexão manual (copiar e colar) não tem documento do cliente, então **não recebe aviso**. Quem a usa faz só a leitura completa, com a mesma recomendação de intervalo.

### 9. Limites

| Limite | Valor |
| --- | --- |
| Ofertas por página | 1 a 500 (padrão 100) |
| Ids por busca | até 100 |
| Ids por aviso | até 100 |
| Pedidos ao feed (páginas e buscas somadas) | 60 por minuto por chave, como no v1 |
| Resposta do marketplace ao aviso | `2xx` em até 5 segundos |
| Agrupamento do aviso | 60 segundos sem mudanças, teto de 5 minutos |
| Intervalo recomendado de reconciliação | até 6 horas |

### 10. Contrato publicado e versões

- **Feed.** Os schemas TypeBox de `src/marketplace/contract.ts` (`FeedPage`, `FeedLookup`, `FeedV2Error`) continuam sendo a fonte única. O [OpenAPI do v2](../api/marketplace-feed-v2.openapi.json) é gerado deles por `npm run feed:openapi`, como o do v1. O aviso aparece nele como `webhooks.changeNotice` (OpenAPI 3.1), para o marketplace ter tudo num documento.
- **Aviso.** O aviso é um documento do protocolo de conexão. O JSON Schema [`change-notice-v1.schema.json`](../api/marketplace/change-notice-v1.schema.json) é gerado de `src/marketplace/protocol.ts` por `npm run marketplace:schema`, e o do documento do cliente ganha o `webhook_endpoint`. Os exemplos fictícios ficam em `docs/api/marketplace/examples/`.
- **Testes.** [`test/marketplace-feed-v2.test.ts`](../../test/marketplace-feed-v2.test.ts) e [`test/marketplace-protocol.test.ts`](../../test/marketplace-protocol.test.ts) conferem os esquemas com o código, os exemplos com os esquemas e os blocos JSON dos guias com os exemplos.
- **Versão do protocolo.** Continua `"1"`. O `webhook_endpoint` é opcional, e `feed.notify` é uma capacidade nova: pela regra do ADR-019 (§11), nenhum dos dois muda a versão. O `feed_endpoint` passa a apontar para outro contrato, o que normalmente abriria a versão `"2"`. Pelo mesmo motivo do §1, a troca acontece sem nova versão do protocolo.

---

## Alternativas consideradas

### A — ETag e `304 Not Modified` no feed inteiro — *rejeitada porque* só economiza quando nada mudou no catálogo. Qualquer mudança, mesmo num imóvel, obriga a baixar tudo de novo, e calcular o ETag do catálogo inteiro custa quase a mesma consulta. O aviso com a busca por ids dá o mesmo ganho também quando algo muda.

### B — Leitura incremental por data (`since`) — *rejeitada porque* a oferta que sai do feed (retirada, despublicada, desmarcada, apagada) não aparece numa consulta "mudou desde": seria preciso guardar um registro de remoção com prazo de retenção. Além disso, `updatedAt` teria de cobrir toda mudança visível (fotos, campos, corretor, anunciante), e relógios e transações concorrentes abrem buracos na janela. A busca por ids resolve a remoção pela ausência, sem registro.

### C — Lista de controle com hash por oferta — *rejeitada porque* continua com custo proporcional ao catálogo em cada leitura (um par id e hash por oferta), e cria um contrato novo: a regra do hash precisa ser estável entre versões da instalação, senão toda atualização parece mudar todas as ofertas. O aviso entrega só o que mudou.

### D — Envio do aviso na hora da gravação — *rejeitada porque* o assistente de cadastro grava a cada passo e geraria uma rajada de avisos por imóvel. O envio também atrasaria a resposta do painel e dependeria do marketplace estar no ar naquele instante. O agrupamento de 60 segundos a 5 minutos junta os passos num aviso só.

### E — Autenticação do aviso por HMAC — *rejeitada porque* exige um segredo compartilhado novo, com a entrega e a troca dele no protocolo. O `connection_token` já é um segredo por conexão, entregue no OAuth e conhecido só pelos dois lados, e o TLS protege o conteúdo no caminho. A assinatura também protegeria um conteúdo em que o marketplace não confia: ele sempre busca os dados no feed. Um aviso adulterado ou repetido só provoca buscas.

### F — Autenticação do aviso por JWT assinado pela instalação — *rejeitada porque* exige um par de chaves e a publicação das chaves públicas (JWKS) em cada instalação, com rotação e relógio, num servidor de autorização que hoje não assina nada ([ADR-019 §5](adr-019-conexao-a-marketplaces-por-oauth.md#5-implementação-própria-mínima-do-servidor-de-autorização)). Pelo mesmo motivo da alternativa E, o ganho seria pequeno.

### G — Aviso com os dados completos das ofertas — *rejeitada porque* o marketplace precisaria confiar no conteúdo do aviso. Isso exigiria assinatura, entrega garantida e ordem, que a hospedagem compartilhada não oferece. O aviso magro mantém o feed como fonte de verdade.

### H — Busca por ids no mesmo endpoint do feed — *rejeitada porque* o mesmo endpoint teria dois sentidos para a ausência: na página, ela não significa nada até a última; na busca, significa retirada. O OpenAPI também não descreve bem parâmetros que se excluem. As duas rotas usam a mesma chave, o mesmo limite e o mesmo item de oferta.

### I — Paginação por número de página (`offset`) — *rejeitada porque* uma oferta criada ou retirada durante a leitura desloca as seguintes, e a leitura repete ou pula ofertas. O cursor pelo `id`, que não muda, garante que cada oferta presente durante a leitura venha uma vez.

### J — Cursor pela data da última mudança — *rejeitada porque* editar uma oferta durante a leitura a moveria para o fim da ordem, e ela poderia vir duas vezes. Pela mesma razão, uma oferta editada antes do cursor seria pulada nesta leitura.

### K — Manter o v1 ao lado do v2 por um período — *rejeitada porque* nenhum marketplace em produção lê o v1. Manter as duas versões dobraria as rotas, os testes e a documentação sem atender ninguém.

### L — Fila de avisos em tabela própria — *adiada.* A marca d'água por conexão já garante que nenhuma mudança se perca, sem guardar um registro por aviso. A fila só volta à discussão se a medição mostrar perdas frequentes (épico #371).

---

## Consequências

### Positivas

- O custo de acompanhar um site passa a crescer com o volume de mudanças: um aviso e uma busca de poucos ids, em vez do catálogo inteiro.
- Um imóvel retirado sai do marketplace em minutos quando o aviso chega, sem encurtar o intervalo da leitura completa.
- A leitura completa paginada não depende do tamanho do catálogo para caber numa resposta, e cada oferta vem uma vez mesmo com edições durante a leitura.
- A retirada sem registro de remoção mantém o banco da instalação como está.
- Um marketplace sem aviso, ou uma conexão manual, continua funcionando só com a leitura completa.

### Negativas / trade-offs

- A instalação passa a fazer chamadas de saída para endereços de terceiros, com despachante, reserva, marca d'água e novas tentativas: mais código para revisar com o [checklist de segurança](../../architecture/handbook/handbook-backend.md#7-checklist-de-segurança).
- Toda mudança visível no feed precisa gerar aviso, inclusive as que vêm de fora do painel, como a importação e a revogação (#375). Um caminho esquecido só aparece na reconciliação.
- O marketplace precisa implementar a retirada por marcação e a deduplicação pelo `eventId`, o que é mais do que substituir a lista inteira a cada leitura.
- Sem tarefa garantida em segundo plano, a instalação não promete prazo de entrega. Uma instalação parada não avisa nada até voltar.
- A troca do v1 pelo v2 quebra qualquer leitor do v1 fora de produção, como implementações de exemplo, que precisam ser atualizadas.

---

## Plano de execução

| Issue | Entrega |
| --- | --- |
| #372 | Este ADR, o [guia do feed](../api/README.md), o [OpenAPI do v2](../api/marketplace-feed-v2.openapi.json), a seção [Aviso de mudança](../api/marketplace/README.md#aviso-de-mudança), os esquemas, os exemplos e os testes de conferência. |
| #373 | Feed paginado por cursor e busca por ids; `feed_endpoint` dos metadados apontando para o v2; retirada do v1 (rota, schemas, OpenAPI e teste). |
| #374 | `webhook_endpoint` conferido e guardado na conexão; despachante em segundo plano com pendência, agrupamento, reserva e novas tentativas. |
| #375 | Marca d'água por conexão, avisos explícitos (anunciante, importação, revogação) e teste que confere que todo caminho de escrita visível no feed gera aviso. |
| #376 | Último aviso entregue e última falha na tela do marketplace. |

O blueprint de backend registra as regras como `planned` em `marketplace_feed_v2`, e cada issue atualiza o status ao implementar.

---

## Riscos

- **Caminho de escrita sem aviso.** Uma mudança que não marca pendência deixa o marketplace desatualizado até a reconciliação. Mitigação: marca d'água sobre a data de mudança, avisos explícitos e um teste que percorre os caminhos de escrita (#375); a reconciliação recomendada limita o atraso.
- **Marketplace lento ou fora do ar.** As tentativas se acumulam e as mudanças esperam. Mitigação: prazo de 5 segundos, espera crescente, marca d'água que não perde mudança e a última falha visível ao dono (#376).
- **Aviso forjado.** Quem conhece o endereço pode mandar avisos falsos ao marketplace. Mitigação: o marketplace confere o `connection_token`, nunca confia no conteúdo e confirma `connection.revoked` com `401` no feed; o limite de leituras da chave limita as buscas.
- **Busca de endereços internos (SSRF).** O `webhook_endpoint` vem do documento do cliente. Mitigação: o endereço tem de estar na origem do `client_id` e passa pelas proteções de rede da #337 (só `https`, IP público depois do DNS, sem redirecionamento, prazo e corpo da resposta descartado).
- **`connection_token` exposto em mais um endereço.** Mitigação: só vai ao `webhook_endpoint`, na origem do `client_id`; continua guardado cifrado e fora do log; só permite consultar o status e mandar avisos.
- **Marketplace que retira por ausência no meio da leitura.** As ofertas de um site sumiriam por uma leitura interrompida. Mitigação: a especificação diz em destaque que só a passada completa retira, e o exemplo de implementação segue a retirada por marcação.
