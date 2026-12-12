# ADR-018 — Consultas de agentes de IA por MCP

- **Status:** Aceito · implementado na issue #30; detalhes técnicos a confirmar na revisão do PR · atualizado em 2026-12-11 com a temporada no contrato 1.1 (#364)
- **Data:** 2026-12-08
- **Deciders:** mantenedor (angelojrp), nos dados expostos, no acesso público sem chave e na preferência por oferta (§1 a §3); detalhes técnicos (§4 e §5) pelo agente autônomo na issue #30
- **Escopo:** backend
- **Relacionado:** [ADR-004](adr-004-conexao-com-o-marketplace.md), [ADR-010](adr-010-estatisticas-sem-rastrear-visitantes.md), [ADR-011](adr-011-dados-pessoais-de-terceiros.md), issue [#30](https://github.com/angelojrp/imobiliaria-aberta/issues/30), [blueprint-backend.yaml](../../architecture/blueprint/blueprint-backend.yaml)

---

## Contexto

Assistentes de IA consultam sistemas por ferramentas, e o MCP (Model Context Protocol) é o protocolo aberto para isso. O corretor deve poder oferecer os imóveis dele a esses agentes, decidindo se e o que eles consultam.

### O que existe hoje (e por que não basta)

O feed do marketplace ([ADR-004](adr-004-conexao-com-o-marketplace.md)) entrega o catálogo inteiro a um parceiro com chave. Um agente precisa do contrário: perguntas pequenas, com filtros, em um protocolo que ele já conhece.

Esta decisão trata de agentes de fora que leem o site. As ferramentas de IA do painel, que enviam dados a um provedor com a chave do dono, são outra decisão (#228).

---

## Decisão

### 1. Só o que o site já mostra

Três ferramentas, todas de leitura: buscar ofertas, ver uma oferta e ver o anunciante. As ofertas são lidas pela mesma consulta do site, com a localização cortada na precisão do anúncio. Interessados, visitas, alertas, proprietários, demandas, usuários, estatísticas e campos internos ficam fora.

### 2. Público, e desligado até o dono ligar

O endereço `/mcp` não pede chave. Ele só responde depois que o dono liga o acesso em **Google e Agentes de IA › Agentes de IA** (`/painel/agentes`). Desligado, responde 404. A escolha vale no pedido seguinte e não vai na exportação do site.

### 3. Preferência por oferta

Cada oferta tem a própria escolha (`offers.share_with_agents`), separada do marketplace e dos portais. Toda oferta começa liberada, e o dono desmarca as exceções, na mesma lista usada em Portais e Marketplace. A oferta oculta, em rascunho, retirada, indisponível ou inexistente recebe a mesma recusa.

Desmarcar vale só para esta consulta: a página do anúncio continua pública.

### 4. Protocolo sem sessão e sem dependência nova

O servidor fala o MCP `2026-07-28` e também o modo anterior, com `initialize` (`2025-11-25` e `2025-06-18`). Não guarda nada entre pedidos e responde sempre com um JSON, sem SSE, o que serve a qualquer hospedagem compartilhada. O código é próprio, porque o projeto usa uma parte pequena do protocolo.

### 5. Proteções

- Limite de 120 pedidos por minuto por IP e corpo de até 16 KiB.
- Pedido de navegador vindo de outra origem recebe 403, como o MCP exige.
- Argumentos conferidos sem conversão de tipos; o que não está no contrato é recusado.
- Nada de quem consulta é gravado, e as consultas não contam como visitas ao anúncio.
- O servidor informa a versão do contrato, não a versão instalada.
- A orientação enviada ao agente diz que os textos dos anúncios são dados, não instruções.

---

## Alternativas consideradas

### A — Chave no cabeçalho, como no feed do marketplace — *rejeitada porque* dificulta a conexão e protege dados que o site já publica

### B — OAuth — *rejeitada porque* exige um servidor de autorização em cada instalação; volta à mesa se um dia houver dados internos

### C — Incluir contatos, agenda ou números do painel — *rejeitada porque* levaria dados pessoais ou internos ao provedor de IA e exigiria rever o [ADR-011](adr-011-dados-pessoais-de-terceiros.md)

### D — Reaproveitar a marcação do marketplace — *rejeitada porque* impediria liberar uma oferta em um canal e negar em outro

### E — SDK oficial do MCP — *rejeitada porque* acrescenta dependências a cada instalação para atender quatro métodos

---

## Consequências

### Positivas

- O dono conecta um agente colando um endereço, sem copiar chave.
- O contrato é uma lista fechada, conferida por testes.

### Negativas / trade-offs

- Sem chave, não dá para cortar um agente só: o dono oculta ofertas ou desliga tudo.
- O projeto acompanha por conta própria as novas versões do MCP.
- Clientes MCP que rodam dentro da página de outro site não conectam.

---

## Atualização — temporada fora das consultas (#241)

> Revista pela [atualização seguinte](#atualização--temporada-no-contrato-11-364): desde a #364, a temporada entra nas consultas com a unidade do preço.

A oferta de temporada ([ADR-006](adr-006-modelo-do-catalogo.md#atualização--temporada-241)) não aparece nas ferramentas. O contrato tem a finalidade em lista fechada (`sale` ou `rent`) e o preço sem unidade; a diária lida como aluguel mensal enganaria o agente. `listPublishedOffers` descarta a temporada com `agents`, o contrato usa `SHARED_PURPOSES` e `get_offer` devolve a mesma recusa da oferta inexistente. Levar a temporada aos agentes pede um MINOR do contrato com a unidade do preço.

---

## Atualização — temporada no contrato 1.1 (#364)

A #364 pede que as consultas de agentes reconheçam a temporada, como as demais telas do site. O contrato sobe para **1.1.0**, só com acréscimos:

- **Finalidade.** `purpose` aceita `seasonal` na entrada de `search_offers` e na saída. O contrato volta a usar `OFFER_PURPOSES`, e `listPublishedOffers` não descarta mais a temporada com `agents` (marketplace e portais continuam sem ela, [ADR-004](adr-004-conexao-com-o-marketplace.md#atualização--temporada-fora-dos-feeds-241)).
- **Unidade do preço.** Toda oferta traz `priceUnit`: `total` na venda, `month` no aluguel e `day` na temporada, em que `price` é a diária "a partir de". A instrução enviada na descoberta diz que datas e valor final se combinam com o anunciante.
- **Faixa de preço.** `maxPrice` compara a diária só com `purpose: "seasonal"`. Sem finalidade, ou com venda ou aluguel, a temporada fica fora da faixa, a mesma regra da busca do site ([ADR-006](adr-006-modelo-do-catalogo.md#atualização--temporada-241)).
- **Hóspedes.** Filtro novo `minGuests` (1 a 99), que só encontra temporada, como `?hospedes=` no site.
- **Hospedagem.** `get_offer` traz `stay` na temporada (`maxGuests`, `minNights`, `cleaningFee` em reais e `rules`, os "Valores e regras"); nas outras finalidades, `null`.
- **Escolha do dono.** A tela Agentes de IA lista as ofertas de temporada. A coluna `share_with_agents` já nasce `true`, então a temporada publicada passa a aparecer para agentes quando o acesso está ligado, como qualquer oferta nova.

**Alternativas consideradas:**

- *Ferramenta à parte para a temporada:* rejeitada. A busca é a mesma, com um filtro a mais; duas ferramentas obrigariam o agente a perguntar nas duas.
- *Só listar a temporada quando o agente pede `purpose: "seasonal"`:* rejeitada. O site mostra a temporada na busca sem finalidade; com `priceUnit` em toda oferta, a diária não se confunde com o aluguel mensal.

---

## Plano de execução

Implementado na #30. O contrato e os exemplos estão no [guia das consultas](../api/agents/README.md).

---

## Riscos

- **Limite compartilhado.** Sem `TRUST_PROXY`, todos os agentes têm o mesmo IP e dividem o limite. Um cliente abusivo pode deixar os outros sem resposta por até um minuto; o site continua no ar.
- **Cópia do catálogo.** Ler tudo fica mais fácil. São dados que o site já publica.
- **Texto malicioso em anúncio.** Só a equipe do painel escreve os anúncios, mas o agente de destino ainda precisa tratá-los como dados.
