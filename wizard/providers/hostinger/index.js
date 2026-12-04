// @ts-check
// Hostinger: adaptador automático (API pública, issue #109) com o caminho
// guiado pelo hPanel para quem não quer criar uma chave de acesso. A prova
// técnica da API está na issue #105; os nomes do hPanel podem mudar, por
// isso o checkedAt.
import {
  API_ORIGIN,
  checkTarget,
  details,
  notes,
  readAccount,
  steps,
  update,
} from "./automatic.js";

/** @type {import("../contract.js").Adapter} */
const hostinger = {
  id: "hostinger",
  name: "Hostinger",
  mode: "automatic",
  summary:
    "Com uma chave de acesso temporária, o assistente cria o site, o banco de dados e o e-mail de envio e instala a versão mais recente sozinho.",
  duration: "Cerca de 10 minutos",
  requirements: ["um plano de hospedagem com aplicações Node.js (Business ou Cloud)"],
  checkedAt: "2026-11-30",
  automatic: {
    apiOrigin: API_ORIGIN,
    tokenUrl: "https://hpanel.hostinger.com/api",
    tokenSteps: [
      "Abra o hPanel na página **API**, aba **Tokens de API** (o link abre em outra aba).",
      "Clique em **Novo token**, dê o nome **instalador-imoveis** e escolha a validade de **1 dia**.",
      "Copie o token e cole no campo abaixo.",
    ],
    readAccount,
    checkTarget,
    details,
    notes,
    steps,
    update,
  },
  updateSteps: {
    backup: [
      "No hPanel, abra o site e vá em **Arquivos › Backups**.",
      "Use **Gerar novo backup** e espere terminar: ele guarda os arquivos do site, com a pasta das fotos (`fotos-do-site`, na pasta do domínio), e os bancos de dados. A API da hospedagem não gera backup, por isso este passo é no painel.",
      "Para ter uma cópia com você, baixe o banco do site em **Backups de banco de dados** (ou exporte pelo **phpMyAdmin**, aba **Exportar**) e, no **Gerenciador de arquivos**, compacte e baixe a pasta das fotos.",
    ],
    config: [
      "No hPanel, abra o site, a aplicação **Node.js** e procure **variáveis de ambiente**.",
      "Para cada linha abaixo, crie a variável, ou troque o valor se ela já existir, com o nome e o valor exatos. Não mexa nas outras.",
      "Salve. Salvar reinicia a aplicação ainda na versão anterior, que ignora as variáveis novas.",
    ],
    publish: [
      "No hPanel, abra o site e a aplicação **Node.js** e envie o arquivo ZIP da versão nova.",
      "Confira as opções do build, as mesmas da instalação: **Node.js 22** (ou 24), comando de build **build**, arquivo de entrada **dist/server.js** e gerenciador **npm**.",
      "Inicie o build e espere terminar. O site continua na versão anterior até o build terminar. Na primeira inicialização, a aplicação aplica sozinha as migrações do banco.",
      "Se o site foi criado pelo Git, publique de novo a branch `main` (sincronize antes o fork, se usar um) em vez de enviar o ZIP.",
    ],
  },
  steps: [
    {
      id: "hosting",
      title: "Hospedagem",
      heading: "Prepare a aplicação Node.js",
      instructions: [
        "No hPanel, abra **Sites** e use **Adicionar site**. Escolha a opção de **aplicação Node.js** (o nome da opção pode variar um pouco).",
        "Escolha o domínio ou um subdomínio que **ainda não tem site**. Não use um site que já existe: os arquivos dele seriam substituídos.",
        "Se o painel pedir os arquivos já agora, escolha enviar um arquivo ZIP e use o da versão mais recente, que está na etapa 6.",
        "Em **Segurança › SSL** do site, confira se o certificado está **ativo**. Nos endereços temporários (`.hostingersite.com`) ele já vem ativo.",
      ],
      produces: ["BASE_URL"],
    },
    {
      id: "database",
      title: "Banco de dados",
      heading: "Crie o banco de dados",
      instructions: [
        "No site, abra **Bancos de dados › Gerenciamento** (bancos MySQL).",
        "Crie um banco novo e um usuário com uma senha forte. Você pode usar a senha que o assistente gera aqui embaixo.",
        "O hPanel acrescenta um prefixo da conta, como `u123456789_`, ao nome do banco e do usuário. Anote os dois **com o prefixo**, como a lista de bancos mostra.",
      ],
      produces: ["DATABASE_URL"],
    },
    {
      id: "media",
      title: "Pasta das fotos",
      heading: "Crie a pasta das fotos",
      instructions: [
        "Abra o **Gerenciador de arquivos** do site.",
        "Vá para a pasta do domínio, a que contém `public_html`, e não para dentro dela.",
        "Crie a pasta **fotos-do-site**.",
        "O caminho completo fica como `/home/u123456789/domains/seudominio.com.br/fotos-do-site`, com o seu usuário e o seu domínio.",
      ],
      produces: ["MEDIA_DIR"],
    },
    {
      id: "email",
      title: "E-mail (opcional)",
      heading: "E-mail de envio",
      instructions: [
        "Em **E-mails**, crie uma caixa para o site, como `painel@seudominio.com.br`.",
        "Nas configurações da caixa, procure os dados de **SMTP** (envio): servidor, porta (465 ou 587), usuário (o próprio e-mail) e a senha da caixa.",
      ],
      produces: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"],
    },
    {
      id: "config",
      title: "Configurações",
      heading: "Copie as configurações para a hospedagem",
      instructions: [
        "Abra a aplicação Node.js do site e procure **variáveis de ambiente**.",
        "Crie uma variável para cada linha abaixo, com o nome e o valor exatos. Se o painel aceitar um arquivo .env, use **Baixar .env**.",
        "Salve. Salvar reinicia a aplicação.",
      ],
      produces: ["NODE_ENV", "MIGRATE_ON_START", "AUTH_SECRET", "INSTALL_CODE", "INSTALL_METHOD"],
    },
    {
      id: "publish",
      title: "Publicar",
      heading: "Publique e conclua",
      instructions: [
        "Na aplicação Node.js, envie o arquivo ZIP da versão.",
        "Confira as opções do build: **Node.js 22**, framework **Fastify** (ou outro), comando de build **build**, arquivo de entrada **dist/server.js** e gerenciador **npm**. O painel pode sugerir `server.js`: troque por `dist/server.js`.",
        "Inicie o build e espere terminar. Leva cerca de 1 minuto. Na primeira inicialização, a aplicação cria as tabelas do banco.",
      ],
      produces: [],
    },
  ],
};

export default hostinger;
