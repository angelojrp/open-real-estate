// @ts-check
// Caminho automático da Hostinger: as chamadas à API pública
// (https://developers.hostinger.com), na ordem provada na issue #105.
//
// Regras (ADR-009, seção 4):
// - O wizard só instala num site que ele mesmo criou. Um endereço que já tem
//   site para a instalação, sem opção de sobrescrever.
// - Toda criação é precedida da leitura do estado e marcada no progresso
//   (siteRequested, dbRequested) antes da chamada. Só o que tem a marca é
//   desfeito.
// - O desfazer nunca apaga um site que não seja `addon`: o site principal da
//   conta (`main`) fica, mesmo quando foi o wizard que o criou. Apagar o site
//   principal de uma conta com um único site removeu a conta inteira.
// - Operações assíncronas são acompanhadas até terminar, sem reenviar a escrita.
import { ApiError } from "../../lib/api.js";
import { StepError } from "../../lib/automatic.js";
import {
  buildEnv,
  generateAuthSecret,
  generateDatabasePassword,
  generateInstallCode,
  generateMailboxPassword,
  randomString,
} from "../../lib/config.js";
import { compareTags } from "../../lib/releases.js";

export const API_ORIGIN = "https://developers.hostinger.com";

/** Sufixo dos endereços temporários gratuitos (certificado da própria plataforma). */
export const TEMP_SUFFIX = ".hostingersite.com";

/**
 * Planos com aplicações Node.js, pelo nome interno que a API devolve. A API
 * não diz se o plano tem Node.js: `unlimited` foi conferido na #105; Business e
 * Cloud são os planos de aplicações web do provedor.
 */
export const NODE_PLANS = /business|cloud|unlimited/i;

export const NODE_VERSION = 22;
const V1 = "/api/hosting/v1";
const LOWER_ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
// biome-ignore lint/suspicious/noControlCharactersInRegex: recusa justamente caracteres de controle.
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Pausas do acompanhamento (ms). Os testes trocam o sleep, não estes valores. */
export const POLL = {
  setup: 10_000,
  setupTries: 90,
  buildFirst: 3_000,
  buildMax: 20_000,
  buildTimeout: 20 * 60_000,
  ssl: 15_000,
  sslTries: 60,
};

/**
 * @typedef {import("../contract.js").Account} Account
 * @typedef {import("../contract.js").AutoContext} AutoContext
 * @typedef {import("../contract.js").AutoProgress} AutoProgress
 * @typedef {import("../contract.js").TargetInput} TargetInput
 * @typedef {import("../contract.js").Target} Target
 * @typedef {import("../contract.js").AutomaticStep} AutomaticStep
 * @typedef {import("../../lib/api.js").ApiClient} ApiClient
 */

/** @param {string} value */
const enc = (value) => encodeURIComponent(value);

/**
 * Nome do plano para exibir: "hostinger_business_v2" → "Business".
 * @param {string} name
 */
export function planLabel(name) {
  const words = name
    .replace(/^hostinger_/i, "")
    .replace(/_v\d+$/i, "")
    .split(/[_-]+/)
    .filter(Boolean);
  if (words.length === 0) return "Plano sem nome";
  return words
    .map(
      (/** @type {string} */ word) => word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join(" ");
}

/**
 * Lista paginada da API ({ data, meta }), até `pages` páginas de 100.
 * @param {ApiClient} client
 * @param {string} path
 */
async function listAll(client, path, pages = 10) {
  /** @type {any[]} */
  const items = [];
  const join = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= pages; page++) {
    const result = await client.get(`${path}${join}per_page=100&page=${page}`);
    const data = Array.isArray(result?.data) ? result.data : [];
    items.push(...data);
    const total = Number(result?.meta?.total ?? data.length);
    if (data.length === 0 || items.length >= total) break;
  }
  return items;
}

/**
 * Planos, domínios e sites da conta. A lista de domínios é opcional: sem ela,
 * o corretor digita o domínio.
 * @param {ApiClient} client
 * @returns {Promise<Account>}
 */
export async function readAccount(client) {
  const orders = await listAll(client, `${V1}/orders`);
  const plans = orders
    .filter((order) => order?.status === "active" && Number.isInteger(order.id))
    .map((order) => {
      const name = String(order.plan?.name ?? "");
      return { id: order.id, label: planLabel(name), compatible: NODE_PLANS.test(name) };
    });
  const sites = (await listAll(client, `${V1}/websites`))
    .filter((site) => typeof site?.domain === "string")
    .map((site) => ({ domain: site.domain.toLowerCase(), vhost: String(site.vhost_type ?? "") }));
  /** @type {string[]} */
  let domains = [];
  try {
    const portfolio = await client.get("/api/domains/v1/portfolio");
    domains = (Array.isArray(portfolio) ? portfolio : [])
      .filter((item) => item?.type === "domain" && item.status === "active")
      .map((item) => String(item.domain ?? "").toLowerCase())
      .filter(Boolean)
      .sort();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw error;
  }
  return { plans, sites, domains };
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Domínio digitado: minúsculas, sem esquema, barra, porta nem "www.".
 * @param {string} input
 * @returns {{ value: string, error?: string }}
 */
export function checkDomain(input) {
  const value = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  if (value === "") return { value, error: "Informe o domínio." };
  if (value.startsWith("www.")) {
    return { value, error: "Use o domínio sem www., como imobiliariaexemplo.com.br." };
  }
  const labels = value.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label)) || value.length > 253) {
    return { value, error: "Domínio inválido. Exemplo: imobiliariaexemplo.com.br" };
  }
  return { value };
}

/**
 * Confere a escolha de "Onde instalar". Recusa endereço que já tem site.
 * @param {Account} account
 * @param {TargetInput} input
 * @returns {{ target?: Target, errors: Partial<Record<keyof TargetInput, string>> }}
 */
export function checkTarget(account, input) {
  /** @type {Partial<Record<keyof TargetInput, string>>} */
  const errors = {};
  const plan = account.plans.find((item) => String(item.id) === input.orderId);
  if (!plan) errors.orderId = "Escolha o plano de hospedagem.";
  else if (!plan.compatible) {
    errors.orderId = "Esse plano não tem Node.js ou não foi conferido pelo assistente.";
  }
  const siteName = input.siteName.trim();
  if (siteName === "") errors.siteName = "Informe o nome do site.";
  else if (siteName.length > 120) errors.siteName = "Use até 120 caracteres.";
  else if (CONTROL.test(siteName)) errors.siteName = "O nome tem caracteres inválidos.";

  let domain = "";
  const mode = input.domainMode;
  if (mode === "own") {
    const checked = checkDomain(input.domain);
    domain = checked.value;
    if (checked.error) errors.domain = checked.error;
  } else if (mode === "sub") {
    const sub = input.subdomain.trim().toLowerCase();
    const parent = checkDomain(input.parent);
    if (!LABEL.test(sub) || sub === "www") {
      errors.subdomain = "Use letras, números e hífen, como imoveis.";
    } else if (parent.error) {
      errors.parent = parent.error;
    } else {
      domain = `${sub}.${parent.value}`;
    }
  } else if (mode !== "temp") {
    errors.domainMode = "Escolha o endereço do site.";
  }
  if (domain && account.sites.some((site) => site.domain === domain)) {
    const key = mode === "sub" ? "subdomain" : "domain";
    errors[key] =
      `${domain} já tem um site. O assistente não substitui sites existentes: escolha outro domínio ou use um subdomínio.`;
  }
  if (Object.values(errors).some(Boolean) || !plan) return { errors };
  return {
    errors,
    target: {
      orderId: plan.id,
      planLabel: plan.label,
      domainMode: /** @type {Target["domainMode"]} */ (mode),
      domain,
      siteName,
    },
  };
}

