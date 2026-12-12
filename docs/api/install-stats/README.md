# Estatísticas anônimas da instalação

Formato do envio que a instalação faz a `STATS_URL` quando o dono escolhe **Informar** as estatísticas anônimas ([ADR-014](../../adr/adr-014-novidades-e-estatisticas-da-instalacao.md), #205). O documento normativo é o [JSON Schema](install-stats-v1.schema.json), gerado do schema de [`src/install-stats/contract.ts`](../../../src/install-stats/contract.ts) por `npm run install-stats:schema`; um teste falha se o arquivo publicado divergir do código. Este guia resume o contrato para quem recebe o envio: o serviço do projeto ou o de um fork.

## O envio

- Só sai com a escolha **Informar** do dono, feita no último passo do `/instalar`, no aviso único do Início ou em **Painel → Configurações → Estatísticas anônimas**. Sem resposta, com "Agora não" ou com `STATS_URL` vazia, nenhuma requisição sai.
- `POST` no endereço exato de `STATS_URL`, com o corpo em JSON (`Content-Type: application/json`) e `User-Agent: imobiliaria-aberta` (`open-real-estate` nas versões anteriores à [#327](../../adr/adr-015-identidade-do-projeto.md#troca-dos-identificadores-antigos-327); quem recebe aceita os dois). Sem cookie, `Authorization`, `Referer` nem querystring acrescentada.
- No máximo um envio bem-sucedido por semana (a partir de segunda-feira, horário de Brasília), no primeiro acesso da semana a qualquer página do site, depois da resposta. A semana é reivindicada no banco antes do envio, para dois processos não enviarem duas vezes.
- Redirecionamento é tratado como erro. Tempo-limite de 5 segundos.
- **A resposta é ignorada, exceto o status**: um `2xx` conta como recebido; qualquer outro status, erro de rede ou tempo-limite é uma falha, tentada de novo uma hora depois, dentro da mesma semana. O serviço não manda instruções à instalação por esse canal.
- Uma semana sem nenhum acesso ao site não tem envio.

## Campos

A lista é **fechada** (`additionalProperties: false` em todos os níveis). Um campo novo exige emendar o ADR-014 e subir o MINOR.

| Campo | Valor |
| --- | --- |
| `version` | Versão do contrato: `1.1`. |
| `installationId` | UUID v4 aleatório, gerado quando o dono liga as estatísticas. Desligar apaga; ligar de novo gera outro. |
| `week` | A segunda-feira da semana do envio, `AAAA-MM-DD` (horário de Brasília). |
| `app.version` | Versão da Imobiliária Aberta, `X.Y.Z`. |
| `database.engine` | `mysql` ou `mariadb`. |
| `database.version` | Versão do banco, só `MAJOR.MINOR`. |
| `node.version` | Versão do Node.js, só `MAJOR.MINOR`. |
| `installMethod` | `automatic` (assistente pela API da hospedagem), `guided` (assistente passo a passo), `manual` (roteiro de instalação), `docker` (imagem da instalação por Docker Compose, desde a 1.1) ou `unknown` (sem `INSTALL_METHOD`). |
| `publishedOffers` | Faixa das ofertas no ar (publicadas e disponíveis), calculada no envio: `0`, `1-10`, `11-50` ou `51+`. |
| `features.marketplace` | Há conexão ativa com algum marketplace (#331). |
| `features.portals` | Há ao menos um portal ligado (#320). A quantidade não é enviada. |
| `features.team` | Mais de uma pessoa com acesso ao painel. |
| `uf` | Sigla da UF, só se o dono marcou a caixa à parte; senão `null`. |

Exemplo fictício:

```json
{
  "version": "1.1",
  "installationId": "3f1c2a9e-7b4d-4e8a-9c0f-5a6b7c8d9e0f",
  "week": "2026-11-30",
  "app": { "version": "1.4.0" },
  "database": { "engine": "mariadb", "version": "11.4" },
  "node": { "version": "22.11" },
  "installMethod": "guided",
  "publishedOffers": "11-50",
  "features": { "marketplace": true, "portals": false, "team": true },
  "uf": null
}
```

**Nunca sai:** domínio, endereço do site, nome comercial, contatos, município, cidades de atuação, números exatos (de ofertas, imóveis, pessoas, visitas ou contatos), e-mails, nomes, dados de quem visita ou de terceiros ([ADR-011](../../adr/adr-011-dados-pessoais-de-terceiros.md)) e as estatísticas dos anúncios ([ADR-010](../../adr/adr-010-estatisticas-sem-rastrear-visitantes.md)).

## Transparência na instalação

**Painel → Configurações → Estatísticas anônimas** mostra, em "Ver o que é enviado", o JSON exato do último envio (o texto é o mesmo, byte a byte; a tela só acrescenta o recuo), com a data e o resultado, e uma prévia do próximo. Desligar apaga o id, o registro do último envio e a semana reivindicada.

A escolha, o id e o registro do último envio ficam em `app_settings` e não entram na [exportação dos dados](../site-export/README.md); a importação não os altera.

## O que o serviço precisa cumprir

Qualquer serviço que receba o envio ([ADR-014 §9](../../adr/adr-014-novidades-e-estatisticas-da-instalacao.md#9-o-que-a-instalação-exige-do-serviço-do-projeto)):

- não grava o IP nem os cabeçalhos das requisições;
- guarda só os campos recebidos, por `installationId`, sem cruzar com outra base (por exemplo, a lista de sites conectados ao marketplace);
- publica os números só agregados.

## Versões

| Versão | Mudança |
| --- | --- |
| 1.0 | Primeira versão (#205). |
| 1.1 | `installMethod` aceita `docker`, da instalação por Docker Compose ([ADR-020](../../adr/adr-020-instalacao-por-docker-compose.md), #242). Os campos não mudam. |
