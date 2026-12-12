import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  addOffer,
  createListing,
  findProperty,
  listPublishedOffers,
  publishOffer,
  updateOffer,
} from "../src/catalog/catalog.js";
import { noConditions } from "../src/catalog/model.js";
import {
  appSettings,
  destinationOffers,
  feedOfferChanges,
  marketplaceConnections,
  offers,
  portalFeedKeys,
  properties,
  propertyPhotos,
} from "../src/db/schema.js";
import { selectionForOrigin } from "../src/destinations/selection.js";
import { revokeByMarketplace } from "../src/marketplace/authorization.js";
import { FEED_V2_LOOKUP_PATH, FEED_V2_PATH } from "../src/marketplace/contract.js";
import {
  activateConnectionKey,
  createManualConnection,
  generateToken,
  hashToken,
  revokeConnection,
  revokeConnectionByTokenHash,
  verifyToken,
} from "../src/marketplace/credentials.js";
import { recordOfferChanges } from "../src/marketplace/notice-marks.js";
import {
  changedOffersSince,
  dispatchNotices,
  type NoticeDeps,
  type SendNotice,
} from "../src/marketplace/notices.js";
import type { ChangeNotice } from "../src/marketplace/protocol.js";
import { dismissEndedConnection } from "../src/marketplace/status.js";
import { createStorage } from "../src/media/storage.js";
import { exportEntries } from "../src/portability/export.js";
import { DATA_ENTRY, EXPORT_FORMAT, MANIFEST_ENTRY } from "../src/portability/format.js";
import { importArchive } from "../src/portability/import.js";
import { writeZip, ZipReader } from "../src/portability/zip.js";
import { createPortalKeys, type Portal } from "../src/portals/keys.js";
import { saveDestinationChoice, saveStartingPoint } from "../src/routes/panel/sharing.js";
import { identityRows, SITE_KEYS } from "../src/site/settings.js";
import { type SeededUsers, seedUsers } from "./auth-helpers.js";
import { createTestApp, resetAuthData, resetCatalogData, seedNeighborhood } from "./helpers.js";

/**
 * Seleção de ofertas por destino (ADR-024, #398): migração, feeds, conexão,
 * reconexão, avisos, a escolha de cada destino e o ponto de partida (#400).
 */

const MARKETPLACE = "https://marketplace.exemplo.test";
const VITRINE = "https://vitrine.exemplo.test";
const MINUTE = 60_000;

const { app, db, config } = await createTestApp();
const portals = createPortalKeys(config.AUTH_SECRET, config.BASE_URL);

const sent: { url: string; notice: ChangeNotice }[] = [];
const send: SendNotice = async (url, body) => {
  sent.push({ url, notice: JSON.parse(body.toString("utf8")) as ChangeNotice });
  return { status: 202 };
};
const deps: NoticeDeps = { db, secret: config.AUTH_SECRET, send, log: { warn: () => undefined } };

let users: SeededUsers;

async function reset() {
  await db.delete(marketplaceConnections);
  await db.delete(portalFeedKeys);
  await db.delete(feedOfferChanges);
  await resetCatalogData(db);
  await resetAuthData(db);
}

beforeEach(async () => {
  await reset();
  sent.length = 0;
  users = await seedUsers(db);
  await db
    .insert(appSettings)
    .values([
      ...identityRows({ name: "Imobiliária Exemplo", city: "Porto Seguro", color: "#1f5f8b" }),
      { key: SITE_KEYS.email, value: "contato@imobiliaria.example.com" },
    ]);
});

afterAll(async () => {
  await reset();
  await app.close();
});

