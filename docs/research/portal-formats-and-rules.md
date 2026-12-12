# Formatos e regras de outros portais

- **Situação:** estudo da issue [#324](https://github.com/angelojrp/imobiliaria-aberta/issues/324), feito em 2026-12-12, para o épico [#325](https://github.com/angelojrp/imobiliaria-aberta/issues/325).
- **Natureza:** levantamento e **propostas**. Ele não muda nenhuma decisão e não cria issues. Cada formato novo é decidido na issue que o implementar, com ADR quando for o caso.
- **Alcance:** só **formatos de terceiros**. Um portal que adote os padrões da Imobiliária Aberta é um marketplace ([ADR-019](../adr/adr-019-conexao-a-marketplaces-por-oauth.md)) e não precisa de formato novo.
- **Relacionado:** [mapeamento VRSync e RESO](vrsync-reso-mapping.md), [guia do feed VRSync](../api/vrsync/README.md), [ADR-004](../adr/adr-004-conexao-com-o-marketplace.md), [ADR-006](../adr/adr-006-modelo-do-catalogo.md).

## Resumo

1. **O feed VRSync que o projeto já gera é o melhor caminho.** Ele atende o Grupo OLX (ZAP, Viva Real e OLX, conforme o plano), e o SP Imóvel declara aceitar o mesmo formato, com diferenças que pedem teste.
2. **Chaves na Mão** é o único outro formato por arquivo com especificação pública completa: XML próprio, lido por uma URL. Cabe na arquitetura atual.
3. **Imovelweb (OpenNavent)** e **Mercado Livre** são integrações por **API de envio**, com credencial e cadastro de quem integra. Não são só "mais um arquivo": pedem decisão de arquitetura.
4. **A contagem de venda e aluguel no plano muda de portal para portal** e, na maioria, **não está confirmada**. O painel não deve presumir uma regra única.
5. **Destaque** existe em todos os formatos estudados, com vocabulário diferente. Faz sentido escolher **por destino**, porque a cota de destaques é do plano em cada portal.
6. **Temporada** é aceita pela especificação do VRSync (`period="Daily"`), pela Chaves na Mão e pelo Mercado Livre. O SP Imóvel só aceita aluguel mensal. A aceitação comercial no Grupo OLX não está confirmada.

## Como ler as fontes

| Marca | Significado |
| --- | --- |
| **[O]** | Documentação oficial do portal, pública e lida em 2026-12-12. |
| **[B]** | Página oficial conhecida **só pelo trecho devolvido por um buscador**: o site recusou a leitura automatizada, e o bloqueio não foi contornado. Conferir no navegador antes de implementar. |
| **[T]** | Terceiro (integrador, CRM, projeto aberto). Indício, não regra. |
| **Não confirmado** | Nenhuma fonte pública encontrada. |

Não houve raspagem de anúncios nem uso de conta ou credencial em portal. Planos, preços e regras mudam sem aviso: confira a fonte antes de implementar.

## Quadro dos portais

| Portal ou grupo | Como recebe a carga | Formato | Especificação pública | Cabe no projeto |
| --- | --- | --- | --- | --- |
| **Grupo OLX** (ZAP, Viva Real, OLX) | O portal lê uma URL | VRSync; o formato ZAP antigo está depreciado | [O](https://developers.grupozap.com/feeds/xml-formats/) | **Já implementado** (#174). |
| **OLX**, integração própria | API, arquivo JSON ou XML | Próprio da OLX | [B](https://developers.olx.com.br/anuncio/home.html) | Desnecessário para quem tem o plano do Grupo OLX, que recebe o VRSync. |
| **SP Imóvel** | URL fixa ou Web Service (SOAP) | Próprio (`Carga`/`Imoveis`) ou VRSync | [O](https://www.spimovel.com.br/documentacao) | Provável com o VRSync atual; testar. |
| **Chaves na Mão** | O portal lê uma URL | XML próprio | [O](https://chavesnamao.github.io/documentation/) | Formato novo, mesma arquitetura. |
| **Imovelweb** (grupo Navent) | API REST com envio; há carga por XML segundo terceiros | OpenNavent | API: [O](http://api-br.open.navent.com/) · XML: [T](https://suporte.microsistec.digital/pt-BR/articles/5344838-integracao-com-o-portal-imovel-web), especificação não confirmada | Pede decisão (envio e credencial). |
| **Wimoveis** e **Casa Mineira** | Pela integração do Imovelweb | OpenNavent | [T](https://github.com/imobjazz-eng/jazz-xml/pull/24) | Junto com o Imovelweb; não confirmado pelo portal. |
| **Mercado Livre** | API REST com envio (`POST /items`, OAuth) | JSON próprio | [O](https://developers.mercadolivre.com.br/pt_br/publica-imoveis) | Pede decisão (envio e credencial). |
| **DF Imóveis** | Não confirmado | VRSync ou ZAP, segundo [T](https://github.com/imobjazz-eng/jazz-xml/pull/30) | Não confirmado | Testar o VRSync no piloto, se houver demanda. |
| **62imóveis** | Não confirmado | Formato ZAP, segundo [T](https://ajuda.imobibrasil.com.br/central-ajuda/portais-para-integracao/) | Não confirmado | Idem. |
| **Imóveis-SC**, **Netimóveis**, **Lugar Certo**, **QuintoAndar** | Não confirmado | Não confirmado | Não confirmado | Fora da proposta até haver fonte. |

## Regras de cada portal

### Campos, fotos e textos

| Regra | Grupo OLX (VRSync) | SP Imóvel | Chaves na Mão | Imovelweb (API) | Mercado Livre (apartamento) |
| --- | --- | --- | --- | --- | --- |
| Identificador | `ListingID`, 1 a 50 caracteres, único | `CodigoImovel`, até **15** | `referencia` | `codigoAviso` e `claveReferencia` | Criado pelo portal |
| Obrigatórios, além do identificador | Transação, preço, tipo, descrição, país, UF, cidade, bairro, CEP, nome e e-mail do anunciante, fotos, área e cômodos conforme o tipo | Tipo, cidade, bairro, preço, dormitórios e vagas | Transação, finalidade, destaque, tipo, valor, UF, cidade, bairro, descritivo; **todas as tags presentes**, mesmo vazias | Não confirmado (o esquema público não marca obrigatórios) | Área total, área útil, quartos, banheiros, vagas, preço, contato com WhatsApp |
| Fotos | 5 ou mais, só JPG, até 7 MB | Até 24 | Até 30; 5 recomendadas; JPEG, PNG ou WebP até 5 MB | Não confirmado; 5 ou mais segundo [T](https://github.com/gabriel-arc-batista/mv-imoveis/pull/4) | Ao menos 1; até 30 |
| Título | 10 a 100 caracteres | Sem campo próprio; `Title` é ignorado | Opcional, sem limite documentado | Não confirmado | Até 200 |
| Descrição | 50 a 3.000 | Até 5.000 | Até 3.000 | Não confirmado | Até 50.000 |
| Outros limites | 50 mil anúncios por arquivo; URL do arquivo até 255 caracteres | Cidade e bairro até 20 caracteres | Tipos em lista fechada, com acentos exatos | Tipos e locais por código do portal | Categoria por tipo e operação |
| Fontes | [O](https://developers.grupozap.com/feeds/vrsync/elements/listing.html), [O](https://developers.grupozap.com/feeds/vrsync/elements/details.html), [O](https://developers.grupozap.com/feeds/integration_rules.html) | [O](https://www.spimovel.com.br/documentacao) | [O: tags](https://chavesnamao.github.io/documentation/xml-documentation/arquivo/especificacoes/especificacoes-tags.html), [O: fotos](https://chavesnamao.github.io/documentation/xml-documentation/arquivo/especificacoes/especificacoes-fotos.html) | [O](http://api-br.open.navent.com/) | [O](https://developers.mercadolivre.com.br/pt_br/publica-imoveis), [API de categorias](https://api.mercadolibre.com/categories/MLB253291/attributes) |

Os campos obrigatórios e os limites de texto do SP Imóvel são os do formato próprio; se valem também para o arquivo VRSync não está confirmado. Na integração própria da OLX, os trechos indicam título até 90 caracteres, descrição até 6.000 e até 20 imagens [B](https://developers.olx.com.br/anuncio/xml/real_estate/home.html).

### Frequência de leitura e relatório de integração

| Portal | Frequência | Relatório |
| --- | --- | --- |
| Grupo OLX | O robô baixa o arquivo a cada 12 horas. Inclusões, alterações e exclusões são refletidas no portal. [O](https://developers.grupozap.com/feeds/integration.html) | No Canal Pro, por e-mail diário (uso do plano, grade, enviados e bloqueados) e por webhook para o sistema integrador; e-mail de erro após três dias. [O](https://developers.grupozap.com/feeds/report_integration_feeds.html) |
| SP Imóvel | Pelo Web Service, um arquivo de dados por dia, processado entre 1h e 6h. A frequência da URL fixa não está confirmada. [O](https://www.spimovel.com.br/documentacao) | XML de retorno, no envio pelo Web Service. |
| Chaves na Mão | Não confirmada | Não confirmado |
| Imovelweb | Envio a cada mudança (API) | Consulta de status e de qualidade do anúncio, e callbacks por evento. [O](http://api-br.open.navent.com/) |
| Mercado Livre | Envio a cada mudança (API) | A API responde o erro na própria chamada. |

Requisitos do servidor para o Grupo OLX [O](https://developers.grupozap.com/feeds/connection_guideline.html): certificado não autoassinado, TLS até a versão 1.2 (a página não cita a 1.3, então o servidor precisa aceitar a 1.2) e não bloquear o `User-Agent` `VivaRealBot`.

### Outras regras que afetam o dono

- **Anúncio manual igual ao do arquivo** (Grupo OLX): o do arquivo é recusado por duplicidade até o manual ser excluído. [O](https://developers.grupozap.com/feeds/integration_rules.html)
- **Ritmo de inserção** (ZAP): no máximo uma inserção de imóvel por vaga do plano a cada 20 dias; quem descumpre fica 20 dias sem inserir. [B](https://ajuda.zapimoveis.com.br/s/article/politica-de-qualidade) Trocar a seleção com frequência pode, portanto, custar caro, e o painel deveria avisar.
- **Mesma foto ou mesmo imóvel em dois anúncios** (ZAP): a política restringe os dois casos. [B](https://ajuda.zapimoveis.com.br/s/article/politica-de-qualidade)

## Cotas: como cada portal conta os anúncios

| Portal | Unidade do plano | Venda e aluguel do mesmo imóvel | Excesso |
| --- | --- | --- | --- |
| Grupo OLX | Grade contratada | Um `Listing` só (`Sale/Rent`). **Quantas vagas consome: não confirmado.** | Os anúncios excedentes são inativados automaticamente. [O](https://developers.grupozap.com/feeds/integration_rules.html) |
| SP Imóvel | Quantidade contratada (destaques) | Com a opção "Duplicar Venda e Locação" da conta, viram **dois anúncios** (o aluguel com sufixo `_2`). Sem a opção, não confirmado. [O](https://www.spimovel.com.br/documentacao) | Não confirmado |
| Chaves na Mão | Plano de anúncios | Um `imovel` com `transacao` e `transacao2`. **Contagem não confirmada.** | Não confirmado |
| Imovelweb | Disponibilidade por plano de publicação (`planDePublicacion`, `cantidadDisponible`) | O anúncio tem uma lista de preços por operação, então o modelo permite um só. **Contagem não confirmada.** | A API tem um envio que só vale "enquanto durar o estoque" (`/force`). [O](http://api-br.open.navent.com/) |
| Mercado Livre | Cota do pacote; cada publicação criada desconta uma | A categoria fixa a operação (venda, aluguel ou temporada), então são **dois anúncios e duas cotas** (conclusão deste estudo a partir das [categorias](https://api.mercadolibre.com/categories/MLB1472)). | A API recusa a operação. [O](https://developers.mercadolivre.com.br/pt_br/gerenciar-pacotes-de-imoveis) |

**Consequência para o projeto:** o épico conta "anúncios" nos portais (um por imóvel no VRSync). Isso vale para o arquivo, mas não garante a conta do plano. Um limite por destino deve ser informado pelo dono e mostrado como aviso, não como bloqueio, e a tela deve dizer que o portal pode contar de outro jeito.

## Tipos de publicação e destaque

| Formato | Como indica | Valores |
| --- | --- | --- |
| VRSync (Grupo OLX) | `PublicationType` no `Listing` | `STANDARD`, `PREMIUM` (destaque), `SUPER_PREMIUM` (super destaque), `PREMIERE_1`, `PREMIERE_2` e `TRIPLE`. Os Premiere dependem do contrato, e os envios precisam respeitar a grade. [O](https://developers.grupozap.com/feeds/vrsync/elements/listing.html) |
| SP Imóvel | `DestaqueTipo`, ou `PublicationType` no VRSync | `1` destaque e `3` super destaque; no VRSync, `PREMIUM` e **`SUPER_DESTAQUE`**, que não existe no Grupo OLX. [O](https://www.spimovel.com.br/documentacao) |
| Chaves na Mão | `destaque`, obrigatório | `0` ou `1`. [O](https://chavesnamao.github.io/documentation/xml-documentation/arquivo/especificacoes/especificacoes-tags.html) |
| Imovelweb | `publicacion.tipoDePublicacion` | Os valores dependem de consulta autenticada: **não confirmados**. |
| Mercado Livre | `listing_type_id` | `silver` (publicação), `gold` e `gold_premium` (destaque, aplicado depois, com cota própria). [O](https://developers.mercadolivre.com.br/pt_br/gerenciar-pacotes-de-imoveis) |

**Faz sentido escolher por oferta e por destino?**

- **Por destino, sim.** A cota de destaques é do plano em cada portal, e o mesmo imóvel pode merecer destaque em um e não em outro.
- **Por oferta, só onde o formato separa as ofertas** (Mercado Livre). No VRSync, na Chaves na Mão e no SP Imóvel sem duplicação, o destaque é **do anúncio**, que junta venda e aluguel. A escolha deve ser feita no anúncio do destino, que hoje corresponde ao imóvel.
- **Padrão sem destaque**, como o feed já faz (`STANDARD` fixo). Só o dono marca, para não consumir cota sem querer.
- Os valores oferecidos na tela devem ser os do formato do destino. Não criar um vocabulário comum que tenha de ser convertido com perda.

## Temporada

| Formato | Aceita? | Como | Fonte |
| --- | --- | --- | --- |
| VRSync (especificação) | Sim | `For Rent` e `RentalPrice period="Daily"` (há também `Weekly`, `Quarterly` e `Yearly`). O elemento só aparece **uma vez** por imóvel: aluguel mensal e diária não vão juntos. | [O](https://developers.grupozap.com/feeds/vrsync/elements/details.html) |
| Grupo OLX (comercial) | Não confirmado | Se o ZAP, o Viva Real e a OLX publicam a diária, e em que plano. | — |
| OLX, integração própria | Sim por JSON e API; não por XML | Subcategoria Temporada | [B](https://developers.olx.com.br/anuncio/home.html) |
| SP Imóvel | Não | O valor do aluguel deve ser sempre o mensal. | [O](https://www.spimovel.com.br/documentacao) |
| Chaves na Mão | Sim | `periodo_locacao`: 1 mês, 2 dia, 3 ano, 4 semana | [O](https://chavesnamao.github.io/documentation/xml-documentation/arquivo/especificacoes/especificacoes-tags.html) |
| Imovelweb | Não confirmado | A lista de operações exige credencial. | — |
| Mercado Livre | Sim | Categoria [Temporada](https://api.mercadolibre.com/categories/MLB6485/attributes), com hóspedes obrigatório | API de categorias |

Plataformas só de temporada (Airbnb, Booking e semelhantes) não foram levantadas: trabalham com calendário e reserva, que o projeto não tem (ADR-006, #241).

A temporada **continua fora dos feeds** (#241). O que este estudo acrescenta: no VRSync, o bloqueio vale para o imóvel que tem aluguel mensal **e** temporada. Um imóvel só de temporada, ou de venda e temporada, cabe num `Listing` (hipótese a confirmar no ambiente do portal). O máximo de hóspedes, a estadia mínima e a taxa de limpeza não apareceram na especificação do VRSync e seriam perdas.

## Comparação com o mapeamento VRSync e RESO

O [mapeamento](vrsync-reso-mapping.md) continua válido. O que este estudo acrescenta ou confirma:

| Ponto do mapeamento | Situação agora |
| --- | --- |
| O que o portal faz com um `Listing` que some do arquivo (questão aberta) | O Grupo OLX declara que as exclusões são refletidas no portal, no processamento seguinte. O prazo exato e o efeito sobre o histórico do anúncio não foram conferidos. |
| `PublicationType` fixo em `STANDARD` | Confirmados os demais valores; veja [destaque](#tipos-de-publicação-e-destaque). |
| `ListingID` = id do imóvel (UUID, 36 caracteres) | Cabe no Grupo OLX. O SP Imóvel limita `CodigoImovel` a **15** caracteres: **risco** a testar antes de indicar o feed a ele. |
| Bairro e município sem limite de tamanho no feed | O SP Imóvel limita os dois a 20 caracteres no formato próprio; no VRSync, não confirmado. |
| `Title`, `Bathrooms`, `ContactInfo` | O SP Imóvel ignora os três quando lê o VRSync. |
| Temporada tem lugar no VRSync | Confirmado na especificação, com um período por imóvel. |

Para um formato novo, o modelo atual já tem quase tudo o que a Chaves na Mão pede. Faltam suítes, salas e outros cômodos (opcionais), e a conversão dos subtipos para a lista fechada do portal (por exemplo, "Casa / Sobrado em Condomínio", "Kitnet / Stúdio" e "Conj. Comercial / Sala"). A lista da Chaves na Mão tem [tipos residenciais](https://chavesnamao.github.io/documentation/xml-documentation/arquivo/dados-suportados/residencial.html) e [comerciais](https://chavesnamao.github.io/documentation/xml-documentation/arquivo/dados-suportados/comercial.html).

## Proposta de próximas issues

As prioridades são sugestões. Nada aqui foi criado nem decidido. A ordem supõe o épico #325 entregue (vários portais, com seleção por destino).

| Ordem | Issue proposta | Prioridade | Por quê | Depende de |
| --- | --- | --- | --- | --- |
| 1 | **Conferir o VRSync atual em cada portal que o lê**, no piloto: Grupo OLX (contagem de venda e aluguel, temporada) e SP Imóvel (`ListingID` longo, limites de texto, duplicação). Ajustar o feed por portal só se o teste pedir. | Alta | Custo baixo, usa o que já existe e responde a maior parte do que ficou aberto. | Conta de anunciante de um corretor do piloto |
| 2 | **Escolher o destaque por destino** no VRSync (`PublicationType`), com o padrão sem destaque e aviso sobre a grade. | Alta | O dono paga por destaques que hoje não consegue usar pelo feed. | #398, #400 |
| 3 | **Informar o limite de anúncios do plano por destino** e avisar quando a seleção passar dele. | Média | O excesso é inativado pelo portal sem o dono escolher qual. | #398, #400 |
| 4 | **Feed da Chaves na Mão**, com pendências e destaque próprios. | Média | Especificação pública completa e mesma arquitetura (URL lida pelo portal). Sobe para alta se o piloto usar o portal. | #320, #322 |
| 5 | **Levar a temporada ao VRSync** para imóveis sem aluguel mensal. | Média | Revê a regra da #241 e pede atualização do ADR-004 e do ADR-006. | Item 1 |
| 6 | **Receber o relatório de integração do Grupo OLX por webhook** e mostrar os erros por anúncio. | Baixa | Fecha o ciclo das pendências. Precisa de um integrador cadastrado no portal e de receber dados de fora, o que pede o checklist de segurança. | Item 1 |
| 7 | **Estudar o envio por API** (Imovelweb e Mercado Livre), com ADR. | Baixa | Exige credencial de integrador, fila de envio e tratamento de cota. Cada instalação é individual, e não está claro quem seria o integrador. | Acesso às APIs |

## Perguntas em aberto

Para o suporte de cada portal ou para o piloto:

1. Quantas vagas do plano um imóvel à venda e para alugar consome no Grupo OLX, na Chaves na Mão e no Imovelweb?
2. O Grupo OLX publica a diária enviada pelo VRSync? Em que plano?
3. O SP Imóvel aceita `ListingID` com 36 caracteres? Com que frequência lê a URL fixa?
4. Com que frequência a Chaves na Mão lê o arquivo, e onde mostra os erros?
5. O Imovelweb oferece carga por URL a uma imobiliária sem integrador homologado? Qual é a especificação do XML?
6. DF Imóveis e 62imóveis leem o VRSync atual?

## Referências

- Grupo OLX: [portal de integração](https://developers.grupozap.com/), [formatos](https://developers.grupozap.com/feeds/xml-formats/), [regras](https://developers.grupozap.com/feeds/integration_rules.html), [conexão](https://developers.grupozap.com/feeds/connection_guideline.html)
- [Chaves na Mão: documentação de integração](https://github.com/chavesnamao/documentation)
- [SP Imóvel: documentação](https://www.spimovel.com.br/documentacao)
- [OpenNavent: API do mercado brasileiro](http://api-br.open.navent.com/)
- [Mercado Livre: publicar imóveis](https://developers.mercadolivre.com.br/pt_br/publica-imoveis)
