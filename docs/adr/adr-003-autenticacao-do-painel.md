# ADR-003 — Autenticação do painel

- **Status:** Aceito · biblioteca escolhida (Better Auth) e implementada em 2026-11-28 (ver *Decisão*, item 4, e *Prova da biblioteca*) · revisado em 2026-11-30: SMTP opcional, passkey do dono no instalador e e-mail de envio configurado pelo painel (ver *Revisão de 2026-11-30*) · revisado em 2026-12-01: papel de corretor (ver *Revisão de 2026-12-01*) · atualizado em 2026-12-03: "Entrar com Google" pelo marketplace, proposta em revisão (ver *Atualização — Entrar com Google pelo marketplace (#37)*)
- **Data:** 2026-11-28
- **Deciders:** angelojrp (dono do produto)
- **Escopo:** backend
- **Relacionado:** [ADR-001](adr-001-instalacao-individual.md), [ADR-002](adr-002-stack-da-aplicacao.md), [ADR-004](adr-004-conexao-com-o-marketplace.md), issues [#10](https://github.com/angelojrp/open-real-estate/issues/10), [#37](https://github.com/angelojrp/open-real-estate/issues/37), [#139](https://github.com/angelojrp/open-real-estate/issues/139), [#106](https://github.com/angelojrp/open-real-estate/issues/106) e [#107](https://github.com/angelojrp/open-real-estate/issues/107), [ADR-009](adr-009-wizard-de-instalacao.md), [blueprint-backend.yaml](../../architecture/blueprint/blueprint-backend.yaml), [handbook backend · segurança](../../architecture/handbook/handbook-backend.md#7-checklist-de-segurança)

---

## Contexto

Só o corretor e, eventualmente, assistentes entram no painel. O visitante não faz login: o contato vai pelo WhatsApp. O controle de segurança precisa ser fácil para quem não é técnico.

### O que existe hoje (e por que não basta)

O login social parece o caminho mais fácil, mas na instalação individual cada site teria de registrar o próprio aplicativo no provedor de identidade (identificador, segredo, URL de retorno). Para o corretor, isso é mais difícil que a instalação.

---

## Decisão

### 1. Formas de acesso no MVP

- **Passkey** (digital, rosto ou PIN do aparelho) como forma principal, sem senha.
- **Link de acesso por e-mail**, opcional, para cadastrar um aparelho novo, recuperar o acesso e dar o primeiro acesso a quem o dono convida. Só funciona com o e-mail de envio (SMTP) configurado.
- O **instalador** exige um código gerado na instalação para criar o primeiro dono. Sem o código, ninguém assume uma instalação recém-publicada. Depois de criar o dono, o instalador abre a sessão dele e pede o cadastro da passkey, sem e-mail. Se a sessão não abrir ou a página fechar antes da passkey, o dono retoma no `/instalar` com o mesmo código (ver [retomada antes da passkey](#retomada-antes-da-passkey-118)).

### 2. Papéis

**Dono** (administra tudo, inclusive usuários, segurança e conexão com o marketplace), **assistente** (gerencia todos os imóveis e fotos) e **corretor** (mantém só os próprios imóveis e o próprio perfil na Equipe; ver *Revisão de 2026-12-01*). A autorização é conferida no servidor, e as rotas do painel são bloqueadas por padrão.

### 3. Tela de Segurança

O painel mostra usuários e papéis, passkeys por aparelho, sessões ativas com "sair de todas", histórico de acesso, estado da conexão com o marketplace e aviso de atualização.

Entregue na issue #10: usuários e papéis (com convite, remoção e encerramento das sessões de outra pessoa, só para o dono), passkeys da própria pessoa (cadastro e remoção) e sessões da própria pessoa (encerrar uma ou todas). O histórico de acesso, o estado da conexão com o marketplace ([ADR-004](adr-004-conexao-com-o-marketplace.md)) e o aviso de atualização entram nas issues dessas funcionalidades. A #37 acrescentou o vínculo da própria pessoa com a conta do marketplace, para entrar com Google.

### 4. Biblioteca

Usar bibliotecas prontas, sem criptografia ou fluxo de autenticação escritos do zero.

**Escolha: [Better Auth](https://www.better-auth.com/) 1.7**, com o adaptador Drizzle para MySQL e os plugins `magicLink` (núcleo) e `@better-auth/passkey` (que usa o `@simplewebauthn/server`). As versões ficam fixadas no `package.json`. Ela cobre, sem código próprio de autenticação: sessões no banco com token assinado em cookie, link de uso único guardado como hash, cerimônias WebAuthn e conferência de origem nas requisições com cookie. A prova está em *Prova da biblioteca*, abaixo.

Composição em volta da biblioteca:

- A integração com o Fastify é uma rota `/api/auth/*` que converte a requisição para a API `Request` da web e devolve a resposta, cookies inclusive. O Better Auth não tem plugin oficial do Fastify; essa ponte é o padrão da documentação dele.
- O **limite de tentativas** fica no `@fastify/rate-limit`, e não no limitador interno do Better Auth. Assim, um só mecanismo usa o IP calculado pelo Fastify a partir de `TRUST_PROXY` (ver *Riscos*).
- O **CSRF** dos formulários do painel, do instalador e do pedido de link usa o `@fastify/csrf-protection` (segredo em cookie assinado; token no campo `_csrf` ou no cabeçalho `x-csrf-token`, como o htmx envia). Os endpoints do Better Auth usam a conferência de origem dele.
- O **e-mail** sai por SMTP autenticado com o `nodemailer` (porta 465 com TLS direto ou 587 com STARTTLS obrigatório). O SMTP é opcional: sem ele, a aplicação inicia em produção, não envia e-mail (nem registra a mensagem no log, porque ela leva o link) e o painel mostra ao dono o aviso fixo "E-mail de envio não configurado: sem link de acesso nem recuperação por e-mail". O diagnóstico do instalador trata o SMTP como recomendação.
- O **e-mail de envio** pode vir das variáveis `SMTP_*` da hospedagem ou da tela "E-mail de envio" do painel (`/painel/email`, só o dono), que também aparece como etapa opcional do instalador (`/instalar/email`, com "Pular por enquanto"). As variáveis completas têm precedência, e a tela fica só para leitura. Pelo painel, a configuração só passa a valer depois que um e-mail de teste sai para o dono, e vale na hora, sem reiniciar a aplicação. A senha fica no banco cifrada com AES-256-GCM, com a chave derivada do `AUTH_SECRET` por HKDF-SHA256, ambos do `node:crypto`: o projeto não implementa a cifra, só compõe as primitivas da plataforma. O campo de senha é só de escrita, e a troca da configuração vai para o log sem a senha.
- A **sessão do dono no instalador** é aberta por um endpoint só de servidor do Better Auth (`createAuthEndpoint.serverOnly`, em `src/auth/installer-session.ts`), que usa a criação de sessão e o cookie da própria biblioteca, como a entrada pelo link. Ele fica fora do roteador HTTP, só abre sessão de dono e só é chamado pelo `/instalar`: na mesma requisição que cria o primeiro dono ou na retomada com o código.

### 5. Detalhes do acesso

- **Código de instalação:** é a variável `INSTALL_CODE` (pelo menos 12 caracteres), gerada pelo corretor durante a instalação e definida no painel da hospedagem, como `AUTH_SECRET`. Assim o código não aparece em log nem fica no banco. O instalador compara em tempo constante e limita as tentativas. Depois que o primeiro dono é criado, não cria outro, e só reabre a sessão desse dono pela retomada, enquanto o site não tem passkey e dentro de 24 horas. Uma marca com chave primária fixa impede dois donos em instalações simultâneas: só a requisição que criou o dono, ou uma retomada com o código, abre a sessão dele.
- **Primeiro acesso:** o instalador pede o e-mail do dono, mas não envia link. A sessão aberta pelo instalador vale como qualquer outra (7 dias, renovada a cada dia de uso) e é recente, então o dono cadastra a passkey na hora. Se o navegador não aceitar passkey, o instalador avisa antes de criar o dono e, depois, explica como cadastrar a passkey em Segurança no mesmo navegador.
- **Link por e-mail:** só sai para quem já tem acesso (sem cadastro aberto), vale por 15 minutos, é de uso único e fica no banco só como hash. A resposta ao pedido é a mesma, exista ou não o e-mail. O link abre uma página de confirmação, e só o botão dela consome o token, porque leitores automáticos de e-mail visitam links. O log não registra a querystring.
- **Passkey:** vinculada ao domínio de `BASE_URL`. Cadastrar uma passkey exige sessão recente (até 1 dia desde a entrada); depois disso, a pessoa entra de novo.
- **Sessões:** valem 7 dias, renovadas a cada dia de uso, sem cache em cookie: apagar a linha no banco encerra a sessão na requisição seguinte. Cookie `HttpOnly`, `SameSite=Lax` e, com `BASE_URL` em HTTPS (obrigatório em produção), `Secure` com prefixo `__Secure-`. Toda entrada cria uma sessão nova.
- **Usuários:** o dono dá acesso a uma pessoa (dono, assistente ou corretor) informando nome e e-mail; o acesso de corretor é ligado a uma pessoa da Equipe; ela recebe o link de primeiro acesso, se o e-mail de envio estiver configurado (sem ele, o painel avisa que o link não saiu). Remover a pessoa apaga as sessões e passkeys dela. Ninguém remove o próprio acesso, e a remoção trava as linhas dos donos numa transação: mesmo dois donos removendo um ao outro ao mesmo tempo, sempre resta um.

### 6. Login com Google depois

No P1, "Entrar com Google" passa pela conta do marketplace, que faz a ponte (OIDC) para a instalação. O acesso local (passkey e e-mail) continua disponível como reserva. A implementação do lado da instalação está em [Atualização — Entrar com Google pelo marketplace (#37)](#atualização--entrar-com-google-pelo-marketplace-37).

---

## Alternativas consideradas

### A — Login social configurado por instalação — *rejeitada no MVP porque* exige que o corretor registre um aplicativo no provedor de identidade. Fica como opção avançada para desenvolvedores.

### B — Senha com segundo fator — *rejeitada como padrão porque* senhas vazam e o segundo fator é trabalhoso para o público.

### C — Plugins do Fastify com `@simplewebauthn/server` — *não usada porque* o Better Auth passou na prova. Era a reserva: `@fastify/session` com sessões no banco, `@fastify/csrf-protection`, `@fastify/rate-limit` e `@simplewebauthn/server`. O link por e-mail, o armazenamento de desafios e o ciclo de vida das sessões teriam de ser escritos no projeto. O CSRF e o limite de tentativas desta composição foram aproveitados.

### D — Lucia, Auth.js e similares — *não avaliadas a fundo*. O Lucia virou material de referência, sem biblioteca mantida. O Auth.js é voltado a provedores OAuth e a frameworks com roteador próprio, e o suporte a passkey dele é experimental.

---

## Prova da biblioteca

Feita em 2026-11-28, com Better Auth 1.7.28 e `@better-auth/passkey` 1.7.28, antes do código do painel.

| Pergunta | Resultado |
| --- | --- |
| Adaptador Drizzle com MySQL 8.4 e MariaDB 11.4? | **Sim.** Tabelas `users`, `sessions`, `accounts`, `verifications` e `passkeys` no schema do projeto, com migração do drizzle-kit. Os testes rodam no CI nos dois bancos. Um ajuste: os IDs precisam de `generateId: "uuid"`, porque o Better Auth cria IDs determinísticos que não cabem em `varchar(36)` em outro formato. |
| Passkey e link por e-mail sem atrito? | **Sim**, pelos plugins oficiais. Cadastro sem cadastro aberto (`disableSignUp`), token como hash (`storeToken: "hashed"`), validade configurável. Os testes usam um autenticador WebAuthn em software, com assinaturas ES256 reais. |
| Integração com o Fastify? | **Por uma rota-ponte** de ~30 linhas (`src/auth/fastify.ts`), sem plugin de terceiros. Chamadas de servidor (`auth.api.*`) servem para sessão, saída e envio do link. |
| Funciona com `require()` e sem top-level await? | **Sim.** Os pacotes são só ESM, mas carregam com `require()` no Node.js 22.12+; o `make require-check` passa com a aplicação inteira. |
| Binários nativos ou scripts de instalação? | **Nenhum.** Dependências em JavaScript puro, com licenças aceitas pelo `make license-check`. |
| Telemetria? | Desligada por padrão; a configuração desliga de forma explícita. |

---

## Consequências

### Positivas

- Acesso sem senha e sem depender de serviço externo.
- Sessões guardadas no banco permitem revogar acessos de verdade.
- A biblioteca cuida das partes sensíveis (cerimônias WebAuthn, tokens, cookies assinados); o projeto só compõe e testa.

### Negativas / trade-offs

- A passkey fica vinculada ao domínio. Trocar de domínio exige cadastrar os aparelhos de novo, usando o link por e-mail.
- O corretor define três valores na instalação: `BASE_URL`, `AUTH_SECRET` e `INSTALL_CODE`; o SMTP é opcional. O [roteiro de instalação](../guides/installation.md) ensina a gerar valores aleatórios.
- O link por e-mail depende de SMTP autenticado nas portas 465 ou 587, da hospedagem ou de um serviço externo. A porta 25 pode estar bloqueada ([ADR-002](adr-002-stack-da-aplicacao.md#validação-em-hospedagem-real)).
- Sem SMTP, não há recuperação: quem perde todas as passkeys e as sessões perde o acesso ao painel, e um aparelho novo só entra com passkey sincronizada ou pelo uso entre aparelhos (QR code). O aviso fixo do painel deixa isso visível ao dono.

---

## Plano de execução

Prova da biblioteca e implementação na issue [#10](https://github.com/angelojrp/open-real-estate/issues/10): instalador, entrada por passkey e por link, papéis, tela de Segurança e testes dos itens de sessão e acesso do [checklist de segurança](../../architecture/handbook/handbook-backend.md#7-checklist-de-segurança). A issue [#11](https://github.com/angelojrp/open-real-estate/issues/11) completou o instalador com a verificação de ambiente e a identidade inicial do site. A issue [#106](https://github.com/angelojrp/open-real-estate/issues/106) tornou o SMTP opcional e levou o cadastro da passkey do dono para o instalador; a [#107](https://github.com/angelojrp/open-real-estate/issues/107) levou a configuração do e-mail de envio ao instalador e ao painel.

---

## Revisão de 2026-11-30

**O que mudou:** a decisão original exigia SMTP em produção ("Sem SMTP, a aplicação não inicia em produção"), e o primeiro acesso do dono dependia do link por e-mail. Agora o SMTP é opcional e o primeiro acesso é por passkey, cadastrada no próprio `/instalar`.

**Por quê:** na tentativa de instalação de 30/11/2026, feita por quem não é técnico, a instalação travou no SMTP obrigatório ([ADR-009](adr-009-wizard-de-instalacao.md#contexto)). Configurar o e-mail antes de ver o site no ar era a maior barreira.

**Alternativas consideradas:**

- *Mostrar o link de primeiro acesso na tela do instalador:* rejeitada. Daria no mesmo que abrir a sessão, com um token a mais circulando na URL e no histórico do navegador.
- *Registrar o link no log da aplicação em produção:* rejeitada. O log da hospedagem fica acessível a mais gente que o painel, e o link dá acesso de dono.
- *Criar a sessão gravando a linha e assinando o cookie no projeto:* rejeitada. Repetiria formato de token e assinatura da biblioteca; o endpoint só de servidor usa as funções dela.

### Retomada antes da passkey ([#118](https://github.com/angelojrp/open-real-estate/issues/118))

**O que mudou:** o instalador fechava de vez ao criar o dono. Se a abertura da sessão falhasse (por exemplo, uma falha passageira do banco) ou a página fechasse antes da passkey, o dono ficava sem acesso: sem passkey, sem link por e-mail quando não há SMTP, e com o instalador fechado. Agora, nas 24 horas seguintes à criação do dono e enquanto o site não tem nenhuma passkey, o `/instalar` mostra só o campo do código, e `POST /instalar/retomar` reabre a sessão do primeiro dono e volta à etapa da passkey. Com a primeira passkey, ou passado o prazo, o instalador fecha de vez.

**Por quê:** o code review do épico (PR #117) apontou o caminho sem saída. O código de instalação já prova quem controla a hospedagem: quem tem o código poderia ter instalado o site. A retomada não dá acesso a mais ninguém.

**Limites:** a retomada não cria outro dono nem muda os dados do site. Ela abre a sessão do dono que o instalador criou, cujo ID fica em `app_settings` (`owner_id`) junto com a marca de instalação ([#147](https://github.com/angelojrp/open-real-estate/issues/147)); só os sites instalados antes dessa marca usam o dono mais antigo. Usa o mesmo limite de tentativas e o CSRF do formulário de instalação. O prazo deixa de fora os sites instalados antes, cujo dono entrava por link de e-mail e pode nunca ter cadastrado passkey.

**Alternativa considerada:** *desfazer a criação do dono quando a sessão não abre:* rejeitada. Não cobre a página fechada antes da passkey, e apagar o dono depois de gravar a identidade do site deixaria o banco pela metade.

### E-mail de envio pelo painel ([#107](https://github.com/angelojrp/open-real-estate/issues/107))

**O que mudou:** o e-mail de envio, antes só pelas variáveis `SMTP_*`, também é configurado pelo dono na tela "E-mail de envio" do painel e na etapa opcional do instalador, sem mexer nas variáveis da hospedagem.

**Por quê:** criar cinco variáveis e reiniciar a aplicação é a mesma barreira técnica que travou a instalação. Na tela, o dono preenche os dados que a hospedagem mostra na área de e-mail e confirma com um e-mail de teste.

**Como:**

- A configuração fica na tabela `app_settings` (chave `email.smtp`). A senha vai cifrada com AES-256-GCM (IV aleatório por gravação), com a chave derivada do `AUTH_SECRET` por HKDF. Quem lê o banco sem o `AUTH_SECRET` não lê a senha. Se o `AUTH_SECRET` mudar, a senha não abre mais: o envio fica desligado e o painel pede a senha de novo.
- Só as portas 465 (TLS) e 587 (STARTTLS) são aceitas. O envio de teste exige CSRF, tem limite de tentativas (5 a cada 15 minutos) e tempo limite (30 segundos no total).
- A configuração ativa fica na memória do processo e é trocada quando o teste passa, então o link de acesso funciona sem reiniciar.

**Alternativas consideradas:**

- *Continuar só com as variáveis de ambiente:* rejeitada pelo motivo acima. As variáveis continuam valendo e têm precedência, para quem já as usa.
- *Guardar a senha em texto no banco:* rejeitada. Um backup ou acesso de leitura ao banco entregaria a senha da caixa de e-mail.
- *Uma variável nova só para a chave da senha:* rejeitada. Seria mais um segredo para o corretor gerar e guardar; o `AUTH_SECRET` já é obrigatório e secreto, e a derivação por HKDF separa os usos.

---

## Revisão de 2026-12-01

### Papel de corretor ([#139](https://github.com/angelojrp/open-real-estate/issues/139))

**O que mudou:** o painel ganhou o terceiro papel, **corretor** (`broker`). Antes, o corretor responsável por um imóvel (#71) era só um perfil público da página Equipe, sem acesso ao painel, e o sistema não registrava quem cadastrou cada imóvel.

**Por quê:** numa imobiliária com vários corretores, cada um precisa manter os próprios anúncios sem mexer nos dos colegas nem nas configurações do site. O assistente vê tudo, o que é demais para esse caso.

**Como:**

- **Ligação com a Equipe:** `team_members.user_id`, opcional e único, liga um acesso a uma pessoa da Equipe: um acesso, uma pessoa. No convite, o dono escolhe uma pessoa ainda sem acesso ou cria uma nova com o nome do convite e o WhatsApp, visível no site. O acesso e a ligação são gravados na mesma transação.
- **O que o corretor faz:** mantém os imóveis que cadastrou ou dos quais a pessoa dele é a responsável, com tudo o que é deles (ofertas, fotos, campos adicionais, localização e disponibilidade); cadastra imóveis, dos quais vira o responsável; publica, retira e confirma a disponibilidade. Edita no próprio perfil (`/painel/perfil`) a foto, o WhatsApp, o Instagram e o CRECI da pessoa ligada a ele. Gerencia as próprias passkeys e sessões, como todos.
- **O que ele não faz:** trocar o responsável, excluir imóveis, nem acessar Identidade, Equipe, Campos adicionais (configuração), E-mail de envio e a gestão de acessos. Nome de exibição, ordem, visibilidade no site e exclusão da pessoa continuam com o dono.
- **Checagem:** a regra do catálogo fica no [ADR-006](adr-006-modelo-do-catalogo.md#atualização--papel-de-corretor-139). A pessoa da Equipe do corretor é lida do banco a cada requisição, sem cache na sessão: quando o dono ou o assistente troca o responsável, o acesso do corretor antigo acaba na requisição seguinte, a não ser que ele tenha cadastrado o imóvel.
- **Remoção do acesso:** além das sessões e passkeys, a remoção limpa a ligação com a Equipe e o autor dos imóveis (`ON DELETE SET NULL`). Os imóveis e a pessoa continuam no catálogo e no site. A regra "sempre resta um dono" não muda.

**Alternativas consideradas:**

- *Dar ao corretor a tela da Equipe com os campos restritos:* rejeitada. A tela é do dono e trabalha com o id da pessoa na URL; uma tela própria, que acha a pessoa pela sessão, não depende de esconder campos nem de conferir o id.
- *Guardar a pessoa do corretor na sessão:* rejeitada. A troca de responsável e a exclusão da pessoa só valeriam na sessão seguinte.
- *Juntar o assistente e o corretor num papel com escopo configurável:* adiada. O pedido é de um papel fechado; um escopo configurável pediria uma tela de permissões, fora do MVP.

---

## Riscos

- Biblioteca de autenticação com evolução rápida (várias versões por semana). Mitigação: versão fixada, testes do fluxo completo e revisão humana de toda mudança de autenticação.
- IP do visitante na hospedagem compartilhada: o carregador informa `127.0.0.1` em toda requisição ([ADR-002](adr-002-stack-da-aplicacao.md#validação-em-hospedagem-real)). Sem `TRUST_PROXY`, o limite de tentativas vale para todos os visitantes juntos: continua barrando força bruta, mas um ataque pode atrasar o pedido de link do dono por alguns minutos. A passkey tem um limite próprio, mais folgado (30 requisições por minuto), separado do pedido de link (5 a cada 15 minutos). Pendente: conferir na hospedagem se o IP real chega em `X-Forwarded-For` e, se chegar, documentar `TRUST_PROXY=127.0.0.1` no roteiro de instalação.
- O limite de tentativas fica na memória do processo e zera quando a hospedagem reinicia a aplicação. Aceitável para uma instalação com um processo; revisar se houver mais de um. O mesmo vale para o e-mail de envio configurado pelo painel: com mais de um processo, os outros só o leem ao reiniciar.
- O envio de teste faz o servidor abrir uma conexão com o endereço que o dono informa. O risco fica limitado porque só o dono usa a tela, só as portas 465 e 587 são aceitas, há limite de tentativas e a resposta mostra só uma mensagem fixa por código de erro, nunca a resposta do servidor.

---

## Atualização — Entrar com Google pelo marketplace (#37)

Esta seção registra como a #37 implementou o item 6. É uma proposta para revisão no PR; o status do ADR continua com o dono do produto.

### Como funciona

A instalação é **cliente OpenID Connect** do marketplace, e o marketplace faz a ponte com o Google. Todo o fluxo é do plugin `genericOAuth` do Better Auth 1.7 (state no banco com cookie assinado, PKCE S256, nonce e conferência do `id_token` pelas chaves publicadas do marketplace). O projeto só configura o provedor (`src/auth/marketplace-login.ts`) e liga as telas.

- **Ligado por `MARKETPLACE_URL`.** É o endereço do marketplace (o emissor OIDC). Vazio, o padrão enquanto o marketplace não existe, a opção não aparece e nenhuma rota dela responde. Em produção, exige `https://`.
- **Sem cadastro por instalação.** O `client_id` é a URL de um documento de metadados publicado pelo próprio site, `https://<site>/oauth/client-metadata.json` (o modelo do *OAuth Client ID Metadata Document*), com o nome do site, o endereço de retorno (`/api/auth/callback/marketplace`) e `token_endpoint_auth_method: none`. É um cliente público, sem segredo: o PKCE protege a troca do código. O corretor não registra aplicativo em lugar nenhum, que era o problema da alternativa A.
- **Vincular.** Em **Segurança › Entrar com Google**, a própria pessoa (dono, assistente ou corretor, como a passkey) clica em "Vincular conta do marketplace", entra no marketplace com Google e volta já vinculada. O vínculo exige sessão de até 1 dia, como cadastrar passkey, e o formulário tem CSRF. A conta do marketplace pode ter outro e-mail que o do painel.
- **Entrar.** A tela `/entrar` ganha "Entrar com Google". Só entra a conta do marketplace vinculada: ela nunca cria usuário e nunca é ligada a um acesso pelo e-mail (`disableImplicitLinking`). Conta sem vínculo volta à tela de entrada com o aviso de vincular em Segurança. O nome e o e-mail do painel não mudam pelo marketplace.
- **Desvincular.** Apaga o vínculo da própria pessoa na hora: a conta do marketplace deixa de entrar. As sessões já abertas continuam até a pessoa encerrá-las ("Sair de todas as sessões"); a confirmação avisa isso. Remover o acesso da pessoa apaga o vínculo junto.
- **Sem o marketplace.** A passkey e o link por e-mail não dependem dele. O discovery do marketplace tem prazo de 3 s na inicialização; vencido, ou com o marketplace fora do ar, só "Entrar com Google" e "Vincular" falham, com aviso, e tentam de novo no clique seguinte.
- **Superfície HTTP mínima.** Os endpoints de conta social do Better Auth (`/sign-in/social`, `/link-social`, `/unlink-account`, `/list-accounts`, `/get-access-token`, `/refresh-token`, `/account-info`) ficam desligados no roteador. As telas chamam `auth.api.*` no servidor; do fluxo, só o retorno fica exposto. Os tokens do marketplace ficam cifrados no banco, e o painel não os usa.

### O que o marketplace precisa oferecer

1. Discovery em `<MARKETPLACE_URL>/.well-known/openid-configuration`, com `issuer`, `authorization_endpoint`, `token_endpoint`, `jwks_uri` e `id_token_signing_alg_values_supported`.
2. Aceitar como `client_id` a URL do documento de metadados do site: buscar o documento, conferir que o `client_id` dele é a própria URL e aceitar só os `redirect_uris` listados nele.
3. Fluxo de código com PKCE S256, cliente público (sem `client_secret`), escopos `openid email`, e `id_token` com `sub` estável, `email` e o `nonce` recebido.
4. Liberdade para mandar a pessoa adiante (para o Google, por exemplo): o site não redireciona o formulário para a autorização, porque o navegador aplica o `form-action` da CSP a cada salto da cadeia. O POST responde uma página de passagem do próprio site, com o cabeçalho `Refresh` e um link, que abre a autorização numa navegação nova; o `form-action` continua só com `'self'`.

O mesmo documento de metadados lista também o retorno da conexão do feed por redirecionamento (`/painel/marketplace/retorno`, #206), descrita no [ADR-004](adr-004-conexao-com-o-marketplace.md#atualização--conexão-por-redirecionamento-206).

### Alternativas consideradas

- *Variáveis `MARKETPLACE_CLIENT_ID` e `MARKETPLACE_CLIENT_SECRET` por instalação:* rejeitada. Volta ao cadastro manual que a alternativa A rejeitou, agora no marketplace, e põe um segredo a mais na hospedagem.
- *Registro dinâmico de cliente (RFC 7591) ao vincular:* rejeitada. O cliente teria de ser gravado no banco e o provedor montado em tempo de execução, o que a configuração do Better Auth não prevê; o documento de metadados dá o mesmo resultado sem estado.
- *Ligar a conta pelo e-mail na primeira entrada:* rejeitada. Quem controlasse no marketplace uma conta com o e-mail do dono entraria sem ação dele, e desvincular não fecharia o caminho, que se refaria na entrada seguinte.
- *Encerrar no desvínculo as sessões abertas pelo marketplace:* adiada. A sessão não guarda por onde a pessoa entrou; "Sair de todas as sessões" já cobre o caso de suspeita.

### Riscos

- **Conta do Google comprometida.** Quem a controla entra no painel enquanto houver vínculo. Mitigação: o vínculo é opcional, a passkey continua sendo a forma principal, e desvincular e "Sair de todas as sessões" fecham o acesso na hora.
- **Marketplace comprometido.** Ele poderia emitir `id_token` para o `sub` vinculado. Mitigação: só abre o painel de quem vinculou; o dono desliga a opção esvaziando `MARKETPLACE_URL`.
- **Dependência de um campo interno do Better Auth** (`genericOAuthPendingDiscovery`) no prazo do discovery. Mitigação: versão fixada e teste do marketplace que não responde.
