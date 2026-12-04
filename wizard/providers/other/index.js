// @ts-check
// "Outro provedor": o caminho guiado genérico, com o texto do roteiro de
// instalação (docs/guides/installation.md) e sem imagens.

/** @type {import("../contract.js").Adapter} */
const other = {
  id: "other",
  name: "Outro provedor",
  mode: "guided",
  summary:
    "Você faz cada etapa no painel da sua hospedagem e preenche aqui. No fim, o assistente gera as configurações para copiar.",
  duration: "Cerca de 30 minutos",
  requirements: [],
  checkedAt: "2026-11-30",
  updateSteps: {
    backup: [
      "Abra a área de **backups** do painel e gere um backup sob demanda do **banco de dados** do site e dos **arquivos da conta**. Se o painel só faz o backup diário automático, use o mais recente só se for de depois da última mudança no site.",
      "Sem backup sob demanda, exporte o banco pelo **phpMyAdmin** (aba **Exportar**) e, no **gerenciador de arquivos**, compacte e baixe a pasta das fotos (a de `MEDIA_DIR`).",
      "Guarde os arquivos baixados até conferir a versão nova.",
    ],
    config: [
      "Abra a aplicação Node.js e procure **variáveis de ambiente** (às vezes “Environment variables” ou “.env”).",
      "Para cada linha abaixo, crie a variável, ou troque o valor se ela já existir, com o nome e o valor exatos. Não mexa nas outras.",
      "Salve. Se o painel reiniciar a aplicação, ela continua na versão anterior, que ignora as variáveis novas.",
    ],
    publish: [
      "Na aplicação Node.js, envie o arquivo ZIP da versão nova, no lugar do anterior.",
      "Confira as opções, as mesmas da instalação: **Node.js 22 ou 24**, instalação das dependências **com** as de desenvolvimento, comando de build **build** e arquivo de entrada **dist/server.js**.",
      "Inicie o build e espere terminar. Na primeira inicialização, a aplicação aplica sozinha as migrações do banco.",
      "Se a aplicação foi criada pelo Git, sincronize o fork (se usar um) e publique de novo a branch `main` em vez de enviar o ZIP.",
    ],
  },
  steps: [
    {
      id: "hosting",
      title: "Hospedagem",
      heading: "Prepare a aplicação Node.js",
      instructions: [
        "Procure a área de **aplicações Node.js** do painel. Alguns painéis chamam de “Node.js”, “Setup Node.js App” ou “Aplicações”.",
        "Crie uma aplicação no domínio ou subdomínio do site, com **Node.js 22 ou 24**.",
        "Se o painel pedir os arquivos já agora, use o ZIP da versão mais recente, que está na etapa 6. O site mostra erro até a etapa 6; é normal.",
        "Ative o certificado de segurança (**https**) do domínio, se ainda não estiver ativo.",
      ],
      produces: ["BASE_URL"],
    },
    {
      id: "database",
      title: "Banco de dados",
      heading: "Crie o banco de dados",
      instructions: [
        "Abra a área de **bancos de dados MySQL** (às vezes “MySQL Databases” ou “Bancos de dados”).",
        "Crie um banco novo, só para este site, e um usuário com uma senha forte. Você pode usar a senha que o assistente gera aqui embaixo.",
        "Dê ao usuário **todas as permissões** nesse banco.",
        "Anote o nome do banco e o usuário exatamente como o painel mostra: alguns painéis acrescentam um prefixo, como `conta_`.",
      ],
      produces: ["DATABASE_URL"],
    },
    {
      id: "media",
      title: "Pasta das fotos",
      heading: "Crie a pasta das fotos",
      instructions: [
        "Abra o **gerenciador de arquivos**.",
        "Vá para a **pasta inicial da conta**: a que contém `public_html` ou `domains`, e não dentro delas.",
        "Crie a pasta **fotos-do-site**.",
        "Copie o caminho completo da pasta. Ele costuma aparecer no topo do gerenciador, como `/home/seu-usuario/fotos-do-site`.",
      ],
      produces: ["MEDIA_DIR"],
    },
    {
      id: "email",
      title: "E-mail (opcional)",
      heading: "E-mail de envio",
      instructions: [
        "Abra a área de **e-mail** e crie uma caixa para o site, como `painel@seudominio.com.br`.",
        "Procure as **configurações de envio (SMTP)** da caixa: servidor, porta (465 ou 587), usuário e senha.",
      ],
      produces: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"],
    },
    {
      id: "config",
      title: "Configurações",
      heading: "Copie as configurações para a hospedagem",
      instructions: [
        "Abra a aplicação Node.js e procure **variáveis de ambiente** (às vezes “Environment variables” ou “.env”).",
        "Crie uma variável para cada linha abaixo, com o nome e o valor exatos. Se o painel aceitar colar um bloco ou enviar um arquivo .env, use **Copiar tudo** ou **Baixar .env**.",
        "Salve. Se o painel perguntar, reinicie a aplicação.",
      ],
      produces: ["NODE_ENV", "MIGRATE_ON_START", "AUTH_SECRET", "INSTALL_CODE", "INSTALL_METHOD"],
    },
    {
      id: "publish",
      title: "Publicar",
      heading: "Publique e conclua",
      instructions: [
        "Na aplicação Node.js, envie o arquivo ZIP da versão (ou atualize os arquivos, se já enviou na etapa 1).",
        "Confira as opções: **Node.js 22 ou 24**, instalação das dependências **com** as de desenvolvimento (`npm install` ou `npm ci`), comando de build **build** e arquivo de entrada **dist/server.js**.",
        "Inicie o build e espere terminar. Leva alguns minutos. Na primeira inicialização, a aplicação cria as tabelas do banco.",
      ],
      produces: [],
    },
  ],
};

export default other;