/** Venda publicada e sem pendência no VRSync; devolve o imóvel e a oferta. */
async function listing(title: string) {
  const propertyId = await createListing(
    db,
    {
      type: "apartment",
      title: `${title} perto da praia`,
      description:
        "Apartamento ventilado no terceiro andar, a quatro quadras da orla, com varanda.",
      bedrooms: 3,
      bathrooms: 2,
      parkingSpaces: 1,
      builtArea: 92,
      landArea: null,
      cityCode: 2925303,
      city: "",
      neighborhoodId: await seedNeighborhood(db, "Centro"),
      reference: "",
      postalCode: "45810000",
      latitude: null,
      longitude: null,
      locationPrecision: "neighborhood",
    },
    { purpose: "sale", priceCents: 45_000_000 },
  );
  const offerId = (await findProperty(db, propertyId))?.offers[0]?.id ?? "";
  await publishOffer(db, propertyId, offerId);
  const now = new Date();
  await db.insert(propertyPhotos).values(
    [1, 2, 3, 4, 5].map((position) => ({
      id: crypto.randomUUID(),
      propertyId,
      storageKey: `${crypto.randomUUID()}.jpg`,
      format: "jpeg" as const,
      width: 1600,
      height: 1067,
      byteSize: 400_000,
      position,
      createdAt: now,
      updatedAt: now,
    })),
  );
  return { propertyId, offerId };
}

async function marketplace(origin: string, { notify = false } = {}) {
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
        capabilities: notify ? ["feed.read", "feed.notify"] : ["feed.read"],
        statusEndpoint: `${origin}/api/conexoes/status`,
        webhookEndpoint: notify ? `${origin}/avisos` : null,
        connectionToken: `mkt_conexao_${randomBytes(24).toString("base64url")}`,
        secret: config.AUTH_SECRET,
      },
    },
    users.owner.id,
  );
  if (result === "limit") throw new Error("limite");
  return { id: result.id, key };
}

async function manual(name = "Portal Exemplo") {
  const result = await createManualConnection(db, users.owner.id, name);
  if (result === "limit") throw new Error("limite");
  return { id: result.id, key: result.token };
}

async function portal(name: string): Promise<Portal> {
  const result = await portals.add(db, users.owner.id, name);
  if (result === "limit") throw new Error("limite");
  return result;
}

/** Ids que a conexão da chave lê no feed. */
async function feedIds(key: string): Promise<string[]> {
  const response = await app.inject({
    url: FEED_V2_PATH,
    headers: { authorization: `Bearer ${key}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { offers: { id: string }[] }).offers.map((offer) => offer.id);
}

/** Ids que a busca devolve para a conexão da chave. */
async function lookupIds(key: string, ids: string[]): Promise<string[]> {
  const response = await app.inject({
    url: `${FEED_V2_LOOKUP_PATH}?ids=${ids.join(",")}`,
    headers: { authorization: `Bearer ${key}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { offers: { id: string }[] }).offers.map((offer) => offer.id);
}

/** Imóveis (ListingID) no XML do portal. */
async function xmlIds({ id }: { id: string }): Promise<string[]> {
  const url = new URL((await portals.list(db)).find((item) => item.id === id)?.url ?? "");
  const response = await app.inject({ url: `${url.pathname}${url.search}` });
  expect(response.statusCode).toBe(200);
  return [...response.body.matchAll(/<ListingID>([^<]+)<\/ListingID>/g)].map((m) => m[1] ?? "");
}

/** Escolha só num destino, como a tela de cada um grava (#400). */
const choose = (destinationId: string, offerId: string, shared: boolean, changedAt = new Date()) =>
  db
    .insert(destinationOffers)
    .values({ destinationId, offerId, shared, changedAt })
    .onDuplicateKeyUpdate({ set: { shared, changedAt } });

const rowsOf = (destinationId: string) =>
  db.select().from(destinationOffers).where(eq(destinationOffers.destinationId, destinationId));

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
const sorted = (...ids: string[]) => [...ids].sort();

describe("feeds por destino", () => {
  it("a mesma oferta vai a um marketplace e não a outro, na página e na busca", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const first = await marketplace(MARKETPLACE);
    const second = await marketplace(VITRINE);
    await choose(first.id, a.offerId, false);
    await choose(second.id, b.offerId, false);

    expect(await feedIds(first.key)).toEqual([b.offerId]);
    expect(await feedIds(second.key)).toEqual([a.offerId]);
    const both = [a.offerId, b.offerId];
    expect(await lookupIds(first.key, both)).toEqual([b.offerId]);
    expect(await lookupIds(second.key, both)).toEqual([a.offerId]);
    expect(await lookupIds(first.key, [a.offerId])).toEqual([]);

    // Marcada de novo, a linha fica com shared = true e a oferta volta.
    await choose(first.id, a.offerId, true);
    expect(await feedIds(first.key)).toEqual(sorted(...both));
  });

  it("a mesma oferta vai a um portal e não a outro", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const first = await portal("Portal Um");
    const second = await portal("Portal Dois");
    await choose(first.id, a.offerId, false);
    expect(await xmlIds(first)).toEqual([b.propertyId]);
    expect((await xmlIds(second)).sort()).toEqual(sorted(a.propertyId, b.propertyId));
  });

  it("a oferta nova entra em todos os destinos sem gravar nada", async () => {
    const connection = await marketplace(MARKETPLACE);
    const site = await portal("Portal Um");
    const a = await listing("Apartamento A");
    expect(await feedIds(connection.key)).toEqual([a.offerId]);
    expect(await xmlIds(site)).toEqual([a.propertyId]);
    expect(await db.select().from(destinationOffers)).toEqual([]);
  });

  it("desligado no meio da leitura, o destino não recebe o que o dono tirou", async () => {
    const { offerId } = await listing("Apartamento A");
    const connection = await manual();
    const site = await portal("Portal Um");
    for (const { id } of [connection, site]) await choose(id, offerId, false);
    // A chave foi conferida antes de desligar; as ofertas são lidas depois.
    const key = new URL(site.url).searchParams.get("chave") ?? "";
    expect(await verifyToken(db, connection.key)).toBe(connection.id);
    expect(await portals.verify(db, key)).toBe(site.id);
    await revokeConnection(db, connection.id);
    await portals.disable(db, site.id);

    for (const { id } of [connection, site]) {
      expect(await rowsOf(id)).toEqual([]);
      expect(await listPublishedOffers(db, { selection: { destinationId: id } })).toEqual([]);
    }
  });
});