/**
 * Pasta do site onde a hospedagem clona a branch com o ZIP. Cada clone vai
 * para uma pasta nova: numa pasta já clonada, a hospedagem faz `git pull`, que
 * falha depois que o release.yml regrava a branch com um commit órfão (#118).
 * @param {string} tag
 * @param {string} [suffix]
 */
export function releaseDir(tag, suffix = randomString(6, LOWER_ALNUM)) {
  return `ore-release-${tag}-${suffix}`;
}

/** @param {AutoProgress} p */
function sitePath(p) {
  return `${V1}/accounts/${enc(p.username)}/websites/${enc(p.domain)}`;
}

/** @param {AutoProgress} p */
export function mediaDir(p) {
  const base = p.rootDir.endsWith("/public_html")
    ? p.rootDir.slice(0, -"/public_html".length)
    : `/home/${p.username}/domains/${p.domain}`;
  return `${base}/storage/media`;
}

/**
 * O site do domínio, se existir (a busca da API é por trecho: confere o exato).
 * @param {ApiClient} client
 * @param {string} domain
 */
async function findSite(client, domain) {
  const result = await client.get(`${V1}/websites?domain=${enc(domain)}&per_page=100`);
  const list = Array.isArray(result?.data) ? result.data : [];
  return (
    list.find((/** @type {any} */ site) => String(site?.domain ?? "").toLowerCase() === domain) ??
    null
  );
}

/**
 * @param {ApiClient} client
 * @param {AutoProgress} p
 */
async function findDatabase(client, p) {
  const result = await client.get(
    `${V1}/accounts/${enc(p.username)}/databases?search=${enc(p.dbName)}&per_page=100`,
  );
  const list = Array.isArray(result?.data) ? result.data : [];
  return list.find((/** @type {any} */ db) => db?.name === p.dbName) ?? null;
}

/** @param {unknown} text */
function stripAnsi(text) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: remove as cores do log do build.
  return String(text ?? "").replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
}

/** Entidades que a análise do build usa. */
const ENTITIES = /** @type {Record<string, string>} */ ({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: " ",
});

/**
 * Texto simples a partir do HTML da análise do build: o registro técnico é
 * texto, e o HTML nunca é interpretado na página.
 * @param {string} html
 */
export function htmlToText(html) {
  return stripAnsi(html)
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|ul|ol|h\d)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ENTITIES[name] ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/**
 * Registra um texto de várias linhas com um rótulo na primeira.
 * @param {AutoContext} ctx
 * @param {string} label
 * @param {string} text
 */
function logText(ctx, label, text) {
  text.split("\n").forEach((line, index) => {
    ctx.log(index === 0 ? `    ${label}: ${line}` : `      ${line}`);
  });
}

// ── Etapas ────────────────────────────────────────────────────────────────

/** @type {AutomaticStep} */
const site = {
  id: "site",
  title: "Criar o site",
  plan: (p) =>
    p.domainMode === "temp"
      ? "Um site novo num endereço temporário gratuito"
      : `Um site novo em ${p.domain}`,
  async run(ctx) {
    const { client, progress: p } = ctx;
    if (!p.domain) {
      // Gerado antes da criação: se a página fechar, a retomada usa o mesmo
      // endereço e não cria um segundo site.
      const free = await client.post(`${V1}/domains/free-subdomains`);
      if (typeof free?.domain !== "string" || !free.domain.endsWith(TEMP_SUFFIX)) {
        throw new StepError("A hospedagem não gerou o endereço temporário.");
      }
      p.domain = free.domain.toLowerCase();
      ctx.save();
      ctx.log(`    endereço temporário: ${p.domain}`);
    }
    let existing = await findSite(client, p.domain);
    if (existing && !p.siteRequested) {
      throw new StepError(`${p.domain} já tem um site.`, {
        hint: "O assistente não substitui sites existentes. Volte e escolha outro endereço.",
        retry: false,
      });
    }
    if (!existing) {
      p.siteRequested = true;
      ctx.save();
      /** @type {any} */
      let setup;
      try {
        setup = await client.post(`${V1}/orders/${p.orderId}/onboardings`, { domain: p.domain });
      } catch (error) {
        // Endereço recusado (por exemplo, subdomínio com mais de um nível): nada
        // foi criado, e repetir não adianta.
        if (
          error instanceof ApiError &&
          error.status === 422 &&
          !(await findSite(client, p.domain))
        ) {
          p.siteRequested = false;
          ctx.save();
          throw new StepError(`A hospedagem recusou o endereço ${p.domain}. ${error.message}`, {
            hint: "Volte e escolha outro endereço. Nada foi criado na conta.",
            retry: false,
          });
        }
        throw error;
      }
      if (typeof setup?.username === "string") p.username = setup.username;
      ctx.save();
      ctx.log(`    criação pedida: ${p.domain}`);
    }
    for (let attempt = 0; ; attempt++) {
      const setups = await client.get(`${V1}/onboardings?domain=${enc(p.domain)}`);
      const setup = (Array.isArray(setups) ? setups : []).find(
        (item) => String(item?.domain ?? "").toLowerCase() === p.domain,
      );
      if (setup?.status === "failed") {
        throw new StepError("A hospedagem não conseguiu criar o site.", {
          hint: setup.error?.message ?? "Confira o espaço e o limite de sites do plano.",
        });
      }
      if (typeof setup?.username === "string") p.username = setup.username;
      existing = await findSite(client, p.domain);
      // Sem registro da criação (mais de 24 h), o site listado já está pronto.
      if (existing && (!setup || setup.status === "completed")) break;
      if (attempt >= POLL.setupTries) {
        throw new StepError("A criação do site está demorando mais que o normal.", {
          hint: "Espere alguns minutos e tente de novo: o assistente continua de onde parou.",
        });
      }
      await ctx.sleep(POLL.setup);
    }
    p.username = String(existing.username ?? p.username);
    p.rootDir = String(existing.root_directory ?? "");
    p.siteVhost = String(existing.vhost_type ?? "");
    if (!p.username) throw new StepError("A hospedagem não informou a conta do site.");
    ctx.save();
    return p.domain;
  },
  async undo(ctx) {
    const { client, progress: p } = ctx;
    if (!p.siteRequested || !p.domain) return "";
    const existing = await findSite(client, p.domain);
    if (!existing) return `O site ${p.domain} não existe mais.`;
    // Nunca apagar o site principal: numa conta com um site só, isso remove a conta.
    if (existing.vhost_type !== "addon") {
      return `O site ${p.domain} ficou na conta: ele é o site principal da hospedagem, e o assistente nunca apaga o site principal. Se quiser removê-lo, use o hPanel, em Sites.`;
    }
    await client.del(`${V1}/websites/${enc(p.domain)}`);
    return `Site ${p.domain} removido (a remoção termina em alguns minutos).`;
  },
};

