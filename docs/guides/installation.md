# Roteiro de instalação

Este roteiro é para o corretor que vai instalar o próprio site numa hospedagem compartilhada, sem ajuda técnica. Ele segue a ordem do painel de uma hospedagem com Node.js gerenciado. Os nomes dos menus mudam de uma hospedagem para outra, mas as etapas são as mesmas.

Os exemplos usam dados fictícios. Troque-os pelos seus.

## O caminho mais fácil: o assistente de instalação

Use o **[assistente de instalação](https://angelojrp.github.io/open-real-estate/wizard/)**. Ele pergunta qual é a sua hospedagem e mostra, etapa por etapa, o que fazer no painel e o que preencher. No fim, ele gera as variáveis de ambiente prontas para copiar (inclusive o `DATABASE_URL`, o `AUTH_SECRET` e o `INSTALL_CODE`), dá o link do ZIP da versão mais recente e leva você ao `/instalar` do seu site.

Nas hospedagens com instalação automática, marcadas como **Automático** na tela inicial, você cola uma chave de acesso temporária da API da hospedagem e o assistente faz o resto: cria o site, o banco de dados, as variáveis e o https, instala a versão mais recente e mostra o código do `/instalar`. Se o domínio tiver e-mail ativo na hospedagem, ele também cria uma caixa para o e-mail de envio (como `painel@imobiliaria-exemplo.com.br`) e já a configura no site; sem e-mail ativo, ou no endereço temporário, o site fica sem e-mail de envio, e a tela final explica como ativá-lo e configurá-lo depois. Ele nunca substitui nem apaga um site ou uma caixa de e-mail que já existe. Se algo falhar, dá para tentar de novo a partir do passo que falhou ou desfazer só o que o assistente criou.

O assistente roda só no seu navegador. Senhas, chaves e o token não são enviados a ninguém além da própria hospedagem e não ficam salvos: o progresso salvo para continuar depois guarda só os dados não secretos, e o assistente pede as senhas e o token de novo ao retomar.

Este roteiro descreve as mesmas etapas, para quem prefere fazer tudo à mão ou publicar pelo Git.

## Antes de começar

Confira se a hospedagem atende aos [requisitos](../../README.md#requisitos-de-hospedagem): Node.js gerenciado 22.12 ou superior, MySQL 8.4 ou MariaDB 11.4 ou superior e HTTPS. O SMTP (e-mail de envio) é recomendado, mas não obrigatório.

Tenha em mãos:

- O **endereço do site**, com `https://` (por exemplo, `https://imobiliaria-exemplo.com.br`). Ative o HTTPS no painel da hospedagem antes de instalar.
- Um **celular ou computador com passkey**: navegador atualizado (Chrome, Edge, Safari ou Firefox) e bloqueio de tela (PIN, digital ou rosto). É com ele que você conclui a instalação e entra no painel.
- Opcional, mas recomendado: uma **caixa de e-mail** para o site enviar o link de acesso (por exemplo, `painel@imobiliaria-exemplo.com.br`), com o servidor SMTP, a porta (465 ou 587), o usuário e a senha. A hospedagem costuma mostrar esses dados na área de e-mail. Sem ela, o site funciona, mas não há link de acesso nem recuperação por e-mail: você entra só com passkey.
- Um **gerador de senhas**, como o do seu gerenciador de senhas ou do navegador. Você vai criar três valores aleatórios: a senha do banco, o `AUTH_SECRET` e o `INSTALL_CODE`.

## 1. Crie o banco de dados

No painel da hospedagem, crie um banco MySQL ou MariaDB, com um usuário e uma senha. Gere a senha com **só letras e números**: outros caracteres precisam ser codificados no endereço do banco.

Monte o endereço do banco (`DATABASE_URL`) com esses dados:

```text
mysql://usuario_exemplo:SenhaExemplo123@127.0.0.1:3306/banco_exemplo
```

Use `127.0.0.1`, e não `localhost` nem o endereço externo do banco: a aplicação roda no mesmo servidor.

## 2. Crie a pasta de arquivos

No gerenciador de arquivos da hospedagem, crie uma pasta para as fotos **fora da pasta pública do site e fora da pasta da aplicação**, por exemplo dentro da pasta inicial da sua conta. A cada nova publicação, a hospedagem recria a pasta da aplicação e a pasta pública, e o que estiver dentro delas se perde.

Anote o caminho completo da pasta, começando por `/`. Ele vai na variável `MEDIA_DIR`, por exemplo:

```text
/home/usuario_exemplo/arquivos-do-site
```

## 3. Crie a aplicação Node.js

No painel da hospedagem, crie uma aplicação Node.js para o domínio do site:

| Opção | Valor |
| --- | --- |
| Origem | O repositório Git do projeto (ou o seu fork), branch `main`, ou o arquivo `open-real-estate-vX.Y.Z.zip` da versão mais recente, na lista de arquivos (*Assets*) da página de versões do projeto |
| Versão do Node.js | 22 ou 24 |
| Instalação de dependências | `npm install` ou `npm ci`, **com** as dependências de desenvolvimento |
| Script de build | `build` |
| Arquivo de entrada | `dist/server.js` |

## 4. Defina as variáveis de ambiente

Na área de variáveis de ambiente da aplicação, crie:

| Variável | O que colocar | Exemplo fictício |
| --- | --- | --- |
| `DATABASE_URL` | O endereço do banco da etapa 1 | `mysql://usuario_exemplo:SenhaExemplo123@127.0.0.1:3306/banco_exemplo` |
| `BASE_URL` | O endereço do site, com `https://` e sem barra no fim | `https://imobiliaria-exemplo.com.br` |
| `AUTH_SECRET` | Um valor aleatório de pelo menos 32 caracteres, só para este site | 40 letras e números do gerador de senhas |
| `INSTALL_CODE` | Outro valor aleatório, de pelo menos 12 caracteres. O instalador vai pedi-lo | 20 letras e números do gerador de senhas |
| `MEDIA_DIR` | O caminho da pasta da etapa 2 | `/home/usuario_exemplo/arquivos-do-site` |
| `INSTALL_METHOD` | `manual`, para dizer que o site foi instalado por este roteiro. Só é usado nas estatísticas anônimas, se você escolher informá-las | `manual` |

O e-mail de envio não precisa de variáveis: você o configura na última etapa do instalador ou depois, em **Painel → E-mail de envio** (veja a etapa 7). Se preferir definir pela hospedagem, crie as variáveis abaixo. Elas têm precedência sobre o painel, que passa a mostrar os dados só para leitura; para mudar, altere as variáveis e reinicie a aplicação.

| Variável | O que colocar | Exemplo fictício |
| --- | --- | --- |
| `SMTP_HOST` | O servidor de envio de e-mail | `smtp.imobiliaria-exemplo.com.br` |
| `SMTP_PORT` | `465` ou `587` | `465` |
| `SMTP_USER` | O usuário da caixa de e-mail | `painel@imobiliaria-exemplo.com.br` |
| `SMTP_PASSWORD` | A senha da caixa de e-mail | `senha-ficticia` |
| `SMTP_FROM` | O remetente dos e-mails | `Imobiliária Exemplo <painel@imobiliaria-exemplo.com.br>` |

Cuidados:

- Guarde o `AUTH_SECRET` no gerenciador de senhas e não o compartilhe. Se ele mudar, todas as sessões do painel são encerradas.
- Não use o `INSTALL_CODE` em outro lugar. Quem souber o código antes de você concluir a instalação consegue criar o acesso de dono.
- Deixe `TRUST_PROXY` vazio, a menos que a hospedagem informe o endereço do proxy que repassa o IP dos visitantes.
- As demais variáveis têm valores padrão e não precisam ser criadas. Uma delas, `UPDATE_CHECK_URL`, permite desligar o aviso de versão nova: veja o [roteiro de atualização](updating.md#como-saber-que-há-versão-nova). `NEWS_FEED_URL` aponta para o feed de Novidades do projeto e `STATS_URL` para o envio das estatísticas anônimas; as duas começam vazias. Outra, `MARKETPLACE_URL`, liga o "Entrar com Google" pela conta do marketplace; vazia, a entrada é só por passkey e link por e-mail. O guia [O que a instalação busca e envia](privacy.md) lista todas as comunicações do site com serviços de fora e como desligar cada uma.

## 5. Publique o site

Inicie a publicação (deploy) pelo painel e aguarde o build terminar. Na primeira inicialização, a aplicação cria as tabelas do banco.

Se a aplicação não conseguir usar o banco (endereço, usuário ou senha errados, por exemplo), o site mostra "Site em manutenção", e o instalador da etapa 6 diz o que corrigir. Depois de corrigir, reinicie a aplicação no painel da hospedagem.

Se a aplicação não iniciar, veja o log no painel da hospedagem. As causas mais comuns são:

- `BASE_URL` sem `https://`;
- `AUTH_SECRET` com menos de 32 caracteres;
- `MEDIA_DIR` sem o caminho completo ou dentro da pasta da aplicação.

## 6. Abra o instalador

Abra `https://seu-endereco/instalar` (por exemplo, `https://imobiliaria-exemplo.com.br/instalar`). O instalador confere o ambiente antes de mostrar o formulário:

| Verificação | Se aparecer **Corrigir** |
| --- | --- |
| Versão do Node.js | Escolha o Node.js 22 ou 24 na aplicação e publique de novo. |
| Banco de dados | Siga a mensagem: confira usuário, senha, nome do banco e o endereço `127.0.0.1:3306` em `DATABASE_URL`, ou escolha uma versão compatível do banco. Se faltarem as tabelas, reinicie a aplicação. |
| Gravação em disco | Confira se `MEDIA_DIR` tem o caminho completo de uma pasta da sua conta, fora da pasta da aplicação e da pasta pública. |
| Código de instalação | Crie a variável `INSTALL_CODE` e reinicie a aplicação. |

Itens marcados com **Atenção** não impedem a instalação, mas leia a mensagem. O item **E-mail de envio (recomendado)** aparece quando o e-mail de envio não está configurado: a instalação segue, você entra com passkey e pode configurar o e-mail na última etapa. O aviso **Endereço do site** aparece quando você abre o instalador por um endereço diferente de `BASE_URL`, como um domínio temporário da hospedagem. Nesse caso, abra o site pelo endereço de `BASE_URL`: o link de acesso e a passkey só funcionam nele.

Depois de corrigir uma variável, reinicie a aplicação e recarregue a página.

## 7. Crie o acesso de dono e a identidade do site

Faça esta etapa no aparelho que você vai usar para entrar no painel. Se o navegador não aceitar passkey, o instalador avisa antes de você enviar o formulário: troque para um navegador atualizado, num aparelho com bloqueio de tela.

Preencha o formulário:

- **Código de instalação:** o valor de `INSTALL_CODE`.
- **Seu nome** e **seu e-mail:** o e-mail serve para o link de acesso e a recuperação, quando o e-mail de envio estiver configurado. Confira com atenção: depois de criado, o dono não muda pelo instalador.
- **Nome comercial**, **cidade de atuação** e **cor principal:** aparecem no site público. Depois, em **Painel → Site**, você corrige esses dados e acrescenta outras cidades, WhatsApp, redes sociais, logotipo e foto profissional.

Ao clicar em **Criar o acesso de dono**, o site já passa a mostrar o nome, a cidade e a cor, e você entra no painel neste navegador, sem esperar e-mail. Em seguida, o instalador pede a passkey:

1. Dê um nome ao aparelho (por exemplo, "Celular") e clique em **Cadastrar passkey e continuar**.
2. Confirme com a digital, o rosto ou o PIN do aparelho.
3. Configure o e-mail de envio (opcional; veja abaixo) ou clique em **Pular por enquanto**.
4. Se a instalação tiver o endereço das estatísticas (`STATS_URL`), escolha se quer informar as estatísticas anônimas: **Informar** ou **Agora não** (veja abaixo). O painel abre.

Se a página fechar ou der erro antes da passkey, abra `/instalar` de novo nas 24 horas seguintes: ele pede só o código de instalação e volta para o cadastro da passkey.

Nos próximos acessos, abra `/entrar` e use **Entrar com passkey**.

### E-mail de envio (opcional)

O site usa uma caixa de e-mail para mandar o link de acesso e a recuperação por e-mail. A hospedagem costuma mostrar os dados na área de e-mail:

- **Servidor de envio (SMTP):** por exemplo, `smtp.imobiliaria-exemplo.com.br`, sem `https://`.
- **Porta:** 465 (TLS) ou 587 (STARTTLS). Outras portas não são aceitas.
- **Usuário** e **senha** da caixa de e-mail.
- **Remetente:** `painel@imobiliaria-exemplo.com.br` ou `Imobiliária Exemplo <painel@imobiliaria-exemplo.com.br>`.

Clique em **Enviar e-mail de teste**. O site manda uma mensagem para o seu e-mail e só grava a configuração se ela sair. Se falhar, a tela diz o que conferir, e nada muda. A senha fica guardada cifrada e nunca volta à tela: depois de gravada, aparece "senha definida", e o campo em branco mantém a senha atual, se o servidor e o usuário não mudarem.

Se as variáveis `SMTP_*` estiverem definidas na hospedagem, esta etapa é pulada.

### Estatísticas anônimas (opcional)

O último passo pergunta se você quer ajudar o projeto com estatísticas anônimas: uma vez por semana, a versão, o banco, a faixa de ofertas no ar e quais recursos o site usa, sem o domínio, o nome do site nem nenhum dado de pessoas. Nenhuma opção vem marcada, e nada sai sem você clicar em **Informar**. A UF só vai se você marcar a caixa dela. Você muda a escolha e vê o conteúdo exato do último envio em **Painel → Estatísticas anônimas**. O guia [O que a instalação busca e envia](privacy.md#estatísticas-anônimas-da-instalação) lista os campos.

Enquanto `STATS_URL` estiver vazio, este passo não aparece.

### Sem passkey no navegador

Se o navegador não aceitar passkey, a página explica o que fazer. Você continua no painel por este navegador: a sessão vale 7 dias e se renova a cada dia de uso. Atualize o navegador ou ative o bloqueio de tela e cadastre a passkey em **Painel → Segurança**, neste mesmo navegador, antes que a sessão termine. Sem passkey e sem e-mail de envio, não há outro jeito de entrar.

## 8. Depois da instalação

- Depois da primeira passkey, o endereço `/instalar` passa a mostrar "Instalação concluída" e não aceita outra instalação.
- Depois da primeira passkey, apague a variável `INSTALL_CODE` se quiser. Ela não é mais usada. Antes disso, e por 24 horas depois da criação do acesso de dono, ela reabre a etapa da passkey no `/instalar`.
- Sem e-mail de envio, o painel mostra ao dono o aviso "E-mail de envio não configurado: sem link de acesso nem recuperação por e-mail". Para tirar o aviso, configure o e-mail em **Painel → E-mail de envio**, como descrito na etapa 7. Vale na hora, sem reiniciar. Com o e-mail configurado, você pode entrar num aparelho novo pelo link de acesso e cadastrar a passkey dele.
- Se você trocar o `AUTH_SECRET`, a senha do e-mail de envio gravada pelo painel deixa de ser lida: o site para de enviar e-mail, e o painel pede a senha de novo em **Painel → E-mail de envio**.
- Confira se o backup diário da hospedagem inclui o banco e a pasta de `MEDIA_DIR`.
- O rodapé do painel mostra a versão instalada, e o painel avisa quando há versão nova. Para atualizar, siga o [roteiro de atualização](updating.md).

## Problemas comuns

| Problema | O que fazer |
| --- | --- |
| O link de acesso não chegou | Confira se o painel mostra o aviso de e-mail de envio não configurado. Procure na caixa de spam. Em **Painel → E-mail de envio**, envie um e-mail de teste (ou confira as variáveis `SMTP_*`, se a hospedagem as define) e use a porta 465 ou 587. Peça um link novo em `/entrar`. |
| O e-mail de teste falhou | Siga a mensagem da tela: confira o servidor, a porta, o usuário, a senha e o remetente com os dados da área de e-mail da hospedagem. A configuração anterior continua valendo. |
| O navegador não aceita passkey | Use um navegador atualizado (Chrome, Edge, Safari ou Firefox) num aparelho com bloqueio de tela (PIN, digital ou rosto). Se já instalou, cadastre a passkey em **Painel → Segurança** no mesmo navegador em que concluiu a instalação. |
| O link expirou | Peça outro em `/entrar`. Cada link vale por 15 minutos e funciona uma vez. |
| O instalador responde "Too Many Requests" (erro 429) | São mais de 5 tentativas em 15 minutos. Aguarde e tente de novo. |
| Errou o e-mail do dono | O instalador já fechou. A correção exige acesso ao banco: peça ajuda a alguém de confiança com conhecimento técnico. |

Detalhes técnicos da hospedagem estão no [handbook de infra](../../architecture/handbook/handbook-infra.md#1-hospedagem-da-instalação).
