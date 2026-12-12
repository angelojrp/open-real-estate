# Mapeamento VRSync e RESO

- **Situação:** estudo da issue [#26](https://github.com/angelojrp/imobiliaria-aberta/issues/26), feito em 2026-12-03. É a base do feed do marketplace (#27, [ADR-004](../adr/adr-004-conexao-com-o-marketplace.md)), do feed para portais (#174) e da exportação (#25).
- **Natureza:** este documento registra **equivalências, lacunas e perdas** e faz **propostas**. Ele não muda nenhuma decisão. Cada proposta é decidida na issue que a implementa, com ADR quando for o caso.
- **Relacionado:** [formatos e regras de outros portais](portal-formats-and-rules.md), [padrões a estudar](existing-standards.md), [ADR-006](../adr/adr-006-modelo-do-catalogo.md), [ADR-007](../adr/adr-007-campos-adicionais-por-tipo.md), [exemplos](#exemplos).

## Resumo

1. O modelo do projeto cobre o núcleo dos dois padrões: finalidade, tipo, preço, condomínio, IPTU, quartos, banheiros, vagas, áreas, município e UF, bairro, coordenadas, fotos e anunciante.
2. **O VRSync exige o que o projeto ainda não tem:** CEP, bairro em toda oferta, 5 fotos em JPG, título de 10 a 100 caracteres e descrição de 50 a 3.000. Uma oferta pode estar completa para o site e incompleta para os portais. Por isso a #174 precisa mostrar as pendências por oferta.
3. **A precisão da localização (ADR-006) não tem equivalente exato.** O nível mais fechado do VRSync é o bairro, que ele exige. Uma oferta com precisão "só o município" não entra num feed VRSync sem expor mais do que o corretor autorizou.
4. **Os tipos são largos demais para o VRSync**, sobretudo "Comercial". Proposta: manter os cinco tipos e acrescentar um subtipo opcional. Veja a [revisão dos tipos](#revisão-dos-tipos-e-das-finalidades).
5. **Perdas para os dois padrões:** documentação em dia, FGTS, a data da última confirmação de disponibilidade e os campos adicionais (ADR-007). O VRSync também perde financiamento e permuta; o RESO perde seguro-fiança e caução. O feed próprio (#27) deve levar tudo isso.
6. O RESO tem os nomes e os valores mais estáveis para o feed próprio. O VRSync é o formato de troca com os portais brasileiros. A proposta é um feed próprio em JSON, com nomes do projeto, e as duas conversões documentadas aqui.

## Fontes e versões

| Padrão | Versão consultada | Páginas |
| --- | --- | --- |
| VRSync (Grupo OLX) | Documentação pública lida em 2026-12-03. Namespace `http://www.vivareal.com/schemas/1.0/VRSync`. | [Visão geral](https://developers.grupozap.com/feeds/vrsync/), [Header](https://developers.grupozap.com/feeds/vrsync/elements/header.html), [Listing](https://developers.grupozap.com/feeds/vrsync/elements/listing.html) (inclui Location, Media e ContactInfo), [Details](https://developers.grupozap.com/feeds/vrsync/elements/details.html), [exemplos](https://developers.grupozap.com/feeds/vrsync/examples.html), [regras de integração](https://developers.grupozap.com/feeds/integration_rules.html), [conexão](https://developers.grupozap.com/feeds/connection_guideline.html), [codificação](https://developers.grupozap.com/feeds/encoding.html) |
| RESO Data Dictionary | 2.0, aprovado em 23/10/2023. A 2.1, aprovada em 05/10/2026, é a versão atual de certificação. | [Índice](https://dd.reso.org/), [Property](https://dd.reso.org/DD2.0/Property/), [Media](https://dd.reso.org/DD2.0/Media/) e as listas de valores de [StandardStatus](https://dd.reso.org/DD2.0/lookups/StandardStatus/), [PropertyType](https://dd.reso.org/DD2.0/lookups/PropertyType/), [PropertySubType](https://dd.reso.org/DD2.0/lookups/PropertySubType/), [FeeFrequency](https://dd.reso.org/DD2.0/lookups/FeeFrequency/), [Furnished](https://dd.reso.org/DD2.0/lookups/Furnished/), [PetsAllowed](https://dd.reso.org/DD2.0/lookups/PetsAllowed/), [ListingTerms](https://dd.reso.org/DD2.0/lookups/ListingTerms/) e [AreaUnits](https://dd.reso.org/DD2.0/lookups/AreaUnits/) |

Não foram conferidos: a lista de valores `LotSizeUnits` e a `MediaCategory` do RESO, e o validador e o relatório de integração do VRSync. Os exemplos usam `"Square Meters"` em `LotSizeUnits` por analogia com `AreaUnits`. Antes de implementar, a #27 deve conferir esses pontos e os nomes da DD 2.1.

A especificação do VRSync tem inconsistências:

- a tabela de quartos e banheiros cita "Loja" e "Commercial / Studio", que não estão na lista de tipos;
- os exemplos ainda usam `YearlyTax`, que o texto diz estar sendo trocado por `Iptu`;
- o texto põe `ContactInfo` ao lado do `Listing`, mas os exemplos o põem dentro dele.

Os exemplos deste estudo seguem os exemplos oficiais (`ContactInfo` dentro do `Listing`) e o texto mais novo (`Iptu`).

## Método

O [estudo de padrões](existing-standards.md) pede exemplos coletados no piloto (#23), que ainda não aconteceu. Este estudo usa exemplos **fictícios** de venda e aluguel, montados com o modelo atual (ADR-006, ADR-007) e com casos comuns do mercado brasileiro. O que depende de anúncios reais está marcado como **hipótese** e deve ser revisto com os dados do piloto.

### Exemplos

| Arquivo | Conteúdo |
| --- | --- |
| [`catalog-examples.json`](examples/catalog-examples.json) | Os dados como o painel guarda, antes do corte da localização. |
| [`vrsync-examples.xml`](examples/vrsync-examples.xml) | As ofertas que entram num feed VRSync, com comentários nas perdas. |
| [`reso-examples.json`](examples/reso-examples.json) | As mesmas ofertas como registros `Property` do RESO, com a `Media` expandida. |

| Imóvel | Ofertas | O que o exemplo mostra |
| --- | --- | --- |
| Apartamento em Porto Seguro (BA) | Venda (financiamento, FGTS, documentação) e aluguel (mobiliado, caução), as duas publicadas | Venda e aluguel no mesmo imóvel; IPTU anual; área com decimal; coordenadas guardadas mas não autorizadas (precisão "bairro"); campo adicional público e campo interno. |
| Casa em Santa Cruz Cabrália (BA) | Aluguel publicado (animais, seguro-fiança); venda **retirada** | Oferta retirada fora de todos os feeds; precisão "ponto"; IPTU mensal; sem condomínio; foto em WebP; corretora responsável. |
| Terreno em Ilhéus (BA) | Venda publicada (permuta, documentação) | Preço com centavos; precisão "só o município"; 2 fotos, uma em PNG. Entra no RESO e fica fora do VRSync, com pendências. |

O teste [`test/standards-examples.test.ts`](../../test/standards-examples.test.ts) confere que os três arquivos seguem o vocabulário de `src/catalog/model.ts` e concordam entre si: ofertas incluídas, preços, condições e coordenadas.

### Legenda

| Situação | Significado |
| --- | --- |
| **Equivalente** | Mesmo conceito, mesmo valor. |
| **Convertido** | Mesmo conceito, com conversão sem perda (unidade, período, código). |
| **Aproximado** | Conceito parecido, mas não idêntico; a conversão perde nuance. |
| **Perda** | O dado do projeto não tem lugar no padrão. |
| **Lacuna** | O padrão pede (ou aproveitaria) um dado que o projeto não guarda. |

## Imóvel, oferta e listagem

No projeto, **imóvel** e **oferta** são registros separados, com no máximo uma oferta por finalidade ([ADR-006](../adr/adr-006-modelo-do-catalogo.md#1-imóvel-e-oferta-são-registros-separados)). Os padrões agrupam de formas diferentes:

- **VRSync:** um `Listing` por imóvel, com `TransactionType` igual a `For Sale`, `For Rent` ou `Sale/Rent`. Cada `ListingID` é único, e os portais tratam o mesmo imóvel em dois `Listing` como duplicata.
- **RESO:** uma listagem por transação. Venda e aluguel são registros diferentes, separados por `PropertyType` (`Residential` x `ResidentialLease`).

**Proposta:**

- **VRSync:** `ListingID` = id do imóvel. `TransactionType` vem das ofertas do imóvel que entram no feed: só venda, só aluguel ou as duas. Se uma oferta sai (retirada, indisponível ou desmarcada), o `Listing` continua com a outra.
- **RESO:** `ListingKey` = id da oferta, repetindo os dados do imóvel em cada registro. `ListingId`, o código visível, segue o padrão do `sku` dos dados estruturados (8 primeiros caracteres em maiúsculas), mais `-V` ou `-L`.
- **Feed próprio (#27):** um item por oferta, como o RESO, com o id do imóvel para agrupar. É a forma que já existe em `PublicOffer` (`src/catalog/catalog.ts`).

**Perda no VRSync:** condomínio e IPTU são da oferta (#153), mas o `Listing` tem um campo só para cada um. Se a venda e o aluguel do mesmo imóvel informarem valores diferentes, um deles se perde. Proposta: usar os do aluguel, em que o custo mensal pesa mais na decisão, e avisar a diferença no painel.

## Mapeamento campo a campo

### Identificação, estado e datas

| Projeto | VRSync | RESO | Situação |
| --- | --- | --- | --- |
| `properties.id` | `ListingID` (1 a 50 caracteres) | — | Equivalente. O UUID tem 36 caracteres. |
| `offers.id` | — | `ListingKey` | Equivalente. |
| `offers.status = published` e `available = true` | Presença no arquivo | `StandardStatus = Active` | Convertido. Só essas ofertas entram ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md#3-conteúdo-do-feed)). O projeto não envia `Withdrawn` nem `Hold`: a ausência retira a oferta. O Grupo OLX declara que as exclusões são refletidas no portal no processamento seguinte ([formatos e regras de outros portais](portal-formats-and-rules.md), #324). |
| `offers.published_at` | — | `OnMarketDate` (data) | Convertido (data e hora viram data). Perda no VRSync. |
| `offers.availability_checked_at` | — | — | **Perda nos dois.** É o diferencial do projeto ("confirmado há 2 dias"). O feed próprio deve levar. |
| Maior `updated_at` entre oferta, imóvel e fotos | — | `ModificationTimestamp` | Convertido. Perda no VRSync; o `Header/PublishDate` é a data do arquivo, não da oferta. |
| Endereço da página do imóvel | `DetailViewUrl` | `ListingURL` | Equivalente. No RESO, com `?finalidade=`, como nos dados estruturados (#152). |
| — | `PublicationType` (`STANDARD`, `PREMIUM`...) | — | Lacuna sem impacto: depende do plano contratado no portal. Proposta: `STANDARD` fixo e, se o piloto pedir, uma escolha por oferta na #174. |

### Tipo de imóvel e finalidade

| Projeto | VRSync (`UsageType` · `PropertyType`) | RESO venda (`PropertyType` · `PropertySubType`) | RESO aluguel | Situação |
| --- | --- | --- | --- | --- |
| `house` | `Residential` · `Residential / Home` | `Residential` · `SingleFamilyResidence` | `ResidentialLease` · `SingleFamilyResidence` | Aproximado. O VRSync distingue sobrado, casa de condomínio e casa de vila. |
| `apartment` | `Residential` · `Residential / Apartment` | `Residential` · `Apartment` | `ResidentialLease` · `Apartment` | Aproximado. O VRSync distingue cobertura, kitnet, studio, flat e loft. |
| `land` | `Residential` · `Residential / Land Lot` | `Land` · `UnimprovedLand` | `ResidentialLease` · `UnimprovedLand` | Aproximado. O projeto não diz se o lote é residencial ou comercial. O RESO não tem tipo de aluguel de terreno. |
| `commercial` | `Commercial` · sem valor seguro | `CommercialSale` · sem valor seguro | `CommercialLease` | **Lacuna.** O VRSync pede sala, loja, galpão, consultório, prédio etc. Hoje só daria para escolher um valor genérico, como `Commercial / Business`, que classifica mal a oferta no portal. |
| `rural` | `Residential` · `Residential / Farm Ranch` | `Farm` · `Farm` | sem tipo próprio | Aproximado. O RESO não tem `PropertyType` de aluguel rural. |
| `offers.purpose = sale` | `TransactionType` `For Sale` | `PropertyType` de venda | — | Convertido. |
| `offers.purpose = rent` | `TransactionType` `For Rent` e `RentalPrice period="Monthly"` | `PropertyType` de aluguel e `LeaseAmountFrequency = Monthly` | — | Convertido. |

Os dois padrões têm aluguel por temporada (`RentalPrice period="Daily"`; `LeaseAmountFrequency = Daily`), que o ADR-006 deixou fora do MVP. Desde a #241, o site anuncia a temporada (`offers.purpose = seasonal`), mas ela fica fora do feed dos portais: o VRSync junta venda e aluguel mensal no mesmo `Listing`, e a diária pediria um anúncio próprio ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md#atualização--temporada-fora-dos-feeds-241)).

### Preço, custos e condições

| Projeto | VRSync | RESO | Situação |
| --- | --- | --- | --- |
| `price_cents` (venda) | `ListPrice currency="BRL"`, reais inteiros | `ListPrice`, número decimal | VRSync: convertido **com perda dos centavos**; arredondar meio para cima (`R$ 119.900,50` → `119901`). RESO: convertido (÷ 100), sem perda. |
| `price_cents` (aluguel) | `RentalPrice currency="BRL" period="Monthly"` | `ListPrice` e `LeaseAmountFrequency = Monthly` | Como acima. No RESO, o aluguel mensal vai em `ListPrice` no registro `*Lease`, que é o uso comum. `LeaseAmount` fica para arrendamento de negócio. |
| Moeda (sempre real) | Atributo `currency="BRL"` | — | RESO: **lacuna do padrão**, que não tem campo de moeda. O feed documenta que os valores estão em reais. |
| `condo_fee_cents` | `PropertyAdministrationFee currency="BRL"` | `AssociationFee` e `AssociationFeeFrequency = Monthly` | Convertido. Nulo (não informado) não vai. No VRSync, `0` significa isento, e o projeto não tem "isento" (ADR-006, #153), então nunca envia `0`. |
| `iptu_cents` e `iptu_period` | `Iptu currency="BRL" period="Monthly"` ou `"Yearly"` | `TaxAnnualAmount` | VRSync: equivalente, com o mesmo período do projeto. RESO: convertido para o valor anual (mensal × 12). `TaxYear` é lacuna. O VRSync antigo usava `YearlyTax`, que seria o valor anual. |
| `accepts_financing` | — | `ListingTerms` | VRSync: **perda**. RESO: aproximado. Os termos (`Conventional`, `FHA`, `VA Loan`...) descrevem crédito dos EUA, e nenhum equivale a "aceita financiamento bancário". Proposta: não enviar. |
| `accepts_fgts` | — | — | **Perda nos dois.** |
| `accepts_exchange` | — | `ListingTerms` contém `Trade` | VRSync: **perda**. RESO: equivalente. |
| `accepts_pets` | `Feature` `Pets Allowed` | `PetsAllowed` contém `Yes` | Equivalente. |
| `furnished` | `Feature` `Furnished` | `Furnished = Furnished` | Equivalente. |
| `surety_insurance` | `Warranty` `INSURANCE_GUARANTEE` | — | VRSync: equivalente. RESO: **perda**; a DD 2.0 não tem campo de garantia locatícia. |
| `security_deposit` | `Warranty` `SECURITY_DEPOSIT` | — | VRSync: equivalente. RESO: **perda**. |
| `documents_ok` | — | — | **Perda nos dois.** |
| — | `Warranty` `GUARANTOR`, `GUARANTEE_LETTER`, `CAPITALIZATION_BONDS` | — | Lacuna: fiador, carta-fiança e título de capitalização. Candidatas a condições novas do aluguel, se o piloto pedir (hipótese). |

**Regra das condições:** no projeto, a condição desmarcada significa "não informado" (#153). O feed **só envia condições marcadas** e nunca as converte em negativas: desmarcado não vira `PetsAllowed = No` nem `Furnished = Unfurnished`. As condições de outra finalidade também não vão, como em `markedConditions`.

### Características

| Projeto | VRSync | RESO | Situação |
| --- | --- | --- | --- |
| `bedrooms` | `Bedrooms` | `BedroomsTotal` | Equivalente. O VRSync o exige em casa, apartamento e rural; sem ele, pendência. |
| `bathrooms` | `Bathrooms` | `BathroomsTotalInteger` | Equivalente. O VRSync o exige na maioria dos tipos, exceto terreno. |
| `parking_spaces` | `Garage type="Parking Space"` | `ParkingTotal` | Equivalente. |
| `built_area` (m², 1 casa decimal) | `LivingArea unit="square metres"`, inteiro | `LivingArea` e `LivingAreaUnits = Square Meters` | VRSync: convertido **com perda da casa decimal** (92,5 → 93). RESO: equivalente. O VRSync exige `LivingArea` fora de terreno. |
| `land_area` | `LotArea unit="square metres"` | `LotSizeArea` e `LotSizeUnits` | VRSync: convertido (inteiro). RESO: equivalente (unidade a confirmar). O VRSync exige em terreno e rural. |
| `title` (3 a 120 caracteres) | `Title` (10 a 100) | — | VRSync: **lacuna de tamanho**, e títulos fora da faixa viram pendência. RESO: **perda**; o padrão não tem título. |
| `description` (0 a 5.000) | `Description` (50 a 3.000, obrigatória) | `PublicRemarks` | VRSync: lacuna de tamanho, e descrição vazia ou curta vira pendência. RESO: equivalente. |
| `seo_title`, `seo_description` | — | — | Não se aplica: são do site (#152). |
| — | `Suites`, `UnitFloor`, `Floors`, `YearBuilt`, `Features` (lazer, segurança...) | `BathroomsFull`, `YearBuilt`, `PoolPrivateYN`, `*Features` | **Lacuna.** O número de suítes é comum nos anúncios brasileiros (hipótese a confirmar no piloto). Por ora, o corretor pode usar um campo adicional (ADR-007), que não vai aos padrões. |

### Localização

O feed parte sempre do resultado de `publicLocation` (`src/catalog/model.ts`). O que o corretor não autorizou mostrar não sai do módulo do catálogo, nem para o feed ([ADR-006](../adr/adr-006-modelo-do-catalogo.md#atualização--localização-17)).

| Projeto | VRSync | RESO | Situação |
| --- | --- | --- | --- |
| `city_code` → `cities.name` | `City` | `City` | Equivalente. |
| `cities.state_code` | `State abbreviation="BA"` | `StateOrProvince` | Equivalente. |
| País (sempre Brasil) | `Country abbreviation="BR"` | `Country = BR` | Equivalente (constante). |
| `city_code` (código do IBGE) | — | — | **Perda nos dois.** É o identificador mais seguro do município, e o feed próprio deve levá-lo. |
| `neighborhood` | `Neighborhood` (obrigatório) | `SubdivisionName` | VRSync: equivalente. RESO: aproximado; nos EUA, *subdivision* é um loteamento, não um bairro. |
| `reference` | — | — | **Perda.** É texto livre ("perto da praça"), não um endereço estruturado. Não deve virar `Address` nem `UnparsedAddress`. |
| `latitude`, `longitude` (só na precisão `point`) | `Latitude`, `Longitude` | `Latitude`, `Longitude` | Equivalente. Com precisão menor, as coordenadas não vão, mesmo guardadas. |
| `location_precision` | `Location displayAddress` (`All`, `Street`, `Neighborhood`) | `InternetAddressDisplayYN` | Aproximado. Como o projeto não guarda rua e número, `displayAddress` é sempre `Neighborhood` e `InternetAddressDisplayYN` é sempre `false`. **A precisão `city` não tem equivalente:** o VRSync exige o bairro. |
| — | `PostalCode` (obrigatório) | `PostalCode` | **Lacuna.** O CEP está previsto na #174. |
| — | `Address`, `StreetNumber`, `Complement`, `Zone` | `StreetName`, `StreetNumber`, `UnitNumber`, `UnparsedAddress` | Lacuna. O VRSync avisa que número e complemento serão exigidos para alguns tipos. |

**Questão para a #174:** o CEP é exigido pelo VRSync, mas em muitos municípios ele identifica a rua. A precisão `neighborhood`, a mais comum, não autoriza mostrar a rua. A #174 já prevê que o CEP não aparece no site quando a precisão não permite. Falta decidir se ele vai ao portal nesse caso e como o painel avisa o corretor de que o portal recebe o CEP.

**Decidido na #174** ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md#o-que-vai-e-o-que-nunca-vai), [ADR-006](../adr/adr-006-modelo-do-catalogo.md#atualização--cep-e-subtipo-174)): o CEP vai ao portal quando o anúncio mostra o bairro, sempre com `displayAddress="Neighborhood"`; o formulário do imóvel e a tela dos portais avisam. No site, o CEP só aparece a partir da precisão `reference`.

### Fotos

| Projeto | VRSync | RESO (`Media`) | Situação |
| --- | --- | --- | --- |
| `property_photos.id` | — | `MediaKey` | Convertido. Como a foto é do imóvel e o registro RESO é da oferta, a chave leva a finalidade (`<id>-sale`) para não se repetir entre registros. |
| `/fotos/<storage_key>` | `Item medium="image"` (texto do elemento) | `MediaURL` | Equivalente. A chave muda a cada envio, como o VRSync pede (ele guarda a imagem pela URL). |
| `position` (1 = principal) | Ordem dos `Item` e `primary="true"` na principal | `Order` (começa em 0) e `PreferredPhotoYN` | Convertido (posição − 1 no RESO). |
| `width`, `height` | — | `ImageWidth`, `ImageHeight` | Equivalente. |
| `format` (`jpeg`, `png`, `webp`) | Só JPG, até 7 MB | `MediaType` (lista não conferida) | VRSync: **lacuna**. PNG e WebP precisam de uma variante JPG, e o envio aceita até 10 MB por foto (`MAX_PHOTO_BYTES`). RESO: sem restrição. |
| Quantidade (até 20) | Pelo menos 5 | `PhotosCount` | VRSync: abaixo de 5, pendência. |
| — | `caption` | `ShortDescription` | Lacuna sem impacto: o projeto não tem legenda de foto. |
| — | Vídeo (YouTube), reel e `VirtualTourLink` | `MediaCategory` | Lacuna: o projeto não tem vídeo. |

### Anunciante e contato

| Projeto | VRSync | RESO | Situação |
| --- | --- | --- | --- |
| `site.name` | `ContactInfo/Name` (obrigatório) | `ListOfficeName` | Equivalente. |
| `site.email` | `ContactInfo/Email` (obrigatório) | `ListOfficeEmail` | Equivalente. O e-mail é opcional no projeto; sem ele, o feed VRSync fica com pendência geral, não por oferta. |
| Endereço do site | `ContactInfo/Website` | — | Equivalente. |
| `site.whatsapp` ou o WhatsApp do responsável | `ContactInfo/Telephone` | `ListOfficePhone` | Convertido (formato do telefone). |
| `site.logo` | `ContactInfo/Logo` | — | Equivalente (URL pública). |
| `site.creci` | — | — | **Perda nos dois.** O CRECI da empresa não tem campo. |
| Responsável (`team_members`, só se público): nome, CRECI, WhatsApp | — | `ListAgentFullName`, `ListAgentStateLicense`, `ListAgentMobilePhone` | RESO: equivalente; o CRECI é um registro estadual, como a *state license*. VRSync: perda do nome e do CRECI. O telefone pode substituir o do site em `ContactInfo/Telephone`, como o anúncio já faz (`offerWhatsapp`). |

### Campos adicionais (ADR-007)

| Projeto | VRSync | RESO | Situação |
| --- | --- | --- | --- |
| Campo com `is_public = true` e valor | — | — | **Perda nos dois.** Os dois padrões têm vocabulário fechado (`Feature`, `*Features`). Proposta: o feed próprio leva a lista de rótulo, valor e unidade; o VRSync e o RESO não levam. |
| Campo com `is_public = false` | — | — | Nunca sai, em nenhum feed. |

### O que nunca sai

Nenhum feed leva:

- ofertas em rascunho, retiradas, indisponíveis ou não marcadas para divulgação;
- partes da localização acima da precisão autorizada;
- campos adicionais internos;
- usuários do painel e autor do cadastro (`created_by_user_id`);
- pessoas da Equipe que não estão visíveis no site;
- estatísticas;
- dados de proprietário ou de interessados.

O [ADR-004](../adr/adr-004-conexao-com-o-marketplace.md#3-conteúdo-do-feed) e a #174 já pedem isso; os exemplos e o teste conferem os casos de oferta retirada e de coordenadas não autorizadas.

## Campos mínimos do feed

### Feed próprio do marketplace (#27) — proposta

O feed próprio deve levar **tudo o que o site público mostra**, com os nomes do projeto, para não perder nada nas conversões. Os campos abaixo saem dos exemplos. "Sempre" significa presente em toda oferta do feed; os demais vão quando há valor.

| Grupo | Campos | Presença |
| --- | --- | --- |
| Identificação | id da oferta, id do imóvel, endereço da página | Sempre |
| Negociação | finalidade, preço em centavos, moeda (`BRL`) | Sempre |
| Custos | condomínio em centavos; IPTU em centavos e período | Quando informados |
| Condições | lista das condições marcadas da finalidade | Sempre (pode ser vazia) |
| Imóvel | tipo, título, descrição | Sempre |
| Características | quartos, banheiros, vagas, área útil, área do terreno | Quando informadas |
| Localização | código do IBGE, município, UF e precisão autorizada | Sempre |
| | bairro, referência, ponto | Conforme a precisão |
| Fotos | URL, posição, largura e altura | Sempre (pode ser vazia) |
| Disponibilidade | publicada em, disponibilidade confirmada em, atualizada em | Sempre |
| Anunciante | nome do site, CRECI, WhatsApp e endereço do site; responsável (nome, CRECI, WhatsApp) se for público | Sempre; responsável quando houver |
| Campos adicionais | rótulo, valor e unidade dos campos públicos | Quando houver |

O contrato vai em JSON versionado e documentado em OpenAPI ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md#3-conteúdo-do-feed)). O CEP e o subtipo entram quando existirem no modelo.

A #27 implementou esta proposta: veja o [guia do feed](../api/README.md) e o [OpenAPI](../api/marketplace-feed-v2.openapi.json). O e-mail do site também entrou no anunciante; o logotipo ficou para uma versão MINOR.

### Feed VRSync (#174) — o que uma oferta precisa para entrar

Além de estar no feed próprio, a oferta precisa de:

1. bairro autorizado (precisão `neighborhood` ou maior);
2. CEP;
3. pelo menos 5 fotos, todas com versão JPG de até 7 MB;
4. título de 10 a 100 caracteres;
5. descrição de 50 a 3.000 caracteres;
6. área útil (fora de terreno) ou área do terreno (terreno e rural);
7. quartos e banheiros nos tipos em que o VRSync os exige;
8. no tipo comercial, um subtipo (ver abaixo).

O feed também precisa do nome e do e-mail do site. Cada item que falta é uma pendência no painel, como a #174 prevê ("Falta o CEP"). Nos exemplos, o terreno de Ilhéus falha nos itens 1, 2 e 3.

A #174 implementou esta lista (`offerIssues` em [`src/portals/vrsync.ts`](../../src/portals/vrsync.ts)), com dois ajustes: a foto PNG, WebP ou JPEG acima de 7 MB vai pela variante JPEG de 1600 px, gerada na leitura, e só vira pendência quando passa do limite de pixels das variantes; e quartos e banheiros seguem as tabelas do VRSync por `PropertyType` (kitnet e studio levam 0 quarto quando não informado). Veja o [guia do feed VRSync](../api/vrsync/README.md).

## Revisão dos tipos e das finalidades

O [ADR-006](../adr/adr-006-modelo-do-catalogo.md#2-vocabulário-fechado-guardado-como-código) pediu que a #26 revisse os tipos e as finalidades.

**Finalidades:** manter venda e aluguel. A temporada existe nos dois padrões, mas segue fora do MVP. Ela entrou no site com a #241 e continua fora dos feeds.

**Tipos — proposta:** manter os cinco tipos, que servem à busca e às telas, e acrescentar um **subtipo opcional** com vocabulário fechado por tipo. Sem subtipo, vale o marcado como padrão. O tipo Comercial não tem padrão, porque nenhum valor serve para sala, loja e galpão ao mesmo tempo: sem subtipo, a oferta comercial fica com pendência no VRSync. A tabela é um ponto de partida; deve ser revista com os anúncios do piloto (hipótese).

| Tipo | Subtipo (rótulo) | VRSync `PropertyType` | RESO `PropertySubType` |
| --- | --- | --- | --- |
| Casa | Casa (padrão) | `Residential / Home` | `SingleFamilyResidence` |
| | Sobrado | `Residential / Sobrado` | `SingleFamilyResidence` |
| | Casa de condomínio | `Residential / Condo` | `SingleFamilyResidence` |
| | Casa de vila | `Residential / Village House` | `Townhouse` |
| Apartamento | Apartamento (padrão) | `Residential / Apartment` | `Apartment` |
| | Cobertura | `Residential / Penthouse` | `Apartment` |
| | Kitnet ou conjugado | `Residential / Kitnet` | `Apartment` |
| | Studio | `Residential / Studio` | `Apartment` |
| | Flat | `Residential / Flat` | `Apartment` |
| | Loft | `Residential / Loft` | `Apartment` |
| Terreno ou lote | Lote residencial (padrão) | `Residential / Land Lot` | `UnimprovedLand` |
| | Lote comercial | `Commercial / Land Lot` | `UnimprovedLand` |
| Comercial | Sala ou escritório | `Commercial / Office` | `Office` |
| | Loja ou ponto comercial | `Commercial / Business` | `Retail` |
| | Galpão ou depósito | `Commercial / Industrial` | `Warehouse` |
| | Consultório | `Commercial / Consultorio` | `Office` |
| | Prédio comercial | `Commercial / Edificio Comercial` | `Office` |
| Rural | Chácara, sítio ou fazenda (padrão) | `Residential / Farm Ranch` | `Farm` |

O tipo continua a decidir o `UsageType` e o `PropertyType` do RESO; o subtipo decide os subtipos. Acrescentar o subtipo é uma coluna nova em `properties` (`varchar`, sem `ENUM`, como o tipo). A decisão fica para a #174, que é a primeira a precisar dele, com a atualização do ADR-006.

**Decidido na #174:** a tabela acima virou o vocabulário `PROPERTY_SUBTYPES` ([ADR-006](../adr/adr-006-modelo-do-catalogo.md#atualização--cep-e-subtipo-174)). No VRSync, o `UsageType` passou a vir do prefixo do `PropertyType` do subtipo, para o lote comercial ir como `Commercial`.

## Questões em aberto

| Questão | Onde decidir |
| --- | --- |
| O CEP vai ao portal quando a precisão não autoriza mostrar a rua? Como avisar o corretor? | Decidido na #174: vai com o bairro, e o painel avisa. |
| O que o portal faz com um `Listing` que some do arquivo: desativa na hora, depois de um prazo ou nunca? A documentação lida não diz. | Respondido em parte na #324: o Grupo OLX declara que as [exclusões são refletidas](portal-formats-and-rules.md#frequência-de-leitura-e-relatório-de-integração). O prazo e o efeito no histórico pedem teste no piloto (#23). |
| Subtipo opcional: quais valores o piloto realmente usa? | Vocabulário inicial na #174; revisão no piloto (#23). |
| Suítes, andar e itens de lazer aparecem nos anúncios do piloto a ponto de merecer campos comuns, e não campos adicionais? | #23 |
| Variante JPG das fotos PNG e WebP: gerar no envio ou na leitura do feed? | Decidido na #174: na leitura, pela variante JPEG de 1600 px que o site já gera. |
| Os nomes da DD 2.1 mudam algum campo usado aqui? | Em aberto, sem pressa: o feed próprio (#27) usa os nomes do projeto e o feed dos portais (#174) usa o VRSync; nenhum depende da DD. |
| A exportação (#25) leva os mesmos nomes do feed próprio ou o esquema do banco? | Decidido na #25: os nomes do modelo do projeto, com os códigos do feed próprio ([ADR-012](../adr/adr-012-exportacao-e-importacao-dos-dados.md)). |

## Referências

- [Padrões a estudar](existing-standards.md)
- [ADR-004 · Conexão com o marketplace](../adr/adr-004-conexao-com-o-marketplace.md)
- [ADR-006 · Modelo do catálogo](../adr/adr-006-modelo-do-catalogo.md)
- [ADR-007 · Campos adicionais por tipo](../adr/adr-007-campos-adicionais-por-tipo.md)
