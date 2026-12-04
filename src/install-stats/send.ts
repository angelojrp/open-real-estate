import { and, eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { Value } from "typebox/value";
import type { Database } from "../db/client.js";
import { appSettings } from "../db/schema.js";
import { digestWeek } from "../pending/model.js";
import { buildStats, loadFacts } from "./collect.js";
import { type Consent, LAST_KEY, readConsent, SEND_KEY, sharing } from "./consent.js";
import { type InstallMethod, InstallStats } from "./contract.js";

/**
 * Envio semanal das estatísticas anônimas (ADR-014 §7, #205). Sem cron: o
 * primeiro acesso da semana a qualquer página dispara o envio depois da
 * resposta. Nada sai sem a escolha "Informar" do dono, e STATS_URL vazio
 * desliga o envio qualquer que seja a escolha.
 *
 * Este módulo não lê o feed das Novidades, e a busca das Novidades não lê
 * nada daqui (ADR-014 §1).
 */

/** Tempo máximo de espera pela resposta. */
export const STATS_TIMEOUT_MS = 5000;
/** Nova tentativa depois de uma falha, dentro da mesma semana. */
export const STATS_RETRY_MS = 60 * 60 * 1000;
/** Intervalo mínimo entre consultas ao banco quando não há envio a fazer. */
const IDLE_CHECK_MS = 10 * 60 * 1000;

/** Cabeçalhos do envio: só estes, iguais em toda instalação. */
export const STATS_REQUEST_HEADERS = {
  "content-type": "application/json",
  "user-agent": "open-real-estate",
} as const;

/** Semana reivindicada e a última tentativa (install_stats.send). */
interface SendState {
  week: string;
  attemptAt: string;
  ok: boolean;
}

/** O último envio, como foi (install_stats.last). */
export interface LastSend {
  at: string;
  week: string;
  /** O corpo enviado, byte a byte. */
  body: string;
  ok: boolean;
  /** Status HTTP da resposta; null sem resposta (rede, tempo-limite). */
  status: number | null;
}

export interface InstallStatsOptions {
  db: Database;
  /** STATS_URL; vazio desliga o envio. */
  url: string;
  installMethod: InstallMethod;
  log: FastifyBaseLogger;
  fetch?: typeof fetch;
  now?: () => Date;
}

export interface InstallStatsService {
  /** STATS_URL definido. */
  readonly enabled: boolean;
  readConsent(): Promise<Consent | null>;
  /** O envio que sairia agora, para a prévia; null sem a escolha "Informar". */
  preview(): Promise<InstallStats | null>;
  lastSend(): Promise<LastSend | null>;
  /** Envia se a semana ainda não teve envio bem-sucedido (1 hora depois de uma falha). */
  run(): Promise<void>;
  /** Dispara run sem esperar, depois da resposta; consulta o banco no máximo a cada 10 min. */
  trigger(): void;
  /** Esquece o intervalo em memória: a escolha mudou. */
  invalidate(): void;
  /** Espera o envio em andamento (fechamento da aplicação e testes). */
  idle(): Promise<void>;
}

function parseState(value: string | undefined): SendState | null {
  if (value === undefined) return null;
  try {
    const parsed = JSON.parse(value) as Partial<SendState>;
    if (typeof parsed.week !== "string" || typeof parsed.attemptAt !== "string") return null;
    return { week: parsed.week, attemptAt: parsed.attemptAt, ok: parsed.ok === true };
  } catch {
    return null;
  }
}

export function createInstallStats(options: InstallStatsOptions): InstallStatsService {
  const { db, url, installMethod, log, fetch: fetchFn = fetch, now = () => new Date() } = options;
  const enabled = url !== "";
  let running: Promise<void> | null = null;
  /** Semana com envio bem-sucedido neste processo, e a próxima consulta ao banco. */
  let doneWeek: string | null = null;
  let nextCheckAt = 0;

  async function readValue(key: string): Promise<string | undefined> {
    const [row] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, key));
    return row?.value;
  }

  async function writeValue(key: string, value: string): Promise<void> {
    await db.insert(appSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
  }

  function isDue(state: SendState | null, week: string, at: Date): boolean {
    if (!state || state.week !== week) return true;
    if (state.ok) return false;
    const age = at.getTime() - Date.parse(state.attemptAt);
    return !Number.isFinite(age) || age < 0 || age >= STATS_RETRY_MS;
  }

  /**
   * Reivindica a semana antes do envio: troca o valor lido pelo novo só se
   * ninguém o trocou antes (dois processos, duas requisições). Só um recebe
   * affectedRows = 1.
   */
  async function claim(old: string | undefined, next: SendState): Promise<boolean> {
    const text = JSON.stringify(next);
    if (old === undefined) {
      const [result] = await db.insert(appSettings).ignore().values({ key: SEND_KEY, value: text });
      return result.affectedRows === 1;
    }
    const [result] = await db
      .update(appSettings)
      .set({ value: text })
      .where(and(eq(appSettings.key, SEND_KEY), eq(appSettings.value, old)));
    return result.affectedRows === 1;
  }

  async function collect(consent: Extract<Consent, { choice: "share" }>, at: Date) {
    const stats = buildStats(consent, await loadFacts(db), { now: at, installMethod });
    // Conferido pelo schema fechado antes de sair: um campo a mais não sai.
    if (!Value.Check(InstallStats, stats)) throw new Error("Envio fora do contrato.");
    return stats;
  }

  /** Volta true quando não há mais nada a fazer nesta semana. */
  async function run(): Promise<boolean> {
    if (!enabled) return true;
    const at = now();
    const week = digestWeek(at);
    const consent = await readConsent(db);
    if (!sharing(consent)) return false;
    const old = await readValue(SEND_KEY);
    if (!isDue(parseState(old), week, at)) return parseState(old)?.ok === true;
    if (!(await claim(old, { week, attemptAt: at.toISOString(), ok: false }))) return false;

    const body = JSON.stringify(await collect(consent, at));
    // A escolha pode ter mudado enquanto os dados eram lidos: confere de novo.
    const latest = await readConsent(db);
    if (!sharing(latest) || latest.installationId !== consent.installationId) return false;

    let status: number | null = null;
    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: STATS_REQUEST_HEADERS,
        body,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: AbortSignal.timeout(STATS_TIMEOUT_MS),
      });
      status = response.status;
      // A resposta é ignorada, exceto o status: o serviço não manda instruções.
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      log.warn(
        { error: (error as { name?: string }).name ?? "" },
        "estatísticas anônimas: envio falhou; nova tentativa em 1 hora",
      );
    }
    const ok = status !== null && status >= 200 && status < 300;
    if (status !== null && !ok) {
      log.warn(
        { status },
        "estatísticas anônimas: o serviço recusou o envio; nova tentativa em 1 hora",
      );
    }
    // Desligar no meio do envio apaga o registro; não o recria depois.
    const still = await readConsent(db);
    if (!sharing(still) || still.installationId !== consent.installationId) return false;
    const last: LastSend = { at: at.toISOString(), week, body, ok, status };
    await writeValue(LAST_KEY, JSON.stringify(last));
    await writeValue(SEND_KEY, JSON.stringify({ week, attemptAt: at.toISOString(), ok }));
    if (ok) log.info("estatísticas anônimas: envio da semana concluído");
    return ok;
  }

  return {
    enabled,
    readConsent: () => readConsent(db),
    async preview() {
      const consent = await readConsent(db);
      if (!sharing(consent)) return null;
      return collect(consent, now());
    },
    async lastSend() {
      const value = await readValue(LAST_KEY);
      if (value === undefined) return null;
      try {
        const parsed = JSON.parse(value) as Partial<LastSend>;
        if (typeof parsed.at !== "string" || typeof parsed.body !== "string") return null;
        return {
          at: parsed.at,
          week: typeof parsed.week === "string" ? parsed.week : "",
          body: parsed.body,
          ok: parsed.ok === true,
          status: typeof parsed.status === "number" ? parsed.status : null,
        };
      } catch {
        return null;
      }
    },
    async run() {
      await run();
    },
    trigger() {
      if (!enabled || running) return;
      const at = now();
      const week = digestWeek(at);
      if (doneWeek === week || at.getTime() < nextCheckAt) return;
      nextCheckAt = at.getTime() + IDLE_CHECK_MS;
      running = run()
        .then((done) => {
          if (done) doneWeek = week;
        })
        .catch((error: unknown) => {
          const { name } = error as { name?: string };
          log.warn({ error: name }, "estatísticas anônimas: falha ao preparar o envio");
        })
        .finally(() => {
          running = null;
        });
    },
    invalidate() {
      doneWeek = null;
      nextCheckAt = 0;
    },
    async idle() {
      await running;
    },
  };
}
