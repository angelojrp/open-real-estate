# Feed VRSync para os portais

Arquivo XML no padrão VRSync que cada instalação oferece aos portais imobiliários ([ADR-004](../../adr/adr-004-conexao-com-o-marketplace.md#atualização--feed-para-os-portais-174), #174). O esquema que o feed segue é o [`vrsync.xsd`](vrsync.xsd) desta pasta; a montagem fica em [`src/portals/vrsync.ts`](../../../src/portals/vrsync.ts).

## Ligar

1. O dono do site abre **Portais e marketplaces** no painel e adiciona um portal, com um nome.
2. O painel mostra o endereço daquele portal, com o botão "Copiar": `https://<site>/feed/vrsync.xml?chave=<chave>`.
3. O dono cola o endereço na área de integração do portal, que precisa aceitar o VRSync.

Cada portal tem o próprio endereço, e cabem até 10 portais ligados ([ADR-024](../../adr/adr-024-destinos-de-divulgacao.md)). O endereço fica na tela enquanto o portal estiver ligado. "Trocar o endereço" gera outro e corta o antigo; "Desligar" corta o endereço daquele portal. Nenhum dos dois afeta os outros portais. Cada endereço entrega só as ofertas escolhidas para aquele portal, e trocar o endereço não muda a escolha. A escolha fica na tela do portal (**Portais e marketplaces › Escolher as ofertas**), que mostra quantos anúncios estão selecionados, quantos estão indo e as pendências de cada oferta. O que um portal novo leva fica em **Ofertas para destinos novos**, e mudar essa lista não altera os portais já ligados.

Quem já tinha o endereço único de antes continua com ele: na atualização, ele vira o primeiro portal, com o nome "Portais". Se o mesmo endereço está em mais de um portal, crie um para cada e troque quando puder.

## Ler

```http
GET /feed/vrsync.xml?chave=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA HTTP/1.1
Host: imobiliaria-exemplo.test
```

| Resposta | Significado |
| --- | --- |
| `200` | O arquivo completo (`application/xml; charset=utf-8`), com todas as ofertas enviadas. A que saiu do arquivo foi retirada, ficou indisponível, deixou de ser enviada ou ganhou uma pendência. |
| `404` | Portal desligado, chave trocada, errada ou ausente. |
| `429` | Mais de 60 leituras por minuto com a mesma chave. |

A resposta sai com `Cache-Control: no-store`. O painel mostra quando cada portal leu o próprio endereço pela última vez.

## Conteúdo

- Um `Listing` por imóvel (`ListingID` = id do imóvel), com as ofertas enviadas e sem pendência: `For Sale`, `For Rent` ou `Sale/Rent`.
- Preços, condomínio e IPTU em reais inteiros (`currency="BRL"`); o aluguel é mensal. Condomínio e IPTU vêm do aluguel quando há as duas ofertas.
- Áreas em m² inteiros. `PropertyType` e `UsageType` vêm do subtipo do imóvel.
- Localização com `displayAddress="Neighborhood"`: país, UF, município, bairro e CEP. Coordenadas só quando o anúncio mostra o ponto. Nunca rua, número ou referência.
- Fotos pela URL pública do site, na ordem da galeria, a primeira com `primary="true"`: a original JPEG até 7 MB ou a variante JPEG de 1600 px.
- `Features` (`Furnished`, `Pets Allowed`) e `Warranties` (`SECURITY_DEPOSIT`, `INSURANCE_GUARANTEE`) das condições marcadas no aluguel.
- `ContactInfo` com o nome, o e-mail e o endereço do site e o telefone do corretor responsável visível no site, ou o WhatsApp do site.

Nunca saem: proprietário, interessados, usuários do painel, referência, campos adicionais e as condições sem equivalente no VRSync (financiamento, FGTS, permuta, documentação em dia). As perdas estão no [mapeamento VRSync e RESO](../../research/vrsync-reso-mapping.md).

## O esquema

O Grupo OLX não publica o XSD do VRSync: o endereço de `xsi:schemaLocation` responde 403. O [`vrsync.xsd`](vrsync.xsd) foi escrito a partir da documentação pública lida em 2026-12-03 e cobre o que o projeto envia. O teste [`test/portal-feed.test.ts`](../../../test/portal-feed.test.ts) valida o feed contra ele com ofertas de venda e de aluguel.

Quando o portal mudar uma regra, atualize juntos o esquema, as pendências (`offerIssues`) e a montagem em `src/portals/vrsync.ts`. O relatório de integração do portal é a conferência final: ele pode recusar um anúncio por uma regra que a documentação pública não traz.
