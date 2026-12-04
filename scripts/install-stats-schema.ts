// Gera docs/api/install-stats/install-stats-v1.schema.json a partir do schema
// do envio das estatísticas anônimas (src/install-stats/contract.ts). Rode
// depois de mudar o contrato:
//   npm run install-stats:schema
import { mkdirSync, writeFileSync } from "node:fs";
import { installStatsJsonSchema } from "../src/install-stats/contract.js";

export const INSTALL_STATS_SCHEMA_FILE = "docs/api/install-stats/install-stats-v1.schema.json";

mkdirSync("docs/api/install-stats", { recursive: true });
writeFileSync(INSTALL_STATS_SCHEMA_FILE, `${JSON.stringify(installStatsJsonSchema(), null, 2)}\n`);
console.log(`gerado: ${INSTALL_STATS_SCHEMA_FILE}`);