describe("destino novo", () => {
  it("começa pelo ponto de partida do tipo: o que o dono tirou antes não aparece", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    // Sem destino nenhum, a escolha só muda o ponto de partida.
    await saveStartingPoint(db, "marketplace", [a.offerId, b.offerId], [b.offerId]);
    await saveStartingPoint(db, "portal", [a.offerId, b.offerId], [a.offerId]);
    expect(await db.select().from(destinationOffers)).toEqual([]);

    expect(await feedIds((await marketplace(MARKETPLACE)).key)).toEqual([b.offerId]);
    expect(await feedIds((await manual()).key)).toEqual([b.offerId]);
    expect(await xmlIds(await portal("Portal Um"))).toEqual([a.propertyId]);
  });

  it("ligar destinos e escolher ao mesmo tempo, nos dois tipos, não dá deadlock", async () => {
    const { offerId } = await listing("Apartamento A");
    const first = await manual();
    const site = await portal("Portal Um");
    for (let round = 0; round < 8; round += 1) {
      const shared = round % 2 === 1;
      const [connection, added] = await Promise.all([
        manual(),
        portal("Portal Dois"),
        saveDestinationChoice(db, first.id, [{ shared, offerIds: [offerId] }]),
        saveDestinationChoice(db, site.id, [{ shared, offerIds: [offerId] }]),
      ]);
      expect(await feedIds(first.key)).toEqual(shared ? [offerId] : []);
      expect(await xmlIds(site)).toHaveLength(shared ? 1 : 0);
      await Promise.all([revokeConnection(db, connection.id), portals.disable(db, added.id)]);
    }
  });
});

