import { escapeHtml } from "@kitajs/html";
import { allowedLink } from "./trust.js";

/**
 * Markdown limitado das Novidades (ADR-014 §5): parágrafos, **negrito**,
 * *itálico*, listas ("- ", "* " ou "1. ") e [links](https://...). Todo texto é
 * escapado antes de virar marcação, e as únicas tags geradas são p, strong, em,
 * ul, ol, li e a. HTML embutido, imagem, título, tabela e código aparecem como
 * texto.
 */

/** [texto](https://...) com texto sem colchetes e endereço sem espaço nem parênteses. */
const LINK = /\[([^[\]\n]{1,200})\]\((https:\/\/[^\s()<>]{1,2000})\)/g;
/**
 * Qualquer começo de link Markdown, para conferir os endereços antes de aceitar
 * o item: o endereço vai até o primeiro espaço ou ")", então
 * "[x](javascript:alert(1))" também é conferido (e recusado).
 */
const ANY_LINK = /\[[^[\]\n]{1,200}\]\(([^\s)]{0,2000})/g;

const UNORDERED = /^[-*][ \t]+(.*)$/;
const ORDERED = /^\d{1,3}\.[ \t]+(.*)$/;

/**
 * Endereços dos links Markdown do texto. A busca descarta o item se algum
 * deles não estiver na lista permitida, inclusive os que não são https.
 */
export function markdownLinks(text: string): string[] {
  return [...text.matchAll(ANY_LINK)].map((match) => match[1] ?? "");
}

/** Ênfase sobre texto já escapado: o escape não produz "*", então as tags fecham. */
function emphasis(escaped: string): string {
  return escaped
    .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*\s][^*\n]*?)\*/g, "<em>$1</em>");
}

function inline(raw: string, prefixes: readonly string[]): string {
  let html = "";
  let last = 0;
  for (const match of raw.matchAll(LINK)) {
    const [whole, label = "", target = ""] = match;
    const href = allowedLink(target, prefixes);
    html += emphasis(escapeHtml(raw.slice(last, match.index)));
    html += href
      ? `<a href="${escapeHtml(href)}" rel="noopener noreferrer" target="_blank">${emphasis(escapeHtml(label))}</a>`
      : emphasis(escapeHtml(whole));
    last = match.index + whole.length;
  }
  return html + emphasis(escapeHtml(raw.slice(last)));
}

type Block = { kind: "p" | "ul" | "ol"; lines: string[] };

function kindOf(line: string): Block["kind"] {
  if (UNORDERED.test(line)) return "ul";
  if (ORDERED.test(line)) return "ol";
  return "p";
}

/** Converte o texto em HTML com as tags permitidas; links fora da lista ficam como texto. */
export function renderNewsMarkdown(text: string, prefixes: readonly string[]): string {
  const blocks: Block[] = [];
  let current: Block | undefined;
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (line === "") {
      current = undefined;
      continue;
    }
    const kind = kindOf(line);
    if (!current || current.kind !== kind) {
      current = { kind, lines: [] };
      blocks.push(current);
    }
    current.lines.push(line);
  }
  return blocks
    .map((block) => {
      if (block.kind === "p") {
        return `<p>${block.lines.map((line) => inline(line, prefixes)).join("\n")}</p>`;
      }
      const pattern = block.kind === "ul" ? UNORDERED : ORDERED;
      const items = block.lines.map(
        (line) => `<li>${inline(pattern.exec(line)?.[1] ?? "", prefixes)}</li>`,
      );
      return `<${block.kind}>${items.join("")}</${block.kind}>`;
    })
    .join("");
}
