# Roteiro de atualização

Este roteiro é para o corretor que já instalou o site pelo [roteiro de instalação](installation.md) e quer passar para uma versão nova. A atualização usa o mesmo caminho da instalação: o repositório Git ou o arquivo ZIP. Os nomes dos menus mudam de uma hospedagem para outra, mas as etapas são as mesmas.

## Como saber que há versão nova

Entre no painel com o acesso de dono. A página inicial mostra, no rodapé, a **versão instalada**. Quando há versão nova, aparece o aviso **Versão nova disponível**, com o link para as notas de cada versão.

Se o aviso disser **Atualização de segurança disponível**, a versão nova corrige uma falha de segurança. Atualize o quanto antes.

Se o site foi instalado pelo assistente, o aviso traz também o link **Atualizar com o assistente** (em destaque, na atualização de segurança). Ele abre o [assistente](https://angelojrp.github.io/open-real-estate/wizard/) já no modo **Atualizar**, com o domínio do site e a versão instalada na URL (`?atualizar&dominio=…&de=vX.Y.Z`). A URL não leva chave de acesso, e-mail nem nenhum outro dado. Só o dono vê o aviso e o link. Para tirar o link e manter só as notas, crie a variável `UPDATE_WIZARD_URL` vazia; em um fork, aponte-a para o assistente publicado por ele.

O painel consulta a lista de versões do projeto no máximo uma vez por dia, quando o dono abre o painel. A consulta leva só a versão instalada, no cabeçalho `User-Agent`, e nenhum outro dado do site ([o que a instalação busca e envia](privacy.md)). Para desligá-la, crie a variável `UPDATE_CHECK_URL` vazia; nesse caso, acompanhe as versões na página do projeto.

## Antes de atualizar

1. **Leia as notas da versão.** Elas dizem se a versão muda o banco (seção **Migrações**) ou pede uma variável nova (seção **Configuração**). Se pular várias versões, leia as notas de todas elas.
2. **Faça o backup.** No painel da hospedagem, gere um backup do **banco** e da **pasta das fotos** (a de `MEDIA_DIR`). Se a hospedagem só faz backup diário automático, gere um sob demanda. Com migração, o backup do banco é o único caminho de volta.
3. **Crie as variáveis novas antes de publicar.** A versão anterior ignora as variáveis a mais. As **removidas** só se apagam depois de conferir a versão nova, porque a anterior ainda pode usá-las.
4. **Escolha um horário calmo.** O site fica fora do ar por alguns minutos, enquanto o build roda.

O [assistente](https://angelojrp.github.io/open-real-estate/wizard/) guia essas etapas em qualquer hospedagem, mesmo sem chave de acesso: na tela inicial, escolha **Atualizar um site já instalado** e o provedor (ou **Outro provedor**). Ele mostra as notas das versões com as seções **Migrações** e **Configuração** em destaque, pede a confirmação do backup, monta a linha de cada variável nova para você copiar, aponta o ZIP da versão e, no fim, como conferir e como voltar.

## Instalação feita pelo assistente

Se o site foi instalado pelo [assistente de instalação](https://angelojrp.github.io/open-real-estate/wizard/) no caminho automático, ele também atualiza. Na tela inicial do assistente, escolha **Atualizar um site já instalado** e a hospedagem. Se você chegou pelo link do aviso do painel, esta escolha já está feita.

O assistente atualiza sozinho só as versões que **não mudam o banco nem a configuração**: as notas delas não têm as seções **Migrações** nem **Configuração**. Ele confere todas as versões entre a instalada e a nova antes de oferecer o botão de atualizar. Nos outros casos, ele segue o roteiro guiado, com o backup obrigatório antes (veja [Versões que mudam o banco ou a configuração](#versões-que-mudam-o-banco-ou-a-configuração)).

1. Gere no painel da hospedagem uma chave de acesso (token) com validade de 1 dia e cole no assistente. A chave não fica salva: cada atualização pede uma nova. Se preferir não criar a chave, use **Atualizar pelo painel, com o roteiro guiado**, logo abaixo do campo: o assistente guia o envio do ZIP pelo painel, como em [Atualizar por ZIP](#atualizar-por-zip).
2. Escolha o site. O assistente mostra a versão no ar; se não conseguir lê-la, digite a que aparece no rodapé do painel do site. Quando você veio pelo link do aviso, o assistente confere o domínio e a versão do link com o que a hospedagem mostra: se batem, ele pula esta etapa e vai à revisão; se não batem, mostra o motivo e deixa você escolher.
3. Confira as versões e leia as notas. O backup é recomendado, mas não exigido nesse caso: o banco e a configuração não mudam.
4. Clique em **Atualizar agora** e deixe a página aberta. A hospedagem monta a versão nova numa pasta nova e só troca a versão no ar quando o build termina. Se o build falhar, o site continua na versão anterior, e o assistente mostra o motivo e oferece tentar de novo.
5. No fim, confira a versão no rodapé do painel e apague a chave de acesso no painel da hospedagem.

### Voltar à versão anterior pelo assistente

Se a atualização que o assistente fez deu problema e a versão nova **não mudou o banco**, o assistente também volta. Na tela final da atualização, ou no modo **Atualizar** (escolhendo o site, com uma chave nova), aparece **Voltar à versão anterior**. A opção só aparece se a versão no ar foi montada pelo assistente e nenhuma versão entre a anterior e a que está no ar tem a seção **Migrações** nas notas.

O assistente monta de novo a versão anterior, a partir do ZIP que a atualização deixou guardado no site; se ele não existir mais, usa o ZIP da versão anterior que o projeto mantém publicado. O site só troca de versão quando o build termina: se ele falhar, a versão atual continua no ar. Banco, fotos, configurações e e-mail ficam como estão, então não se perde nenhum dado. Depois da volta, o aviso de versão nova volta a aparecer no painel, porque a versão que você deixou continua publicada.

Se alguma versão a desfazer mudou o banco, a opção não aparece: siga a linha **Quer voltar à versão anterior** de [Se algo der errado](#se-algo-der-errado), que pede para restaurar o backup do banco.

### Versões que mudam o banco ou a configuração

Se alguma versão do intervalo mudar o banco ou a configuração, ou se o assistente não conseguir conferir as versões, ele não atualiza sozinho: a revisão mostra as seções **Migrações** e **Configuração** das notas em destaque e o botão **Seguir o roteiro com backup**.

1. **Backup.** O assistente mostra onde gerar, no painel da hospedagem, o backup do banco e o da pasta das fotos. A API da hospedagem não gera backup, então esse passo é seu. Marque as duas confirmações: sem elas, o assistente não segue, e o build da versão nova não começa.
2. **Configuração.** Se as notas trazem variáveis novas ou alteradas, o assistente mostra um campo para cada uma e monta a linha `NOME=valor` para copiar. Crie as variáveis no painel e salve; a versão anterior, ainda no ar, ignora as variáveis a mais. Os valores ficam só na página, sem ser salvos. Marque **Criei as variáveis no painel e salvei**.
3. **Atualizar.** Só então o assistente monta a versão nova, numa pasta nova, como no caso sem migração. O site continua na versão anterior até o build terminar. Na primeira inicialização, a versão nova aplica sozinha as migrações do banco.
4. **Conferir.** A tela final mostra como conferir: o site, a versão no rodapé do painel e, se aparecer **Site em manutenção**, o `/instalar`, que mostra o diagnóstico do banco (as migrações falharam). Mostra também as variáveis removidas, que você apaga agora.
5. **Se der errado.** Com migração, voltar é publicar a versão anterior **e** restaurar o backup do banco (veja [Se algo der errado](#se-algo-der-errado)). Sem migração (só configuração), a opção **Voltar à versão anterior** do assistente continua valendo, e as variáveis novas podem ficar.

Um site publicado pelo Git não é atualizado pelo assistente: siga as seções abaixo, ou o roteiro guiado sem chave.

### Atualizar pelo painel uma instalação feita pelo assistente

O assistente só cria a aplicação Node.js, o banco e as variáveis: o site fica igual a um instalado à mão. Por isso, você também pode atualizá-lo pelo painel, enviando o ZIP da versão nova, como em [Atualizar por ZIP](#atualizar-por-zip), com as mesmas opções. A versão anterior que o assistente montou continua na pasta dela, no site, mas a opção **Voltar à versão anterior** do assistente só aparece quando a versão no ar foi montada por ele.

## Atualizar pelo Git

Use este caminho se a aplicação foi criada a partir do repositório Git.

1. Se você usa um **fork** (uma cópia do repositório na sua conta), traga as mudanças do projeto para ele: na página do fork, use a opção de sincronizar com o repositório original (*Sync fork*), na branch `main`.
2. No painel da hospedagem, abra a aplicação Node.js e inicie uma nova publicação (deploy) da branch `main`. Se a implantação automática estiver ligada, a sincronização da etapa 1 já dispara a publicação.
3. Aguarde o build terminar.

## Atualizar por ZIP

Use este caminho se a aplicação foi criada a partir de um arquivo ZIP.

1. Na página da versão (o link **Notas da versão** do aviso), baixe o arquivo `open-real-estate-vX.Y.Z.zip` da lista de arquivos (*Assets*). Não use o ZIP do código-fonte gerado automaticamente: ele coloca os arquivos dentro de uma pasta, e a hospedagem não encontra o `package.json`.
2. No painel da hospedagem, abra a aplicação Node.js e envie o ZIP novo, com as mesmas opções da instalação (Node.js 22 ou 24, build `build`, arquivo de entrada `dist/server.js`).
3. Aguarde o build terminar.

## Depois de publicar

Na primeira inicialização da versão nova, a aplicação aplica sozinha as migrações do banco. Os dados ficam: imóveis, ofertas, usuários e identidade do site estão no banco, e as fotos ficam na pasta de `MEDIA_DIR`, fora da pasta que a publicação recria.

Confira:

1. Abra o site e uma página de imóvel. As fotos devem aparecer.
2. Entre no painel. O rodapé deve mostrar a versão nova, e o aviso deve sumir.
3. Se as notas pediram uma variável nova, crie-a e reinicie a aplicação.

## Se algo der errado

| Problema | O que fazer |
| --- | --- |
| O site mostra "Site em manutenção" | As migrações falharam na inicialização. Abra `https://seu-endereco/instalar`: o diagnóstico do banco diz o que corrigir (num site já instalado, ele mostra só o banco). Corrija e reinicie a aplicação. Se o erro continuar depois de uma atualização, volte à versão anterior com o backup do banco (última linha). |
| A aplicação não inicia | Veja o log no painel da hospedagem. Confira se as notas da versão pediram uma variável nova e se a versão do Node.js continua 22 ou 24. |
| As fotos sumiram | Confira se `MEDIA_DIR` ainda aponta para a mesma pasta, fora da pasta da aplicação. |
| Quer voltar à versão anterior | Se a atualização foi feita pelo assistente e a versão nova não mudou o banco, use **Voltar à versão anterior** no assistente (seção acima). Nos outros casos, publique a versão anterior (pelo Git, escolhendo a tag `vX.Y.Z` dela; por ZIP, enviando o arquivo dela, da página da versão). Se a versão nova aplicou migrações, restaure também o **backup do banco** feito antes da atualização e reinicie a aplicação: a versão anterior pode não funcionar com o banco migrado. Os dados cadastrados depois do backup se perdem. |

Detalhes técnicos estão no [handbook de infra](../../architecture/handbook/handbook-infra.md#4-atualizações).