describe("trocar a chave, desligar e reconectar", () => {
  it("trocar a chave preserva a seleção do marketplace e a do portal", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const old = await marketplace(MARKETPLACE);
    const site = await portal("Portal Um");
    await choose(old.id, a.offerId, false);
    await choose(site.id, b.offerId, false);

    const renewed = await marketplace(MARKETPLACE);
    expect(renewed.id).toBe(old.id);
    expect(await feedIds(renewed.key)).toEqual([b.offerId]);
    expect(await portals.rotate(db, site.id, users.owner.id)).toBe(true);
    expect(await xmlIds(site)).toEqual([a.propertyId]);
  });

  const endings: [string, (c: { id: string; key: string }) => Promise<unknown>][] = [
    ["o dono desliga", (c) => revokeConnection(db, c.id)],
    [
      "o marketplace encerra e o dono o tira da lista",
      async (c) => {
        const client = `${MARKETPLACE}/oauth/client.json`;
        expect(await revokeByMarketplace(db, c.key, client)).toBe("revoked");
        expect(await dismissEndedConnection(db, c.id)).toBe(true);
      },
    ],
    ["o código é reutilizado", (c) => revokeConnectionByTokenHash(db, hashToken(c.key))],
  ];
  for (const [name, end] of endings) {
    it(`reconectar o mesmo marketplace recupera a seleção dele: ${name}`, async () => {
      const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
      const old = await marketplace(MARKETPLACE);
      await choose(old.id, a.offerId, false);
      await end(old);
      expect(await rowsOf(old.id)).toHaveLength(1);

      const back = await marketplace(MARKETPLACE);
      expect(back.id).not.toBe(old.id);
      expect(await feedIds(back.key)).toEqual([b.offerId]);
      expect(await rowsOf(old.id)).toEqual([]);
      // Outra origem não herda nada: começa pelo ponto de partida.
      expect(await feedIds((await marketplace(VITRINE)).key)).toHaveLength(2);
    });
  }

  it("vale a seleção mais recente da origem, e a das conexões mais antigas sai", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const first = await marketplace(MARKETPLACE);
    await revokeConnection(db, first.id, new Date(Date.now() - MINUTE));
    const second = await marketplace(MARKETPLACE);
    await choose(second.id, b.offerId, false);
    // Sobra de uma conexão antiga, como a migração deixa.
    await choose(first.id, a.offerId, false);
    await revokeConnection(db, second.id);

    const third = await marketplace(MARKETPLACE);
    expect(await feedIds(third.key)).toEqual([a.offerId]);
    expect(await rowsOf(first.id)).toEqual([]);
    expect(await rowsOf(second.id)).toEqual([]);
  });

  it("a oferta criada com o marketplace desligado segue o ponto de partida, como o consentimento conta", async () => {
    const a = await listing("Apartamento A");
    const old = await marketplace(MARKETPLACE);
    await choose(old.id, a.offerId, false);
    await revokeConnection(db, old.id);
    await pause();
    const [b, c] = [await listing("Apartamento B"), await listing("Apartamento C")];
    // Só o ponto de partida: a seleção guardada não conhece a oferta.
    await db.update(offers).set({ shareOnMarketplace: false }).where(eq(offers.id, b.offerId));

    const selection = await selectionForOrigin(db, MARKETPLACE);
    const expected = (await listPublishedOffers(db, { selection })).map((offer) => offer.id);
    expect(expected).toEqual([c.offerId]);
    expect(await feedIds((await marketplace(MARKETPLACE)).key)).toEqual(expected);
  });

  it("a conexão manual e o portal perdem a seleção ao desligar e começam pelo ponto de partida", async () => {
    const a = await listing("Apartamento A");
    const byOwner = await manual();
    const byMarketplace = await manual("Vitrine Exemplo");
    const site = await portal("Portal Um");
    const kept = await portal("Portal Dois");
    for (const { id } of [byOwner, byMarketplace, site, kept]) await choose(id, a.offerId, false);

    expect(await revokeConnection(db, byOwner.id)).toBe(true);
    expect(await revokeByMarketplace(db, byMarketplace.key, undefined)).toBe("revoked");
    expect(await portals.disable(db, site.id)).toBe(true);
    for (const { id } of [byOwner, byMarketplace, site]) expect(await rowsOf(id)).toEqual([]);
    // Desligar um não mexe no outro.
    expect(await xmlIds(kept)).toEqual([]);

    expect(await feedIds((await manual()).key)).toEqual([a.offerId]);
    expect(await xmlIds(await portal("Portal Um"))).toEqual([a.propertyId]);
  });
});

