# Registro de decisões arquiteturais (ADR)

Use um ADR quando uma escolha alterar limites de componentes, contratos ou responsabilidades de operação. Copie o [template](_ADR-TEMPLATE.md), numere o arquivo em sequência (`adr-NNN-slug.md`) e preencha status, data, decisores, escopo e relações.

Os ADRs registram **por que** uma regra existe. A regra vigente fica no [blueprint](../../architecture/blueprint-fastify-single-site.yaml) do escopo, e o [handbook](../../architecture/handbook/README.md) traduz a regra em passos de codificação. Quando um ADR mudar uma regra, atualize o blueprint e o handbook no mesmo PR. Ao substituir uma decisão, vincule os dois registros.

| Registro | Escopo | Status |
| --- | --- | --- |
| [ADR-001 · Instalação individual como produto aberto](adr-001-instalacao-individual.md) | transversal | Aceito |
| [ADR-002 · Stack da aplicação](adr-002-stack-da-aplicacao.md) | transversal | Aceito · validação em hospedagem real pendente |
| [ADR-003 · Autenticação do painel](adr-003-autenticacao-do-painel.md) | backend | Aceito · Better Auth, implementado |
| [ADR-004 · Conexão com o marketplace](adr-004-conexao-com-o-marketplace.md) | backend | Proposto · lado da instalação implementado na #27 |
| [ADR-005 · Licença do projeto](adr-005-licenca-do-projeto.md) | transversal | Aceito |
| [ADR-006 · Modelo do catálogo: imóvel e oferta](adr-006-modelo-do-catalogo.md) | backend | Aceito · implementado, em revisão |
| [ADR-007 · Campos adicionais por tipo de imóvel](adr-007-campos-adicionais-por-tipo.md) | backend | Aceito · implementado, em revisão |
| [ADR-008 · Identidade visual derivada de uma cor](adr-008-identidade-visual.md) | backend | Aceito · implementação no épico #61 |
| [ADR-009 · Wizard de instalação com adaptadores por provedor](adr-009-wizard-de-instalacao.md) | transversal | Aceito · implementação no épico #110 |
| [ADR-010 · Estatísticas dos anúncios sem rastrear visitantes](adr-010-estatisticas-sem-rastrear-visitantes.md) | backend | Aceito · implementado na issue #154 |
| [ADR-011 · Dados pessoais de interessados, inscritos em alertas e proprietários](adr-011-dados-pessoais-de-terceiros.md) | backend | Aceito · implementação no épico #164 |
| [ADR-012 · Exportação e importação dos dados do site](adr-012-exportacao-e-importacao-dos-dados.md) | backend | Proposto · implementado na issue #25 |
| [ADR-013 · Demandas de compra ou aluguel](adr-013-demandas-de-compra-ou-aluguel.md) | backend | Proposto · implementado na issue #28 |
| [ADR-014 · Novidades e estatísticas anônimas da instalação](adr-014-novidades-e-estatisticas-da-instalacao.md) | backend | Proposto · implementado nas issues #204 e #205 |