/** @type {AutomaticStep} */
const database = {
  id: "database",
  title: "Criar o banco de dados",
  plan: () => "Um banco de dados MySQL só para o site, com usuário e senha próprios",
  async run(ctx) {
    const { client, progress: p, secrets } = ctx;
    if (!p.dbName) {
      p.dbName = `${p.username}_ore${randomString(5, LOWER_ALNUM)}`;
      ctx.save();
    }
    const existing = await findDatabase(client, p);
    if (existing && !p.dbRequested) {
      // Nome sorteado que já existe: sorteia outro na próxima tentativa.
      p.dbName = "";
      ctx.save();
      throw new StepError("Já existe um banco com o nome sorteado.", {
        hint: "Tente de novo: o assistente sorteia outro nome.",
      });
    }
    if (!existing) {
      secrets.dbPassword = generateDatabasePassword();
      p.dbRequested = true;
      ctx.save();
      try {
        await client.post(`${V1}/accounts/${enc(p.username)}/databases`, {
          name: p.dbName,
          user: p.dbName,
          password: secrets.dbPassword,
          website_domain: p.domain,
        });
      } catch (error) {
        throw passwordRefused(error) ?? error;
      }
      if (!(await findDatabase(client, p))) {
        throw new StepError(`O banco ${p.dbName} não apareceu na lista da conta.`);
      }
    }
    return p.dbName;
  },
  async undo(ctx) {
    const { client, progress: p } = ctx;
    if (!p.dbRequested || !p.dbName || !p.username) return "";
    if (!(await findDatabase(client, p))) return `O banco ${p.dbName} não existe mais.`;
    await client.del(`${V1}/accounts/${enc(p.username)}/databases/${enc(p.dbName)}`);
    return `Banco ${p.dbName} removido.`;
  },
};

/**
 * Converte o 422 de senha recusada numa orientação em português. A nova
 * tentativa gera outra senha. Devolve `null` para qualquer outro erro.
 * @param {unknown} error
 */
function passwordRefused(error) {
  if (error instanceof ApiError && error.status === 422 && /password|senha/i.test(error.message)) {
    return new StepError("A hospedagem recusou a senha gerada para o banco.", {
      hint: "Tente de novo: o assistente gera outra senha.",
    });
  }
  return null;
}

// ── E-mail de envio (#120) ────────────────────────────────────────────────

const MAIL = "/api/mail/v1";

/**
 * Servidor de envio das caixas do provedor. A API de e-mail não informa o
 * servidor nem a porta: ficam fixos aqui. Porta 465 (TLS desde a conexão),
 * com o remetente igual ao usuário da caixa.
 */
export const MAIL_SMTP = { host: "smtp.hostinger.com", port: "465" };

/** Nome preferido da caixa; se já existir, o assistente sorteia outro. */
export const MAIL_LOCAL_PART = "painel";

/**
 * Motivos para a caixa não ser criada (`mailSkip` no progresso).
 * - `temp`: endereço temporário, sem e-mail.
 * - `none`: o domínio não tem pedido de e-mail na conta.
 * - `pending`: o pedido existe, mas o e-mail ainda não foi ativado.
 * - `suspended`: o e-mail do domínio está suspenso.
 * - `refused`: a API recusou ler ou criar a caixa (permissão, limite de caixas).
 */
const MAIL_SKIP_REASONS = ["temp", "none", "pending", "suspended", "refused"];

/**
 * Erro que não muda com uma nova tentativa: sem permissão, pedido
 * inexistente, dados recusados ou nome já usado.
 * @param {unknown} error
 */
function isPermanent(error) {
  return error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status);
}

/**
 * Pedido de e-mail do site: o do próprio domínio ou, num subdomínio, o do
 * domínio pai. Prefere o ativo e, entre eles, o domínio mais específico.
 * @param {any[]} orders
 * @param {string} domain
 */
export function mailOrderFor(orders, domain) {
  /** @param {any} order */
  const name = (order) => String(order?.domain?.name ?? "").toLowerCase();
  const matching = orders
    .filter((order) => order?.id != null && name(order))
    .filter((order) => domain === name(order) || domain.endsWith(`.${name(order)}`))
    .sort((a, b) => name(b).length - name(a).length);
  return matching.find((order) => order.status === "active") ?? matching[0] ?? null;
}

/**
 * Limite de envio da API (`mensagens/segundos`) em texto: "100/3600" →
 * "100 mensagens por hora". Vazio quando o formato é outro.
 * @param {unknown} value
 */
export function formatRate(value) {
  const match = String(value ?? "").match(/^\s*(\d+)\s*\/\s*(\d+)\s*$/);
  if (!match) return "";
  const count = Number(match[1]);
  const seconds = Number(match[2]);
  if (seconds === 0) return "";
  const unit =
    /** @type {Record<number, string>} */ ({
      60: "por minuto",
      3600: "por hora",
      86400: "por dia",
    })[seconds] ?? `a cada ${seconds} segundos`;
  return `${count} ${count === 1 ? "mensagem" : "mensagens"} ${unit}`;
}

/**
 * A caixa do endereço, se existir (a busca da API é por trecho: confere o exato).
 * @param {ApiClient} client
 * @param {string} orderId
 * @param {string} address
 */
async function findMailbox(client, orderId, address) {
  const list = await listAll(
    client,
    `${MAIL}/orders/${enc(orderId)}/mailboxes?search=${enc(address)}`,
  );
  return (
    list.find((/** @type {any} */ box) => String(box?.address ?? "").toLowerCase() === address) ??
    null
  );
}

/**
 * Pula a etapa sem falhar: a instalação segue sem SMTP, como antes da #120.
 * @param {AutoContext} ctx
 * @param {string} reason um de MAIL_SKIP_REASONS
 * @param {string} detail o que vai para o registro técnico
 */
function skipMail(ctx, reason, detail) {
  const p = ctx.progress;
  p.mailSkip = reason;
  p.mailRequested = false;
  p.mailAddress = "";
  p.mailboxId = "";
  ctx.secrets.smtpPassword = "";
  ctx.save();
  ctx.log(`    ${detail}`);
  return "pulada: o site fica sem e-mail de envio por enquanto";
}

/**
 * Cria a caixa `painel@` (ou outro nome livre) no pedido de e-mail.
 * @param {AutoContext} ctx
 */
