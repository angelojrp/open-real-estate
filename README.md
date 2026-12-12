# Imobiliária Aberta

Imobiliária Aberta é um software livre (open source) de site imobiliário para corretores independentes e pequenas imobiliárias. O corretor contrata uma hospedagem compartilhada comum, instala o projeto e administra o próprio site: identidade visual, imóveis, fotos e contato por WhatsApp. Se quiser, autoriza um marketplace a buscar seus imóveis para divulgação.

A validação inicial será um piloto com corretores independentes e pequenas imobiliárias. O projeto está no início da implementação.

| Onde começar | O que você encontra |
| --- | --- |
| [Página do projeto](https://angelojrp.github.io/imobiliaria-aberta/) | Apresentação para corretores: recursos, instalação e perguntas frequentes |
| [Visão](docs/product/vision.md) | Público, problema, modelo do projeto e princípios |
| [MVP](docs/product/mvp.md) | Funcionalidades do MVP, critérios de aceite e próximas etapas |
| [Roteiro de instalação](docs/guides/installation.md) | Passo a passo para instalar o site numa hospedagem compartilhada |
| [Roteiro de atualização](docs/guides/updating.md) | Como passar para uma versão nova sem perder banco e fotos |
| [Guia do VPS](docs/guides/docker.md) | Instalação por Docker Compose num servidor próprio, com backup, atualização e volta de versão |
| [O que a instalação busca e envia](docs/guides/privacy.md) | Cada comunicação do site com serviços de fora, o que vai nela e como desligar |
| [Painel no celular](docs/guides/painel-no-celular.md) | Instalar o painel como aplicativo, entrar nele, receber os avisos de contato novo e o que muda em relação ao navegador |
| [Decisões (ADRs)](docs/adr/README.md) | Por que cada escolha de arquitetura foi feita |
| [Blueprints](architecture/blueprint-fastify-single-site.yaml) e [handbooks](architecture/handbook/README.md) | Regras normativas por escopo e guias práticos para codificar |
| [Pesquisa](docs/research/competitors.md), [padrões](docs/research/existing-standards.md), [mapeamento VRSync e RESO](docs/research/vrsync-reso-mapping.md) e [formatos e regras de outros portais](docs/research/portal-formats-and-rules.md) | Referências de produto, formatos de dados a estudar e como os dados do projeto se traduzem neles |

## Requisitos de hospedagem

- Hospedagem com **Node.js gerenciado** (22.12 ou superior), com deploy a partir de um repositório Git ou de um arquivo ZIP e build automático (instalação de dependências e `npm run build`).
- **Variáveis de ambiente** definidas pelo painel da hospedagem, como `DATABASE_URL`.
- Banco **MySQL 8.4** ou **MariaDB 11.4** ou superior, no mesmo servidor da aplicação.
- Um **diretório gravável fora da pasta de deploy**, para as fotos sobreviverem às atualizações. O caminho absoluto vai na variável `MEDIA_DIR`.
- Recomendado: **SMTP autenticado** nas portas 465 ou 587, da própria hospedagem ou de um serviço externo, para o link de acesso e a recuperação por e-mail. Sem ele, o site funciona e o dono entra só com passkey.
- HTTPS fornecido pela hospedagem.
- Pelo menos **1 GB de RAM** e **10 GB de disco**, com **backup diário** do banco e dos arquivos.

Esses requisitos foram validados numa hospedagem compartilhada real. Os resultados e o [plano de referência](docs/adr/adr-002-stack-da-aplicacao.md#plano-de-referência) estão no [ADR-002](docs/adr/adr-002-stack-da-aplicacao.md#validação-em-hospedagem-real). Para instalar, use o [assistente de instalação](https://angelojrp.github.io/imobiliaria-aberta/wizard/), que guia cada etapa no navegador, ou siga o [roteiro de instalação](docs/guides/installation.md); para atualizar, o [roteiro de atualização](docs/guides/updating.md).

## Instalar com Docker (VPS)

Para quem administra um servidor próprio. O caminho recomendado ao corretor continua sendo a hospedagem compartilhada, acima.

**Requisitos:** servidor amd64 ou arm64 com Docker e Compose v2, pelo menos 1 GB de RAM (2 GB recomendados) e 10 GB de disco, um domínio apontado para o servidor e as portas 80 e 443 livres. O [`docker-compose.yml`](docker-compose.yml) funciona sozinho e sobe a aplicação, o banco (MySQL 8.4) e um proxy com HTTPS automático. Só as portas 80 e 443 ficam abertas; banco, fotos e certificados ficam em volumes.

```sh
mkdir -p /opt/imobiliaria-aberta && cd /opt/imobiliaria-aberta
curl -fsSLO https://raw.githubusercontent.com/angelojrp/imobiliaria-aberta/main/docker-compose.yml
cat > .env <<EOF
DOMAIN=imoveis.exemplo.com.br
AUTH_SECRET=$(openssl rand -hex 32)
INSTALL_CODE=$(openssl rand -hex 8)
DB_PASSWORD=$(openssl rand -hex 24)
EOF
chmod 600 .env
docker compose up -d
```

Depois, abra `https://<seu domínio>/instalar` e informe o `INSTALL_CODE` do `.env`.

| Variável | O que é |
| --- | --- |
| `DOMAIN` | Domínio do site, sem `https://`. Aponte-o para o servidor antes de subir. |
| `AUTH_SECRET` | Segredo das sessões, com pelo menos 32 caracteres aleatórios. |
| `INSTALL_CODE` | Código do `/instalar`, com pelo menos 12 caracteres. |
| `DB_PASSWORD` | Senha do banco, só letras e números. |

Nenhuma tem valor padrão: sem elas, o Compose não sobe. **Para atualizar**, faça o backup, baixe o `docker-compose.yml` da versão nova (mantendo o `.env`) e rode `docker compose pull && docker compose up -d`. O [guia do VPS](docs/guides/docker.md) traz o passo a passo, o e-mail de envio, o backup e a restauração do banco e das fotos, a volta de versão e o que fica por conta de quem administra o servidor.

## Desenvolvimento local

Pré-requisitos: Docker com Compose v2 e `make`. Node.js não é necessário no host. O ambiente local usa o `compose.dev.yaml`; o `docker-compose.yml` da raiz é o de produção.

```sh
make env      # cria .env a partir de .env.example
make verify   # dependências, licenças, tipos, lint, XSS, build, migrações, testes e links
make up       # aplicação em http://localhost:3000
```

Detalhes, comandos e armadilhas estão no [handbook de infra](architecture/handbook/handbook-infra.md#2-ambiente-local).

## Participe

Avisos de erro, sugestões e código são bem-vindos, mesmo de quem não programa. O atendimento é voluntário.

- [Como participar](CONTRIBUTING.md): para quem usa o sistema e para quem desenvolve.
- [Avisar sobre um erro ou sugerir uma melhoria](https://github.com/angelojrp/imobiliaria-aberta/issues/new/choose). A página é pública: não inclua senhas nem dados de clientes.
- Falha de segurança: relate em particular, pela [política de segurança](SECURITY.md).

## Licença

A Imobiliária Aberta é distribuída sob a [Apache License 2.0](LICENSE). Ao enviar uma contribuição, você concorda que ela seja distribuída sob a mesma licença. Dependências novas precisam ter licença compatível, conferida por `make verify`. A escolha e as alternativas estão no [ADR-005](docs/adr/adr-005-licenca-do-projeto.md).

## In English

Imobiliária Aberta ("Open Real Estate Agency") is free and open source software (Apache 2.0) for real estate websites, aimed at independent brokers and small agencies in Brazil. Each broker runs their own installation and manages listings, photos, branding and WhatsApp contact from an admin panel with passkey sign-in. The interface and documentation are in Brazilian Portuguese.

**Install on a VPS with Docker.** On an amd64 or arm64 server with Docker and Compose v2, a domain pointing to the server and ports 80 and 443 free, download [`docker-compose.yml`](docker-compose.yml). It is self-contained: the app, MySQL 8.4 and a reverse proxy with automatic HTTPS. Set `DOMAIN`, `AUTH_SECRET` (32+ random characters), `INSTALL_CODE` (12+ characters) and `DB_PASSWORD` (letters and digits only) in a `.env` file next to it, as in the commands above, and run `docker compose up -d`. Then open `https://<your domain>/instalar` and enter the install code to create the owner account. None of the variables has a default value. To update, back up, download the `docker-compose.yml` of the new release and run `docker compose pull && docker compose up -d`. The [VPS guide](docs/guides/docker.md) (in Portuguese) covers backup, restore and rollback.

**Shared hosting** with managed Node.js (22.12+) and MySQL 8.4 or MariaDB 11.4+ is the recommended path for brokers, with the [installation wizard](https://angelojrp.github.io/imobiliaria-aberta/wizard/).

**Development:** `make env && make verify && make up`, with only Docker and `make` on the host. See the [contributing guide](CONTRIBUTING.md), and report vulnerabilities privately through the [security policy](SECURITY.md).
