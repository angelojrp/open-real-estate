# Orientações para trabalhar no repositório

- Leia o [README](README.md), a [visão](docs/product/vision.md) e o [MVP](docs/product/mvp.md) antes de propor mudanças de escopo.
- Escreva a documentação em português do Brasil. Use inglês em identificadores de código e de contratos técnicos, e documente seu significado em português.
- Preserve a distinção entre decisões registradas, propostas e hipóteses. Para decisões arquiteturais que afetam outros componentes, registre um ADR a partir do [template](docs/adr/_ADR-TEMPLATE.md).
- Atualize os documentos afetados quando uma decisão mudar. Use links relativos e confira os destinos com `make docs-check`.
- Mensagens de commit e títulos de PR seguem `tipo(escopo opcional): descrição` (`feat`, `fix`, `docs`...), porque o número da versão é calculado a partir deles. Marque uma mudança incompatível com `!` e uma correção de segurança com o escopo `security`. Veja o [guia de publicação](docs/guides/releasing.md#padrão-dos-commits) e confira com `make commit-check`.
- Use dados fictícios nos exemplos. Mantenha credenciais e dados pessoais fora do repositório.
- Não cite provedores de hospedagem pelo nome. Descreva requisitos (versões, recursos, limites) para que qualquer provedor compatível sirva. Há duas exceções: o [plano de referência](docs/adr/adr-002-stack-da-aplicacao.md#plano-de-referência) do ADR-002, que registra onde a validação foi feita, e a interface e os adaptadores (`wizard/providers/`) do [wizard de instalação](docs/adr/adr-009-wizard-de-instalacao.md#6-nomes-de-provedores) (ADR-009).

## Contexto de arquitetura: leia o handbook antes de codificar

A documentação arquitetural tem três camadas:

- **ADRs** ([`docs/adr/`](docs/adr/README.md)) registram o porquê de cada decisão.
- **Blueprints** ([`architecture/`](architecture/blueprint-fastify-single-site.yaml)) trazem as regras normativas por escopo, em YAML.
- **Handbooks** ([`architecture/handbook/`](architecture/handbook/README.md)) traduzem os blueprints em passos e checklists de codificação.

Regras:

1. Antes de qualquer tarefa de código, identifique o escopo (**backend** ou **infra**) e leia o handbook correspondente: [backend](architecture/handbook/handbook-backend.md) ou [infra](architecture/handbook/handbook-infra.md). Se a tarefa cruza escopos, leia todos os afetados.
2. Em caso de conflito, o blueprint YAML prevalece sobre o handbook. Corrija o handbook quando notar divergência.
3. Quando um ADR mudar uma regra, atualize o blueprint e o handbook no mesmo PR.
4. Toda mudança que envolva autenticação, upload, dados pessoais, o feed do marketplace ou a comunicação com o projeto (Novidades e estatísticas) segue o [checklist de segurança](architecture/handbook/handbook-backend.md#7-checklist-de-segurança).
5. Antes de abrir PR, rode `make verify`.
