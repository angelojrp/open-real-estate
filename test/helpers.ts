import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { buildApp } from "../src/app.js";
import type { SmtpSettings } from "../src/auth/email-settings.js";
import type {
  Mailer,
  MailMessage,
  SmtpTransport,
  SmtpTransportFactory,
} from "../src/auth/mailer.js";
import { createNeighborhood, listNeighborhoods } from "../src/catalog/neighborhoods.js";
import { findCity } from "../src/catalog/places.js";
import { type Config, loadConfig } from "../src/config.js";
import type { GlobalCap } from "../src/contacts/form-guard.js";
import { CONSENT_VERSION } from "../src/contacts/model.js";
import { createDb, type Database } from "../src/db/client.js";
import {
  accounts,
  appSettings,
  contacts,
  demands,
  neighborhoods,
  offers,
  passkeys,
  properties,
  propertyAttributes,
  propertyAttributeValues,
  propertyOwners,
  propertyPhotos,
  searchAlerts,
  sessions,
  teamMembers,
  users,
  verifications,
  visits,
} from "../src/db/schema.js";
import type { NewsPublicKeys } from "../src/news/trust.js";

export const TEST_BASE_URL = "https://imobiliaria-exemplo.test";
export const TEST_INSTALL_CODE = "codigo-de-teste-9876";

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("Defina TEST_DATABASE_URL (veja .env.example).");
  return url;
}

/** Mailer falso: guarda as mensagens em vez de enviar. */
export class CapturingMailer implements Mailer {
  readonly messages: MailMessage[] = [];

  /** configured = false simula a instalação sem e-mail de envio (as mensagens são guardadas igual). */
  constructor(private readonly configured = true) {}

  isConfigured(): boolean {
    return this.configured;
  }

  async send(message: MailMessage): Promise<void> {
    this.messages.push(message);
  }

  /** Último link enviado para o endereço, ou undefined. */
  lastLinkTo(email: string): URL | undefined {
    const message = this.messages.filter((item) => item.to === email).at(-1);
    const match = message?.text.match(/https?:\/\/\S+/);
    return match ? new URL(match[0]) : undefined;
  }
}

/**
 * Conexão SMTP falsa: guarda cada mensagem com os dados usados. `fail` simula a
 * recusa do servidor com o código do nodemailer (ex.: EAUTH).
 */
export class CapturingTransport {
  readonly sent: { settings: SmtpSettings; message: MailMessage & { from: string } }[] = [];
  fail: string | undefined;

  readonly factory: SmtpTransportFactory = (settings): SmtpTransport => ({
    sendMail: async (message) => {
      if (this.fail) {
        throw Object.assign(new Error(`Falha simulada para ${message.to}`), { code: this.fail });
      }
      this.sent.push({ settings: { ...settings }, message });
    },
  });

  /** Último link enviado para o endereço, ou undefined. */
  lastLinkTo(email: string): URL | undefined {
    const item = this.sent.filter((entry) => entry.message.to === email).at(-1);
    const match = item?.message.text.match(/https?:\/\/\S+/);
    return match ? new URL(match[0]) : undefined;
  }
}