describe("aviso de mudança por conexão", () => {
  const offerIdsTo = (origin: string) =>
    sent
      .filter((item) => item.url.startsWith(origin))
      .flatMap(({ notice }) => ("offerIds" in notice ? notice.offerIds : [notice.type]));
  const dispatch = () => dispatchNotices(deps, new Date(Date.now() + 10 * MINUTE));

  it("a escolha e as ofertas de um marketplace não geram aviso para o outro", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const first = await marketplace(MARKETPLACE, { notify: true });
    const second = await marketplace(VITRINE, { notify: true });
    const since = new Date();
    await pause();
    const changed = async (id: string) =>
      (await changedOffersSince(db, id, since)).map((item) => item.id);

    await choose(first.id, a.offerId, false);
    expect(await changed(first.id)).toEqual([a.offerId]);
    expect(await changed(second.id)).toEqual([]);

    // Editar a oferta que só um recebe avisa só esse. A desmarcada continua
    // no aviso do primeiro só pela data da escolha.
    await updateOffer(db, b.propertyId, b.offerId, {
      priceCents: 43_000_000,
      terms: { conditions: noConditions() },
    } as Parameters<typeof updateOffer>[3]);
    await choose(second.id, b.offerId, false, since);
    expect(sorted(...(await changed(first.id)))).toEqual(sorted(a.offerId, b.offerId));
    expect(await changed(second.id)).toEqual([]);

    // O registro que vale para todas passa pela seleção; a apagada vai a todas.
    await recordOfferChanges(db, [a.offerId, b.offerId]);
    expect(await changed(second.id)).toEqual([a.offerId]);
    await db.delete(properties).where(eq(properties.id, b.propertyId));
    expect(sorted(...(await changed(second.id)))).toEqual(sorted(a.offerId, b.offerId));

    expect(await dispatch()).toEqual(["delivered", "delivered"]);
    expect(sorted(...offerIdsTo(VITRINE))).toEqual(sorted(a.offerId, b.offerId));
  });

  it("salvar a mesma escolha não avisa; a que mudou marca só a conexão afetada", async () => {
    const a = await listing("Apartamento A");
    const first = await marketplace(MARKETPLACE, { notify: true });
    const second = await marketplace(VITRINE, { notify: true });
    await choose(second.id, a.offerId, false, new Date(Date.now() - MINUTE));
    await pause();

    await saveDestinationChoice(db, first.id, [{ shared: false, offerIds: [a.offerId] }]);
    const due = async (id: string) =>
      (
        await db
          .select({ due: marketplaceConnections.noticeDueAt })
          .from(marketplaceConnections)
          .where(eq(marketplaceConnections.id, id))
      )[0]?.due;
    expect(await due(first.id)).not.toBeNull();
    expect(await due(second.id)).toBeNull();
    expect(await dispatch()).toEqual(["delivered"]);
    expect(offerIdsTo(MARKETPLACE)).toEqual([a.offerId]);
    expect(offerIdsTo(VITRINE)).toEqual([]);

    const before = await rowsOf(first.id);
    await pause();
    await saveDestinationChoice(db, first.id, [{ shared: false, offerIds: [a.offerId] }]);
    expect(await rowsOf(first.id)).toEqual(before);
    expect(await dispatch()).toEqual([]);
  });

  it("a seleção copiada ao conectar ou recuperada ao reconectar não gera aviso", async () => {
    const a = await listing("Apartamento A");
    await saveStartingPoint(db, "marketplace", [a.offerId], []);
    for (let round = 0; round < 2; round += 1) {
      const { id } = await marketplace(MARKETPLACE, { notify: true });
      expect(await rowsOf(id)).toHaveLength(1);
      const [row] = await db
        .select()
        .from(marketplaceConnections)
        .where(eq(marketplaceConnections.id, id));
      expect(await changedOffersSince(db, id, row?.noticeWatermark ?? new Date(0))).toEqual([]);
      await revokeConnection(db, id);
      await pause();
    }
  });
});

