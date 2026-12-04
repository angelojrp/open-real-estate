# Open Real Estate

Open Real Estate é um site imobiliário open source para corretores independentes e pequenas imobiliárias. O corretor contrata uma hospedagem compartilhada comum, instala o projeto e administra o próprio site: identidade visual, imóveis, fotos e contato por WhatsApp. Se quiser, autoriza um marketplace a buscar seus imóveis para divulgação.

A validação inicial será um piloto com corretores independentes e pequenas imobiliárias. O projeto está no início da implementação.

| Onde começar | O que você encontra |
| --- | --- |
| [Visão](docs/product/vision.md) | Público, problema, modelo do projeto e princípios |
| [MVP](docs/product/mvp.md) | Funcionalidades do MVP, critérios de aceite e próximas etapas |
| [Roteiro de instalação](docs/guides/installation.md) | Passo a passo para instalar o site numa hospedagem compartilhada |
| [Roteiro de atualização](docs/guides/updating.md) | Como passar para uma versão nova sem perder banco e fotos |
| [O que a instalação busca e envia](docs/guides/privacy.md) | Cada comunicação do site com serviços de fora, o que vai nela e como desligar |
| [Decisões (ADRs)](docs/adr/README.md) | Por que cada escolha de arquitetura foi feita |
| [Blueprints](architecture/blueprint-fastify-single-site.yaml) e [handbooks](architecture/handbook/README.md) | Regras normativas por escopo e guias práticos para codificar |
| [Pesquisa](docs/research/competitors.md), [padrões](docs/research/existing-standards.md) e [mapeamento VRSync e RESO](docs/research/vrsync-reso-mapping.md) | Referências de produto, formatos de dados a estudar e como os dados do projeto se traduzem neles |

## Requisitos de hospedagem

- Hospedagem com **Node.js gerenciado** (22.12 ou superior), com deploy a partir de um repositório Git ou de um arquivo ZIP e build automático (instalação de dependências e `npm run build`).
- **Variáveis de ambiente** definidas pelo painel da hospedagem, como `DATABASE_URL`.
- Banco **MySQL 8.4** ou **MariaDB 11.4** ou superior, no mesmo servidor da aplicação.
- Um **diretório gravável fora da pasta de deploy**, para as fotos sobreviverem às atualizações. O caminho absoluto vai na variável `MEDIA_DIR`.
- Recomendado: **SMTP autenticado** nas portas 465 ou 587, da própria hospedagem ou de um serviço externo, para o link de acesso e a recuperação por e-mail. Sem ele, o site funciona e o dono entra só com passkey.
- HTTPS fornecido pela hospedagem.
- Pelo menos **1 GB de RAM** e **10 GB de disco**, com **backup diário** do banco e dos arquivos.

Esses requisitos foram validados numa hospedagem compartilhada real. Os resultados e o [plano de referência](docs/adr/adr-002-stack-da-aplicacao.md#plano-de-referência) estão no [ADR-002](docs/adr/adr-002-stack-da-aplicacao.md#validação-em-hospedagem-real). Para instalar, use o [assistente de instalação](https://angelojrp.github.io/open-real-estate/wizard/), que guia cada etapa no navegador, ou siga o [roteiro de instalação](docs/guides/installation.md); para atualizar, o [roteiro de atualização](docs/guides/updating.md).

## Desenvolvimento local

Pré-requisitos: Docker com Compose v2 e `make`. Node.js não é necessário no host.

```sh
make env      # cria .env a partir de .env.example
make verify   # dependências, licenças, tipos, lint, XSS, build, migrações, testes e links
make up       # aplicação em http://localhost:3000
```

Detalhes, comandos e armadilhas estão no [handbook de infra](architecture/handbook/handbook-infra.md#2-ambiente-local).

## Licença

O Open Real Estate é distribuído sob a [Apache License 2.0](LICENSE). Ao enviar uma contribuição, você concorda que ela seja distribuída sob a mesma licença. Dependências novas precisam ter licença compatível, conferida por `make verify`. A escolha e as alternativas estão no [ADR-005](docs/adr/adr-005-licenca-do-projeto.md).
