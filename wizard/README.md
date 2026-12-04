# Wizard de instalação

Página estática que leva o corretor, etapa por etapa, até o `/instalar` do site ([ADR-009](../docs/adr/adr-009-wizard-de-instalacao.md)). Roda só no navegador: não há servidor do projeto, e senhas e chaves não saem da página a não ser para a própria hospedagem, copiadas pelo corretor (caminho guiado) ou enviadas à API do provedor (caminho automático).

- Endereço: <https://angelojrp.github.io/open-real-estate/wizard/>, publicado pelo [`wizard.yml`](../.github/workflows/wizard.yml) a partir da `main`.
- Fica fora do ZIP da release (`export-ignore` no [`.gitattributes`](../.gitattributes)).
- Sem build e sem dependências: HTML, CSS e módulos JavaScript servidos como estão.

## Arquivos

| Arquivo | O que faz |
| --- | --- |
| `index.html` | As telas: escolha do provedor, as etapas G1 a G6 do guiado, as telas A1 a A7 do automático e as do modo Atualizar (U1 a U5, com a confirmação da volta). CSP estrita em `<meta>`. |
| `styles.css` | Estilo próprio, sem fontes nem estilos de terceiros. |
| `main.js` e `app.js` | Navegação, validação na tela, cópia e download do `.env`. |
| `auto.js` | Telas do caminho automático: conectar, onde instalar, revisar, instalando (com falha, tentar de novo e desfazer) e pronto (com os avisos `notes` do adaptador, como o do e-mail de envio). Também as do modo Atualizar: provedor, site, revisão das versões, confirmação da volta à versão anterior e pronto. |
| `guided-update.js` | Roteiro guiado de atualização (#136): site e versão no ar (sem chave), notas com as seções Migrações e Configuração em destaque, backup, variáveis, envio do ZIP (sem chave) e conferência. No automático, entra depois da revisão e devolve o build ao `auto.js`. |
| `lib/config.js` | Validação dos campos e geração das variáveis (`DATABASE_URL` com escape, `AUTH_SECRET`, `INSTALL_CODE` e as senhas do banco e da caixa de e-mail com `crypto.getRandomValues`, formato `.env`). |
| `lib/progress.js` | Progresso salvo no navegador, só com os campos não secretos de `SAVED_FIELDS` (guiado) e `AUTO_SAVED_FIELDS` (automático). |
| `lib/api.js` | Cliente da API dos adaptadores automáticos: só a `apiOrigin` do adaptador, token só no cabeçalho `Authorization`. |
| `lib/automatic.js` | Execução das etapas automáticas, retomada a partir da que falhou e desfazer na ordem inversa. |
| `lib/releases.js` | Lista de versões do `release.json` e revisão de uma atualização: as versões do intervalo, se alguma muda o banco ou a configuração e as variáveis novas, alteradas e removidas (`configChanges`). |
| `providers/contract.js` | Contrato dos adaptadores (guiado e automático), requisitos mínimos e ordem da tela inicial. |
| `providers/index.js` | Lista dos adaptadores disponíveis. |
| `providers/hostinger/` | Provedor do [plano de referência](../docs/adr/adr-002-stack-da-aplicacao.md#plano-de-referência): automático pela API pública (`automatic.js`) e guiado pelo painel (`index.js`). |
| `providers/other/` | "Outro provedor": o caminho guiado genérico, sem imagens. |

Na publicação, o workflow acrescenta o `release.json` com a versão mais recente e a branch com o ZIP dela (`{"repository": "...", "tag": "vX.Y.Z", "dist": "dist", "releases": [...]}`). `releases` lista as versões publicadas, sem rascunhos nem pré-releases, da mais nova para a mais antiga, cada uma como `{"tag": "vX.Y.Z", "migrations": false, "config": true, "security": false}`: as marcas dizem se as notas têm a seção **Migrações**, **Configuração** ou **Segurança** (título exato, lido por `scripts/release/marks.ts`), e uma versão sem as seções sai com as três falsas. O wizard continua buscando só o `release.json`. Sem a versão, a etapa 6 do guiado aponta para a página de versões. Sem `dist`, o caminho automático fica indisponível e o wizard oferece o guiado.

## Caminho automático

Com uma chave de acesso temporária da API do provedor, o wizard cria tudo na conta do corretor. Cada etapa (`AutomaticStep`) lê o estado da conta antes de criar, marca no progresso o que pediu para criar e roda de novo sem duplicar nada. Por isso a página pode fechar no meio: ao reabrir, o wizard pede a chave de novo e continua de onde parou.

No adaptador de `providers/hostinger/`, as etapas são:

1. **Criar o site:** pedido de criação (`onboardings`) no plano escolhido, acompanhado até `completed`. Para o endereço temporário, o domínio é gerado antes (`free-subdomains`), para a retomada não criar um segundo site. Se o domínio já tem site, a instalação para.
2. **Criar o banco:** `<conta>_ore` mais 5 letras, com usuário de mesmo nome e senha gerada no navegador: 24 letras e números, sempre com maiúscula, minúscula e número (a API exige as três classes; sem símbolos, para dispensar escape no `DATABASE_URL`). Se a API recusar a senha (422), o assistente orienta a tentar de novo, e a nova tentativa gera outra senha.
3. **Criar o e-mail de envio** (opcional, #120): com domínio ou subdomínio próprio, procura nos pedidos de e-mail da conta (`/api/mail/v1/orders`) o do domínio do site ou, num subdomínio, o do domínio pai. Com o pedido `active`, cria a caixa `painel@<domínio>` ou, se ela já existir, `painel-<4 letras>@<domínio>`, com senha gerada no navegador (maiúscula, minúscula, número e caractere especial, como a API exige), e lê o limite de envio do plano (`rate_limit_outbound`) para a tela final. A marca `mailRequested` vai para o progresso antes do pedido; se a resposta se perder, a nova tentativa acha a caixa pelo endereço. No endereço temporário, sem pedido de e-mail, com pedido `pending_setup` ou `suspended`, ou se a API recusar (sem permissão, limite de caixas), a etapa é pulada sem falhar e o motivo (`mailSkip`) vira uma orientação na tela "Pronto". Numa página nova, troca a senha da caixa (`PATCH /mailboxes/{id}/password`).
4. **Gravar as configurações:** todas as variáveis numa troca só (a API substitui o conjunto inteiro e devolve os valores mascarados), com `DATABASE_URL` em `127.0.0.1`, `SITE_NAME`, `INSTALL_METHOD` (`automatic`) e, com a caixa criada, `SMTP_HOST` e `SMTP_PORT` (`465`), `SMTP_USER` e `SMTP_FROM` (o endereço da caixa) e `SMTP_PASSWORD`. A API de e-mail não informa servidor nem porta: ficam em `MAIL_SMTP`, em `providers/hostinger/automatic.js`. Numa página nova, a etapa roda de novo: troca a senha do banco e grava `AUTH_SECRET` e `INSTALL_CODE` novos.
5. **Enviar a versão e montar:** a hospedagem clona a branch `dist` (o navegador não consegue enviar o ZIP, por CORS) e faz o build do ZIP clonado com Node.js 22, `build` e `dist/server.js`. Cada clone vai para uma pasta nova (`ore-release-<tag>-<6 letras>`): numa pasta já clonada, a hospedagem faz `git pull`, que falha depois que o `release.yml` regrava a branch. O log do build e a análise da hospedagem (convertida de HTML em texto) vão para o registro técnico. A branch guarda o ZIP da versão mais recente e o da anterior. Uma instalação retomada sem build começado passa para a versão publicada no momento; com build começado, acompanha esse build com a versão dele. Um build que falha é esquecido, e a nova tentativa clona e monta de novo.
6. **Ativar o https:** pedido e acompanhado num domínio próprio; o endereço temporário já vem com certificado.
7. **Conferir:** lê o log da aplicação depois do deploy e acusa erro registrado. O alerta da hospedagem para inicialização lenta (`did not call listen() within 3 seconds`), comum na primeira inicialização, vai para o registro como aviso e não reprova. Numa nova tentativa, só contam os erros registrados depois dos já mostrados (`checkAfter` no progresso). A CSP não deixa a página chamar o site; o diagnóstico completo fica no `/instalar`.

"Desfazer" percorre as etapas ao contrário e remove só o que tem a marca de criado pelo wizard: as variáveis, a caixa de e-mail (só a de id igual ao que a API devolveu na criação; a remoção deixa a caixa recuperável no painel por um tempo), o banco e o site, **só se o site não for o principal da conta** (`vhost_type` diferente de `addon` nunca é apagado). A remoção do site não apaga o banco nessa hospedagem (observado na #105), por isso o banco é removido à parte.

Os planos com Node.js são reconhecidos pelo nome (`NODE_PLANS` em `providers/hostinger/automatic.js`): a API não informa se o plano tem Node.js.

## Atualizar um site instalado

A tela inicial tem a opção **Atualizar um site já instalado** (#133). Depois vem a escolha do provedor: os adaptadores com `automatic.update` atualizam pela API; os outros seguem o [roteiro guiado](#roteiro-guiado-de-atualização). O modo automático só atualiza sozinho versões de baixo impacto, que **não mudam o banco nem a configuração**; as outras passam pelo roteiro guiado, com o backup antes.

1. **Conectar:** a mesma tela da instalação, com um token novo de validade curta. O token não é guardado.
2. **Escolher o site:** lista os sites da conta com aplicação Node.js montada. A versão no ar sai do último build **concluído** (`source_options.archive_path`, `open-real-estate-vX.Y.Z.zip`): a lista de builds é lida inteira e ordenada pela data de criação no navegador. Quando o nome do ZIP não diz a versão, o corretor digita a que o rodapé do painel do site mostra. Um site publicado pelo Git ou com build em andamento aparece desabilitado, com o motivo.
3. **Revisar:** a versão no ar, a nova e as do meio, cada uma com o link para as notas, as marcas do `release.json` (`lib/releases.js`) e o texto das seções Migrações e Configuração, em destaque. Se **alguma** tiver `migrations` ou `config`, se a lista de versões faltar ou não tiver a versão nova, o botão de atualizar não aparece: no lugar dele, **Seguir o roteiro com backup** leva ao [roteiro guiado](#roteiro-guiado-de-atualização). Uma marca que não é booleana conta como verdadeira. Sem bloqueio, a tela recomenda o backup, sem exigi-lo, e destaca uma correção de segurança.
4. **Atualizando:** clona a branch `dist` numa pasta nova e inicia o build do ZIP novo com as opções do último build concluído (Node.js 22 ou 24, script de build, arquivo de entrada; as da instalação no lugar das que faltarem), com o mesmo código do deploy da instalação. Antes de clonar, relê o último build: se a versão no ar mudou desde a revisão, para e pede para revisar de novo. A hospedagem só troca a versão no ar depois de um build concluído: se o build falhar, o site continua na anterior, e a tela mostra o motivo e "Tentar de novo" (sem "Desfazer": nada foi criado). Depois do build, a etapa de conferência lê o log da aplicação, como na instalação.
5. **Pronto:** a versão nova, o link do site, como conferir a versão no rodapé do painel e o lembrete de apagar o token.

Nada é apagado: banco, variáveis, fotos e e-mail ficam como estão, e a pasta clonada da versão anterior continua no site. O progresso salvo (`mode` `update`, `fromTag` e `fromArchive`, a versão e o ZIP que estavam no ar) permite retomar: com o build começado, o assistente acompanha esse build; sem ele, volta à revisão com a versão publicada no momento. Uma atualização concluída apaga o progresso.

### Voltar à versão anterior

Quando a versão nova não mudou o banco, voltar é seguro (#135). A opção **Voltar à versão anterior** aparece na **tela final** da atualização e na **revisão** do modo Atualizar, se a versão no ar foi **montada pelo assistente** (o ZIP do último build concluído está numa pasta `ore-release-vX.Y.Z-<6 letras>/`, criada pelo clone) e o site tem uma **versão anterior** conhecida: o build concluído mais recente, mais velho que o no ar, de versão **menor** (uma versão igual ou maior, deixada para trás por uma volta anterior, não conta). Um ZIP enviado pelo painel da hospedagem não tem essa pasta, então não ganha a opção.

A regra do intervalo (`reviewRollback` em `lib/releases.js`) olha as versões depois da anterior, até a no ar: se **alguma** tiver `migrations`, ou se a lista de versões não permitir conferir (sem a versão no ar, ou marca não booleana), a opção não aparece e a tela aponta o [roteiro](../docs/guides/updating.md#se-algo-der-errado), que pede a restauração do backup do banco. A configuração nova (`config`) não impede a volta: a versão anterior ignora a variável a mais.

O botão abre uma tela de confirmação (versões que saem do ar, o que o assistente vai fazer e os detalhes técnicos) e só então começa. O build usa as mesmas opções do build no ar e o ZIP da versão anterior **na pasta que a atualização deixou no site** (`toArchive`). A API usada pelo wizard não lista arquivos do site, então a pasta não é conferida antes: se a hospedagem recusar o pedido ou o build desse ZIP falhar, o assistente registra o motivo, esquece a pasta (`toArchive` vazio, para uma nova tentativa não repeti-la) e clona a branch `dist` numa pasta nova, montando o ZIP da versão anterior de lá. A `dist` só guarda a versão mais recente e a anterior a ela; se a versão de destino não estiver lá, a volta falha com o site na versão atual e a tela aponta o roteiro. Uma falha por tempo esgotado não cai no recurso: acompanha o mesmo build.

Antes de começar, o passo relê o último build: se a versão no ar mudou desde a revisão, para e pede para revisar de novo. A hospedagem só troca a versão no ar depois do build concluído, então uma falha deixa a versão atual. Banco, variáveis, fotos e e-mail não mudam, e nada é criado nem apagado além do build (e do clone, no recurso pela `dist`). O progresso salvo usa `mode` `rollback` (`fromTag` e `fromArchive` são a versão que está no ar; `tag` e `toArchive`, a de destino) e a retomada segue o mesmo desenho da atualização: com o build começado, acompanha-o; sem ele, volta à escolha do site. Depois da volta, o aviso de versão nova do painel reaparece, porque a versão que saiu do ar continua publicada.

A CSP não deixa a página chamar o site do corretor: a confirmação de que ele responde vem do build concluído e do log da aplicação, e a da versão, do rodapé do painel.

### Roteiro guiado de atualização

Para as versões que mudam o banco ou a configuração, ou quando a lista de versões não permite conferir, a atualização segue um roteiro guiado (#136, `guided-update.js`). Ele também serve aos provedores sem API e a quem não quer criar a chave (link **Atualizar pelo painel, com o roteiro guiado**, na tela de conectar do modo Atualizar).

1. **Versão no ar** (só sem chave): o endereço do site e a versão do rodapé do painel; o link do aviso do painel já os preenche.
2. **Notas** (só sem chave; no automático, a revisão): as versões do intervalo, com o texto das seções Migrações e Configuração em destaque. As linhas vêm do `release.json` (`notes`, gravado por `scripts/release/marks.ts`) e são mostradas como texto, com negrito e código, sem HTML nem links.
3. **Backup:** as instruções do painel (`updateSteps.backup` do adaptador) e duas confirmações obrigatórias, o banco e a pasta das fotos. A API usada não gera backup de hospedagem web (só de VPS), então o passo não é automático.
4. **Configuração** (só quando há variável nova ou alterada, ou não deu para conferir): um campo por variável citada na seção Configuração (`configChanges`), com a linha `NOME=valor` para copiar, e a confirmação de que as variáveis foram criadas. Os valores ficam só na memória. As variáveis removidas só aparecem na conferência: a versão anterior ainda pode usá-las.
5. **Publicar:** no automático, `onPublish` pede o build pelos mesmos passos da atualização (`update.steps`), com `guided` e `backupConfirmed` no progresso; o passo de deploy recusa começar sem `backupConfirmed`. Sem chave, a tela traz o link do ZIP da versão nova e `updateSteps.publish`, e só segue depois da confirmação do build.
6. **Conferir e, se der errado:** o site, a versão no rodapé do painel e o `/instalar`, que num site instalado em manutenção mostra só a verificação do banco; as variáveis removidas, para apagar agora; e como voltar: o ZIP da versão anterior e, se houve migração ou não deu para conferir, a restauração do backup do banco. Sem migração, a volta automática (#135) continua oferecida na tela final do automático.

Uma atualização guiada retomada numa página nova, sem build começado, volta à revisão e pede o backup de novo. Com o build começado, acompanha o build e mostra a conferência no fim.

## Rodar localmente

Os módulos JavaScript não carregam por `file://`. Sirva a pasta com qualquer servidor estático, por exemplo:

```sh
docker run --rm -p 127.0.0.1:8080:80 -v "$PWD/wizard:/usr/share/nginx/html:ro" nginx:alpine
```

e abra <http://localhost:8080/>. Sem o `release.json`, a etapa 6 aponta para a página de versões.

Os testes ficam em `test/wizard-config.test.ts` (variáveis contra o `ConfigSchema` e o mysql2, formato `.env`), `test/wizard-ui.test.ts` (as seis etapas com happy-dom, armazenamento e rede, CSP), `test/wizard-automatic.test.ts` (o caminho automático contra a API simulada de `test/fixtures/fake-hosting-api.ts`, com dados fictícios) e `test/wizard-update.test.ts` (o modo Atualizar e a volta à versão anterior contra a mesma API simulada) e `test/wizard-guided-update.test.ts` (o roteiro guiado, pela API simulada e sem chave) e rodam no `make test`.

Para testar o caminho automático localmente, sirva a pasta com um `release.json` de teste, com a `tag` e a `dist` de uma versão publicada.

## Acrescentar um provedor

1. Abra uma issue com o plano usado no teste e a data ([ADR-009](../docs/adr/adr-009-wizard-de-instalacao.md#2-adaptadores-por-provedor)).
2. Crie `providers/<id>/index.js` exportando um `Adapter` (veja `providers/contract.js`): as seis etapas na ordem de `STEP_IDS`, com as instruções do painel daquele provedor, `updateSteps` (backup, variáveis e envio do ZIP no roteiro guiado de atualização), `checkedAt` com a data da conferência e, no guiado, as capturas de tela em `providers/<id>/` (com `alt`). Imagens externas não carregam: a CSP só aceita arquivos da própria página.
3. Registre o adaptador em `providers/index.js`. A tela inicial ordena por nome, com "Outro provedor" por último.
4. Um adaptador automático (API do provedor) declara `automatic` (`AutomaticAdapter` em `providers/contract.js`): a `apiOrigin`, que entra no `connect-src` da CSP do `index.html`, as instruções da chave de acesso, a leitura da conta, a conferência do endereço e as etapas com plano, execução e desfazer. Os testes usam uma API simulada com as respostas gravadas, sem dados reais.
5. No PR, a evidência de uma instalação completa até o `/instalar`.

Antes de mexer no wizard, passe pelo [checklist do handbook de infra](../architecture/handbook/handbook-infra.md#checklist-antes-de-mexer-no-wizard).
