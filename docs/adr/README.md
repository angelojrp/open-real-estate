# Registro de decisões arquiteturais (ADR)

Use um ADR quando uma escolha alterar limites de componentes, contratos ou responsabilidades de operação. Copie o [template](_ADR-TEMPLATE.md), numere o arquivo em sequência (`adr-NNN-slug.md`) e preencha status, data, decisores, escopo e relações.

Os ADRs registram **por que** uma regra existe. A regra vigente fica no [blueprint](../../architecture/blueprint-fastify-single-site.yaml) do escopo, e o [handbook](../../architecture/handbook/README.md) traduz a regra em passos de codificação. Quando um ADR mudar uma regra, atualize o blueprint e o handbook no mesmo PR. Ao substituir uma decisão, vincule os dois registros.

| Registro | Escopo | Status |
| --- | --- | --- |
| [ADR-001 · Instalação individual como produto aberto](adr-001-instalacao-individual.md) | transversal | Aceito |
| [ADR-002 · Stack da aplicação](adr-002-stack-da-aplicacao.md) | transversal | Aceito · validação em hospedagem real pendente |
| [ADR-003 · Autenticação do painel](adr-003-autenticacao-do-painel.md) | backend | Aceito · Better Auth, implementado |
| [ADR-004 · Conexão com o marketplace](adr-004-conexao-com-o-marketplace.md) | backend | Proposto · lado da instalação implementado na #27 · conexão substituída pelo ADR-019 · contrato do feed substituído pelo ADR-023 · endereço e seleção únicos dos portais substituídos pelo ADR-024 |
| [ADR-005 · Licença do projeto](adr-005-licenca-do-projeto.md) | transversal | Aceito |
| [ADR-006 · Modelo do catálogo: imóvel e oferta](adr-006-modelo-do-catalogo.md) | backend | Aceito · implementado, em revisão |
| [ADR-007 · Campos adicionais por tipo de imóvel](adr-007-campos-adicionais-por-tipo.md) | backend | Aceito · implementado, em revisão |
| [ADR-008 · Identidade visual derivada de uma cor](adr-008-identidade-visual.md) | backend | Aceito · implementação no épico #61 |
| [ADR-009 · Wizard de instalação com adaptadores por provedor](adr-009-wizard-de-instalacao.md) | transversal | Aceito · implementação no épico #110 |
| [ADR-010 · Estatísticas dos anúncios sem rastrear visitantes](adr-010-estatisticas-sem-rastrear-visitantes.md) | backend | Aceito · implementado na issue #154 |
| [ADR-011 · Dados pessoais de interessados, inscritos em alertas e proprietários](adr-011-dados-pessoais-de-terceiros.md) | backend | Aceito · implementação no épico #164 |
| [ADR-012 · Exportação e importação dos dados do site](adr-012-exportacao-e-importacao-dos-dados.md) | backend | Proposto · implementado na issue #25 |
| [ADR-013 · Demandas de compra ou aluguel](adr-013-demandas-de-compra-ou-aluguel.md) | backend | Proposto · implementado na issue #28 |
| [ADR-014 · Novidades e estatísticas anônimas da instalação](adr-014-novidades-e-estatisticas-da-instalacao.md) | backend | Proposto · implementado nas issues #204 e #205 · valor `docker` na #242 |
| [ADR-015 · Nome e identidade visual do projeto](adr-015-identidade-do-projeto.md) | transversal | Aceito · marca na issue #219, nome no produto na #220 |
| [ADR-016 · Link de afiliado de hospedagem na landing page](adr-016-link-de-afiliado.md) | transversal | Aceito · implementado na issue #57 · botão do README na #242 (depois da prova no VPS) |
| [ADR-017 · Site de demonstração com dados fictícios](adr-017-site-de-demonstracao.md) | transversal | Aceito · implementado nas issues #58 e #224 (entrada no painel por perfil) |
| [ADR-018 · Consultas de agentes de IA por MCP](adr-018-consultas-de-agentes-de-ia.md) | backend | Aceito · implementado na issue #30 |
| [ADR-019 · Conexão a marketplaces por OAuth 2.0](adr-019-conexao-a-marketplaces-por-oauth.md) | backend | Proposto · especificação na issue #329, implementação no épico #328 · aviso de mudança no ADR-023 · seleção por conexão no ADR-024 |
| [ADR-020 · Instalação por Docker Compose num servidor próprio](adr-020-instalacao-por-docker-compose.md) | infra | Proposto · implementado na issue #242, prova num VPS real pendente |
| [ADR-021 · Painel instalável no celular](adr-021-painel-instalavel.md) | backend | Proposto · implementado na issue #233, conferência em Android e iPhone reais pendente |
| [ADR-022 · Avisos no celular pela notificação do navegador](adr-022-avisos-no-celular.md) | backend | Proposto · implementado na issue #234, conferência em Android e iPhone reais pendente |
| [ADR-023 · Feed do marketplace v2: aviso de mudança, busca por ids e paginação](adr-023-feed-do-marketplace-v2.md) | backend | Proposto · especificação na issue #372, implementação no épico #371 |
| [ADR-024 · Destinos de divulgação: vários portais e seleção por destino](adr-024-destinos-de-divulgacao.md) | backend | Proposto · vários portais implementados na #320, seleção por destino nos feeds na #398, a tela Portais e marketplaces na #321, a exportação e a importação na #399 e a escolha na tela de cada destino na #400 |
