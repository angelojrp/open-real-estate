// Gera docs/api/news-feed/news-feed-v1.schema.json a partir dos schemas do
// feed de Novidades (src/news/contract.ts). Rode depois de mudar o contrato:
//   npm run news:schema
import { mkdirSync, writeFileSync } from "node:fs";
import { newsFeedJsonSchema } from "../src/news/contract.js";

export const NEWS_SCHEMA_FILE = "docs/api/news-feed/news-feed-v1.schema.json";

mkdirSync("docs/api/news-feed", { recursive: true });
writeFileSync(NEWS_SCHEMA_FILE, `${JSON.stringify(newsFeedJsonSchema(), null, 2)}\n`);
console.log(`gerado: ${NEWS_SCHEMA_FILE}`);
