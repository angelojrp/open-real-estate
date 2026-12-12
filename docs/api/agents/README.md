# Consultas de agentes de IA (MCP)

Contrato que cada site oferece a agentes de IA pelo MCP (Model Context Protocol), decidido no [ADR-018](../../adr/adr-018-consultas-de-agentes-de-ia.md) (#30). O documento normativo é o [`mcp-tools.json`](mcp-tools.json), gerado de [`src/agents/contract.ts`](../../../src/agents/contract.ts) por `npm run agents:schema`.

## Conectar

1. O dono do site abre **Google e Agentes de IA › Agentes de IA** no painel e liga o acesso.
2. No cliente MCP, informe o endereço `https://<site>/mcp`, do tipo HTTP ("Streamable HTTP"), sem autenticação.

O servidor fala as versões `2026-07-28`, `2025-11-25` e `2025-06-18` do MCP. Não há sessão nem SSE.

## O que um agente consulta

| Ferramenta | Entrada | Resposta |
| --- | --- | --- |
| `search_offers` | Filtros opcionais: `purpose`, `type`, `locality`, `maxPrice`, `minBedrooms`, `minGuests`, `acceptsFinancing`, `acceptsPets`; paginação com `limit` (até 50, padrão 10) e `offset` | `total` e o resumo das ofertas |
| `get_offer` | `id` da oferta | Descrição, custos, hospedagem (temporada), condições, localização autorizada, fotos e corretor |
| `get_advertiser` | nenhuma | Nome, CRECI, cidades e contatos públicos |

Os valores são em **reais** (o feed do marketplace usa centavos). Toda oferta traz `priceUnit`: `total` na venda, `month` no aluguel e `day` na temporada (`purpose: "seasonal"`, desde a versão 1.1), em que `price` é a diária "a partir de" e datas e valor final se combinam com o corretor. `maxPrice` compara a diária só com `purpose: "seasonal"`; sem ele, a temporada fica fora da faixa. `minGuests` só encontra temporada, e `get_offer` traz a hospedagem em `stay` (`null` nas outras finalidades). Só entram ofertas **publicadas, disponíveis e liberadas para agentes**. Bairro, referência e coordenadas vêm `null` quando o anúncio não os mostra, e a busca também não os usa.

Nunca saem: interessados, visitas, alertas, proprietários, demandas, usuários do painel, estatísticas, campos adicionais internos e endereço oculto.

## Exemplos

Dados fictícios, com as respostas resumidas. Os exemplos da versão atual do MCP usam estes cabeçalhos:

```http
POST /mcp HTTP/1.1
Host: imobiliaria-exemplo.test
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2026-07-28
Mcp-Method: tools/call
Mcp-Name: search_offers
```

### Autorizada: casas à venda no Centro até R$ 500 mil

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_offers",
    "arguments": { "purpose": "sale", "type": "house", "locality": "Centro", "maxPrice": 500000 },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {}
    }
  }
}
```

Resposta `200`, com o resultado em `result.structuredContent` (e o mesmo JSON, como texto, em `result.content`):

```json
{
  "total": 1,
  "offset": 0,
  "offers": [
    {
      "id": "6f1c2a7e-0000-4000-8000-000000000101",
      "propertyId": "6f1c2a7e-0000-4000-8000-000000000001",
      "url": "https://imobiliaria-exemplo.test/imoveis/6f1c2a7e-0000-4000-8000-000000000001?finalidade=sale",
      "purpose": "sale",
      "price": 450000,
      "priceUnit": "total",
      "type": "house",
      "title": "Casa de 3 quartos com quintal",
      "bedrooms": 3,
      "bathrooms": 2,
      "parkingSpaces": 1,
      "builtArea": 120,
      "landArea": 300,
      "city": "Porto Seguro",
      "state": "BA",
      "neighborhood": "Centro"
    }
  ]
}
```

### Negada: oferta que o dono ocultou

`get_offer` com o `id` de uma oferta oculta. A resposta é a mesma para rascunho, retirada, indisponível ou inexistente:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "resultType": "complete",
    "content": [{ "type": "text", "text": "Oferta não encontrada ou não liberada para agentes." }],
    "isError": true
  }
}
```

### Negada: dado fora do contrato

Não há ferramenta para contatos. Chamar `list_contacts` responde:

```json
{ "jsonrpc": "2.0", "id": 3, "error": { "code": -32602, "message": "Unknown tool" } }
```

Um filtro desconhecido, como `{ "status": "draft" }` em `search_offers`, volta com `isError: true` e "Argumentos inválidos."

### Negada: acesso desligado

Todo pedido a `/mcp` responde `404`, como um endereço que não existe.

## Outras respostas

| Resposta | Significado |
| --- | --- |
| `400` | JSON malformado, versão do MCP não aceita ou cabeçalho diferente do corpo |
| `403` | Pedido de um navegador em outra origem |
| `405` | Método diferente de `POST` |
| `413` | Corpo acima de 16 KiB |
| `429` | Mais de 120 pedidos por minuto; espere os segundos de `retry-after` |

## Versões

Campo ou filtro novo e opcional sobe o MINOR de `version`. Tirar um campo ou mudar o sentido dele pede uma ferramenta com outro nome. O teste [`test/agents.test.ts`](../../../test/agents.test.ts) cobre os exemplos acima e falha se o `mcp-tools.json` ficar diferente do código.