async function createMailbox(ctx) {
  const { client, progress: p, secrets } = ctx;
  const existing = (await listAll(client, `${MAIL}/orders/${enc(p.mailOrderId)}/mailboxes`)).map(
    (/** @type {any} */ box) => String(box?.address ?? "").toLowerCase(),
  );
  const at = `@${p.mailAddress.split("@")[1] ?? ""}`;
  let local = MAIL_LOCAL_PART;
  while (existing.includes(`${local}${at}`)) {
    local = `${MAIL_LOCAL_PART}-${randomString(4, LOWER_ALNUM)}`;
  }
  p.mailAddress = `${local}${at}`;
  secrets.smtpPassword = generateMailboxPassword();
  // Marca antes de pedir: se a página fechar, a retomada acha a caixa pelo endereço.
  p.mailRequested = true;
  ctx.save();
  /** @type {any} */
  let created;
  try {
    created = await client.post(`${MAIL}/orders/${enc(p.mailOrderId)}/mailboxes`, {
      local_part: local,
      password: secrets.smtpPassword,
    });
  } catch (error) {
    if (!isPermanent(error)) throw error;
    // Recusa definitiva: nada foi criado pelo assistente. A marca sai antes de
    // qualquer outra chamada, para uma nova tentativa nunca tomar como sua a
    // caixa de outra pessoa com o mesmo endereço.
    p.mailRequested = false;
    p.mailboxId = "";
    ctx.save();
    if (error instanceof ApiError && error.status === 409) {
      // Outra caixa tomou o nome depois da leitura: a nova tentativa escolhe outro.
      throw new StepError(`A caixa ${p.mailAddress} já existe.`, {
        hint: "Tente de novo: o assistente escolhe outro nome e nunca usa uma caixa que já existia.",
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    return skipMail(ctx, "refused", `a hospedagem recusou criar ${p.mailAddress}: ${message}`);
  }
  p.mailboxId = String(created?.id ?? "");
  if (!p.mailboxId) {
    const found = await findMailbox(client, p.mailOrderId, p.mailAddress);
    p.mailboxId = String(found?.id ?? "");
  }
  if (!p.mailboxId)
    throw new StepError(`A caixa ${p.mailAddress} não apareceu na lista do e-mail.`);
  ctx.save();
  ctx.log(`    caixa criada: ${p.mailAddress}`);
}

/** @type {AutomaticStep} */
const email = {
  id: "email",
  title: "Criar o e-mail de envio",
  plan: (p) =>
    p.domainMode === "temp"
      ? "Sem e-mail de envio: o endereço temporário não tem e-mail (você configura depois, no painel do site)"
      : `A caixa ${MAIL_LOCAL_PART}@ para o e-mail de envio, se o domínio tiver e-mail ativo na hospedagem`,
  // A senha da caixa não fica salva: numa página nova, a etapa troca a senha.
  needsRerun: (ctx) => Boolean(ctx.progress.mailboxId) && !ctx.secrets.smtpPassword,
  async run(ctx) {
    const { client, progress: p, secrets } = ctx;
    if (p.domainMode === "temp" || p.domain.endsWith(TEMP_SUFFIX)) {
      return skipMail(ctx, "temp", "endereço temporário: sem e-mail de envio");
    }

    if (p.mailRequested && p.mailAddress && !p.mailboxId) {
      // Pedido feito numa página que fechou antes da resposta: a caixa, se
      // apareceu, é a que o assistente pediu (o nome foi escolhido livre).
      const found = await findMailbox(client, p.mailOrderId, p.mailAddress);
      p.mailboxId = String(found?.id ?? "");
      p.mailRequested = Boolean(found);
      ctx.save();
    }

    if (p.mailRequested && p.mailboxId) {
      // Caixa criada antes (retomada ou "Conectar de novo"): troca a senha.
      const found = await findMailbox(client, p.mailOrderId, p.mailAddress);
      // Mesmo endereço com outro id: a caixa do assistente saiu e outra tomou o nome.
      if (found && String(found.id) === p.mailboxId) {
        if (!secrets.smtpPassword) {
          // Só vale depois que a hospedagem aceitar, como a senha do banco.
          const password = generateMailboxPassword();
          await client.patch(`${MAIL}/mailboxes/${enc(p.mailboxId)}/password`, { password });
          secrets.smtpPassword = password;
          ctx.log("    senha da caixa trocada por uma nova, gerada no navegador");
        }
        return p.mailAddress;
      }
      ctx.log(`    a caixa ${p.mailAddress} não existe mais; o assistente cria outra`);
      p.mailRequested = false;
      p.mailboxId = "";
      ctx.save();
    }

    /** @type {any[]} */
    let orders;
    try {
      orders = await listAll(client, `${MAIL}/orders`);
    } catch (error) {
      if (!isPermanent(error)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return skipMail(ctx, "refused", `não foi possível ler o e-mail da conta: ${message}`);
    }
    const order = mailOrderFor(orders, p.domain);
    if (!order) return skipMail(ctx, "none", `${p.domain} não tem e-mail na hospedagem`);
    const orderDomain = String(order.domain.name).toLowerCase();
    p.mailOrderId = String(order.id);
    if (order.status !== "active") {
      const reason = order.status === "suspended" ? "suspended" : "pending";
      return skipMail(ctx, reason, `o e-mail de ${orderDomain} está ${order.status}`);
    }
    p.mailAddress = `${MAIL_LOCAL_PART}@${orderDomain}`;
    p.mailSkip = "";
    ctx.save();

    try {
      const skipped = await createMailbox(ctx);
      if (skipped) return skipped;
    } catch (error) {
      if (!isPermanent(error)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return skipMail(ctx, "refused", `não foi possível criar a caixa: ${message}`);
    }

    try {
      const plan = await client.get(`${MAIL}/orders/${enc(p.mailOrderId)}/plan`);
      p.mailLimit = formatRate(plan?.mailbox?.rate_limit_outbound);
      ctx.save();
      if (p.mailLimit) ctx.log(`    limite de envio do plano: ${p.mailLimit}`);
    } catch {
      // O limite é só informativo.
    }
    return p.mailLimit ? `${p.mailAddress}, até ${p.mailLimit}` : p.mailAddress;
  },
  async undo(ctx) {
    const { client, progress: p } = ctx;
    if (!p.mailRequested || !p.mailAddress || !p.mailOrderId) return "";
    const found = await findMailbox(client, p.mailOrderId, p.mailAddress);
    if (!found) return `A caixa ${p.mailAddress} não existe mais.`;
    // Só a caixa com o id que o assistente recebeu ao criar.
    if (p.mailboxId && String(found.id) !== p.mailboxId) {
      return `A caixa ${p.mailAddress} ficou na conta: ela não é a que o assistente criou.`;
    }
    await client.del(`${MAIL}/mailboxes/${enc(String(found.id))}`);
    return `Caixa de e-mail ${p.mailAddress} removida (o painel da hospedagem ainda consegue recuperá-la por um tempo).`;
  },
};

/**
 * Avisos da tela "Pronto" sobre o e-mail de envio.
 * @param {AutoProgress} p
 */
export function notes(p) {
  const later =
    "Depois, configure a caixa no seu site, em **Painel › E-mail de envio**, com o servidor `smtp.hostinger.com`, porta `465`.";
  if (p.mailboxId && !p.mailSkip) {
    const limit = p.mailLimit ? ` O plano de e-mail envia até ${p.mailLimit}.` : "";
    return [
      `E-mail de envio: a caixa **${p.mailAddress}** foi criada e configurada no site. O /instalar mostra o e-mail de envio pronto.${limit}`,
    ];
  }
  /** @type {Record<string, string>} */
  const texts = {
    temp: `O endereço temporário não tem e-mail, então o site ficou sem e-mail de envio (o link de acesso e a recuperação por e-mail). Quando usar um domínio próprio, crie uma caixa no hPanel, em **E-mails**. ${later}`,
    none: `O domínio ${p.domain} não tem e-mail na hospedagem, então o site ficou sem e-mail de envio (o link de acesso e a recuperação por e-mail). Para ter, ative o e-mail do domínio no hPanel, em **E-mails**, e crie uma caixa como \`painel@\`. ${later}`,
    pending: `O e-mail do domínio ainda não foi ativado, então o site ficou sem e-mail de envio. Termine a ativação no hPanel, em **E-mails**, e crie uma caixa como \`painel@\`. ${later}`,
    suspended: `O e-mail do domínio está suspenso na hospedagem, então o site ficou sem e-mail de envio. Confira a situação no hPanel, em **E-mails**. ${later}`,
    refused: `O assistente não conseguiu criar a caixa de e-mail (o motivo está no registro técnico), então o site ficou sem e-mail de envio. Crie uma caixa no hPanel, em **E-mails**. ${later}`,
  };
  return MAIL_SKIP_REASONS.includes(p.mailSkip) ? [texts[p.mailSkip] ?? ""] : [];
}

/**
 * Variáveis da aplicação. A troca é total e a leitura vem mascarada: o
 * conjunto inteiro sai daqui, com os segredos da memória.
 * @param {AutoContext} ctx
 */
export function automaticEnv(ctx) {
  const { progress: p, secrets } = ctx;
  // SMTP só com a caixa criada pelo assistente e a senha desta página.
  const mail = Boolean(p.mailboxId && p.mailAddress && secrets.smtpPassword && !p.mailSkip);
  const entries = buildEnv(
    {
      baseUrl: `https://${p.domain}`,
      dbHost: "127.0.0.1",
      dbPort: "3306",
      dbName: p.dbName,
      dbUser: p.dbName,
      dbPassword: secrets.dbPassword,
      mediaDir: mediaDir(p),
      emailSkipped: !mail,
      smtpHost: mail ? MAIL_SMTP.host : "",
      smtpPort: MAIL_SMTP.port,
      smtpUser: mail ? p.mailAddress : "",
      smtpPassword: mail ? secrets.smtpPassword : "",
      smtpFrom: mail ? p.mailAddress : "",
    },
    { authSecret: secrets.authSecret, installCode: secrets.installCode },
    "automatic",
  );
  entries.push({ name: "SITE_NAME", value: p.siteName, secret: false });
  return entries;
}

/** @type {AutomaticStep} */
const config = {
  id: "config",
  title: "Gravar as configurações",
  plan: () =>
    "As configurações do site, com as senhas do banco e do e-mail e as chaves secretas geradas aqui, no seu navegador",
  // Os segredos não ficam salvos: numa página nova, a etapa grava outros.
  needsRerun: (ctx) => !ctx.secrets.dbPassword || !ctx.secrets.installCode,
  async run(ctx) {
    const { client, progress: p, secrets } = ctx;
    if (!secrets.dbPassword) {
      // Banco criado numa página anterior: troca a senha por uma nova, gerada aqui.
      if (!p.dbRequested) throw new StepError("O banco não foi criado por este assistente.");
      // Só vale depois que a hospedagem aceitar: se a troca falhar, a próxima
      // tentativa troca de novo, em vez de gravar uma senha que o banco não tem.
      const password = generateDatabasePassword();
      try {
        await client.patch(
          `${V1}/accounts/${enc(p.username)}/databases/${enc(p.dbName)}/change-password`,
          { password },
        );
      } catch (error) {
        throw passwordRefused(error) ?? error;
      }
      secrets.dbPassword = password;
      ctx.log("    senha do banco trocada por uma nova, gerada no navegador");
    }
    if (!secrets.authSecret || !secrets.installCode) {
      secrets.authSecret = generateAuthSecret();
      secrets.installCode = generateInstallCode();
    }
    const entries = automaticEnv(ctx);
    await client.put(`${sitePath(p)}/nodejs/builds/settings/env`, {
      env_vars: entries.map((entry) => ({ key: entry.name, value: entry.value })),
    });
    return entries.map((entry) => entry.name).join(", ");
  },
  async undo(ctx) {
    const { client, progress: p } = ctx;
    if (!p.siteRequested || !p.username) return "";
    if (!(await findSite(client, p.domain))) return "";
    await client.put(`${sitePath(p)}/nodejs/builds/settings/env`, { env_vars: [] });
    return "Configurações do site apagadas.";
  },
};

/** Opções do build da instalação; a atualização copia as do último build concluído. */
export const BUILD_OPTIONS = {
  node_version: NODE_VERSION,
  app_type: "fastify",
  root_directory: ".",
  output_directory: "dist",
  build_script: "build",
  entry_file: "dist/server.js",
  package_manager: "npm",
};

/**
 * Clona a branch pública com o ZIP numa pasta nova do site e inicia o build
 * desse ZIP. A hospedagem clona: o navegador não consegue enviar o arquivo
 * (CORS do servidor de arquivos, #105). Devolve o estado inicial do build.
 * @param {AutoContext} ctx
 * @param {typeof BUILD_OPTIONS} options
 * @param {string} message rótulo do deploy no histórico da hospedagem
 */
async function cloneAndBuild(ctx, options, message) {
  const { client, progress: p } = ctx;
  const directory = releaseDir(p.tag);
  const cloned = await client.post(`${sitePath(p)}/git/repositories/deploy`, {
    repository_url: `https://github.com/${p.repository}.git`,
    branch: p.dist,
    directory,
  });
  for (const line of stripAnsi(cloned?.output).trim().split("\n").slice(-5)) {
    if (line) ctx.log(`    ${line}`);
  }
  if (!cloned?.is_success) {
    throw new StepError("A hospedagem não conseguiu baixar a versão.", {
      hint: "Costuma ser instabilidade passageira. Tente de novo em alguns minutos.",
    });
  }
  return startBuild(ctx, options, `${directory}/open-real-estate-${p.tag}.zip`, message);
}

/**
 * Inicia o build de um ZIP que já está no site (`archive`, relativo à pasta do
 * site) e guarda o build no progresso. Devolve o estado inicial.
 * @param {AutoContext} ctx
 * @param {typeof BUILD_OPTIONS} options
 * @param {string} archive
 * @param {string} message rótulo do deploy no histórico da hospedagem
 */
async function startBuild(ctx, options, archive, message) {
  const { client, progress: p } = ctx;
  const build = await client.post(`${sitePath(p)}/nodejs/builds`, {
    ...options,
    source_type: "archive",
    source_options: { archive_path: archive, message },
  });
  if (typeof build?.uuid !== "string") throw new StepError("A hospedagem não iniciou o build.");
  p.buildUuid = build.uuid;
  ctx.save();
  return String(build.state ?? "pending");
}

/**
 * Acompanha o build de `progress.buildUuid` até terminar. Um build que falha
 * é esquecido: a próxima tentativa clona e monta de novo.
 * @param {AutoContext} ctx
 * @param {string} state estado já conhecido do build
 * @param {string} hint o que fazer se o build falhar
 */
async function followBuild(ctx, state, hint) {
  const { client, progress: p } = ctx;
  let line = 0;
  let wait = POLL.buildFirst;
  let waited = 0;
  while (state === "pending" || state === "running") {
    if (waited > POLL.buildTimeout) {
      throw new StepError("O build está demorando mais que o normal.", {
        hint: "Tente de novo em alguns minutos: o assistente acompanha o mesmo build.",
      });
    }
    await ctx.sleep(wait);
    waited += wait;
    wait = Math.min(Math.round(wait * 1.5), POLL.buildMax);
    const build = await client.get(`${sitePath(p)}/nodejs/builds/${enc(p.buildUuid)}`);
    state = String(build?.state ?? "");
    line = await readBuildLog(ctx, line);
  }
  if (state === "completed") return;
  try {
    const analysis = await client.get(`${sitePath(p)}/nodejs/builds/${enc(p.buildUuid)}/analysis`);
    if (typeof analysis?.analysis === "string") {
      logText(ctx, "análise da hospedagem", htmlToText(analysis.analysis));
      if (typeof analysis.solution === "string") {
        logText(ctx, "sugestão", htmlToText(analysis.solution));
      }
    }
  } catch {
    // A análise é opcional (limite de 5 por minuto): o log já está no registro.
  }
  // Build terminado sem sucesso: a próxima tentativa clona e monta de novo,
  // e uma retomada pode passar para a versão publicada no momento.
  p.buildUuid = "";
  ctx.save();
  throw new StepError("A montagem do site (build) falhou.", { hint });
}

/**
 * Estado do build em andamento no progresso, se houver.
 * @param {AutoContext} ctx
 */
async function currentBuildState(ctx) {
  const p = ctx.progress;
  if (!p.buildUuid) return "";
  const build = await ctx.client.get(`${sitePath(p)}/nodejs/builds/${enc(p.buildUuid)}`);
  return String(build?.state ?? "");
}

/** @type {AutomaticStep} */
const deploy = {
  id: "deploy",
  title: "Enviar a versão e montar o site",
  plan: (p) => `A versão ${p.tag}, montada (build) na própria hospedagem`,
  async run(ctx) {
    const p = ctx.progress;
    if (!p.tag || !p.dist || !p.repository) {
      throw new StepError("A versão para instalar não está definida.", { retry: false });
    }
    let state = await currentBuildState(ctx);
    if (state === "completed") return `${p.tag} montada`;
    if (state !== "pending" && state !== "running") {
      state = await cloneAndBuild(
        ctx,
        BUILD_OPTIONS,
        `Open Real Estate ${p.tag} (assistente de instalação)`,
      );
    }
    await followBuild(
      ctx,
      state,
      "Veja o registro técnico. Tente de novo; se repetir, baixe o registro e peça ajuda no projeto.",
    );
    return `${p.tag} montada`;
  },
};

/**
 * Acrescenta ao registro as linhas novas do log do build.
 * @param {AutoContext} ctx
 * @param {number} from
 */
async function readBuildLog(ctx, from) {
  const p = ctx.progress;
  try {
    const result = await ctx.client.get(
      `${sitePath(p)}/nodejs/builds/${enc(p.buildUuid)}/logs?from_line=${from}`,
    );
    const text = stripAnsi(result?.logs).replace(/\n+$/, "");
    if (text) for (const line of text.split("\n")) ctx.log(`    ${line}`);
    return from + Number(result?.lines ?? 0);
  } catch {
    // O log é só informativo: o estado do build decide.
    return from;
  }
}

/** @type {AutomaticStep} */
const ssl = {
  id: "ssl",
  title: "Ativar o https",
  plan: (p) =>
    p.domainMode === "temp"
      ? "O https do endereço temporário, que já vem com certificado"
      : "O certificado de segurança (https), gratuito",
  async run(ctx) {
    const { client, progress: p } = ctx;
    let requested = false;
    for (let attempt = 0; ; attempt++) {
      const status = await client.get(`${sitePath(p)}/ssl/status`);
      const value = String(status?.status ?? "");
      if (value === "active") return "https ativo";
      const temporary = p.domain.endsWith(TEMP_SUFFIX);
      const installing = value === "installing" || value === "waiting_for_retry";
      // No endereço temporário o assistente não pede o certificado: "failed" já é o resultado.
      if ((value === "failed" && (requested || temporary)) || attempt >= POLL.sslTries) {
        const reason = status?.last_error ? ` Motivo informado: ${status.last_error}` : "";
        throw new StepError("O certificado de segurança não foi emitido.", {
          hint: temporary
            ? `O endereço temporário usa o certificado da hospedagem. Tente de novo daqui a alguns minutos.${reason}`
            : `Confira se o domínio aponta para a hospedagem (DNS); a mudança pode levar algumas horas. Depois, tente de novo.${reason}`,
        });
      }
      // O endereço temporário usa o certificado da plataforma: só espera.
      if (!temporary && !installing && !requested) {
        await client.post(`${sitePath(p)}/ssl/setup`);
        requested = true;
        ctx.log("    certificado pedido");
      }
      await ctx.sleep(POLL.ssl);
    }
  },
};

/**
 * Aviso que a hospedagem registra como ERROR quando a aplicação demora mais de
 * 3 s para chamar listen(). Na primeira inicialização (banco e migrações) isso
 * acontece e a aplicação sobe logo depois: não é falha (#118).
 */
const STARTUP_WARNING = /did not call listen\(\) within \d+ seconds/i;

/** @type {AutomaticStep} */
const check = {
  id: "check",
  title: "Conferir se o site inicia",
  plan: () => "A conferência do log da aplicação depois da instalação",
  async run(ctx) {
    const { client, progress: p } = ctx;
    /** @type {any} */
    let result;
    try {
      result = await client.get(`${sitePath(p)}/nodejs/runtime-logs?period=1h&limit=200`);
    } catch {
      ctx.log("    não foi possível ler o log da aplicação; o /instalar mostra o diagnóstico");
      return "o /instalar mostra o diagnóstico";
    }
    // Erros desde o último deploy e, numa nova tentativa, só os registrados
    // depois dos que já foram mostrados: o log guarda os antigos.
    const since = Date.parse(String(result?.last_deployed_at ?? "")) || 0;
    const after = Date.parse(p.checkAfter) || 0;
    /** @type {{ time: number, message: string }[]} */
    const errors = [];
    for (const entry of Array.isArray(result?.logs) ? result.logs : []) {
      const time = Date.parse(String(entry?.timestamp ?? "")) || 0;
      if (String(entry?.level ?? "").toUpperCase() !== "ERROR" || time < since || time <= after) {
        continue;
      }
      const message = stripAnsi(entry?.message);
      if (STARTUP_WARNING.test(message)) {
        ctx.log(`    aviso da hospedagem (a aplicação demorou a iniciar): ${message}`);
      } else {
        errors.push({ time, message });
      }
    }
    if (errors.length > 0) {
      for (const entry of errors.slice(-5)) ctx.log(`    ${entry.message}`);
      p.checkAfter = new Date(Math.max(...errors.map((entry) => entry.time))).toISOString();
      ctx.save();
      throw new StepError("A aplicação registrou erro ao iniciar.", {
        hint: "Veja o registro técnico. Tente de novo; se repetir, abra o /instalar do site para o diagnóstico ou peça ajuda no projeto.",
      });
    }
    return "sem erros no log";
  },
};

/** Etapas na ordem de execução; o desfazer usa a ordem inversa. */
export const steps = [site, database, email, config, deploy, ssl, check];

/**
 * Detalhes técnicos da tela "Revisar" (sem segredos).
 * @param {AutoProgress} p
 */
export function details(p) {
  const domain = p.domainMode === "temp" ? "(endereço temporário, gerado na instalação)" : p.domain;
  return [
    `site          ${domain}, Node.js ${NODE_VERSION}, build "build", entrada dist/server.js`,
    `plano         ${p.planLabel} (pedido ${p.orderId})`,
    "banco         <conta>_ore + 5 letras, usuário com o mesmo nome, host 127.0.0.1",
    "MEDIA_DIR     pasta storage/media do domínio, fora de public_html",
    p.domainMode === "temp"
      ? "e-mail        sem caixa de envio (o endereço temporário não tem e-mail)"
      : `e-mail        caixa ${MAIL_LOCAL_PART}@ no e-mail ativo do domínio, se houver; SMTP ${MAIL_SMTP.host}:${MAIL_SMTP.port}, remetente igual à caixa`,
    "variáveis     BASE_URL, DATABASE_URL, MEDIA_DIR, SITE_NAME, MIGRATE_ON_START, AUTH_SECRET, INSTALL_CODE, INSTALL_METHOD e, com a caixa, SMTP_* (senhas e chaves geradas no navegador)",
    `origem        open-real-estate-${p.tag}.zip (release oficial), clonado da branch ${p.dist} de github.com/${p.repository}`,
  ];
}

// ── Atualização de um site já instalado (#133) ─────────────────────────────
//
// Só a versão muda: o banco, as variáveis, as fotos e o e-mail ficam como
// estão, e o modo automático só aceita versões sem migração nem configuração
// (lib/releases.js). A hospedagem troca a versão no ar só depois de um build
// concluído; até lá, e se o build falhar, o site continua na anterior. Nada é
// apagado: a pasta clonada da versão anterior fica no site, para voltar atrás.

/** ZIP da release, como o build o registra: `<pasta>/open-real-estate-vX.Y.Z.zip`. */
const RELEASE_ZIP = /(?:^|\/)open-real-estate-(v\d+\.\d+\.\d+)\.zip$/;

/** Tipos de site que nunca são uma aplicação Node.js. */
const NOT_NODE = ["wordpress", "builder", "horizons"];

/**
 * Versão do ZIP de um build; vazia quando o nome não segue o da release.
 * @param {unknown} path
 */
export function versionFromArchive(path) {
  return String(path ?? "").match(RELEASE_ZIP)?.[1] ?? "";
}

/**
 * Builds Node.js do site. Um site sem aplicação Node.js não tem builds.
 * @param {ApiClient} client
 * @param {string} username
 * @param {string} domain
 */
async function readBuilds(client, username, domain) {
  try {
    return await listAll(
      client,
      `${V1}/accounts/${enc(username)}/websites/${enc(domain)}/nodejs/builds`,
    );
  } catch (error) {
    if (error instanceof ApiError && [404, 422].includes(error.status)) return [];
    throw error;
  }
}

/**
 * O último build concluído (a versão no ar) e um build ainda em andamento.
 * A ordem da lista não é garantida: decide a data de criação.
 * @param {any[]} builds
 */
export function lastBuilds(builds) {
  /** @param {any} build */
  const time = (build) => Date.parse(String(build?.created_at ?? "")) || 0;
  const sorted = [...builds].sort((a, b) => time(b) - time(a));
  return {
    completed: sorted.find((build) => build?.state === "completed") ?? null,
    active:
      sorted.find((build) => build?.state === "pending" || build?.state === "running") ?? null,
  };
}

/**
 * ZIP montado pelo assistente: `ore-release-vX.Y.Z-<6 letras>/open-real-estate-vX.Y.Z.zip`,
 * com a mesma versão na pasta e no arquivo (o padrão de `releaseDir`). Um ZIP
 * enviado pelo painel da hospedagem não tem essa pasta.
 */
const ASSISTANT_ARCHIVE =
  /(?:^|\/)ore-release-(v\d+\.\d+\.\d+)-[a-z0-9]{6}\/open-real-estate-(v\d+\.\d+\.\d+)\.zip$/;

/**
 * Se a versão no ar foi montada pelo assistente.
 * @param {unknown} archive
 */
export function builtByAssistant(archive) {
  const match = String(archive ?? "").match(ASSISTANT_ARCHIVE);
  return Boolean(match && match[1] === match[2]);
}

/**
 * A versão anterior à no ar (#135): o build concluído mais recente, mais velho
 * que o build no ar, de versão menor que a dele. Uma versão igual ou maior
 * (por exemplo, a que a volta anterior deixou para trás) não é "anterior".
 * @param {any[]} builds
 * @returns {{ version: string, archive: string } | null}
 */
export function previousVersion(builds) {
  /** @param {any} build */
  const time = (build) => Date.parse(String(build?.created_at ?? "")) || 0;
  const done = [...builds]
    .filter((build) => build?.state === "completed")
    .sort((a, b) => time(b) - time(a));
  const live = versionFromArchive(done[0]?.options?.source_options?.archive_path);
  if (!live) return null;
  for (const build of done.slice(1)) {
    const archive = String(build?.options?.source_options?.archive_path ?? "");
    const version = versionFromArchive(archive);
    if (version && compareTags(version, live) < 0) return { version, archive };
  }
  return null;
}

/**
 * Opções do build novo: as do último build concluído, com as da instalação
 * no lugar das que faltarem. O Node.js fica em 22 ou 24 (requisito do projeto).
 * @param {any} options
 * @returns {typeof BUILD_OPTIONS}
 */
export function buildOptionsFrom(options) {
  const o = options && typeof options === "object" ? options : {};
  /**
   * @param {unknown} value
   * @param {string} fallback
   */
  const text = (value, fallback) =>
    typeof value === "string" && value.trim() && !CONTROL.test(value) ? value : fallback;
  const node = Number(o.node_version);
  return {
    node_version: node === 22 || node === 24 ? node : NODE_VERSION,
    app_type: text(o.app_type, BUILD_OPTIONS.app_type),
    root_directory: text(o.root_directory, BUILD_OPTIONS.root_directory),
    output_directory: text(o.output_directory, BUILD_OPTIONS.output_directory),
    build_script: text(o.build_script, BUILD_OPTIONS.build_script),
    entry_file: text(o.entry_file, BUILD_OPTIONS.entry_file),
    package_manager: text(o.package_manager, BUILD_OPTIONS.package_manager),
  };
}

/**
 * Sites da conta com aplicação Node.js montada, com a versão no ar.
 * @param {ApiClient} client
 * @returns {Promise<import("../contract.js").InstalledSite[]>}
 */
export async function readSites(client) {
  const candidates = (await listAll(client, `${V1}/websites`)).filter(
    (item) =>
      typeof item?.domain === "string" &&
      typeof item?.username === "string" &&
      item.username !== "" &&
      !NOT_NODE.includes(String(item.website_type ?? "")),
  );
  /** @type {import("../contract.js").InstalledSite[]} */
  const sites = [];
  for (const item of candidates) {
    const domain = item.domain.toLowerCase();
    const builds = await readBuilds(client, item.username, domain);
    const { completed, active } = lastBuilds(builds);
    if (!completed) continue;
    const options = completed.options ?? {};
    const archive = String(options.source_options?.archive_path ?? "");
    const git = options.source_type === "git";
    sites.push({
      domain,
      username: item.username,
      version: git ? "" : versionFromArchive(archive),
      archive,
      assistant: !git && builtByAssistant(archive),
      previous: git ? null : previousVersion(builds),
      blocked: git
        ? "publicado pelo Git: atualize pelo roteiro de atualização"
        : active
          ? "há um build em andamento: espere terminar e conecte de novo"
          : "",
    });
  }
  return sites.sort((a, b) => a.domain.localeCompare(b.domain));
}

/** @type {AutomaticStep} */
const updateDeploy = {
  id: "deploy",
  title: "Enviar a versão nova e montar o site",
  plan: (p) =>
    `A versão ${p.tag}, montada (build) na própria hospedagem com as mesmas opções da versão no ar`,
  async run(ctx) {
    const { client, progress: p } = ctx;
    if (!p.tag || !p.dist || !p.repository || !p.username || !p.domain) {
      throw new StepError("A atualização não está definida.", { retry: false });
    }
    // Roteiro guiado (#136): sem o backup confirmado, nenhum build começa.
    if (p.guided && !p.backupConfirmed) {
      throw new StepError("O backup do banco e da pasta das fotos não foi confirmado.", {
        hint: "Volte, revise as versões e siga o roteiro: o assistente só monta a versão nova depois do backup.",
        retry: false,
      });
    }
    let state = await currentBuildState(ctx);
    if (state === "completed") return `${p.tag} montada`;
    if (state !== "pending" && state !== "running") {
      const { completed, active } = lastBuilds(await readBuilds(client, p.username, p.domain));
      if (active) {
        throw new StepError("Há outro build em andamento neste site.", {
          hint: "Espere ele terminar, alguns minutos, e tente de novo.",
        });
      }
      const archive = String(completed?.options?.source_options?.archive_path ?? "");
      const live = versionFromArchive(archive);
      if (completed && live === p.tag) {
        ctx.log(`    ${p.domain} já está na versão ${p.tag}`);
        return `${p.tag} já estava no ar`;
      }
      // A revisão valeu para a versão que estava no ar: se ela mudou, revisa de novo.
      if (!completed || archive !== p.fromArchive) {
        throw new StepError(
          `A versão no ar em ${p.domain} mudou desde a revisão${live ? ` (agora é a ${live})` : ""}.`,
          {
            hint: "Volte e revise de novo: o assistente confere as versões do intervalo.",
            retry: false,
          },
        );
      }
      state = await cloneAndBuild(
        ctx,
        buildOptionsFrom(completed.options),
        `Open Real Estate ${p.tag} (atualização de ${p.fromTag} pelo assistente)`,
      );
    }
    await followBuild(
      ctx,
      state,
      "O site continua na versão anterior. Veja o registro técnico e tente de novo; se repetir, baixe o registro e peça ajuda no projeto.",
    );
    return `${p.tag} montada`;
  },
};

/** @type {AutomaticStep} */
const updateCheck = {
  ...check,
  plan: () => "A conferência do log da aplicação depois do build",
};

/**
 * Detalhes técnicos da revisão da atualização (sem segredos).
 * @param {AutoProgress} p
 */
export function updateDetails(p) {
  return [
    `site          ${p.domain}`,
    `versão        ${p.fromTag} → ${p.tag}`,
    `origem        open-real-estate-${p.tag}.zip (release oficial), clonado da branch ${p.dist} de github.com/${p.repository} numa pasta nova`,
    "build         as mesmas opções do último build concluído (Node.js, script de build, arquivo de entrada)",
    `anterior      ${p.fromArchive || "(não informado)"}, mantido no site para voltar atrás`,
    "não muda      banco de dados, variáveis, pasta das fotos e e-mail de envio",
  ];
}

// ── Volta à versão anterior (#135) ─────────────────────────────────────────
//
// Só para um site montado pelo assistente e sem migração entre a versão
// anterior e a no ar (lib/releases.js, reviewRollback). O build novo usa o ZIP
// da versão anterior, na pasta que a atualização deixou no site. Se a pasta
// não existir mais, o ZIP vem da branch `dist`, que guarda a versão mais
// recente e a anterior a ela. Como na atualização, a hospedagem só troca a
// versão no ar quando o build termina: se ele falhar, a versão atual fica.

/**
 * Erro de pedido que a hospedagem recusa (por exemplo, um arquivo que não
 * existe), diferente de token, permissão, limite de requisições ou conflito
 * com outro build em andamento (409), que não diz nada sobre o ZIP.
 * @param {unknown} error
 */
function isRejected(error) {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 403, 409, 429].includes(error.status)
  );
}

/** @param {AutoProgress} p */
function rollbackMessage(p) {
  return `Open Real Estate ${p.tag} (volta de ${p.fromTag} pelo assistente)`;
}

/**
 * Inicia o build da versão anterior: pelo ZIP da pasta guardada e, se a
 * hospedagem recusar o pedido, pela branch `dist`.
 * @param {AutoContext} ctx
 * @param {typeof BUILD_OPTIONS} options
 */
async function startRollback(ctx, options) {
  const p = ctx.progress;
  if (p.toArchive) {
    try {
      return await startBuild(ctx, options, p.toArchive, rollbackMessage(p));
    } catch (error) {
      if (!isRejected(error)) throw error;
      ctx.log(
        `    a hospedagem recusou o ZIP guardado (${p.toArchive}): ${error instanceof Error ? error.message : String(error)}`,
      );
      // Uma nova tentativa não repete a pasta que não serve.
      p.toArchive = "";
      ctx.save();
    }
  }
  ctx.log(`    usando o ZIP da ${p.tag} que a branch ${p.dist} guarda`);
  return cloneAndBuild(ctx, options, rollbackMessage(p));
}

/** @type {AutomaticStep} */
const rollbackDeploy = {
  id: "deploy",
  title: "Montar de novo a versão anterior",
  plan: (p) =>
    `A versão ${p.tag}, montada (build) de novo a partir do ZIP dela, com as mesmas opções da versão no ar`,
  async run(ctx) {
    const { client, progress: p } = ctx;
    if (!p.tag || !p.dist || !p.repository || !p.username || !p.domain || !p.fromArchive) {
      throw new StepError("A volta não está definida.", { retry: false });
    }
    const hint =
      "O site continua na versão atual. Veja o registro técnico e tente de novo; se repetir, baixe o registro e siga o roteiro de atualização para voltar pelo painel.";
    /** O último build concluído é a versão no ar; a troca só vem depois do build novo. */
    const live = async () => lastBuilds(await readBuilds(client, p.username, p.domain));
    let state = await currentBuildState(ctx);
    if (state === "completed") return `${p.tag} montada`;
    if (state !== "pending" && state !== "running") {
      const { completed, active } = await live();
      if (active) {
        throw new StepError("Há outro build em andamento neste site.", {
          hint: "Espere ele terminar, alguns minutos, e tente de novo.",
        });
      }
      const archive = String(completed?.options?.source_options?.archive_path ?? "");
      if (completed && versionFromArchive(archive) === p.tag) {
        ctx.log(`    ${p.domain} já está na versão ${p.tag}`);
        return `${p.tag} já estava no ar`;
      }
      // A revisão valeu para a versão que estava no ar: se ela mudou, revisa de novo.
      if (!completed || archive !== p.fromArchive) {
        const now = versionFromArchive(archive);
        throw new StepError(
          `A versão no ar em ${p.domain} mudou desde a revisão${now ? ` (agora é a ${now})` : ""}.`,
          {
            hint: "Volte e revise de novo: o assistente confere a versão no ar e a anterior.",
            retry: false,
          },
        );
      }
      state = await startRollback(ctx, buildOptionsFrom(completed.options));
    }
    try {
      await followBuild(ctx, state, hint);
    } catch (error) {
      // Build terminado com falha (o progresso o esqueceu) a partir do ZIP guardado:
      // pode ser que a pasta não exista mais. Tenta a branch `dist`.
      if (!(error instanceof StepError) || p.buildUuid || !p.toArchive) throw error;
      ctx.log(`    o build a partir do ZIP guardado (${p.toArchive}) falhou`);
      p.toArchive = "";
      ctx.save();
      const { completed } = await live();
      const fallback = await cloneAndBuild(
        ctx,
        buildOptionsFrom(completed?.options),
        rollbackMessage(p),
      );
      await followBuild(
        ctx,
        fallback,
        `${hint} A branch ${p.dist} só guarda a versão mais recente e a anterior a ela: se a ${p.tag} não está lá, volte pelo roteiro.`,
      );
    }
    return `${p.tag} montada`;
  },
};

/** @type {AutomaticStep} */
const rollbackCheck = {
  ...check,
  plan: () => "A conferência do log da aplicação depois do build",
};

/**
 * Detalhes técnicos da revisão da volta (sem segredos).
 * @param {AutoProgress} p
 */
export function rollbackDetails(p) {
  return [
    `site          ${p.domain}`,
    `versão        ${p.fromTag} → ${p.tag} (volta à versão anterior)`,
    p.toArchive
      ? `origem        ${p.toArchive}, a pasta que ficou no site; se ela não servir, open-real-estate-${p.tag}.zip da branch ${p.dist} de github.com/${p.repository}`
      : `origem        open-real-estate-${p.tag}.zip, clonado da branch ${p.dist} de github.com/${p.repository} numa pasta nova`,
    "build         as mesmas opções do último build concluído (Node.js, script de build, arquivo de entrada)",
    `atual         ${p.fromArchive || "(não informado)"}, continua no site`,
    "não muda      banco de dados, variáveis, pasta das fotos e e-mail de envio",
  ];
}

/** @type {import("../contract.js").UpdateAdapter} */
export const update = {
  readSites,
  steps: [updateDeploy, updateCheck],
  details: updateDetails,
  rollbackSteps: [rollbackDeploy, rollbackCheck],
  rollbackDetails,
};
