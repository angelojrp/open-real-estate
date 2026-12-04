# Feed de Novidades

Formato do arquivo que a instalação busca em `NEWS_FEED_URL` para mostrar as **Novidades** no painel: avisos de segurança, versões, dicas e comunicados do projeto ([ADR-014](../../adr/adr-014-novidades-e-estatisticas-da-instalacao.md), #204). O documento normativo é o [JSON Schema](news-feed-v1.schema.json), gerado dos schemas de [`src/news/contract.ts`](../../../src/news/contract.ts) por `npm run news:schema`. Este guia resume o uso para quem publica o feed: o serviço do projeto ou o de um fork.

## A busca

- `GET` no endereço exato de `NEWS_FEED_URL`, no máximo uma busca bem-sucedida por dia (dia de Brasília), no primeiro acesso do dia ao painel, depois da resposta. Depois de uma falha, a instalação tenta de novo uma hora depois.
- Cabeçalhos: só `Accept: application/json` e `User-Agent: open-real-estate`. Sem querystring, cookie, `Authorization`, `Referer`, versão da aplicação nem cabeçalho condicional (`If-None-Match`, `If-Modified-Since`). O feed vem inteiro a cada busca.
- Redirecionamento é tratado como erro. Tempo-limite de 3 segundos e resposta de até 256 KiB.
- O serviço não grava o IP nem os cabeçalhos dessas requisições e não as usa para contar instalações ([ADR-014 §9](../../adr/adr-014-novidades-e-estatisticas-da-instalacao.md#9-o-que-a-instalação-exige-do-serviço-do-projeto)).

## Envelope assinado

A resposta é um JSON (`$defs.Envelope`):

```json
{
  "format": "ore-signed-json",
  "keyId": "2026-12",
  "payload": "{\"version\":\"1.0\",\"generatedAt\":\"2026-12-04T12:00:00Z\",\"expiresAt\":\"2026-12-18T12:00:00Z\",\"items\":[]}",
  "signature": "<Ed25519 dos bytes UTF-8 de payload, em base64url sem preenchimento>"
}
```

- `payload` é o feed em JSON **como texto**. A assinatura vale para os bytes UTF-8 desse texto, sem canonicalização: a instalação confere a assinatura antes de ler o conteúdo.
- `keyId` escolhe a chave pública. As chaves aceitas ficam no código, em [`src/news/trust.ts`](../../../src/news/trust.ts) (`NEWS_PUBLIC_KEYS`), no máximo duas ao mesmo tempo, para a troca de chave. Hoje a lista está vazia: a versão que ligar o serviço do projeto acrescenta a chave e o novo padrão de `NEWS_FEED_URL`.
- O feed inteiro é descartado com `keyId` desconhecido, assinatura que não confere, envelope fora do formato, `payload` fora do schema, MAJOR mais novo que o da instalação, `expiresAt` vencido, `generatedAt` mais de um dia no futuro ou anterior ao do feed guardado. O feed guardado continua valendo, e o log registra só o motivo.

### Gerar o par de chaves e assinar

Com OpenSSL 3. A chave privada fica com quem publica o feed, nunca no repositório.

```sh
# Par de chaves Ed25519
openssl genpkey -algorithm ed25519 -out novidades-privada.pem
openssl pkey -in novidades-privada.pem -pubout -outform DER | base64 -w0
# ↑ o resultado vai em NEWS_PUBLIC_KEYS, com o keyId escolhido

# Assinatura do payload (o arquivo tem exatamente o texto que vai em "payload")
openssl pkeyutl -sign -inkey novidades-privada.pem -rawin -in payload.json \
  | base64 -w0 | tr '+/' '-_' | tr -d '='
```

## Conteúdo

`payload` segue `$defs.Feed`: `version` (`MAJOR.MINOR`), `generatedAt`, `expiresAt` e `items` (até 100). Cada item (`$defs.Item`):

| Campo | Regra |
| --- | --- |
| `id` | Estável entre as publicações: é a chave da marca de lida. Letras, números, `.`, `_` e `-`, até 64. |
| `date` | Data de publicação (ISO 8601). O resumo semanal lista os itens com data na semana que ele cobre. |
| `type` | `security`, `release`, `tip`, `marketplace` ou `community`. `security` aparece numa faixa no Início até ser lido. |
| `title` | Texto simples, até 120 caracteres, em uma linha. |
| `body` | Markdown limitado, até 4.000 caracteres: parágrafos, `**negrito**`, `*itálico*`, listas (`- ` ou `1. `) e `[links](https://...)`. HTML, imagem, título, tabela e código aparecem como texto. |
| `link` | Opcional: endereço para saber mais. |
| `audience` | Opcional: filtros de público (abaixo). |

**Links** (o `link` e os do texto) só `https`, sem usuário e senha, e só para endereços que começam pela origem de `NEWS_FEED_URL` ou por uma página do projeto (`PROJECT_LINK_PREFIXES` em `trust.ts`). Um item com link fora da lista é descartado inteiro, não só o link.

**Item fora do schema** (tipo desconhecido, campo além do limite, data inválida) é descartado sozinho, e os demais continuam valendo. Assim um tipo novo, num MINOR, não derruba os avisos das instalações antigas.

## Público

A instalação aplica os filtros com os próprios dados, e nada sobre o que ela mostra volta ao serviço. Filtros diferentes se somam; os valores de um mesmo filtro são alternativas. Item sem `audience` vale para todos.

| Filtro | Exemplo | Compara com |
| --- | --- | --- |
| `versions` | `{"min": "1.2.0", "max": "1.4.0"}` | a versão instalada (mínima inclusiva, máxima exclusiva) |
| `states` | `["BA", "SE"]` | as UFs dos municípios dos imóveis cadastrados |
| `cities` | `[2925303]` | os municípios (código IBGE) dos imóveis cadastrados |
| `roles` | `["owner"]` | o papel de quem abre o painel: `owner`, `assistant` ou `broker` |
| `marketplace` | `true` | se há conexão ativa com o marketplace |

**Um filtro que a instalação não conhece esconde o item.** Um filtro novo restringe o público; uma instalação antiga que o ignorasse mostraria o item a quem não devia.

## Versões

| Versão | Mudança |
| --- | --- |
| 1.0 | Primeira versão (#204). |

Campo novo e opcional sobe o MINOR; a instalação ignora os campos que não conhece, exceto os filtros de público. Mudança incompatível é um novo endereço (por exemplo, `/v2`), servido ao lado do anterior enquanto houver instalações antigas.
