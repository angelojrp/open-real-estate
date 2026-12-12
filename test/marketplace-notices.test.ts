import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { Value } from "typebox/value";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { destinationOffers, marketplaceConnections, offers, properties } from "../src/db/schema.js";
import { checkClientMetadata } from "../src/marketplace/client-metadata.js";
import {
  activateConnectionKey,
  createManualConnection,
  generateToken,
} from "../src/marketplace/credentials.js";
import {
  buildChangeNotices,
  type ChangedOffer,
  changedOffersSince,
  deliverNotices,
  dispatchNotices,
  MAX_NOTICES_PER_ROUND,
  markNoticePending,
  type NoticeDeps,
  NoticeDispatcher,
  type NoticeTimers,
  noticeEventId,
  noticeSender,
} from "../src/marketplace/notices.js";
import { ChangeNotice } from "../src/marketplace/protocol.js";
import { type ResolveAll, safePost } from "../src/net/safe-fetch.js";
import {
  browse,
  type CookieJar,
  createListingByPanel,
  csrfToken,
  loginWithLink,
  type SeededUsers,
  seedUsers,
} from "./auth-helpers.js";
import { createTestApp, resetAuthData, resetCatalogData, seedNeighborhood } from "./helpers.js";

/**
 * Aviso de mudança ao marketplace (ADR-023, #374). O marketplace é um dublê
 * local: os endereços https de exemplo chegam a ele pelo próprio safePost,
 * com localDoubles. Os outros endereços passam pelo envio de verdade, com um
 * DNS que responde IP privado. O relógio do despachante anda com `advance`, e
 * o temporizador é capturado para o teste dispará-lo.
 */

const MARKETPLACE = "https://marketplace.exemplo.test";
const WEBHOOK = `${MARKETPLACE}/api/conexoes/avisos`;
const CLIENT_ID = `${MARKETPLACE}/oauth/client.json`;
const MINUTE = 60_000;

