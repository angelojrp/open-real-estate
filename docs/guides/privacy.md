# O que a instalação busca e envia

Este guia é para o dono do site. Ele lista cada comunicação do site com serviços de fora, o que vai em cada uma e como desligá-la. Nenhuma delas leva dados de quem visita o site: as estatísticas dos anúncios ficam só no seu banco ([ADR-010](../adr/adr-010-estatisticas-sem-rastrear-visitantes.md)).

As variáveis citadas aqui são definidas no painel da hospedagem, como as do [roteiro de instalação](installation.md#4-defina-as-variáveis-de-ambiente). Depois de mudar uma variável, reinicie a aplicação.

## Resumo

| Comunicação | Sentido | Ligada sem você escolher? | O que sai do site | Como desligar |
| --- | --- | --- | --- | --- |
| Aviso de versão nova | o site busca | sim | a versão instalada, no `User-Agent` | `UPDATE_CHECK_URL` vazia |
| Link do assistente de atualização | você clica | não | o domínio e a versão, na URL | `UPDATE_WIZARD_URL` vazia |
| Entrar com Google pela conta do marketplace | você entra | não, depende de `MARKETPLACE_URL` | o pedido de login | `MARKETPLACE_URL` vazia |
| Conexão ao marketplace | o marketplace lê | não: só depois que você conecta | as ofertas marcadas para divulgação e a versão instalada; ao conectar por redirecionamento, a chave e o endereço do feed | desconectar no painel |
| Novidades do projeto | o site busca | sim | nada além do pedido | `NEWS_FEED_URL` vazia |
| Estatísticas anônimas | o site envia | **não**: só se você escolher "Informar" | a lista fechada abaixo | desligar em **Painel → Estatísticas anônimas**, ou `STATS_URL` vazia |

Toda busca e todo envio feitos pelo site partem do servidor da hospedagem. Quem recebe vê o endereço IP desse servidor, nunca o seu nem o de quem visita o site.

## Aviso de versão nova

Quando você abre o painel, o site consulta a lista de versões publicadas do projeto, no máximo uma vez por dia. A consulta leva a versão instalada no cabeçalho `User-Agent` e nenhum outro dado do site. Para desligar, crie a variável `UPDATE_CHECK_URL` vazia e acompanhe as versões na página do projeto. Detalhes no [roteiro de atualização](updating.md#como-saber-que-há-versão-nova).

O link **Atualizar com o assistente**, quando aparece no aviso, abre o assistente com o domínio do site e a versão instalada na URL. Isso só acontece se você clicar. Para tirar o link, crie `UPDATE_WIZARD_URL` vazia.

## Marketplace

- **Entrar com Google** usa a conta do marketplace, endereço definido em `MARKETPLACE_URL` ([ADR-003](../adr/adr-003-autenticacao-do-painel.md)). Com a variável vazia, a opção some, e a entrada é só por passkey e link por e-mail.
- **A conexão ao marketplace** começa desligada. Depois que você conecta, o marketplace lê o feed das ofertas publicadas, disponíveis e marcadas para divulgação, sem proprietário, contatos, visitas, usuários nem estatísticas, e com a versão do Open Real Estate instalada ([ADR-004](../adr/adr-004-conexao-com-o-marketplace.md), [o que o feed leva](../api/README.md#conteúdo)). Com `MARKETPLACE_URL` e um marketplace que ofereça o redirecionamento, você conecta assim: aprova no marketplace e o site entrega a ele a chave e o endereço do feed numa chamada direta, sem mostrar a chave na tela. Nos outros casos, você copia a chave e a informa no marketplace. Você desconecta quando quiser, na tela **Marketplace** ou em **Segurança**.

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
  - a versão do Open Real Estate;
  - o banco (MySQL ou MariaDB) e a versão dele, e a versão do Node.js, sem o último número;
  - a forma de instalação (assistente automático, assistente guiado ou roteiro manual);
  - a faixa de ofertas no ar: 0, 1 a 10, 11 a 50 ou mais de 50;
  - se o site está conectado ao marketplace, se o feed dos portais está ligado e se há mais de uma pessoa na equipe (sim ou não);
  - a UF, só se você marcar essa opção à parte.
- **O que nunca é enviado:** domínio, nome comercial, contatos, município, números exatos, e-mails, nomes, dados de quem visita, de interessados ou de proprietários, e as estatísticas dos anúncios.
- **Ver o que foi enviado:** em **Painel → Estatísticas anônimas**, "Ver o que é enviado" mostra o conteúdo exato do último envio, com a data e o resultado, e uma prévia do próximo.
- **Como desligar:** em **Painel → Estatísticas anônimas**, a qualquer momento; o envio para na hora, e o id e o registro do último envio são apagados. A variável `STATS_URL` vazia desliga o envio para todo o site, qualquer que seja a escolha.

A exportação dos dados ([ADR-012](../adr/adr-012-exportacao-e-importacao-dos-dados.md)) não leva a escolha nem o id: um site novo, criado com os dados importados, pergunta de novo.