describe("escolha de cada destino e ponto de partida (#400)", () => {
  const choiceOf = (id: string, offerIds: string[], shared: boolean) =>
    saveDestinationChoice(db, id, [{ shared, offerIds }]);

  it("a escolha de um destino não muda os outros do tipo nem o ponto de partida", async () => {
    const a = await listing("Apartamento A");
    const first = await marketplace(MARKETPLACE);
    const second = await marketplace(VITRINE);
    const one = await portal("Portal Um");
    const two = await portal("Portal Dois");

    expect(await choiceOf(first.id, [a.offerId], false)).toBe(true);
    expect(await choiceOf(one.id, [a.offerId], false)).toBe(true);
    expect(await feedIds(first.key)).toEqual([]);
    expect(await feedIds(second.key)).toEqual([a.offerId]);
    expect(await xmlIds(one)).toEqual([]);
    expect(await xmlIds(two)).toEqual([a.propertyId]);
    const [offer] = await db.select().from(offers).where(eq(offers.id, a.offerId));
    expect([offer?.shareOnMarketplace, offer?.shareOnPortals]).toEqual([true, true]);
    expect(await feedIds((await manual()).key)).toEqual([a.offerId]);
  });

  it("o ponto de partida só vale para os destinos novos", async () => {
    const a = await listing("Apartamento A");
    const active = await marketplace(MARKETPLACE);
    const site = await portal("Portal Um");
    const off = await marketplace(VITRINE);
    await revokeConnection(db, off.id);

    await saveStartingPoint(db, "marketplace", [a.offerId], []);
    await saveStartingPoint(db, "portal", [a.offerId], []);
    expect(await feedIds(active.key)).toEqual([a.offerId]);
    expect(await xmlIds(site)).toEqual([a.propertyId]);
    // A reconexão recupera a seleção guardada, e não o ponto de partida novo.
    expect(await feedIds((await marketplace(VITRINE)).key)).toEqual([a.offerId]);
    expect(await feedIds((await manual()).key)).toEqual([]);
    expect(await xmlIds(await portal("Portal Dois"))).toEqual([]);
  });

  it("uma oferta apagada com a tela aberta não impede salvar as outras", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const connection = await manual();
    await db.delete(properties).where(eq(properties.id, a.propertyId));
    await choiceOf(connection.id, [a.offerId, b.offerId], false);
    expect(await feedIds(connection.key)).toEqual([]);
    expect(await rowsOf(connection.id)).toHaveLength(1);
  });

  it("destino desligado com a tela aberta: nada é gravado", async () => {
    const a = await listing("Apartamento A");
    const connection = await marketplace(MARKETPLACE);
    const site = await portal("Portal Um");
    await revokeConnection(db, connection.id);
    await portals.disable(db, site.id);
    expect(await choiceOf(connection.id, [a.offerId], false)).toBe(false);
    expect(await choiceOf(site.id, [a.offerId], false)).toBe(false);
    expect(await db.select().from(destinationOffers)).toEqual([]);
  });
});