interface Received {
  path: string;
  authorization?: string;
  cookie?: string;
  contentType?: string;
  body: string;
}
const received: Received[] = [];
/** Resposta do dublê: o status, ou uma espera que o teste solta. */
let respondWith = 202;
let hold: Promise<void> | null = null;
let server: Server;
let local = "";

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      received.push({
        path: request.url ?? "",
        ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
        ...(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
        ...(request.headers["content-type"]
          ? { contentType: request.headers["content-type"] }
          : {}),
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (hold) await hold;
      response.writeHead(respondWith, { "content-type": "application/json" });
      // O corpo é ignorado pela instalação, mesmo grande ou fora do formato.
      response.end("x".repeat(64 * 1024));
    });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

const privateDns: ResolveAll = (_hostname, callback) => {
  callback(null, [{ address: "10.0.0.7", family: 4 }]);
};

/** Envio de verdade (noticeSender sobre safePost), com o marketplace de exemplo levado ao dublê. */
const send = noticeSender(false, (address, body, options) => {
  const url = new URL(address);
  if (url.protocol === "https:" && url.host === new URL(MARKETPLACE).host) {
    return safePost(`${local}${url.pathname}`, body, {
      ...options,
      localDoubles: { allowHttp: true, allowPrivateAddresses: true },
    });
  }
  return safePost(address, body, { ...options, localDoubles: { resolve: privateDns } });
});

let offset = 0;
const clock = () => new Date(Date.now() + offset);
const advance = (ms: number) => {
  offset += ms;
};

/** Temporizador capturado: o último programado e a espera dele. */
const scheduled: { callback: () => void; delayMs: number; handle: number }[] = [];
let nextHandle = 1;
const timers: NoticeTimers = {
  set(callback, delayMs) {
    const handle = nextHandle++;
    scheduled.push({ callback, delayMs, handle });
    return handle;
  },
  clear(handle) {
    const index = scheduled.findIndex((item) => item.handle === handle);
    if (index >= 0) scheduled.splice(index, 1);
  },
};

const listing = {
  type: "house",
  title: "Casa com 3 quartos perto da praia",
  description: "Quintal amplo, a duas quadras do mar.",
  bedrooms: "3",
  bathrooms: "2",
  parkingSpaces: "1",
  builtArea: "120",
  landArea: "360",
  state: "BA",
  cityCode: "2927705",
  neighborhoodId: "",
  reference: "Rua das Jangadas, 42",
  latitude: "",
  longitude: "",
  locationPrecision: "neighborhood",
  purpose: "sale",
  price: "450.000",
};

const notices = () => received.map((item) => JSON.parse(item.body) as ChangeNotice);
const offerIdsOf = (notice: ChangeNotice | undefined) =>
  notice && "offerIds" in notice ? [...notice.offerIds].sort() : [];

describe("documento do cliente: webhook_endpoint (#374)", () => {
  const document = () =>
    JSON.parse(
      readFileSync(
        new URL("../docs/api/marketplace/examples/client-metadata-notify.json", import.meta.url),
        "utf8",
      ),
    ) as {
      redirect_uris: string[];
      imobiliaria_aberta: { capabilities: string[]; webhook_endpoint?: string };
    };
  const check = (doc: ReturnType<typeof document>) =>
    checkClientMetadata(doc, CLIENT_ID, doc.redirect_uris[0] ?? "");

  it("guarda o endereço quando o documento declara feed.notify e o webhook_endpoint", () => {
    const result = check(document());
    expect("client" in result && result.client.webhookEndpoint).toBe(WEBHOOK);
  });

  it("sem feed.notify, ou sem o endereço, a conexão não recebe aviso", () => {
    const withoutCapability = document();
    withoutCapability.imobiliaria_aberta.capabilities = ["feed.read"];
    const result = check(withoutCapability);
    expect("client" in result && result.client.webhookEndpoint).toBeNull();

    const withoutEndpoint = document();
    delete withoutEndpoint.imobiliaria_aberta.webhook_endpoint;
    const other = check(withoutEndpoint);
    expect("client" in other && other.client.webhookEndpoint).toBeNull();
  });

  it("recusa o endereço fora da origem do client_id ou sem https", () => {
    const outside = document();
    outside.imobiliaria_aberta.webhook_endpoint = "https://outro.exemplo.test/avisos";
    expect(check(outside)).toEqual({ reason: "origin" });

    // Mesmo sem feed.notify: o endereço levaria o connection_token.
    outside.imobiliaria_aberta.capabilities = ["feed.read"];
    expect(check(outside)).toEqual({ reason: "origin" });

    const plain = document();
    plain.imobiliaria_aberta.webhook_endpoint = "http://marketplace.exemplo.test/avisos";
    expect(check(plain)).toEqual({ reason: "schema" });
  });
});

describe("conteúdo do aviso (#374)", () => {
  const change = (n: number, at = "2026-12-11T12:00:00.000Z"): ChangedOffer => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    changedAt: new Date(at),
  });

  it("até 100 ids por aviso, em vários avisos, todos no formato do protocolo", () => {
    const changes = Array.from({ length: 250 }, (_, n) => change(n));
    const built = buildChangeNotices("conexao-1", changes);
    expect(built.map((notice) => offerIdsOf(notice).length)).toEqual([100, 100, 50]);
    for (const notice of built) expect(Value.Check(ChangeNotice, notice)).toBe(true);
    expect(new Set(built.map((notice) => notice.eventId)).size).toBe(3);
  });

  it("o mesmo conteúdo repete o eventId; mudança nova gera outro", () => {
    const [first] = buildChangeNotices("conexao-1", [change(1)]);
    const [again] = buildChangeNotices("conexao-1", [change(1)]);
    const [later] = buildChangeNotices("conexao-1", [change(1, "2026-12-11T12:05:00.000Z")]);
    const [otherConnection] = buildChangeNotices("conexao-2", [change(1)]);
    expect(again?.eventId).toBe(first?.eventId);
    expect(later?.eventId).not.toBe(first?.eventId);
    expect(otherConnection?.eventId).not.toBe(first?.eventId);
    expect(noticeEventId("a", "b")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("mudanças demais para listar viram um catalog.reset", () => {
    const changes = Array.from({ length: 100 * MAX_NOTICES_PER_ROUND + 1 }, (_, n) => change(n));
    const built = buildChangeNotices("conexao-1", changes);
    expect(built).toHaveLength(1);
    expect(built[0]?.type).toBe("catalog.reset");
    expect(Value.Check(ChangeNotice, built[0])).toBe(true);
  });

  it("um catálogo enorme de mudanças vira catalog.reset sem estourar a pilha", () => {
    const changes = Array.from({ length: 200_000 }, (_, n) =>
      change(n, n === 7 ? "2026-12-11T13:00:00.000Z" : undefined),
    );
    const built = buildChangeNotices("conexao-1", changes);
    expect(built).toMatchObject([
      { type: "catalog.reset", occurredAt: "2026-12-11T13:00:00.000Z" },
    ]);
  });
});

describe("despachante do aviso de mudança (#374)", async () => {
  const logs: string[] = [];
  const logStream = new Writable({
    write(chunk, _encoding, done) {
      logs.push(String(chunk));
      done();
    },
  });
  const { app, db, mailer, config } = await createTestApp(
    { LOG_LEVEL: "info" },
    { logStream, marketplaceNotices: { clock, timers, send } },
  );
  afterAll(async () => {
    await resetCatalogData(db);
    await db.delete(marketplaceConnections);
    await app.close();
  });

  const deps: NoticeDeps = {
    db,
    secret: config.AUTH_SECRET,
    send,
    log: { warn: (message) => logs.push(message) },
  };
  const dispatcher = () => {
    if (!app.marketplaceNotices) throw new Error("despachante desligado");
    return app.marketplaceNotices;
  };

  let users: SeededUsers;
  let owner: CookieJar;
  let connectionToken = "";

  /** Conexão por OAuth com o aviso; devolve o id e a chave do feed. */
  async function connect(webhookEndpoint: string | null = WEBHOOK, origin = MARKETPLACE) {
    const key = generateToken();
    const result = await activateConnectionKey(
      db,
      key,
      {
        kind: "oauth",
        name: "Marketplace Exemplo",
        origin,
        details: {
          clientId: `${origin}/oauth/client.json`,
          policyUri: `${origin}/privacidade`,
          capabilities: webhookEndpoint ? ["feed.read", "feed.notify"] : ["feed.read"],
          statusEndpoint: `${origin}/api/conexoes/status`,
          webhookEndpoint,
          connectionToken,
          secret: config.AUTH_SECRET,
        },
      },
      users.owner.id,
      clock(),
    );
    if (result === "limit") throw new Error("limite");
    return { id: result.id, key };
  }

  const row = async (id: string) => {
    const [found] = await db
      .select()
      .from(marketplaceConnections)
      .where(eq(marketplaceConnections.id, id));
    if (!found) throw new Error("conexão sumiu");
    return found;
  };

  async function post(url: string, form: Record<string, string> = {}) {
    const csrf = await csrfToken(app, owner, "/painel/imoveis/novo");
    const response = await browse(app, owner, {
      method: "POST",
      url,
      form: { _csrf: csrf, ...form },
    });
    expect(response.statusCode).toBe(303);
    return response;
  }

  /** Imóvel publicado pelo painel; devolve o imóvel e a oferta. */
  async function publishedListing(title = listing.title) {
    const id = await createListingByPanel(app, owner, { ...listing, title });
    const [offer] = await db.select().from(offers).where(eq(offers.propertyId, id));
    if (!offer) throw new Error("oferta não criada");
    await post(`/painel/imoveis/${id}/ofertas/${offer.id}/publicar`);
    return { id, offerId: offer.id };
  }

  /** Espera a rodada que o hook disparou e dispara o temporizador programado, se houver. */
  async function fireTimer() {
    await dispatcher().idle();
    const timer = scheduled.shift();
    if (!timer) throw new Error("nenhum temporizador programado");
    timer.callback();
    await dispatcher().idle();
    return timer;
  }

  beforeEach(async () => {
    await dispatcher().idle();
    await resetCatalogData(db);
    await db.delete(marketplaceConnections);
    await resetAuthData(db);
    users = await seedUsers(db);
    owner = await loginWithLink(app, mailer, users.owner.email);
    listing.neighborhoodId = await seedNeighborhood(db, "Coroa Vermelha", { cityCode: 2927705 });
    connectionToken = `mkt_conexao_${randomBytes(24).toString("base64url")}`;
    received.length = 0;
    respondWith = 202;
    hold = null;
    logs.length = 0;
    scheduled.length = 0;
    offset = 0;
    await dispatcher().idle();
  });

  it("editar um imóvel publicado em vários passos gera um aviso só, com o id da oferta", async () => {
    const { id, offerId } = await publishedListing();
    const { key, id: connectionId } = await connect();
    advance(1000);

    await post(`/painel/imoveis/${id}/dados`, {
      ...listing,
      title: "Casa reformada perto da praia",
    });
    advance(10_000);
    await post(`/painel/imoveis/${id}/localizacao`, { ...listing, reference: "Rua do Farol, 7" });
    advance(10_000);
    await post(`/painel/imoveis/${id}/ofertas/${offerId}`, { price: "430.000" });
    await dispatcher().idle();
    // Nada sai antes de 60 s sem mudanças.
    expect(received).toHaveLength(0);

    advance(MINUTE);
    const timer = await fireTimer();
    expect(timer.delayMs).toBe(MINUTE);
    expect(received).toHaveLength(1);
    const [notice] = notices();
    expect(Value.Check(ChangeNotice, notice)).toBe(true);
    expect(notice).toMatchObject({ version: "1", type: "offers.changed", offerIds: [offerId] });

    const [request] = received;
    expect(request?.path).toBe("/api/conexoes/avisos");
    expect(request?.authorization).toBe(`Bearer ${connectionToken}`);
    expect(request?.contentType).toBe("application/json");
    expect(request?.cookie).toBeUndefined();
    // Nunca a chave do feed nem dado da oferta.
    expect(JSON.stringify(request)).not.toContain(key);
    expect(request?.body).not.toContain("Casa reformada");
    // O connection_token não vai para o log.
    expect(logs.join("\n")).not.toContain(connectionToken);

    // Entregue: nada mais pendente, e o temporizador não volta a disparar o mesmo aviso.
    const after = await row(connectionId);
    expect(after).toMatchObject({ noticeDueAt: null, noticePendingSince: null, noticeAttempts: 0 });
    expect(after.noticeDeliveredAt).not.toBeNull();
    expect(scheduled).toHaveLength(0);
  });

  it("sem novos acessos, o aviso sai pelo temporizador; o teto é de 5 minutos", async () => {
    const { id } = await publishedListing();
    const connection = await connect();
    // Gravações a cada 50 s adiam o envio, mas nunca além de 5 min da primeira.
    for (let step = 0; step < 6; step += 1) {
      await post(`/painel/imoveis/${id}/dados`, {
        ...listing,
        title: `Casa ${step} perto da praia`,
      });
      await dispatcher().idle();
      expect(received).toHaveLength(0);
      advance(50_000);
    }
    const state = await row(connection.id);
    const since = state.noticePendingSince?.getTime() ?? 0;
    expect(state.noticeDueAt?.getTime()).toBe(since + 5 * MINUTE);

    // Nenhuma requisição: só o temporizador programado para o prazo.
    const timer = scheduled.at(-1);
    expect(timer).toBeDefined();
    scheduled.length = 0;
    timer?.callback();
    await dispatcher().idle();
    expect(received).toHaveLength(1);
  });

  it("dois acionamentos ao mesmo tempo mandam um envio só", async () => {
    const { offerId } = await publishedListing();
    const connection = await connect();
    await markNoticePending(db, clock());
    // Uma mudança depois da marca d'água da conexão.
    await db.update(offers).set({ updatedAt: clock() }).where(eq(offers.id, offerId));
    const later = new Date(clock().getTime() + 2 * MINUTE);

    const results = await Promise.all([
      deliverNotices(deps, connection.id, later),
      deliverNotices(deps, connection.id, later),
      dispatchNotices(deps, later),
      dispatchNotices(deps, later),
    ]);
    expect(received).toHaveLength(1);
    expect(results.flat().filter((result) => result === "delivered")).toHaveLength(1);
  });

  it("um aviso que falha é tentado de novo e leva tudo o que mudou desde o último sucesso", async () => {
    const first = await publishedListing("Casa com 3 quartos perto da praia");
    const second = await publishedListing("Apartamento com vista para o mar");
    const connection = await connect();
    respondWith = 503;

    await post(`/painel/imoveis/${first.id}/dados`, {
      ...listing,
      title: "Casa nova perto da praia",
    });
    advance(MINUTE);
    await fireTimer();
    expect(received).toHaveLength(1);
    const failed = await row(connection.id);
    expect(failed).toMatchObject({ noticeAttempts: 1, noticeFailure: "http-503" });
    expect(failed.noticeDeliveredAt).toBeNull();
    // Primeira nova tentativa em 1 min.
    expect(scheduled.at(-1)?.delayMs).toBe(MINUTE);
    expect(logs.join("\n")).toContain("aviso de mudança não entregue");

    // A segunda falha espera 5 min; o reenvio do mesmo conteúdo repete o eventId.
    advance(MINUTE);
    await fireTimer();
    expect(received).toHaveLength(2);
    expect(notices()[1]?.eventId).toBe(notices()[0]?.eventId);
    expect(scheduled.at(-1)?.delayMs).toBe(5 * MINUTE);
    const retryAt = (await row(connection.id)).noticeDueAt;

    // Uma gravação durante as novas tentativas não antecipa a próxima.
    await post(`/painel/imoveis/${second.id}/dados`, {
      ...listing,
      title: "Apartamento novo com vista",
    });
    await dispatcher().idle();
    expect((await row(connection.id)).noticeDueAt).toEqual(retryAt);

    respondWith = 204;
    advance(5 * MINUTE);
    scheduled.length = 0;
    dispatcher().trigger();
    await dispatcher().idle();
    expect(received).toHaveLength(3);
    const delivered = notices()[2];
    expect(offerIdsOf(delivered)).toEqual([first.offerId, second.offerId].sort());
    expect(delivered?.eventId).not.toBe(notices()[0]?.eventId);
    const after = await row(connection.id);
    expect(after).toMatchObject({ noticeAttempts: 0, noticeDueAt: null });
    expect(after.noticeDeliveredAt).not.toBeNull();
    // A marca nunca volta; ela fica a NOTICE_WATERMARK_MARGIN_MS da mudança mais recente.
    expect(after.noticeWatermark?.getTime()).toBeGreaterThanOrEqual(
      failed.noticeWatermark?.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });

  it("uma gravação durante o envio fica para o aviso seguinte", async () => {
    const first = await publishedListing("Casa com 3 quartos perto da praia");
    const second = await publishedListing("Apartamento com vista para o mar");
    const connection = await connect();
    await post(`/painel/imoveis/${first.id}/dados`, {
      ...listing,
      title: "Casa nova perto da praia",
    });
    await dispatcher().idle();
    let release = () => {};
    hold = new Promise<void>((done) => {
      release = done;
    });
    advance(MINUTE);
    scheduled.length = 0;
    dispatcher().trigger();
    await expect.poll(() => received.length).toBe(1);

    // O envio está no ar; a gravação agora é marcada depois da reserva.
    advance(1000);
    await markNoticePending(db, clock());
    await db.update(offers).set({ updatedAt: new Date() }).where(eq(offers.id, second.offerId));
    release();
    await dispatcher().idle();
    const state = await row(connection.id);
    expect(state.noticeDueAt).not.toBeNull();
    expect(offerIdsOf(notices()[0])).toEqual([first.offerId]);

    hold = null;
    advance(MINUTE);
    dispatcher().trigger();
    await dispatcher().idle();
    expect(received).toHaveLength(2);
    expect(offerIdsOf(notices()[1])).toContain(second.offerId);
  });

  it("a resposta do painel não espera o envio", async () => {
    const { id } = await publishedListing();
    await connect();
    await post(`/painel/imoveis/${id}/dados`, { ...listing, title: "Casa nova perto da praia" });
    await dispatcher().idle();
    let release = () => {};
    hold = new Promise<void>((done) => {
      release = done;
    });
    advance(MINUTE);
    // O prazo venceu: esta gravação dispara o envio, que fica preso no marketplace.
    const started = Date.now();
    const response = await post(`/painel/imoveis/${id}/dados`, {
      ...listing,
      title: "Casa outra vez nova",
    });
    expect(response.statusCode).toBe(303);
    await expect.poll(() => received.length).toBe(1);
    expect(Date.now() - started).toBeLessThan(4000);
    release();
    await dispatcher().idle();
  });

  it("conexões manuais e sem feed.notify não recebem aviso", async () => {
    const { id } = await publishedListing();
    await createManualConnection(db, users.owner.id, "Portal parceiro");
    const plain = await connect(null);
    expect((await row(plain.id)).webhookEndpoint).toBeNull();
    await post(`/painel/imoveis/${id}/dados`, { ...listing, title: "Casa nova perto da praia" });
    await dispatcher().idle();
    expect(await markNoticePending(db, clock())).toBe(0);
    advance(10 * MINUTE);
    dispatcher().trigger();
    await dispatcher().idle();
    expect(received).toHaveLength(0);
    expect(scheduled).toHaveLength(0);
  });

  it("recusa o endereço com IP privado e o que saiu da origem da conexão", async () => {
    const { offerId } = await publishedListing();
    const inner = await connect(
      "https://interno.exemplo.test/avisos",
      "https://interno.exemplo.test",
    );
    await markNoticePending(db, clock());
    await db.update(offers).set({ updatedAt: clock() }).where(eq(offers.id, offerId));
    const later = new Date(clock().getTime() + 2 * MINUTE);
    expect(await deliverNotices(deps, inner.id, later)).toBe("failed");
    expect((await row(inner.id)).noticeFailure).toBe("private-address");

    // Um endereço gravado fora da origem (ou em http) não recebe o token.
    await db
      .update(marketplaceConnections)
      .set({ webhookEndpoint: "http://interno.exemplo.test/avisos", noticeDueAt: later })
      .where(eq(marketplaceConnections.id, inner.id));
    expect(await deliverNotices(deps, inner.id, new Date(later.getTime() + 10 * MINUTE))).toBe(
      "failed",
    );
    expect((await row(inner.id)).noticeFailure).toBe("origin");
    expect(received).toHaveLength(0);
  });

  it("uma marcação que falha no banco não se perde: volta na rodada seguinte", async () => {
    const { offerId } = await publishedListing();
    const connection = await connect();
    // Despachante próprio, com um banco que recusa a próxima atualização.
    let failNext = false;
    const flaky = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "update" && failNext) {
          failNext = false;
          return () => {
            throw new Error("banco fora do ar");
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const own = new NoticeDispatcher({ ...deps, db: flaky }, { clock, timers });
    try {
      await db.update(offers).set({ updatedAt: clock() }).where(eq(offers.id, offerId));
      failNext = true;
      own.touch();
      own.trigger();
      await own.idle();
      expect((await row(connection.id)).noticeDueAt).toBeNull();
      expect(logs.join("\n")).toContain("falha ao preparar os avisos");

      // Antes do intervalo, nada; depois dele, o temporizador grava a
      // marcação, sem depender de um novo acesso ao site.
      const retry = scheduled.at(-1);
      expect(retry?.delayMs).toBe(MINUTE);
      own.trigger();
      await own.idle();
      expect((await row(connection.id)).noticeDueAt).toBeNull();
      advance(MINUTE);
      retry?.callback();
      await own.idle();
      expect((await row(connection.id)).noticeDueAt).not.toBeNull();

      advance(MINUTE);
      own.trigger();
      await own.idle();
      expect(offerIdsOf(notices()[0])).toEqual([offerId]);
    } finally {
      await own.close();
    }
  });

  it("depois da entrega, uma rodada sem mudança nova não repete o aviso", async () => {
    const { id, offerId } = await publishedListing();
    const connection = await connect();
    await dispatcher().idle();
    // Mudança de 10 s atrás, depois da marca d'água: já fora da margem.
    const now = Date.now();
    await db
      .update(properties)
      .set({ updatedAt: new Date(now - 20_000) })
      .where(eq(properties.id, id));
    await db
      .update(marketplaceConnections)
      .set({ noticeWatermark: new Date(now - MINUTE) })
      .where(eq(marketplaceConnections.id, connection.id));
    await db
      .update(offers)
      .set({ updatedAt: new Date(now - 10_000) })
      .where(eq(offers.id, offerId));
    await markNoticePending(db, clock());
    const later = new Date(clock().getTime() + 2 * MINUTE);
    expect(await deliverNotices(deps, connection.id, later)).toBe("delivered");
    expect(offerIdsOf(notices()[0])).toEqual([offerId]);

    // Outro POST no painel, sem mexer na oferta: a pendência sai sem envio.
    await markNoticePending(db, later);
    expect(await deliverNotices(deps, connection.id, new Date(later.getTime() + 2 * MINUTE))).toBe(
      "nothing",
    );
    expect(received).toHaveLength(1);
  });

  it("uma data no futuro não esconde as edições seguintes", async () => {
    const { offerId } = await publishedListing();
    const other = await publishedListing("Apartamento perto do centro");
    const connection = await connect();
    await dispatcher().idle();
    const now = Date.now();
    await db
      .update(marketplaceConnections)
      .set({ noticeWatermark: new Date(now - MINUTE) })
      .where(eq(marketplaceConnections.id, connection.id));
    await db
      .update(properties)
      .set({ updatedAt: new Date(now - 20_000) })
      .where(eq(properties.id, other.id));
    await db
      .update(offers)
      .set({ updatedAt: new Date(now - 20_000) })
      .where(eq(offers.id, other.offerId));
    // Oferta importada com data de amanhã.
    await db
      .update(offers)
      .set({ updatedAt: new Date(now + 24 * 60 * MINUTE) })
      .where(eq(offers.id, offerId));
    await markNoticePending(db, clock());
    const later = new Date(clock().getTime() + 2 * MINUTE);
    expect(await deliverNotices(deps, connection.id, later)).toBe("delivered");
    expect((await row(connection.id)).noticeWatermark?.getTime()).toBeLessThanOrEqual(Date.now());

    // Edição comum depois do aviso: entra no aviso seguinte.
    await db.update(offers).set({ updatedAt: new Date() }).where(eq(offers.id, other.offerId));
    await markNoticePending(db, later);
    expect(await deliverNotices(deps, connection.id, new Date(later.getTime() + 2 * MINUTE))).toBe(
      "delivered",
    );
    expect(offerIdsOf(notices().at(-1))).toContain(other.offerId);
  });

  it("oferta fora da seleção da conexão não vai no aviso dela", async () => {
    const { offerId } = await publishedListing();
    const connection = await connect();
    const since = (await row(connection.id)).noticeWatermark ?? new Date(0);
    await db
      .update(offers)
      .set({ updatedAt: new Date(since.getTime() + 1000) })
      .where(eq(offers.id, offerId));
    expect(await changedOffersSince(db, connection.id, since)).toHaveLength(1);
    await db
      .insert(destinationOffers)
      .values({ destinationId: connection.id, offerId, shared: false, changedAt: since });
    expect(await changedOffersSince(db, connection.id, since)).toEqual([]);
  });

  it("sem oferta alterada, a pendência sai sem envio", async () => {
    await publishedListing();
    const connection = await connect();
    await markNoticePending(db, clock());
    advance(MINUTE);
    dispatcher().trigger();
    await dispatcher().idle();
    expect(received).toHaveLength(0);
    expect(await row(connection.id)).toMatchObject({ noticeDueAt: null, noticeDeliveredAt: null });
  });
});
