# O que a instalação busca e envia

Este guia é para o dono do site. Ele lista cada comunicação do site com serviços de fora, o que vai em cada uma e como desligá-la. Nenhuma delas leva dados de quem visita o site: as estatísticas dos anúncios ficam só no seu banco ([ADR-010](../adr/adr-010-estatisticas-sem-rastrear-visitantes.md)).

As variáveis citadas aqui são definidas no painel da hospedagem, como as do [roteiro de instalação](installation.md#4-defina-as-variáveis-de-ambiente). Depois de mudar uma variável, reinicie a aplicação.

## Resumo

| Comunicação | Sentido | Ligada sem você escolher? | O que sai do site | Como desligar |
| --- | --- | --- | --- | --- |
| Aviso de versão nova | o site busca | sim | a versão instalada, no `User-Agent` | `UPDATE_CHECK_URL` vazia |
| Link do assistente de atualização | você clica | não | o domínio e a versão, na URL | `UPDATE_WIZARD_URL` vazia |
| Entrar com Google pelo provedor de identidade | você entra | não, depende de `IDENTITY_PROVIDER_URL` | o pedido de login | `IDENTITY_PROVIDER_URL` e `MARKETPLACE_URL` vazias |
| Conexão a marketplaces | cada marketplace conectado lê | não: só depois que você conecta | as ofertas marcadas para divulgação e a versão instalada; ao conectar, o site só lê o documento público do marketplace (a descoberta e o documento do cliente), sem enviar dado seu | desligar a conexão no painel |
| Agentes de IA | o agente lê | não: só depois que você liga | as ofertas liberadas e os contatos públicos do site | desligar em **Painel → Google e Agentes de IA → Agentes de IA** |
| Avisos no celular | o site envia | não: só para os aparelhos em que alguém ativou os avisos | a notificação cifrada para o aparelho (tipo do pedido e imóvel) e o endereço do site | remover os aparelhos em **Painel → Minha conta → Avisos no celular** |
| Novidades do projeto | o site busca | sim | nada além do pedido | `NEWS_FEED_URL` vazia |
| Estatísticas anônimas | o site envia | **não**: só se você escolher "Informar" | a lista fechada abaixo | desligar em **Painel → Configurações → Estatísticas anônimas**, ou `STATS_URL` vazia |

Toda busca e todo envio feitos pelo site partem do servidor da hospedagem. Quem recebe vê o endereço IP desse servidor, nunca o seu nem o de quem visita o site.

## Aviso de versão nova

Quando você abre o painel, o site consulta a lista de versões publicadas do projeto, no máximo uma vez por dia. A consulta leva a versão instalada no cabeçalho `User-Agent` e nenhum outro dado do site. Para desligar, crie a variável `UPDATE_CHECK_URL` vazia e acompanhe as versões na página do projeto. Detalhes no [roteiro de atualização](updating.md#como-saber-que-há-versão-nova).

O link **Atualizar com o assistente**, quando aparece no aviso, abre o assistente com o domínio do site e a versão instalada na URL. Isso só acontece se você clicar. Para tirar o link, crie `UPDATE_WIZARD_URL` vazia.

## Entrar com Google

O **Entrar com Google** passa por um provedor de identidade, um serviço que faz a ponte com o Google, no endereço definido em `IDENTITY_PROVIDER_URL` ([ADR-003](../adr/adr-003-autenticacao-do-painel.md#atualização--entrar-com-google-pelo-provedor-de-identidade-37)). O provedor recebe só o pedido de login, com o endereço e o nome do site, e devolve a conta Google de quem entra. Ele não lê ofertas nem nenhum outro dado do site, e não é um marketplace. Com a variável vazia, a opção some, e a entrada é só por passkey e link por e-mail. Instalações antigas que usam `MARKETPLACE_URL` para isso continuam funcionando até trocarem o nome da variável; para desligar, deixe as duas vazias.

## Marketplace

- **A conexão a marketplaces** começa desligada. Depois que você conecta, cada marketplace lê o feed das ofertas publicadas, disponíveis e marcadas para divulgação, sem proprietário, contatos, visitas, usuários nem estatísticas, e com a versão da Imobiliária Aberta instalada ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md), [o que o feed leva](../api/README.md#conteúdo)). Você conecta pelo painel: informa o endereço do marketplace, o site lê o documento público de descoberta dele e leva você até lá. Você aprova na própria instalação, e o marketplace recebe a chave direto do site, sem mostrá-la na tela. Se o marketplace não oferecer isso, você dá um nome à conexão, copia a chave e a informa nele. `MARKETPLACE_URL` não conecta marketplaces. Você pode conectar até 10 marketplaces, cada um com a própria chave, e desligar cada conexão quando quiser, na tela **Marketplace** ou em **Equipe e usuários**: as outras continuam.

## Agentes de IA

O acesso começa desligado. Depois que você o liga, qualquer agente de IA que conheça o endereço `/mcp` do site pode buscar os imóveis, sem senha e só para leitura ([ADR-018](../adr/adr-018-consultas-de-agentes-de-ia.md), [o que um agente consulta](../api/agents/README.md#o-que-um-agente-consulta)).

- **O que o agente vê:** as ofertas publicadas, disponíveis e liberadas, com a localização que o anúncio mostra, e os contatos públicos do site. Nunca interessados, visitas, proprietários, usuários nem estatísticas.
- **O que fica no seu banco:** nada sobre quem consultou.
- **Como limitar:** desmarque ofertas na mesma tela ou desligue o acesso, que para na hora. O anúncio oculto para agentes continua público no site, e um agente ainda pode ler a página dele.

## Avisos no celular

Quem atende os contatos pode receber no celular a notificação de cada pedido novo ([ADR-022](../adr/adr-022-avisos-no-celular.md), [como ativar](painel-no-celular.md#avisos-no-celular)). Nada é enviado enquanto ninguém ativa os avisos num aparelho.

- **Para onde vai:** a notificação não vai direto ao aparelho. O site a entrega ao serviço de notificação do fabricante do navegador daquele aparelho, que a repassa. Só os serviços dos navegadores conhecidos são aceitos; a lista está no [ADR-022](../adr/adr-022-avisos-no-celular.md#2-serviços-de-notificação-aceitos).
- **O que sai do site:** a mensagem cifrada para o aparelho, que o serviço entrega sem conseguir ler, e o endereço do site, como identificação de quem envia. Dentro da mensagem vão só o tipo do pedido ("Novo pedido de visita"), o título do imóvel, o bairro que o anúncio mostra e o caminho da página do contato no painel.
- **O que nunca é enviado:** nome, telefone, e-mail ou mensagem de quem pediu, e o e-mail de quem atende.
- **O que o serviço fica sabendo:** que o site enviou uma notificação àquele aparelho, e quando.
- **O que fica no seu banco:** o endereço de cada aparelho ativado e as chaves dele, e as chaves de envio do site. Nada disso entra na exportação dos dados.
- **Como desligar:** cada pessoa remove os próprios aparelhos em **Painel → Minha conta → Avisos no celular**. Sair da conta num aparelho também encerra os avisos nele. Sem aparelhos ativados, nenhuma notificação sai.

## Novidades do projeto

> Até o serviço do projeto estar no ar, `NEWS_FEED_URL` fica vazia e nada é buscado. A versão que ligar o serviço avisa nas notas, em Configuração.

O painel mostra avisos do projeto: falhas de segurança explicadas, dicas de uso e comunicados. Ficam no cartão **Novidades** do Início e na página da lista completa; um aviso de segurança aparece numa faixa no Início até você lê-lo. As Novidades da semana também entram no resumo semanal por e-mail.

- **O que é buscado:** um arquivo de avisos, no máximo uma vez por dia, no primeiro acesso do dia ao painel.
- **O que sai do site:** nada além do pedido. A busca não leva id, cookie, domínio, versão nem qualquer dado do site, e não serve para contar instalações.
- **Quem vê o quê:** cada aviso pode valer só para uma versão, uma UF, um município, um papel ou para sites conectados ao marketplace. Quem decide o que mostrar é o seu site, com os dados dele; o serviço não sabe o que cada site mostra.
- **Segurança:** os avisos são assinados pelo projeto, e o site descarta um arquivo sem assinatura válida. O texto aparece escapado, sem HTML, e os links só levam a endereços do projeto.
- **O que fica no seu banco:** o último arquivo válido e quais avisos cada pessoa já leu. Nada sobre leitura volta ao projeto, e nada disso entra na exportação dos dados.
- **Como desligar:** crie `NEWS_FEED_URL` vazia. O painel continua funcionando, sem Novidades.

## Estatísticas anônimas da instalação

> Até o serviço do projeto estar no ar, `STATS_URL` fica vazia: a pergunta não aparece e nada é enviado. A versão que ligar o serviço avisa nas notas, em Configuração. A regra está no [ADR-014](../adr/adr-014-novidades-e-estatisticas-da-instalacao.md), e o formato do envio, no [contrato publicado](../api/install-stats/README.md).

Com elas, o projeto sabe quantas instalações estão em uso, em quais versões e com qual banco, para priorizar correções e manter a lista de compatibilidade.

- **Só com a sua escolha:** o último passo do `/instalar` pergunta, sem opção marcada. Em um site que já existe, o Início pergunta ao dono uma única vez. Sem a resposta "Informar", nada é enviado.
- **Quando:** uma vez por semana, no primeiro acesso ao site na semana (a partir de segunda-feira, horário de Brasília), depois da resposta à página. O envio tem tempo-limite de 5 segundos e não leva cookie; se falhar, o site funciona normalmente e tenta de novo uma hora depois. A resposta do serviço é ignorada, exceto se deu certo ou não.
- **O que é enviado, e nada além disso:**
  - um id aleatório do site, que não tem ligação com o domínio nem com você (desligar apaga o id, e ligar de novo cria outro);
  - a semana do envio;
  - a versão da Imobiliária Aberta;
  - o banco (MySQL ou MariaDB) e a versão dele, e a versão do Node.js, sem o último número;
  - a forma de instalação (assistente automático, assistente guiado, roteiro manual ou Docker);
  - a faixa de ofertas no ar: 0, 1 a 10, 11 a 50 ou mais de 50;
  - se o site está conectado ao marketplace, se há algum portal ligado e se há mais de uma pessoa na equipe (sim ou não);
  - a UF, só se você marcar essa opção à parte.
- **O que nunca é enviado:** domínio, nome comercial, contatos, município, números exatos, e-mails, nomes, dados de quem visita, de interessados ou de proprietários, e as estatísticas dos anúncios.
- **Ver o que foi enviado:** em **Painel → Configurações → Estatísticas anônimas**, "Ver o que é enviado" mostra o conteúdo exato do último envio, com a data e o resultado, e uma prévia do próximo.
- **Como desligar:** em **Painel → Configurações → Estatísticas anônimas**, a qualquer momento; o envio para na hora, e o id e o registro do último envio são apagados. A variável `STATS_URL` vazia desliga o envio para todo o site, qualquer que seja a escolha.

A exportação dos dados ([ADR-012](../adr/adr-012-exportacao-e-importacao-dos-dados.md)) não leva a escolha nem o id: um site novo, criado com os dados importados, pergunta de novo.
