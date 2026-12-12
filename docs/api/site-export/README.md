# Exportação dos dados do site

Formato do pacote que o painel baixa em **Exportar e importar** (`/painel/dados`) e que outra instalação importa ([ADR-012](../../adr/adr-012-exportacao-e-importacao-dos-dados.md), #25). O documento normativo é o [JSON Schema](site-export-v1.schema.json), gerado dos schemas de [`src/portability/format.ts`](../../../src/portability/format.ts) por `npm run export:schema`. Este guia resume o uso.

## Pacote

Um arquivo `.zip` (sem ZIP64, métodos "armazenado" ou "deflate") com:

| Entrada | Conteúdo |
| --- | --- |
| `manifest.json` | `format` (`imobiliaria-aberta/site-export`; a importação também aceita o anterior à [#327](../../adr/adr-015-identidade-do-projeto.md#troca-dos-identificadores-antigos-327), `open-real-estate/site-export`, e uma instalação anterior à #327 não reconhece o novo), `version` (`MAJOR.MINOR`), `appVersion`, `exportedAt`, `siteName` e as contagens (`$defs.Manifest`). |
| `data.json` | `site`, `team`, `neighborhoods`, `attributes`, `properties` e, desde a 1.1, `demands` (`$defs.Data`). |
| `media/<uuid>.<jpg\|png\|webp>` | Arquivo original de cada imagem citada em `data.json` pelo campo `file`. |

Os nomes seguem o modelo do projeto, com os mesmos códigos do [feed do marketplace](../README.md) (`sale`, `rent`, `house`, `published`...). Preços em centavos de real; datas em ISO 8601 (UTC); coordenadas em graus decimais, como texto.

## O que vai e o que fica

Vai: identidade do site com as imagens, equipe (sem a ligação com acessos), bairros, campos adicionais, imóveis com a localização completa e, desde a 1.2, os links de vídeo e tour, ofertas (inclusive rascunhos e retiradas) com custos, condições e escolhas de divulgação (nos marketplaces e portais, só o [ponto de partida](#divulgação-nos-marketplaces-e-portais)), valores dos campos, fotos na ordem da galeria e, desde a 1.1, as demandas de compra ou aluguel ([ADR-013](../../adr/adr-013-demandas-de-compra-ou-aluguel.md)) com o nome e o contato do cliente.

Fica de fora: usuários, sessões e passkeys, e-mail de envio, conexões a marketplaces e portais (endereços, chaves, tokens e a seleção de ofertas de cada um), estatísticas e preferências do resumo semanal. O pacote tem endereço exato, contatos da equipe e contatos dos clientes das demandas: guarde-o como um documento.

## Divulgação nos marketplaces e portais

Cada conexão de marketplace e cada portal tem a própria seleção de ofertas ([ADR-024](../../adr/adr-024-destinos-de-divulgacao.md#8-exportação-e-importação)). **A seleção de cada destino não vai no pacote**: em outra instalação, o dono conecta os destinos de novo e a refaz.

Cada oferta leva só o **ponto de partida**, em `shareOnMarketplace` e `shareOnPortals`: se ela entra nos marketplaces e nos portais que forem ligados depois. Uma oferta tirada de um só destino continua com a marca do ponto de partida.

Na importação:

- as duas marcas viram o ponto de partida do site de destino, inclusive as de pacotes 1.x anteriores à seleção por destino;
- se o site já tem destinos, a oferta importada entra neles pelo ponto de partida. A marca falsa a deixa fora de todos os destinos daquele tipo, inclusive da seleção guardada de um marketplace desligado.

## Importação

- Acrescenta e não apaga nada. Imóveis, ofertas, demandas e pessoas da equipe mantêm o `id`; o que já existe é pulado. Enviar o mesmo arquivo de novo continua uma importação interrompida.
- Bairros são casados por município e nome, e os endereços que tinham no site de origem levam à página deles; campos adicionais, por tipo e nome. A demanda cita o bairro pelo `id` do pacote; se o bairro não entrar, a demanda é pulada.
- A demanda entra sem quem a cadastrou, porque os acessos não vão no pacote: no site novo, só o dono e o assistente a veem.
- Cada registro passa pelas regras do painel. O que não passa é pulado e aparece no relatório da tela.
- O pacote inteiro é recusado quando não é ZIP, não tem um `manifest.json` deste formato, vem de um MAJOR mais novo ou tem `data.json` ilegível.
- A identidade só é substituída com a opção marcada na tela.
- Limites: 512 MB por pacote, 64 MB para o `data.json` descompactado, 10 MB por imagem e 20 fotos por imóvel.

## Versões

| Versão | Mudança |
| --- | --- |
| 1.0 | Primeira versão (#25). |
| 1.1 | `demands` em `data.json` e `counts.demands` no manifest, opcionais (#28). |
| 1.2 | `videoUrl` e `tourUrl` em cada imóvel, opcionais (#173). |
| 1.3 | `previousSlugs` em cada bairro, opcional: os endereços antigos da página (#274). |
| 1.4 | `shareWithAgents` em cada oferta, opcional; ausente vale liberada (#30). |
| 1.5 | Finalidade `seasonal` (temporada) na oferta e na demanda, e `maxGuests`, `minNights`, `cleaningFeeCents` e `seasonalRules` em cada oferta, opcionais (#241). Uma instalação anterior à 1.5 pula o imóvel com oferta de temporada e a demanda de temporada. |

Um campo novo e opcional sobe o MINOR; a instalação ignora os campos que não conhece. Tirar um campo ou mudar o tipo ou o sentido dele sobe o MAJOR, e a instalação mais antiga recusa o pacote.
