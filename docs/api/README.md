# Feed do marketplace

> O feed VRSync para os portais (#174) tem guia próprio: [`vrsync/`](vrsync/README.md). O formato da exportação dos dados do site (#25) está em [`site-export/`](site-export/README.md). O feed de Novidades que o site busca no projeto (#204) está em [`news-feed/`](news-feed/README.md). O envio das estatísticas anônimas da instalação (#205) está em [`install-stats/`](install-stats/README.md). O "Entrar com Google" pela conta do marketplace (#37) usa OpenID Connect, e o que o marketplace precisa oferecer está no [ADR-003](../adr/adr-003-autenticacao-do-painel.md#o-que-o-marketplace-precisa-oferecer).

Contrato que cada instalação oferece ao marketplace ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md), #27). O documento normativo é o [OpenAPI 3.1](marketplace-feed-v1.openapi.json), gerado dos schemas de [`src/marketplace/contract.ts`](../../src/marketplace/contract.ts). Este guia resume o uso.

## Conectar

A chave (`ore_feed_...`) é de somente leitura. O site guarda só o hash dela. Se o dono trocar a chave ou desligar a conexão, a chave antiga deixa de valer na hora. Há dois caminhos para ela chegar ao marketplace.

### Por redirecionamento (#206)

Com `MARKETPLACE_URL` configurado no site, a chave vai direto do site para o marketplace, sem aparecer na tela. Fluxo, motivos e regras no [ADR-004](../adr/adr-004-conexao-com-o-marketplace.md#atualização--conexão-por-redirecionamento-206).

1. **Descoberta.** O marketplace publica em `/.well-known/openid-configuration`, na mesma origem de `MARKETPLACE_URL`, os campos `feed_authorization_endpoint` e `feed_credential_endpoint`. Sem eles, o site oferece só o copiar e colar.
2. **Autorização.** O dono clica em "Conectar ao marketplace", e o navegador abre:

   ```http
   GET /feed/authorize?response_type=code
     &client_id=https%3A%2F%2Fimobiliaria-exemplo.test%2Foauth%2Fclient-metadata.json
     &redirect_uri=https%3A%2F%2Fimobiliaria-exemplo.test%2Fpainel%2Fmarketplace%2Fretorno
     &state=<aleatório>&code_challenge=<S256>&code_challenge_method=S256 HTTP/1.1
   Host: marketplace.exemplo.test
   ```

   O marketplace confere o `redirect_uri` no documento de metadados do `client_id`, autentica o dono, mostra quando e como as ofertas vão aparecer e pede a aprovação.
3. **Retorno.** O marketplace devolve o navegador a `redirect_uri` com `code` e `state` (e, se quiser, `iss`). Se o dono recusar: `error=access_denied` e `state`. O código é de uso único e vale pouco (recomendação: até 1 minuto).
4. **Entrega da chave.** O site confere o `state` e chama o marketplace:

   ```http
   POST /feed/credential HTTP/1.1
   Host: marketplace.exemplo.test
   Content-Type: application/x-www-form-urlencoded

   grant_type=authorization_code&code=<código>&code_verifier=<verificador>
   &client_id=https%3A%2F%2Fimobiliaria-exemplo.test%2Foauth%2Fclient-metadata.json
   &redirect_uri=https%3A%2F%2Fimobiliaria-exemplo.test%2Fpainel%2Fmarketplace%2Fretorno
   &feed_url=https%3A%2F%2Fimobiliaria-exemplo.test%2Fapi%2Fmarketplace%2Fv1%2Foffers
   &feed_token=ore_feed_...
   ```

   O marketplace confere o código (uso único, validade, `client_id`, `redirect_uri` e o PKCE), guarda o endereço e a chave e responde `2xx`. Código reutilizado, vencido ou que não confere: `400` com `{"error": "invalid_grant"}`. A chave só passa a valer no site depois do `2xx`; o site não segue redirecionamentos nesta chamada.

### Copiando a chave

Para marketplaces que não oferecem o redirecionamento, ou com o site sem `MARKETPLACE_URL`:

1. O dono do site abre **Marketplace** no painel e gera a chave ("Conectar ao marketplace" ou, com `MARKETPLACE_URL`, "Gerar chave para copiar").
2. O painel mostra uma vez a chave e o endereço do feed (`https://<site>/api/marketplace/v1/offers`).
3. O dono informa os dois no marketplace.

## Consultar

```http
GET /api/marketplace/v1/offers HTTP/1.1
Host: imobiliaria-exemplo.test
Authorization: Bearer ore_feed_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
```

| Resposta | Significado | O que o marketplace faz |
| --- | --- | --- |
| `200` | Feed completo, numa resposta só. | Substitui as ofertas do site pelas da lista. A oferta que saiu da lista foi retirada, ficou indisponível ou deixou de ser divulgada. |
| `401` | Chave ausente, desconhecida ou revogada. | Retira todas as ofertas do site. |
| `429` | Mais de 60 consultas por minuto com a mesma chave. | Espera os segundos de `retry-after`. |

A resposta sai com `Cache-Control: no-store`. A chave nunca é aceita na URL.

## Conteúdo

O feed traz só ofertas **publicadas, disponíveis e marcadas para divulgação**, com o que o anúncio do site mostra:

- um item por oferta; venda e aluguel do mesmo imóvel compartilham o `propertyId`;
- preço, condomínio e IPTU em centavos de real (`currency` é sempre `BRL`);
- condições só quando marcadas; ausência significa "não informado", nunca uma negativa;
- localização cortada na precisão escolhida pelo corretor (`location.precision`): bairro, referência e ponto vêm `null` quando não autorizados;
- fotos pela URL pública do site, na ordem da galeria;
- campos adicionais públicos (rótulo, valor e unidade);
- corretor responsável só se estiver visível no site;
- datas de publicação, da última confirmação de disponibilidade e da última mudança;
- a versão do Open Real Estate instalada no site (`installationVersion`, desde a `1.1`), para saber se a instalação está atualizada.

Nunca saem: proprietário, observações, endereço oculto, campos adicionais internos, usuários do painel, autor do cadastro, pessoas ocultas da Equipe e estatísticas.

Veja o exemplo completo no OpenAPI (`paths./api/marketplace/v1/offers.get.responses.200`). As conversões para VRSync e RESO estão no [mapeamento](../research/vrsync-reso-mapping.md).

## Versões

| Mudança | Versão |
| --- | --- |
| Campo novo e opcional | Sobe o MINOR de `version` (`1.0` → `1.1`), no mesmo caminho `/v1`. O cliente ignora campos que não conhece. |
| Campo removido, tipo ou sentido alterado | Novo caminho (`/v2`), servido ao lado do `/v1` enquanto houver instalações antigas em uso. |

Depois de mudar o contrato, rode `npm run feed:openapi` e confira o arquivo gerado. O teste [`test/marketplace-feed.test.ts`](../../test/marketplace-feed.test.ts) falha se o OpenAPI ficar diferente do código ou se o exemplo não seguir o schema.
