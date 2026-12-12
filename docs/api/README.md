# Feed do marketplace

> O feed VRSync para os portais (#174) tem guia próprio: [`vrsync/`](vrsync/README.md). O formato da exportação dos dados do site (#25) está em [`site-export/`](site-export/README.md). O feed de Novidades que o site busca no projeto (#204) está em [`news-feed/`](news-feed/README.md). As consultas de agentes de IA por MCP (#30) estão em [`agents/`](agents/README.md). O envio das estatísticas anônimas da instalação (#205) está em [`install-stats/`](install-stats/README.md). O "Entrar com Google" pelo provedor de identidade (#37, #330) usa OpenID Connect, e o que o provedor precisa oferecer está no [ADR-003](../adr/adr-003-autenticacao-do-painel.md#o-que-o-provedor-de-identidade-precisa-oferecer). O provedor de identidade não é marketplace e não lê o feed.

> **Conexão a vários marketplaces.** O protocolo de conexão pelo OAuth 2.0, com a instalação como servidor de autorização, está especificado em [`marketplace/`](marketplace/README.md) ([ADR-019](../adr/adr-019-conexao-a-marketplaces-por-oauth.md), #329). O marketplace se conecta com uma biblioteca comum de cliente OAuth 2.0, e a chave do feed é o token de acesso. O site guarda várias conexões, cada uma com a própria chave (#331).

Contrato que cada instalação oferece ao marketplace: **feed v2** ([ADR-023](../adr/adr-023-feed-do-marketplace-v2.md), #371), que substitui o v1 do [ADR-004](../adr/adr-004-conexao-com-o-marketplace.md). O documento normativo é o [OpenAPI 3.1 do v2](marketplace-feed-v2.openapi.json), gerado dos schemas de [`src/marketplace/contract.ts`](../../src/marketplace/contract.ts). O aviso de mudança é especificado no [protocolo de conexão](marketplace/README.md#aviso-de-mudança) e também aparece no OpenAPI, em `webhooks.changeNotice`. Este guia resume o uso e basta para implementar o lado do marketplace.

> **Situação.** Contrato v2 publicado na #372. A instalação serve a leitura paginada e a busca por ids desde a #373, que retirou o v1 sem período de convivência, porque ele não estava em uso em produção. O aviso de mudança é enviado desde a #374, todos os caminhos de escrita o disparam desde a #375, e o dono vê no painel o último aviso entregue e a última falha desde a #376.

Neste documento, **precisa** indica obrigação, **recomenda-se** indica uma prática que só deve ser diferente com motivo, e **pode** indica uma opção.

## Sumário

- [Três mecanismos](#três-mecanismos)
- [Conectar](#conectar)
- [Leitura completa](#leitura-completa)
- [Busca por ids](#busca-por-ids)
- [Aviso de mudança](#aviso-de-mudança)
- [Reconciliação](#reconciliação)
- [Respostas e erros](#respostas-e-erros)
- [Conteúdo](#conteúdo)
- [Seleção por destino](#seleção-por-destino)
- [Versões](#versões)

## Três mecanismos

| Mecanismo | Quem chama | Para quê |
| --- | --- | --- |
| [Aviso de mudança](#aviso-de-mudança) | A instalação chama o marketplace | Dizer **quais** ofertas mudaram. É só uma pista, sem dados. |
| [Busca por ids](#busca-por-ids) | O marketplace chama a instalação | Buscar só as ofertas avisadas, até 100 por pedido. |
| [Leitura completa](#leitura-completa) | O marketplace chama a instalação | Reconciliar de tempos em tempos, paginando por cursor. Cobre os avisos perdidos e as conexões sem aviso. |

```mermaid
sequenceDiagram
  autonumber
  participant I as Instalação
  participant M as Marketplace
  Note over I: o dono edita, retira ou publica ofertas
  Note over I: 60 s sem mudanças (no máximo 5 min)
  I->>M: POST webhook_endpoint (offers.changed, offerIds)
  M-->>I: 202 (processa depois)
  M->>I: GET /api/marketplace/v2/offers/lookup?ids=...
  I-->>M: ofertas que continuam divulgadas
  Note over M: publica o que voltou, retira o que não voltou
  loop reconciliação, ao menos a cada 6 h
    M->>I: GET /api/marketplace/v2/offers?limit=500&cursor=...
    I-->>M: página (nextCursor)
  end
  Note over M: só depois da última página, retira o que não confirmou na passada
```

Todos os pedidos ao feed levam a chave no cabeçalho, nunca na URL:

```http
Authorization: Bearer imobiliaria_aberta_feed_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
```

## Conectar

A chave é de somente leitura e opaca: trate-a como um texto de até 255 caracteres, sem conferir prefixo nem formato. As chaves novas começam com `imobiliaria_aberta_feed_`, e as emitidas antes da #331, com `ore_feed_`, continuam valendo. O site guarda só o hash dela.

Cada conexão tem a própria chave: o site se conecta a até 10 marketplaces ao mesmo tempo, com uma conexão por origem (#331, [ADR-019](../adr/adr-019-conexao-a-marketplaces-por-oauth.md#6-uma-conexão-por-origem-do-client_id)). Se o dono desligar uma conexão, ou se a mesma origem conectar de novo, a chave anterior dela deixa de valer na hora, e as das outras conexões continuam.

### Pelo OAuth 2.0

O marketplace se conecta pelo [protocolo de conexão](marketplace/README.md), com uma biblioteca comum de cliente OAuth 2.0: a chave do feed é o token de acesso, e o endereço do feed está em `imobiliaria_aberta.feed_endpoint`, nos metadados da instalação. A conexão pode começar no marketplace (o usuário informa o endereço do site) ou no painel do site: o dono informa o endereço do marketplace, o site lê a [descoberta](marketplace/README.md#descoberta-do-marketplace) dele e leva o navegador a `connect_uri?site=<origem do site>` (#333).

Para receber o [aviso de mudança](#aviso-de-mudança), o marketplace declara no documento do cliente a capacidade `feed.notify` e o `webhook_endpoint`. Conexões feitas antes de declarar precisam de uma nova autorização.

> O fluxo por redirecionamento da #206 (`feed_authorization_endpoint`, `feed_credential_endpoint` e o retorno `/painel/marketplace/retorno`) foi removido na #333. Não o implemente num marketplace novo. A chave que ele entregou continua lendo o feed, como conexão "migrada", até o dono reconectar pelo marketplace.

### Copiando a chave

Para serviços que não implementam o protocolo de conexão:

1. O dono do site abre **Portais e marketplaces** no painel, dá um nome à conexão (por exemplo, o nome do marketplace) e clica em "Gerar chave para copiar". Cada vez cria uma conexão manual nova, sem origem.
2. O painel mostra uma vez a chave e o endereço do feed (`https://<site>/api/marketplace/v2/offers`).
3. O dono informa os dois no marketplace.

A conexão manual **não recebe aviso de mudança**: o serviço faz só a [leitura completa](#leitura-completa), com o mesmo intervalo recomendado na [reconciliação](#reconciliação).

## Leitura completa

```http
GET /api/marketplace/v2/offers?limit=500 HTTP/1.1
Host: imobiliaria-exemplo.test
Authorization: Bearer imobiliaria_aberta_feed_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
```

| Parâmetro | Regra |
| --- | --- |
| `limit` | Opcional. Ofertas por página, de 1 a 500; sem o parâmetro, 100. Pode mudar de uma página para outra. Fora da faixa, ou não inteiro, a resposta é `400` com `invalid_request`. |
| `cursor` | Opcional. O `nextCursor` da página anterior, **como veio**. Sem o parâmetro, a primeira página. |

Cada página traz `version`, `generatedAt`, `installationVersion`, o bloco `advertiser`, as `offers` e o `nextCursor`. Veja os exemplos `firstPage` e `lastPage` no OpenAPI (`paths./api/marketplace/v2/offers.get.responses.200`).

- **Ordem.** As ofertas vêm em ordem crescente de `id`. Não compare ids do seu lado: a ordem é garantia da instalação para a paginação.
- **Cursor opaco.** Um texto base64url de até 512 caracteres. Não o interprete nem o monte. Ele não expira, mas pode deixar de valer depois de uma atualização da instalação: a resposta é então `400` com `invalid_cursor`, e a leitura recomeça do início.
- **Fim.** `nextCursor` vem `null` na última página. Uma página pode vir vazia, inclusive a última.
- **Anunciante.** Toda página traz o bloco `advertiser`. Se ele mudar durante a leitura, vale o da página mais recente.
- **Garantia.** Uma oferta que existe do começo ao fim da leitura vem **exatamente uma vez**, mesmo que seja editada no meio. Uma oferta criada ou retirada durante a leitura pode vir ou não; o aviso ou a leitura seguinte a acerta.

### Retirada por ausência

**A ausência numa página não significa nada.** Só depois da última página (`nextCursor` `null`) o marketplace pode retirar as ofertas do site que não vieram, e só as que ele **não confirmou desde o início da passada**:

1. Anote o momento `inicio` antes de pedir a primeira página.
2. A cada oferta recebida, numa página ou numa [busca por ids](#busca-por-ids), publique-a ou atualize-a e anote que ela foi confirmada naquele momento.
3. Depois da última página, retire as ofertas do site cuja última confirmação é anterior a `inicio`.

Sem o passo 2 para as buscas, uma oferta trazida por um aviso durante a passada, com `id` anterior ao cursor, não viria em nenhuma página e seria retirada por engano.

**Uma leitura interrompida não retira nada:** erro de rede, prazo vencido, `5xx`, `429` ou `400 invalid_cursor` no meio da passada. As ofertas já recebidas podem ser publicadas ou atualizadas. Pode-se continuar do último cursor (ele não expira) ou recomeçar do início.

A exceção é o `401`: a chave não vale mais, e todas as ofertas do site saem, mesmo no meio da passada.

## Busca por ids

```http
GET /api/marketplace/v2/offers/lookup?ids=6f1c2a7e-0000-4000-8000-000000000102,6f1c2a7e-0000-4000-8000-000000000201,6f1c2a7e-0000-4000-8000-000000000301 HTTP/1.1
Host: imobiliaria-exemplo.test
Authorization: Bearer imobiliaria_aberta_feed_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
```

- `ids` é obrigatório: de 1 a 100 ids de oferta, como o feed os entrega, separados por vírgula. Lista vazia, mais de 100 ids ou id fora do formato UUID respondem `400` com `invalid_request`. Ids repetidos são aceitos.
- **O filtro é o mesmo do feed:** só voltam ofertas publicadas, disponíveis e marcadas para divulgação, em ordem crescente de `id` e cada uma uma vez.
- **Um id pedido que não volta foi retirado**, ficou indisponível, deixou de ser divulgado ou não existe: retire a oferta do marketplace. Não há registro de remoção.
- A resposta tem o mesmo envelope da página, com o bloco `advertiser`, e sem `nextCursor`.

No exemplo, a oferta `…0102` foi retirada e `…0301` nunca existiu; só `…0201` volta:

```json
{
  "version": "2.1",
  "generatedAt": "2026-12-11T15:02:00.000Z",
  "installationVersion": "0.4.0",
  "advertiser": {
    "name": "Imobiliária Exemplo",
    "url": "https://imobiliaria-exemplo.test/",
    "creci": "J-00000",
    "whatsapp": "5573999990000",
    "email": "contato@imobiliaria-exemplo.test"
  },
  "offers": [
    {
      "id": "6f1c2a7e-0000-4000-8000-000000000201",
      "propertyId": "6f1c2a7e-0000-4000-8000-000000000002",
      "url": "https://imobiliaria-exemplo.test/imoveis/6f1c2a7e-0000-4000-8000-000000000002?finalidade=sale",
      "purpose": "sale",
      "priceCents": 11990050,
      "currency": "BRL",
      "condoFeeCents": null,
      "iptu": null,
      "conditions": [],
      "property": {
        "type": "land",
        "title": "Terreno plano com 450 m²",
        "description": "",
        "bedrooms": null,
        "bathrooms": null,
        "parkingSpaces": null,
        "builtArea": null,
        "landArea": 450
      },
      "location": {
        "precision": "point",
        "cityCode": 2925303,
        "city": "Porto Seguro",
        "state": "BA",
        "neighborhood": "Village",
        "reference": "Rua Exemplo, perto da praça",
        "latitude": -16.4321,
        "longitude": -39.0654
      },
      "photos": [],
      "attributes": [],
      "responsible": null,
      "publishedAt": "2026-10-02T18:45:00.000Z",
      "availabilityCheckedAt": "2026-11-30T10:15:00.000Z",
      "updatedAt": "2026-11-30T10:15:00.000Z"
    }
  ]
}
```

## Aviso de mudança

O marketplace que declara a capacidade `feed.notify` e o `webhook_endpoint` no documento do cliente recebe da instalação um `POST` magro, autenticado com o `connection_token` que ele entregou na conexão:

```http
POST /api/conexoes/avisos HTTP/1.1
Host: marketplace.exemplo.test
Authorization: Bearer mkt_conexao_3f9a7c1e5b2d4f6a8c0e9b7d5f3a1c2e
Content-Type: application/json
```

```json
{
  "version": "1",
  "eventId": "3b0e4c1a-0000-4000-8000-00000000e001",
  "type": "offers.changed",
  "offerIds": ["6f1c2a7e-0000-4000-8000-000000000102", "6f1c2a7e-0000-4000-8000-000000000201"],
  "occurredAt": "2026-12-11T15:00:00Z"
}
```

| `type` | O que o marketplace faz |
| --- | --- |
| `offers.changed` | Busca os `offerIds` pela [busca por ids](#busca-por-ids): publica o que voltou e retira o que não voltou. |
| `advertiser.changed` | Lê uma página do feed (por exemplo, `limit=1`) e atualiza o anunciante. |
| `connection.revoked` | Lê o feed e só retira as ofertas do site se ele responder `401`. |
| `catalog.reset` | Faz a [leitura completa](#leitura-completa). |

**O aviso é só uma pista.** Nunca publique nem retire nada com base no conteúdo dele: os dados vêm sempre do feed. Responda `2xx` em até 5 segundos, antes de buscar, e processe depois. Descarte avisos repetidos pelo `eventId`. Avisos podem chegar repetidos, fora de ordem ou nunca chegar; a [reconciliação](#reconciliação) cobre os perdidos.

As regras completas (declaração, autenticação, agrupamento, novas tentativas, esquema e exemplos de cada tipo) estão em [Aviso de mudança](marketplace/README.md#aviso-de-mudança), na especificação do protocolo.

## Reconciliação

A leitura completa periódica é a rede de segurança do marketplace. A frequência é escolha dele, e **recomenda-se no máximo 6 horas** entre duas leituras completas de cada site.

O intervalo define o atraso máximo até um imóvel retirado sair do marketplace quando o aviso não chega:

| Situação | Quando o imóvel retirado sai do marketplace |
| --- | --- |
| Aviso entregue | Minutos depois: a instalação agrupa as mudanças por 60 segundos (no máximo 5 minutos), e o marketplace busca os ids. |
| Aviso perdido, instalação fora do ar no momento ou marketplace sem `feed.notify` | Na leitura completa seguinte: até o intervalo escolhido. |
| Conexão manual | Na leitura completa seguinte: até o intervalo escolhido. |

Uma leitura completa custa `ceil(ofertas / limit)` pedidos. Com `limit=500`, um catálogo de 1.000 ofertas cabe em 2 pedidos. Recomenda-se também uma leitura completa logo depois de conectar ou de reconectar.

## Respostas e erros

Valem para a leitura completa e para a busca por ids. Toda resposta sai com `Cache-Control: no-store`.

| Resposta | Significado | O que o marketplace faz |
| --- | --- | --- |
| `200` | Página ou resultado da busca. | Segue a leitura ou aplica a busca. |
| `400` `invalid_request` | `limit`, `cursor` ou `ids` fora do formato. | Corrige o pedido. A leitura em andamento fica incompleta. |
| `400` `invalid_cursor` | O cursor não vale mais (por exemplo, depois de uma atualização da instalação) ou foi alterado. | Recomeça a leitura completa do início. |
| `401` `invalid_token` | Chave ausente, desconhecida ou revogada (conexão desligada ou com a chave trocada). Vem com `WWW-Authenticate: Bearer`. | Retira todas as ofertas do site. |
| `429` | Mais de 60 pedidos por minuto com a mesma chave, somando páginas e buscas. | Espera os segundos de `Retry-After`. A leitura em andamento fica incompleta. |

Os corpos de erro trazem `error` e, às vezes, `error_description`, um texto para quem depura (não o mostre ao usuário):

```json
{
  "error": "invalid_request",
  "error_description": "limit precisa ser um número inteiro de 1 a 500."
}
```

```json
{
  "error": "invalid_cursor",
  "error_description": "O cursor não vale mais. Recomece a leitura completa do início."
}
```

```json
{ "error": "invalid_token" }
```

## Conteúdo

O feed traz só ofertas **publicadas, disponíveis e marcadas para divulgação**, com o que o anúncio do site mostra. O item de oferta é o mesmo do v1.1:

- um item por oferta; venda e aluguel do mesmo imóvel compartilham o `propertyId`;
- preço, condomínio e IPTU em centavos de real (`currency` é sempre `BRL`);
- condições só quando marcadas; ausência significa "não informado", nunca uma negativa;
- localização cortada na precisão escolhida pelo corretor (`location.precision`): bairro, referência e ponto vêm `null` quando não autorizados;
- fotos pela URL pública do site, na ordem da galeria, com as [versões reduzidas](#fotos-e-versões-reduzidas) desde a 2.1;
- campos adicionais públicos (rótulo, valor e unidade);
- corretor responsável só se estiver visível no site;
- datas de publicação, da última confirmação de disponibilidade e da última mudança;
- em cada resposta, a versão da Imobiliária Aberta instalada no site (`installationVersion`, `null` quando desconhecida), para saber se a instalação está atualizada.

Ofertas de temporada não entram no feed ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md#atualização--temporada-fora-dos-feeds-241)).

Nunca saem: proprietário, observações, endereço oculto, campos adicionais internos, usuários do painel, autor do cadastro, pessoas ocultas da Equipe e estatísticas.

As conversões para VRSync e RESO estão no [mapeamento](../research/vrsync-reso-mapping.md).

### Fotos e versões reduzidas

Desde a 2.1, cada foto pode trazer `variants`: versões da mesma foto reduzidas pela largura, em JPEG, para o marketplace não precisar baixar a original, que é pesada, nem redimensionar por conta própria.

```json
{
  "url": "https://imobiliaria-exemplo.test/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c.jpg",
  "position": 1,
  "width": 2048,
  "height": 1365,
  "variants": [
    {
      "url": "https://imobiliaria-exemplo.test/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c-160.jpg",
      "width": 160,
      "height": 107
    },
    {
      "url": "https://imobiliaria-exemplo.test/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c-480.jpg",
      "width": 480,
      "height": 320
    },
    {
      "url": "https://imobiliaria-exemplo.test/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c-800.jpg",
      "width": 800,
      "height": 533
    },
    {
      "url": "https://imobiliaria-exemplo.test/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c-1200.jpg",
      "width": 1200,
      "height": 800
    },
    {
      "url": "https://imobiliaria-exemplo.test/fotos/0f9e8d7c-6b5a-4f3e-8d1c-0b9a8f7e6d5c-1600.jpg",
      "width": 1600,
      "height": 1066
    }
  ]
}
```

- **Conteúdo.** Só as versões reduzidas pela largura, em ordem crescente de `width`, e só as de largura **menor** que a da original: a instalação nunca amplia. Recortes (como a imagem de compartilhamento) ficam de fora. A `url` é absoluta, no endereço do site.
- **Opcional.** Foto sem `variants`, ou com a lista vazia, vale como antes: use a `url`. O campo não vem, por exemplo, quando a foto é menor que a menor versão ou grande demais para a instalação reduzir.
- **Dimensões esperadas.** `width` e `height` são os da versão que a instalação gera. Se a geração falhar, o endereço da versão entrega a original. Confira as dimensões do arquivo recebido.
- **Mesmo filtro da original.** A versão responde `404` quando a original responderia: quando o imóvel não tem mais oferta publicada e disponível no site.
- **Endereço estável.** Enquanto a foto não muda, o endereço da versão também não muda. Foto nova ganha outro endereço e gera `offers.changed`. Copie a versão uma vez e só baixe de novo quando o endereço mudar.
- **Concorrência.** A versão pode ser gerada no primeiro pedido, uma por vez, numa hospedagem compartilhada. Baixe no máximo **2 fotos ao mesmo tempo** por instalação.

## Seleção por destino

> Decidido no [ADR-024](../adr/adr-024-destinos-de-divulgacao.md) e implementado na #398. O dono faz a escolha de cada conexão na tela dela, desde a #400.

O dono do site escolhe as ofertas **de cada conexão**. Duas chaves do mesmo site podem, então, receber listas diferentes. O contrato não muda: os caminhos, os campos, o cursor, os erros e a `version` são os mesmos, e o marketplace não precisa alterar nada.

- **O filtro é o da conexão dona da chave**, igual na [leitura completa](#leitura-completa) e na [busca por ids](#busca-por-ids). Onde este guia diz "marcadas para divulgação", leia "marcadas para esta conexão".
- **Uma oferta que o dono tira da sua conexão se comporta como retirada.** Ela deixa de vir na página e na busca, mesmo que continue no site e em outros marketplaces. A resposta não diz o motivo.
- **O aviso segue a seleção.** Marcar ou desmarcar uma oferta gera `offers.changed` só para a conexão afetada. Uma oferta fora da sua seleção não gera aviso quando é editada. A exceção é a oferta apagada: o id dela pode chegar a quem nunca a recebeu, e a busca volta sem ela.
- **Conexão nova** começa com todas as ofertas, menos as que o dono deixou fora dos destinos novos. A oferta criada depois entra em todas as conexões, até o dono a tirar.
- **Reconectar** pela mesma origem mantém a seleção, mesmo depois de a conexão ter sido desligada. A conexão manual, que não tem origem, começa de novo.
- **Não compare sites pela quantidade de ofertas.** O feed mostra o que o dono escolheu para a sua conexão, não o catálogo inteiro do site.

Os portais que leem o [VRSync](vrsync/README.md) seguem a mesma regra: cada um passa a ter o próprio endereço e a própria seleção, e o XML não muda.

## Versões

| Mudança | Versão |
| --- | --- |
| Campo novo e opcional | Sobe o MINOR de `version` (`2.0` → `2.1`), no mesmo caminho `/v2`. O cliente aceita qualquer `2.x` e ignora campos que não conhece. |
| Campo removido, tipo ou sentido alterado | Novo caminho (`/v3`), servido ao lado do `/v2` enquanto houver marketplace em produção que o leia. |

| Versão | Mudança |
| --- | --- |
| 1.0 | Primeira versão, numa resposta só (#27). |
| 1.1 | `installationVersion` (#206). |
| 2.0 | Leitura paginada por cursor, busca por ids e aviso de mudança; substitui o v1 sem convivência (#371, [ADR-023](../adr/adr-023-feed-do-marketplace-v2.md)). |
| 2.1 | `variants` nas fotos: versões reduzidas pela largura (#387, [Fotos e versões reduzidas](#fotos-e-versões-reduzidas)). |

Depois de mudar o contrato, rode `npm run feed:openapi` e confira o arquivo gerado. O teste [`test/marketplace-feed-v2.test.ts`](../../test/marketplace-feed-v2.test.ts) falha se o OpenAPI ficar diferente do código, se um exemplo não seguir o schema ou se um bloco JSON deste guia não for um dos exemplos.