export async function createTestApp(
  overrides: Partial<Record<keyof Config, string | undefined>> = {},
  deps: {
    migrationError?: unknown;
    fetch?: typeof fetch;
    /** false: o mailer falso diz que não há e-mail de envio. */
    emailConfigured?: boolean;
    /** true: usa o envio real da configuração (createMailer), e não o mailer falso. */
    configMailer?: boolean;
    /** Conexão SMTP falsa; implica configMailer (o e-mail de envio real da aplicação). */
    smtpTransport?: SmtpTransportFactory;
    /** Recebe o log da aplicação (o nível vem de LOG_LEVEL). */
    logStream?: NodeJS.WritableStream;
    /**
     * Limpeza dos dados de terceiros disparada por requisição (ADR-011). Desligada
     * por padrão: os testes chamam purgeExpiredContacts com relógio controlado.
     */
    retention?: boolean;
    /** Teto global de pedidos do anúncio por hora (src/contacts/form-guard.ts). */
    contactCap?: GlobalCap;
    /** Resumo semanal disparado pelo acesso, com o relógio do teste; desligado por padrão. */
    weeklyDigest?: { clock: () => Date };
    /** Teto global de alertas por hora (#175). */
    alertCap?: GlobalCap;
    /** Avisos do alerta disparados pelas respostas (#175); desligado por padrão. */
    alertDispatch?: boolean | { clock: () => Date };
    /** Novidades (#204): chaves públicas de teste e relógio. */
    news?: { keys?: NewsPublicKeys; clock?: () => Date };
    /** Envio das estatísticas anônimas disparado pelo acesso (#205); desligado por padrão. */
    installStats?: boolean | { clock: () => Date };
  } = {},
) {
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: testDatabaseUrl(),
    LOG_LEVEL: "silent",
    BASE_URL: TEST_BASE_URL,
    AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
    INSTALL_CODE: TEST_INSTALL_CODE,
    TRUST_PROXY: "",
    // Cada aplicação de teste grava fotos num diretório temporário próprio.
    MEDIA_DIR: mkdtempSync(join(tmpdir(), "ore-media-")),
    // Sem consulta de versões pela rede; os testes de atualização passam um fetch falso.
    UPDATE_CHECK_URL: "",
    // Sem link do assistente por padrão; os testes dele passam a URL.
    UPDATE_WIZARD_URL: "",
    // Sem Novidades pela rede; os testes delas passam o endereço, o fetch e as chaves.
    NEWS_FEED_URL: "",
    // Sem estatísticas anônimas pela rede; os testes delas passam o endereço e o fetch.
    STATS_URL: "",
    INSTALL_METHOD: undefined,
    // Sem SMTP_* do ambiente: cada teste diz se a hospedagem define o e-mail de envio.
    SMTP_HOST: undefined,
    SMTP_USER: undefined,
    SMTP_PASSWORD: undefined,
    SMTP_FROM: undefined,
    ...overrides,
  });
  const { db, close } = createDb(config.DATABASE_URL);
  const {
    emailConfigured = true,
    configMailer = false,
    logStream,
    retention = false,
    weeklyDigest = false,
    alertDispatch = false,
    installStats = false,
    ...appDeps
  } = deps;
  const mailer = new CapturingMailer(emailConfigured);
  const useConfig = configMailer || appDeps.smtpTransport !== undefined;
  const app = await buildApp(
    {
      config,
      db,
      retention,
      ...(useConfig ? {} : { mailer }),
      weeklyDigest,
      alertDispatch,
      installStats,
      ...appDeps,
    },
    logStream ? { logStream } : {},
  );
  app.addHook("onClose", async () => close());
  return { app, db, mailer, config };
}

/** Apaga usuários, sessões, passkeys e a marca de instalação do banco de testes. */
export async function resetAuthData(db: Database): Promise<void> {
  await db.delete(passkeys);
  await db.delete(sessions);
  await db.delete(accounts);
  await db.delete(verifications);
  await db.delete(users);
  await db.delete(appSettings);
  await db.delete(teamMembers);
}

/** Apaga imóveis, ofertas, fotos, campos adicionais, bairros, demandas, alertas e os contatos dos anúncios do banco de testes. */
export async function resetCatalogData(db: Database): Promise<void> {
  await db.delete(searchAlerts);
  await db.delete(visits);
  await db.delete(contacts);
  await db.delete(propertyOwners);
  await db.delete(demands);
  await db.delete(propertyPhotos);
  await db.delete(propertyAttributeValues);
  await db.delete(propertyAttributes);
  await db.delete(offers);
  await db.delete(properties);
  await db.delete(neighborhoods);
}

/**
 * Bairro da lista do dono (#176) com esse nome no município: o existente ou um
 * novo. Devolve o id. O município padrão é Porto Seguro (BA), 2925303.
 */
export async function seedNeighborhood(
  db: Database,
  name: string,
  options: { cityCode?: number; description?: string } = {},
): Promise<string> {
  const cityCode = options.cityCode ?? 2925303;
  const existing = (await listNeighborhoods(db)).find(
    (item) => item.cityCode === cityCode && item.name === name,
  );
  if (existing) return existing.id;
  const city = await findCity(db, cityCode);
  if (!city) throw new Error("município de teste fora da lista do IBGE");
  return createNeighborhood(db, city, { name, description: options.description ?? "" });
}

/**
 * Teste-sentinela do ADR-011 (§8): grava um contato e o proprietário de um
 * imóvel com textos marcados por `marker`, para conferir que uma resposta
 * pública não os leva. Telefone de ambos: 5511987654321.
 */
export async function seedThirdPartyData(
  db: Database,
  ids: { propertyId: string; offerId: string },
  marker: string,
): Promise<void> {
  const now = new Date();
  await db.insert(contacts).values({
    id: randomUUID(),
    offerId: ids.offerId,
    kind: "visit",
    period: "morning",
    name: `Nome ${marker}`,
    phone: "5511987654321",
    email: `${marker.toLowerCase()}@exemplo.test`,
    message: `Mensagem ${marker}`,
    origin: "qr",
    status: "new",
    consentVersion: CONSENT_VERSION,
    consentAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(propertyOwners).values({
    propertyId: ids.propertyId,
    name: `Proprietário ${marker}`,
    phone: "5511987654321",
    email: `dono-${marker.toLowerCase()}@exemplo.test`,
    notes: `Observação ${marker}`,
    createdAt: now,
    updatedAt: now,
  });
}

/** Confere que o corpo não leva nada gravado por seedThirdPartyData. */
export function expectNoThirdPartyData(body: string, marker: string): void {
  expect(body).not.toContain(marker);
  expect(body).not.toContain(marker.toLowerCase());
  expect(body).not.toContain("987654321");
}