describe("exportação e importação: só o ponto de partida (#399)", () => {
  const storage = createStorage(config);

  async function exportPackage() {
    const parts: Buffer[] = [];
    for await (const part of writeZip(exportEntries(db, storage))) parts.push(part);
    const path = join(mkdtempSync(join(tmpdir(), "selecao-importacao-")), "pacote.zip");
    writeFileSync(path, Buffer.concat(parts));
    return path;
  }

  async function exportedData(path: string) {
    const zip = await ZipReader.open(path, 100);
    const text = String(await zip.read(DATA_ENTRY, 10_000_000));
    await zip.close();
    const data = JSON.parse(text) as {
      properties: {
        id: string;
        offers: { shareOnMarketplace: boolean; shareOnPortals: boolean }[];
      }[];
    };
    return { text, data };
  }

  const importInto = (path: string) => importArchive(db, storage, path, { replaceIdentity: false });

  /** As fotos dos testes não têm arquivo: a importação traz o imóvel sem elas. */
  async function restorePhotos(propertyIds: string[]) {
    const now = new Date();
    await db.insert(propertyPhotos).values(
      propertyIds.flatMap((propertyId) =>
        [1, 2, 3, 4, 5].map((position) => ({
          id: crypto.randomUUID(),
          propertyId,
          storageKey: `${crypto.randomUUID()}.jpg`,
          format: "jpeg" as const,
          width: 1600,
          height: 1067,
          byteSize: 400_000,
          position,
          createdAt: now,
          updatedAt: now,
        })),
      ),
    );
  }

  /** Três imóveis: um fora dos marketplaces, um fora dos portais, um em todos. */
  async function catalog() {
    const [a, b, c] = [
      await listing("Apartamento A"),
      await listing("Apartamento B"),
      await listing("Apartamento C"),
    ];
    const all = [a.offerId, b.offerId, c.offerId];
    await saveStartingPoint(db, "marketplace", all, [b.offerId, c.offerId]);
    await saveStartingPoint(db, "portal", all, [a.offerId, c.offerId]);
    return { a, b, c };
  }

  it("leva o ponto de partida, sem a lista de destinos, a seleção de cada um nem segredos", async () => {
    const { a, b, c } = await catalog();
    const connection = await marketplace(MARKETPLACE);
    const site = await portal("Portal Um");
    await choose(connection.id, c.offerId, false);
    await choose(site.id, c.offerId, false);

    const { text, data } = await exportedData(await exportPackage());
    const marks = new Map(
      data.properties.map((property) => [
        property.id,
        [property.offers[0]?.shareOnMarketplace, property.offers[0]?.shareOnPortals],
      ]),
    );
    expect(marks.get(a.propertyId)).toEqual([false, true]);
    expect(marks.get(b.propertyId)).toEqual([true, false]);
    // Tirada de um destino só: o ponto de partida não muda.
    expect(marks.get(c.propertyId)).toEqual([true, true]);
    const url = new URL((await portals.list(db))[0]?.url ?? "");
    for (const secret of [
      connection.id,
      connection.key,
      hashToken(connection.key),
      MARKETPLACE,
      "Marketplace Exemplo",
      site.id,
      "Portal Um",
      ...url.searchParams.values(),
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("em outra instalação, a oferta fora do ponto de partida não entra no destino novo", async () => {
    const { a, b, c } = await catalog();
    const path = await exportPackage();
    await reset();
    users = await seedUsers(db);
    await db
      .insert(appSettings)
      .values({ key: SITE_KEYS.email, value: "contato@imobiliaria.example.com" })
      .onDuplicateKeyUpdate({ set: { value: "contato@imobiliaria.example.com" } });

    expect((await importInto(path)).properties.added).toBe(3);
    expect(await db.select().from(destinationOffers)).toEqual([]);
    await restorePhotos([a.propertyId, b.propertyId, c.propertyId]);
    expect((await feedIds((await marketplace(MARKETPLACE)).key)).sort()).toEqual(
      sorted(b.offerId, c.offerId),
    );
    expect((await xmlIds(await portal("Portal Um"))).sort()).toEqual(
      sorted(a.propertyId, c.propertyId),
    );
  });

  it("em um site com destinos, as ofertas importadas entram pelo ponto de partida", async () => {
    const { a, b, c } = await catalog();
    const path = await exportPackage();
    await db.delete(properties);

    const connection = await marketplace(MARKETPLACE);
    const byHand = await manual();
    const site = await portal("Portal Um");
    // Desligado antes da importação: a seleção guardada também recebe a escolha.
    const off = await marketplace(VITRINE);
    await revokeConnection(db, off.id);

    expect((await importInto(path)).properties.added).toBe(3);
    await restorePhotos([a.propertyId, b.propertyId, c.propertyId]);

    const inMarketplaces = sorted(b.offerId, c.offerId);
    expect((await feedIds(connection.key)).sort()).toEqual(inMarketplaces);
    expect((await feedIds(byHand.key)).sort()).toEqual(inMarketplaces);
    expect((await xmlIds(site)).sort()).toEqual(sorted(a.propertyId, c.propertyId));
    expect((await feedIds((await marketplace(VITRINE)).key)).sort()).toEqual(inMarketplaces);
  });

  it("um pacote anterior (1.0) continua entrando, e a oferta desmarcada nele não volta", async () => {
    const { a, b, c } = await catalog();
    const connection = await marketplace(MARKETPLACE);
    const { data } = await exportedData(await exportPackage());
    // O que uma instalação 1.0 gravava: sem demandas e sem os campos opcionais novos.
    const newer = [
      "shareWithAgents",
      "maxGuests",
      "minNights",
      "cleaningFeeCents",
      "seasonalRules",
    ];
    const old = JSON.stringify({ ...data, demands: undefined }, (key, value) =>
      newer.includes(key) || key === "videoUrl" || key === "tourUrl" ? undefined : value,
    );
    const parts: Buffer[] = [];
    const manifest = { format: EXPORT_FORMAT, version: "1.0" };
    for await (const part of writeZip([
      { name: DATA_ENTRY, data: Buffer.from(old), compress: true },
      { name: MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(manifest)) },
    ])) {
      parts.push(part);
    }
    const path = join(mkdtempSync(join(tmpdir(), "selecao-antiga-")), "pacote.zip");
    writeFileSync(path, Buffer.concat(parts));
    await db.delete(properties);

    expect((await importInto(path)).properties.added).toBe(3);
    await restorePhotos([a.propertyId, b.propertyId, c.propertyId]);
    expect((await feedIds(connection.key)).sort()).toEqual(sorted(b.offerId, c.offerId));
    expect((await xmlIds(await portal("Portal Um"))).sort()).toEqual(
      sorted(a.propertyId, c.propertyId),
    );
  });
});

describe("migração 0046", () => {
  it("cada feed entrega as mesmas ofertas de antes, e a reconexão não traz de volta as tiradas", async () => {
    const [a, b, c] = [
      await listing("Apartamento A"),
      await listing("Apartamento B"),
      await listing("Apartamento C"),
    ];
    await addOffer(db, c.propertyId, { purpose: "rent", priceCents: 280_000 });
    const active = await marketplace(MARKETPLACE);
    const copied = await manual();
    const revoked = await marketplace(VITRINE);
    await revokeConnection(db, revoked.id);
    const revokedManual = await manual("Desligada");
    await revokeConnection(db, revokedManual.id);
    const redirect = await manual("Antiga");
    await revokeConnection(db, redirect.id);
    await db
      .update(marketplaceConnections)
      .set({ connectedVia: "redirect" })
      .where(eq(marketplaceConnections.id, redirect.id));
    const site = await portal("Portais");
    const offPortal = await portal("Desligado");
    await portals.disable(db, offPortal.id);

    // O site como a versão anterior o deixou: a escolha só nas colunas da oferta.
    await db.update(offers).set({ shareOnMarketplace: false }).where(eq(offers.id, a.offerId));
    await db.update(offers).set({ shareOnPortals: false }).where(eq(offers.id, b.offerId));
    await db.delete(destinationOffers);
    const before = await db.select().from(offers);

    const source = await readFile(
      new URL("../drizzle/0046_selecao_por_destino.sql", import.meta.url),
      "utf8",
    );
    const copies = source
      .split("--> statement-breakpoint")
      .filter((statement) => statement.includes("INSERT INTO"));
    expect(copies).toHaveLength(2);
    for (const statement of copies) await db.execute(sql.raw(statement));

    expect(await feedIds(active.key)).toEqual(sorted(b.offerId, c.offerId));
    expect(await feedIds(copied.key)).toEqual(sorted(b.offerId, c.offerId));
    expect((await xmlIds(site)).sort()).toEqual(sorted(a.propertyId, c.propertyId));
    for (const { id } of [revoked, redirect]) {
      expect(await rowsOf(id)).toMatchObject([{ offerId: a.offerId, shared: false }]);
    }
    for (const { id } of [revokedManual, offPortal]) expect(await rowsOf(id)).toEqual([]);
    // As colunas antigas não mudam: a escolha atual é o ponto de partida.
    expect(await db.select().from(offers)).toEqual(before);

    expect(await feedIds((await marketplace(VITRINE)).key)).toEqual(sorted(b.offerId, c.offerId));
  });
});
