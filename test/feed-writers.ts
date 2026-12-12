import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Varredura das escritas nas tabelas que o feed do marketplace lê (#375): toda
 * chamada `.insert(t)`, `.update(t)` ou `.delete(t)` em src/, com t uma das
 * tabelas abaixo, e a função nomeada mais próxima que a contém
 * (`arquivo#função` ou `arquivo#Classe.método`).
 */
export const FEED_TABLES = [
  "offers",
  "destinationOffers",
  "properties",
  "propertyPhotos",
  "propertyAttributes",
  "propertyAttributeValues",
  "neighborhoods",
  "teamMembers",
  "cities",
  "states",
] as const;

const WRITES = new Set(["insert", "update", "delete"]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function nameOf(node: ts.Node): string | null {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
  if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
    const owner = node.parent;
    const className = ts.isClassDeclaration(owner) && owner.name ? owner.name.text : "?";
    return `${className}.${node.name.text}`;
  }
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
  ) {
    return node.parent.name.text;
  }
  return null;
}

/** Funções que escrevem nas tabelas do feed, com as tabelas de cada uma. */
export function scanFeedWriters(root: string): Map<string, Set<string>> {
  const tables = new Set<string>(FEED_TABLES);
  const found = new Map<string, Set<string>>();
  for (const path of files(join(root, "src"))) {
    const source = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const file = relative(root, path).replaceAll("\\", "/");
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        WRITES.has(node.expression.name.text)
      ) {
        const [table] = node.arguments;
        if (table && ts.isIdentifier(table) && tables.has(table.text)) {
          let owner: ts.Node | undefined = node.parent;
          let name: string | null = null;
          while (owner && name === null) {
            name = nameOf(owner);
            owner = owner.parent;
          }
          const key = `${file}#${name ?? "(módulo)"}`;
          const set = found.get(key) ?? new Set<string>();
          set.add(table.text);
          found.set(key, set);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}
