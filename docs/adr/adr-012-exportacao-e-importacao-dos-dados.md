# ADR-012 — Exportação e importação dos dados do site

- **Status:** Proposto
- **Data:** 2026-12-03
- **Deciders:** angelojrp (dono do produto), a confirmar na revisão do PR da issue #25
- **Escopo:** backend
- **Relacionado:** [ADR-001](adr-001-instalacao-individual.md), [ADR-004](adr-004-conexao-com-o-marketplace.md), [ADR-006](adr-006-modelo-do-catalogo.md), [ADR-007](adr-007-campos-adicionais-por-tipo.md), [mapeamento VRSync e RESO](../research/vrsync-reso-mapping.md), [formato da exportação](../api/site-export/README.md), issue [#25](https://github.com/angelojrp/imobiliaria-aberta/issues/25), [blueprint-backend.yaml](../../architecture/blueprint/blueprint-backend.yaml)

---

## Contexto

Cada corretor roda a própria instalação ([ADR-001](adr-001-instalacao-individual.md)) e precisa poder sair dela: trocar de hospedagem, migrar para a versão cloud ou guardar uma cópia dos dados. A [visão](../product/vision.md) diz que os dados são de quem publica. Sem exportação, o corretor fica preso à hospedagem e ao banco que escolheu na instalação.

### O que existe hoje (e por que não basta)

O feed do marketplace (#27) e o feed VRSync (#174) levam só o que o anúncio do site mostra: ofertas publicadas, localização cortada pela precisão e campos públicos. Eles não servem para levar o site inteiro, que tem rascunhos, endereço exato, campos internos, equipe e identidade. O backup da hospedagem copia o banco e a pasta de fotos, mas depende do mesmo banco e da mesma versão, e o corretor não consegue abri-lo.

O [mapeamento VRSync e RESO](../research/vrsync-reso-mapping.md#questões-em-aberto) deixou em aberto se a exportação usaria os nomes do feed próprio ou o esquema do banco.

---

## Decisão

### 1. Um pacote ZIP com manifest, dados e imagens

A exportação é um arquivo `.zip` com:

- `manifest.json`: formato (`open-real-estate/site-export`; `imobiliaria-aberta/site-export` desde a [#327](adr-015-identidade-do-projeto.md#troca-dos-identificadores-antigos-327), que continua importando o anterior), versão do formato, versão do Open Real Estate, data e contagens;
- `data.json`: identidade do site, equipe, bairros, campos adicionais e imóveis, cada um com as ofertas, os valores dos campos e as fotos;
- `media/<chave>`: o arquivo original de cada imagem citada.

O ZIP abre em qualquer sistema, e o JSON é legível por qualquer ferramenta. O formato fica documentado em [`docs/api/site-export/`](../api/site-export/README.md), com o JSON Schema gerado dos schemas TypeBox de `src/portability/format.ts` (`npm run export:schema`). Um teste falha se o arquivo publicado ficar diferente do código.

### 2. Nomes do modelo do projeto, não do VRSync

Os registros usam os nomes do modelo do projeto em camelCase e os mesmos códigos do feed próprio (`sale`, `rent`, `house`, `published`...). Isso responde à questão aberta da #26. O VRSync e o RESO descrevem anúncios publicados e não têm onde guardar rascunhos, campos internos, a precisão da localização nem a equipe. A tradução para esses padrões continua nos feeds.

### 3. Versão MAJOR.MINOR

Um campo novo e opcional sobe o MINOR. Uma instalação importa qualquer MINOR do seu MAJOR e ignora os campos que não conhece. Tirar um campo ou mudar o tipo ou o sentido dele sobe o MAJOR, e a instalação mais antiga recusa o pacote, pedindo para atualizar o site.

### 4. O que vai e o que fica

Vai tudo o que o corretor cadastrou no painel: identidade (com logotipo, retrato, capa e foto do Sobre), equipe, bairros, campos adicionais, imóveis com a localização completa, ofertas com estado, custos, condições e escolhas de divulgação, valores dos campos e fotos na ordem da galeria. Desde a versão 1.2, os imóveis levam também os links de vídeo e tour 360° (#173), conferidos na importação como no formulário. As escolhas de divulgação para marketplaces e portais passam a ser o ponto de partida dos destinos novos no [ADR-024](adr-024-destinos-de-divulgacao.md#8-exportação-e-importação) (implementado na #399), sem mudar o formato; a seleção de cada destino não vai no pacote. Desde a versão 1.1 do formato, vão também as demandas de compra ou aluguel, com o contato do cliente ([ADR-013](adr-013-demandas-de-compra-ou-aluguel.md#5-portabilidade), #28).

Fica de fora o que pertence à instalação ou a quem acessa o painel:

| Fica de fora | Por quê |
| --- | --- |
| Usuários, sessões, passkeys e contas | Cada instalação cria os próprios acessos; a passkey é ligada ao domínio. |
| E-mail de envio | A senha é cifrada com o `AUTH_SECRET` da instalação. |
| Chaves do marketplace, dos portais, da agenda no celular e do relatório ao proprietário | São credenciais da instalação; quem usa gera outras no site novo. |
| Chaves de envio dos avisos no celular e os aparelhos ativados (#234) | A inscrição de cada aparelho vale só para o par de chaves e o endereço desta instalação ([ADR-022 §4](adr-022-avisos-no-celular.md#4-chaves)); no site novo, cada pessoa ativa de novo. |
| Estatísticas e preferências do resumo semanal | Contadores e escolhas da instalação; não fazem parte do catálogo. |
| Acesso dos agentes de IA ligado ou desligado (#30) | O site de destino decide por conta própria. A escolha de cada oferta (`shareWithAgents`) vai desde a 1.4. |
| Dados pessoais de terceiros: contatos dos anúncios, visitas da agenda, inscritos em alertas e proprietários | O consentimento e a base legal do [ADR-011](adr-011-dados-pessoais-de-terceiros.md) cobrem o uso nesta instalação, com prazo de guarda e exclusão pelo titular que o pacote não carrega. Levá-los pede revisão deste ADR. A exceção é o cliente da demanda (nome, contato e observações), que vai desde a 1.1 ([ADR-013 §5](adr-013-demandas-de-compra-ou-aluguel.md#5-portabilidade)); a questão em aberto está nos riscos daquele ADR. |
| Histórico das confirmações de disponibilidade (#177) | Só a última confirmação de cada oferta vai no pacote; a importação a grava como o primeiro dia do histórico, como a migração que criou o histórico fez. |
| Prazo de retorno do pedido do anúncio (#167) | Ainda fora do formato: a importação mantém o prazo que o site de destino já tem. Entra como campo opcional num MINOR futuro. |

Só o dono exporta e importa. O arquivo tem dados pessoais (endereço exato, contatos da equipe), e a tela avisa para guardá-lo com cuidado.

### 5. Importação aditiva e repetível

A importação acrescenta e não apaga nada:

- imóveis, ofertas e pessoas da equipe mantêm o id do pacote, para os endereços `/imoveis/:id` e `/whatsapp/:offerId` continuarem valendo depois da mudança de hospedagem;
- um imóvel ou uma pessoa com id que já existe é pulado e listado no relatório, então enviar o mesmo arquivo de novo continua de onde a importação parou;
- bairros são casados por município e nome, sem diferença de acento ou caixa, e campos adicionais por tipo e nome; um campo com o mesmo nome em outro formato tem os valores pulados;
- cada imóvel entra numa transação com as ofertas, os valores e as fotos: tudo ou nada;
- cada registro passa pelas mesmas regras do painel, e o que não passa é pulado com uma mensagem fixa no relatório. O pacote só é recusado inteiro quando não é um ZIP, não tem um `manifest.json` deste formato, vem de um MAJOR mais novo ou tem um `data.json` ilegível;
- as imagens passam por `sanitizeImage`, como num envio pelo painel, e ganham chaves novas no armazenamento;
- a identidade do site só é substituída quando o dono deixa marcada essa opção.

### 6. Leitura e escrita do ZIP sem dependência nova

O ZIP é escrito e lido por código próprio (`src/portability/zip.ts`), com os métodos "armazenado" e "deflate", sem ZIP64 e sem criptografia. A exportação sai em fluxo, uma entrada por vez, então a memória usada é a da maior imagem. O pacote enviado vai para uma pasta temporária do sistema, com limite de 512 MB, e é apagado antes de a resposta sair. A leitura não extrai nada para o disco: lê cada entrada pelo nome esperado, com limite de tamanho declarado e descompactado (`maxOutputLength` do zlib), e confere o tamanho e o CRC.

---

## Alternativas consideradas

### A — Dump SQL do banco — *rejeitada porque* prende o pacote à versão do esquema e ao banco, não leva as fotos e não deixa a importação conferir cada registro.

### B — XML VRSync ou JSON RESO — *rejeitada porque* esses padrões descrevem anúncios publicados e perderiam rascunhos, campos internos, equipe, identidade e a precisão da localização.

### C — Um só JSON com as fotos em base64 — *rejeitada porque* aumenta o arquivo em um terço e obriga a montar tudo na memória, que é curta na hospedagem compartilhada.

### D — Biblioteca de ZIP — *rejeitada porque* o subconjunto necessário é pequeno, e o código próprio controla os limites contra arquivos maliciosos sem acrescentar dependência a conferir (ADR-005).

### E — Importação que substitui tudo — *rejeitada porque* um engano apagaria o site, e o caso comum (site novo, recém-instalado) já fica completo com a importação aditiva.

---

## Consequências

### Positivas

- O corretor leva o site para outra instalação sem depender da hospedagem nem do banco.
- Os endereços dos anúncios continuam os mesmos depois da mudança.
- Uma importação interrompida pelo tempo limite da hospedagem continua com o mesmo arquivo.
- Outros sistemas leem o pacote com qualquer ferramenta de ZIP e o JSON Schema.

### Negativas / trade-offs

- Os endereços das fotos (`/fotos/<chave>`) mudam no site novo.
- Pacotes acima de 4 GB ou de 65.535 arquivos não são aceitos (sem ZIP64); o limite de envio é 512 MB.
- Depois de importar, o dono configura de novo o e-mail de envio, o marketplace e os portais, e convida de novo a equipe para o painel.
- Uma importação muito grande pode passar do tempo limite da requisição na hospedagem; o envio repetido contorna, mas não há progresso na tela.

---

## Plano de execução

Implementado na issue #25: `src/portability/` (formato, ZIP, exportação e importação), tela `/painel/dados` e o guia em [`docs/api/site-export/`](../api/site-export/README.md). O blueprint e o handbook backend registram as regras.

---

## Riscos

- Pacote editado à mão ou malicioso: cada registro passa pelas regras do painel, as imagens por `sanitizeImage`, e a leitura do ZIP tem limites por entrada e no total.
- Arquivo exportado guardado sem cuidado expõe endereços e contatos: o aviso fica na tela, e só o dono exporta.
- Pasta temporária pequena na hospedagem: o envio falha sem deixar resto; o limite de 512 MB fica documentado.
