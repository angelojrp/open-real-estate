import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { Value } from "typebox/value";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  addOffer,
  createAttribute,
  publishOffer,
  setOfferAvailability,
  setResponsibleMember,
  updateAttribute,
  updateDetails,
  updateOffer,
  updateProperty,
  withdrawOffer,
} from "../src/catalog/catalog.js";
import { noConditions } from "../src/catalog/model.js";
import {
  linkLegacyNeighborhoods,
  mergeNeighborhoods,
  updateNeighborhood,
} from "../src/catalog/neighborhoods.js";
import { addPhotos, deletePhoto, listPhotos, replacePhoto } from "../src/catalog/photos.js";
import { linkLegacyCities } from "../src/catalog/places.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  feedOfferChanges,
  marketplaceConnections,
  offers,
  properties,
  propertyAttributeValues,
} from "../src/db/schema.js";
import {
  activateConnectionKey,
  endConnectionByMarketplace,
  generateToken,
  listConnections,
  revokeConnection,
} from "../src/marketplace/credentials.js";
import { loadFeedLookup } from "../src/marketplace/feed.js";
import {
  hasNotifiableConnection,
  markCatalogReset,
  recordOfferChanges,
} from "../src/marketplace/notice-marks.js";
import {
  changedOffersSince,
  dispatchNotices,
  type NoticeDeps,
  type SendNotice,
} from "../src/marketplace/notices.js";
import { ChangeNotice } from "../src/marketplace/protocol.js";
import { sanitizeImage } from "../src/media/images.js";
import { createStorage } from "../src/media/storage.js";
import { exportEntries } from "../src/portability/export.js";
import { importArchive } from "../src/portability/import.js";
import { writeZip } from "../src/portability/zip.js";
import {
  saveAgentSharing,
  saveDestinationChoice,
  saveStartingPoint,
} from "../src/routes/panel/sharing.js";
import {
  loadSiteIdentity,
  parseSiteProfile,
  saveSiteAbout,
  saveSiteProfile,
} from "../src/site/settings.js";
import { createMember, deleteMember, updateMember, updateMemberContact } from "../src/site/team.js";
import {
  browse,
  type CookieJar,
  createListingByPanel,
  csrfToken,
  loginWithLink,
  type SeededUsers,
  seedUsers,
} from "./auth-helpers.js";
import { scanFeedWriters } from "./feed-writers.js";
import { JPEG, PNG } from "./fixtures/images.js";
import {
  createTestApp,
  resetAuthData,
  resetCatalogData,
  seedNeighborhood,
  TEST_BASE_URL,
} from "./helpers.js";

/**
 * Toda mudança visível no feed gera aviso (ADR-023, #375): os avisos
 * explícitos (oferta apagada, divulgação, anunciante, importação, migração e
 * revogação) e a rede de segurança, que percorre as funções de escrita nas
 * tabelas do feed. O envio é um dublê (SendNotice) que guarda o que recebeu.
 */

const MARKETPLACE = "https://marketplace.exemplo.test";
const WEBHOOK = `${MARKETPLACE}/api/conexoes/avisos`;
const MINUTE = 60_000;
const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface Sent {
  url: string;
  token: string;
  notice: ChangeNotice;
}
const sent: Sent[] = [];
let respondWith = 202;
const send: SendNotice = async (url, body, token) => {
  sent.push({ url, token, notice: JSON.parse(body.toString("utf8")) as ChangeNotice });
  return { status: respondWith };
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

const image = (data: Buffer) => {
  const result = sanitizeImage(data);
  if (!result.ok) throw new Error("imagem de teste recusada");
  return result;
};

const pause = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const { app, db, mailer, config } = await createTestApp();
const storage = createStorage({ MEDIA_DIR: mkdtempSync(join(tmpdir(), "aviso-cobertura-")) });
const deps: NoticeDeps = { db, secret: config.AUTH_SECRET, send, log: { warn: () => undefined } };

afterAll(async () => {
  await resetCatalogData(db);
  await db.delete(feedOfferChanges);
  await db.delete(marketplaceConnections);
  await app.close();
});

let users: SeededUsers;
let owner: CookieJar;
let connectionToken = "";
let neighborhoodId = "";

/** Conexão por OAuth, com ou sem o aviso; devolve o id. */
async function connect(webhookEndpoint: string | null = WEBHOOK) {
  const result = await activateConnectionKey(
    db,
    generateToken(),
    {
      kind: "oauth",
      name: "Marketplace Exemplo",
      origin: MARKETPLACE,
      details: {
        clientId: `${MARKETPLACE}/oauth/client.json`,
        policyUri: `${MARKETPLACE}/privacidade`,
        capabilities: webhookEndpoint ? ["feed.read", "feed.notify"] : ["feed.read"],
        statusEndpoint: `${MARKETPLACE}/api/conexoes/status`,
        webhookEndpoint,
        connectionToken,
        secret: config.AUTH_SECRET,
      },
    },
    users.owner.id,
  );
  if (result === "limit") throw new Error("limite");
  return result.id;
}

const connection = async (id: string) => {
  const [found] = await db
    .select()
    .from(marketplaceConnections)
    .where(eq(marketplaceConnections.id, id));
  if (!found) throw new Error("conexão sumiu");
  return found;
};

/** Imóvel publicado pelo painel; devolve o imóvel e a oferta. */
async function publishedListing(title = listing.title) {
  const id = await createListingByPanel(app, owner, { ...listing, neighborhoodId, title });
  const [offer] = await db.select().from(offers).where(eq(offers.propertyId, id));
  if (!offer) throw new Error("oferta não criada");
  const csrf = await csrfToken(app, owner, "/painel/imoveis/novo");
  const response = await browse(app, owner, {
    method: "POST",
    url: `/painel/imoveis/${id}/ofertas/${offer.id}/publicar`,
    form: { _csrf: csrf },
  });
  expect(response.statusCode).toBe(303);
  return { propertyId: id, offerId: offer.id };
}

/** Uma rodada do despachante bem depois do prazo do agrupamento. */
async function dispatchLater() {
  return dispatchNotices(deps, new Date(Date.now() + 10 * MINUTE));
}

const types = () => sent.map((item) => item.notice.type);
const offerIdsOf = (notice: ChangeNotice | undefined) =>
  notice && "offerIds" in notice ? [...notice.offerIds] : [];

const identity = () => loadSiteIdentity(db, "Imobiliária Exemplo");

beforeEach(async () => {
  await resetCatalogData(db);
  await db.delete(feedOfferChanges);
  await db.delete(marketplaceConnections);
  await resetAuthData(db);
  users = await seedUsers(db);
  owner = await loginWithLink(app, mailer, users.owner.email);
  neighborhoodId = await seedNeighborhood(db, "Coroa Vermelha", { cityCode: 2927705 });
  connectionToken = `mkt_conexao_${randomBytes(24).toString("base64url")}`;
  sent.length = 0;
  respondWith = 202;
});

describe("avisos explícitos (#375)", () => {
  const lookup = async (connectionId: string, offerId: string) =>
    (await loadFeedLookup(db, connectionId, await identity(), TEST_BASE_URL, [offerId])).offers;

  it("apagar uma oferta manda o id, e a busca por ids não o devolve mais", async () => {
    const { propertyId, offerId } = await publishedListing();
    const id = await connect();
    expect(await lookup(id, offerId)).toHaveLength(1);

    await db.delete(properties).where(eq(properties.id, propertyId));
    await recordOfferChanges(db, [offerId]);
    expect((await connection(id)).noticeDueAt).not.toBeNull();

    expect(await dispatchLater()).toEqual(["delivered"]);
    expect(types()).toEqual(["offers.changed"]);
    expect(offerIdsOf(sent[0]?.notice)).toEqual([offerId]);
    expect(Value.Check(ChangeNotice, sent[0]?.notice)).toBe(true);
    expect(await lookup(id, offerId)).toEqual([]);
  });

  it("sem conexão com aviso, nada é registrado", async () => {
    const { offerId } = await publishedListing();
    await connect(null);
    expect(await hasNotifiableConnection(db)).toBe(false);
    await recordOfferChanges(db, [offerId]);
    await markCatalogReset(db);
    expect(await db.select().from(feedOfferChanges)).toEqual([]);
  });

  it("desmarcar e marcar na tela do marketplace avisa o id; ponto de partida e agentes não", async () => {
    const { offerId } = await publishedListing();
    const id = await connect();
    const choose = (shared: boolean) =>
      saveDestinationChoice(db, id, [{ shared, offerIds: [offerId] }]);

    await saveStartingPoint(db, "portal", [offerId], []);
    await saveStartingPoint(db, "marketplace", [offerId], []);
    await saveAgentSharing(db, [offerId], []);
    expect((await connection(id)).noticeDueAt).toBeNull();
    expect(await lookup(id, offerId)).toHaveLength(1);

    await choose(false);
    // A escolha é da conexão (#398): não passa pelo registro que vale para todas.
    expect(await db.select().from(feedOfferChanges)).toEqual([]);
    expect(await dispatchLater()).toEqual(["delivered"]);
    expect(offerIdsOf(sent.at(-1)?.notice)).toEqual([offerId]);
    expect(await lookup(id, offerId)).toEqual([]);

    // Gravar a mesma escolha de novo não muda nada.
    await pause();
    await choose(false);
    expect(await dispatchLater()).toEqual([]);

    await choose(true);
    expect(await dispatchLater()).toEqual(["delivered"]);
    expect(offerIdsOf(sent.at(-1)?.notice)).toEqual([offerId]);
    expect(await lookup(id, offerId)).toHaveLength(1);
  });

  it("mudar nome, CRECI, WhatsApp ou e-mail do site manda advertiser.changed; o resto não", async () => {
    const id = await connect();
    const current = await identity();
    const profile = (changes: Record<string, string>) => {
      const parsed = parseSiteProfile({
        name: current.name,
        cities: "Porto Seguro",
        color: current.color,
        whatsapp: "",
        tagline: "",
        email: "",
        phone: "",
        address: "",
        hours: "",
        replyDeadline: "",
        appearance: "auto",
        state: "",
        instagram: "",
        facebook: "",
        youtube: "",
        ...changes,
      });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
      return parsed.profile;
    };

    await saveSiteProfile(db, profile({ tagline: "Casas perto do mar" }), ["tagline"]);
    expect((await connection(id)).noticeAdvertiserAt).toBeNull();

    for (const [fields, changes] of [
      [["name"], { name: "Imobiliária Mar Azul" }],
      [["whatsapp"], { whatsapp: "(73) 99999-0000" }],
      [["email"], { email: "contato@imobiliaria-exemplo.test" }],
    ] as const) {
      await db.update(marketplaceConnections).set({ noticeAdvertiserAt: null });
      await saveSiteProfile(db, profile(changes), fields);
      expect((await connection(id)).noticeAdvertiserAt).not.toBeNull();
      // O mesmo valor de novo não marca.
      await db.update(marketplaceConnections).set({ noticeAdvertiserAt: null });
      await saveSiteProfile(db, profile(changes), fields);
      expect((await connection(id)).noticeAdvertiserAt).toBeNull();
    }

    await saveSiteAbout(db, {
      aboutText: undefined,
      activeSince: undefined,
      creci: "CRECI 1234-J",
    });
    const marked = await connection(id);
    expect(marked.noticeAdvertiserAt).not.toBeNull();
    expect(marked.noticeDueAt).not.toBeNull();

    // Falha: a marca fica, e a nova tentativa repete o mesmo aviso.
    respondWith = 503;
    expect(await dispatchLater()).toEqual(["failed"]);
    expect((await connection(id)).noticeAdvertiserAt).not.toBeNull();
    respondWith = 202;
    expect(await dispatchNotices(deps, new Date(Date.now() + 30 * MINUTE))).toEqual(["delivered"]);
    expect(types()).toEqual(["advertiser.changed", "advertiser.changed"]);
    expect(sent[1]?.notice.eventId).toBe(sent[0]?.notice.eventId);
    expect(Value.Check(ChangeNotice, sent[1]?.notice)).toBe(true);
    expect((await connection(id)).noticeAdvertiserAt).toBeNull();
  });

  it("importar imóveis manda um catalog.reset, e não um aviso por oferta", async () => {
    await publishedListing("Casa um");
    await publishedListing("Casa dois");
    const parts: Buffer[] = [];
    for await (const part of writeZip(exportEntries(db, storage))) parts.push(part);
    const path = join(mkdtempSync(join(tmpdir(), "aviso-importacao-")), "pacote.zip");
    writeFileSync(path, Buffer.concat(parts));
    await resetCatalogData(db);
    const id = await connect();

    const report = await importArchive(db, storage, path, { replaceIdentity: false });
    expect(report.properties.added).toBe(2);
    expect((await connection(id)).noticeResetAt).not.toBeNull();
    // Uma edição depois da importação vai junto no catalog.reset.
    const [offer] = await db.select().from(offers).limit(1);
    await db
      .update(offers)
      .set({ updatedAt: new Date() })
      .where(eq(offers.id, offer?.id ?? ""));

    expect(await dispatchLater()).toEqual(["delivered"]);
    expect(types()).toEqual(["catalog.reset"]);
    expect(Value.Check(ChangeNotice, sent[0]?.notice)).toBe(true);
    const after = await connection(id);
    expect(after.noticeResetAt).toBeNull();
    expect(after.noticeDueAt).toBeNull();
  });

  it("aplicar uma migração nova marca catalog.reset; sem migração nova, não", async () => {
    const id = await connect();
    await runMigrations(db, { migrator: async () => undefined });
    expect((await connection(id)).noticeResetAt).toBeNull();

    try {
      await runMigrations(db, {
        migrator: async (target) => {
          await target.execute(
            sql`insert into __drizzle_migrations (hash, created_at) values ('teste-aviso', 1)`,
          );
        },
      });
      const marked = await connection(id);
      expect(marked.noticeResetAt).not.toBeNull();
      expect(marked.noticeDueAt).not.toBeNull();
    } finally {
      await db.execute(sql`delete from __drizzle_migrations where hash = 'teste-aviso'`);
    }
  });

  it("desligar a conexão manda connection.revoked e só depois apaga o connection_token", async () => {
    const id = await connect();
    expect(await revokeConnection(db, id)).toBe(true);
    const revoked = await connection(id);
    expect(revoked.noticeRevokeAt).not.toBeNull();
    expect(revoked.connectionToken).not.toBeNull();

    expect(await dispatchNotices(deps, new Date())).toEqual(["delivered"]);
    expect(types()).toEqual(["connection.revoked"]);
    expect(sent[0]).toMatchObject({ url: WEBHOOK, token: connectionToken });
    expect(Value.Check(ChangeNotice, sent[0]?.notice)).toBe(true);
    const after = await connection(id);
    expect(after.connectionToken).toBeNull();
    expect(after.noticeRevokeAt).toBeNull();
    // Uma tentativa só.
    expect(await dispatchLater()).toEqual([]);
  });

  it("o desligamento que falha também apaga o token, depois da tentativa", async () => {
    const id = await connect();
    await revokeConnection(db, id);
    respondWith = 500;
    expect(await dispatchNotices(deps, new Date())).toEqual(["failed"]);
    expect(sent).toHaveLength(1);
    const after = await connection(id);
    expect(after.connectionToken).toBeNull();
    expect(after.noticeFailure).toBe("http-500");
    expect(await dispatchLater()).toEqual([]);
  });

  it("sem aviso, ou revogada pelo marketplace, a conexão não manda connection.revoked", async () => {
    const plain = await connect(null);
    await revokeConnection(db, plain);
    expect((await connection(plain)).connectionToken).toBeNull();
    expect((await connection(plain)).noticeRevokeAt).toBeNull();

    await db.delete(marketplaceConnections);
    const id = await connect();
    const { tokenHash } = await connection(id);
    expect(await endConnectionByMarketplace(db, id, tokenHash)).toBe(true);
    expect((await connection(id)).noticeRevokeAt).toBeNull();
    expect(await dispatchLater()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("uma reconexão da mesma origem é outra conexão: cada uma fica com o seu token", async () => {
    const id = await connect();
    const oldToken = connectionToken;
    await revokeConnection(db, id);
    connectionToken = `mkt_conexao_${randomBytes(24).toString("base64url")}`;
    const fresh = await connect();
    expect(fresh).not.toBe(id);
    expect(await dispatchNotices(deps, new Date())).toEqual(["delivered"]);
    expect(sent).toMatchObject([{ token: oldToken, notice: { type: "connection.revoked" } }]);
    expect((await connection(id)).connectionToken).toBeNull();
    expect((await connection(fresh)).connectionToken).not.toBeNull();
  });

  it("apaga o registro de ofertas que todas as marcas d'água já passaram", async () => {
    const { offerId } = await publishedListing();
    await connect();
    await recordOfferChanges(db, [offerId, "00000000-0000-4000-8000-000000000001"]);
    expect(await db.select().from(feedOfferChanges)).toHaveLength(2);
    expect(await dispatchLater()).toEqual(["delivered"]);
    // Ainda dentro da margem da marca d'água: fica.
    expect(await db.select().from(feedOfferChanges)).toHaveLength(2);
    await db.update(feedOfferChanges).set({ changedAt: new Date(Date.now() - 10 * MINUTE) });
    await dispatchLater();
    expect(await db.select().from(feedOfferChanges)).toEqual([]);
  });
});

/**
 * Rede de segurança (#375): cada função de src/ que escreve nas tabelas que o
 * feed lê precisa estar aqui, com a forma de cobertura. Uma função nova sem
 * registro faz o teste falhar; uma que mude o feed precisa atualizar
 * updated_at da oferta ou do imóvel, ou registrar o aviso explícito
 * (src/marketplace/notice-marks.ts), e ter o cenário que prova isso.
 *
 * - `changes`: o cenário roda a função, e a oferta aparece nas alteradas
 *   desde a marca d'água (changedOffersSince, que lê updated_at,
 *   feed_offer_changes e a escolha da conexão em destination_offers);
 * - `reset`: o cenário marca catalog.reset;
 * - `via`: função auxiliar, coberta pelos cenários de quem a chama;
 * - `invisible`: a escrita não muda o que o feed mostra (com o motivo).
 *
 * A identidade do site (app_settings) fica fora da varredura: o feed lê dela
 * só nome, CRECI, WhatsApp e e-mail, todos gravados por saveSettings, que
 * marca advertiser.changed (teste acima).
 */
interface Fixture {
  propertyId: string;
  offerId: string;
}
type Coverage =
  | {
      kind: "changes";
      prepare?: (f: Fixture) => Promise<unknown>;
      run: (f: Fixture) => Promise<unknown>;
    }
  | { kind: "reset"; run: (f: Fixture) => Promise<unknown> }
  | { kind: "via"; callers: string[] }
  | { kind: "invisible"; reason: string };

const memberData = {
  name: "Ana Corretora",
  role: "Corretora",
  creci: "12345-F",
  whatsapp: "5573999990001",
  instagram: null,
  isPublic: true,
};

async function responsibleMember(f: Fixture) {
  const memberId = await createMember(db, memberData);
  if (!memberId) throw new Error("equipe cheia");
  await setResponsibleMember(db, f.propertyId, memberId);
  return memberId;
}
let memberId = "";

async function attributeValue(f: Fixture) {
  const attributeId = await createAttribute(db, {
    propertyType: "house",
    label: "Piscina",
    valueType: "text",
    unit: "",
    isPublic: true,
  });
  await db
    .insert(propertyAttributeValues)
    .values({ propertyId: f.propertyId, attributeId, textValue: "Sim", updatedAt: new Date() });
  return attributeId;
}
let attributeId = "";
let photoId = "";

const C = "src/catalog/catalog.ts";
const N = "src/catalog/neighborhoods.ts";
const P = "src/catalog/photos.ts";
const S = "src/destinations/selection.ts";
const T = "src/site/team.ts";

const REGISTRY: Record<string, Coverage> = {
  [`${C}#addOffer`]: {
    kind: "changes",
    run: (f) =>
      addOffer(db, f.propertyId, {
        purpose: "rent",
        priceCents: 300_000,
        terms: { conditions: noConditions() },
      } as Parameters<typeof addOffer>[2]),
  },
  [`${C}#updateOffer`]: {
    kind: "changes",
    run: (f) =>
      updateOffer(db, f.propertyId, f.offerId, {
        priceCents: 43_000_000,
        terms: { conditions: noConditions() },
      } as Parameters<typeof updateOffer>[3]),
  },
  [`${C}#publishOffer`]: {
    kind: "changes",
    prepare: (f) => withdrawOffer(db, f.propertyId, f.offerId),
    run: (f) => publishOffer(db, f.propertyId, f.offerId),
  },
  [`${C}#withdrawOffer`]: {
    kind: "changes",
    run: (f) => withdrawOffer(db, f.propertyId, f.offerId),
  },
  [`${C}#setOfferAvailability`]: {
    kind: "changes",
    run: (f) => setOfferAvailability(db, f.propertyId, f.offerId, true),
  },
  [`${C}#setResponsibleMember`]: {
    kind: "changes",
    prepare: async () => {
      memberId = (await createMember(db, memberData)) ?? "";
    },
    run: (f) => setResponsibleMember(db, f.propertyId, memberId),
  },
  [`${C}#updateProperty`]: {
    kind: "changes",
    run: (f) => updateProperty(db, f.propertyId, { reference: "Rua do Farol, 7" }),
  },
  [`${C}#updateDetails`]: {
    kind: "changes",
    run: async (f) => {
      const [row] = await db.select().from(properties).where(eq(properties.id, f.propertyId));
      if (!row) throw new Error("imóvel sumiu");
      await updateDetails(
        db,
        f.propertyId,
        { ...row, title: "Casa reformada perto da praia" } as unknown as Parameters<
          typeof updateDetails
        >[2],
        new Map(),
      );
    },
  },
  [`${C}#updateAttribute`]: {
    kind: "changes",
    prepare: async (f) => {
      attributeId = await attributeValue(f);
    },
    run: () =>
      updateAttribute(db, attributeId, { label: "Piscina aquecida", unit: "", isPublic: true }),
  },
  [`${C}#touchProperty`]: {
    kind: "via",
    callers: [
      `${C}#updateOffer`,
      `${C}#publishOffer`,
      `${C}#withdrawOffer`,
      `${C}#setOfferAvailability`,
    ],
  },
  [`${C}#insertProperty`]: { kind: "invisible", reason: "imóvel sem oferta não está no feed" },
  [`${C}#insertOffer`]: { kind: "invisible", reason: "oferta nova é rascunho, fora do feed" },
  [`${C}#createAttribute`]: { kind: "invisible", reason: "campo novo não tem valor em imóvel" },
  [`${C}#deleteAttribute`]: {
    kind: "invisible",
    reason: "só exclui campo que nenhum imóvel preencheu (chave estrangeira sem cascata)",
  },

  [`${N}#updateNeighborhood`]: {
    kind: "changes",
    run: () =>
      updateNeighborhood(db, neighborhoodId, { name: "Coroa Vermelha Velha", description: "" }),
  },
  [`${N}#mergeNeighborhoods`]: {
    kind: "changes",
    run: async () => {
      const target = await seedNeighborhood(db, "Mutari", { cityCode: 2927705 });
      expect(await mergeNeighborhoods(db, neighborhoodId, target)).toBe(true);
    },
  },
  [`${N}#linkLegacyNeighborhoods`]: {
    kind: "changes",
    prepare: (f) =>
      db
        .update(properties)
        .set({ neighborhoodId: null, neighborhood: "Centro Histórico" })
        .where(eq(properties.id, f.propertyId)),
    run: async () => expect(await linkLegacyNeighborhoods(db)).toBe(1),
  },
  [`${N}#insertNeighborhoods`]: { kind: "invisible", reason: "bairro novo não tem imóvel" },
  [`${N}#deleteNeighborhood`]: {
    kind: "invisible",
    reason: "só exclui bairro sem imóvel (chave estrangeira sem cascata)",
  },

  "src/catalog/places.ts#linkLegacyCities": {
    kind: "changes",
    prepare: (f) =>
      db
        .update(properties)
        .set({ cityCode: null, city: "Santa Cruz Cabrália" })
        .where(eq(properties.id, f.propertyId)),
    run: async () => expect(await linkLegacyCities(db, "BA")).toBe(1),
  },

  [`${P}#addPhotos`]: {
    kind: "changes",
    run: (f) => addPhotos(db, storage, f.propertyId, [image(JPEG)]),
  },
  [`${P}#replacePhoto`]: {
    kind: "changes",
    prepare: async (f) => {
      await addPhotos(db, storage, f.propertyId, [image(JPEG)]);
      photoId = (await listPhotos(db, f.propertyId))[0]?.id ?? "";
    },
    run: (f) => replacePhoto(db, storage, f.propertyId, photoId, image(PNG)),
  },
  [`${P}#deletePhoto`]: {
    kind: "changes",
    prepare: async (f) => {
      await addPhotos(db, storage, f.propertyId, [image(JPEG), image(PNG)]);
      photoId = (await listPhotos(db, f.propertyId))[0]?.id ?? "";
    },
    run: (f) => deletePhoto(db, storage, f.propertyId, photoId),
  },
  [`${P}#savePositions`]: { kind: "via", callers: [`${P}#deletePhoto`] },
  [`${P}#touchProperty`]: {
    kind: "via",
    callers: [`${P}#addPhotos`, `${P}#replacePhoto`, `${P}#deletePhoto`],
  },

  "src/routes/panel/sharing.ts#saveAgentSharing": {
    kind: "invisible",
    reason: "os agentes de IA não leem o feed do marketplace",
  },
  [`${S}#setStartingPoint`]: {
    kind: "invisible",
    reason: "o ponto de partida não filtra feed: só vale para os destinos novos",
  },
  // A escolha na tela de um destino (saveDestinationChoice → chooseFor → applyChoice).
  [`${S}#applyChoice`]: {
    kind: "changes",
    run: async (f) => {
      const [connected] = await listConnections(db);
      await saveDestinationChoice(db, connected?.id ?? "", [
        { shared: false, offerIds: [f.offerId] },
      ]);
    },
  },
  [`${S}#exclude`]: {
    kind: "via",
    callers: [`${S}#applyChoice`, "src/portability/import.ts#Importer.properties"],
  },
  [`${S}#recoverSelection`]: {
    kind: "invisible",
    reason: "a conexão nova começa a marca d'água no consentimento e faz a leitura completa",
  },
  [`${S}#forgetSelection`]: { kind: "invisible", reason: "o destino desligado não lê mais o feed" },

  [`${T}#updateMember`]: {
    kind: "changes",
    prepare: async (f) => {
      memberId = await responsibleMember(f);
    },
    run: () => updateMember(db, memberId, { ...memberData, name: "Ana Souza" }),
  },
  [`${T}#updateMemberContact`]: {
    kind: "changes",
    prepare: async (f) => {
      memberId = await responsibleMember(f);
    },
    run: () =>
      updateMemberContact(db, memberId, {
        creci: "999-F",
        whatsapp: "5573999990002",
        instagram: null,
      }),
  },
  [`${T}#deleteMember`]: {
    kind: "changes",
    prepare: async (f) => {
      memberId = await responsibleMember(f);
    },
    run: () => deleteMember(db, storage, memberId),
  },
  [`${T}#touchPropertiesOf`]: {
    kind: "via",
    callers: [`${T}#updateMember`, `${T}#updateMemberContact`, `${T}#deleteMember`],
  },
  [`${T}#insertMember`]: { kind: "invisible", reason: "pessoa nova não é responsável por imóvel" },
  [`${T}#linkMemberToUser`]: { kind: "invisible", reason: "o acesso ao painel não vai ao feed" },
  [`${T}#moveMember`]: { kind: "invisible", reason: "a ordem da Equipe não vai ao feed" },
  [`${T}#setMemberPhoto`]: { kind: "invisible", reason: "a foto da pessoa não vai ao feed" },
  [`${T}#removeMemberPhoto`]: { kind: "invisible", reason: "a foto da pessoa não vai ao feed" },
  "src/contacts/distribution.ts#saveDistribution": {
    kind: "invisible",
    reason: "o rodízio dos contatos não vai ao feed",
  },

  "src/portability/import.ts#Importer.properties": {
    kind: "reset",
    run: async () => {
      const parts: Buffer[] = [];
      for await (const part of writeZip(exportEntries(db, storage))) parts.push(part);
      const path = join(mkdtempSync(join(tmpdir(), "aviso-cobertura-")), "pacote.zip");
      writeFileSync(path, Buffer.concat(parts));
      await db.delete(properties);
      await importArchive(db, storage, path, { replaceIdentity: false });
    },
  },
  "src/demo/restore.ts#restoreDemo": {
    kind: "invisible",
    reason: "a restauração da demonstração apaga as conexões na mesma transação",
  },
  "src/demo/sample.ts#seedDemoProfiles": {
    kind: "invisible",
    reason: "só roda dentro de restoreDemo, depois de apagar as conexões",
  },
};

describe("rede de segurança: toda escrita nas tabelas do feed tem aviso (#375)", () => {
  it("toda função que escreve nas tabelas do feed está registrada, e só elas", () => {
    const found = [...scanFeedWriters(ROOT).keys()].sort();
    expect(found).toEqual(Object.keys(REGISTRY).sort());
  });

  it("as auxiliares são chamadas só por funções cobertas", () => {
    for (const [key, coverage] of Object.entries(REGISTRY)) {
      if (coverage.kind !== "via") continue;
      for (const caller of coverage.callers) {
        // Aviso por oferta ou, na importação, catalog.reset.
        expect(["changes", "reset"], `${key} ← ${caller}`).toContain(REGISTRY[caller]?.kind);
      }
    }
  });

  for (const [key, coverage] of Object.entries(REGISTRY)) {
    if (coverage.kind === "changes") {
      it(`${key}: a oferta entra no próximo aviso`, async () => {
        const fixture = await publishedListing();
        const id = await connect();
        await coverage.prepare?.(fixture);
        await pause();
        const since = new Date();
        await pause();
        await coverage.run(fixture);
        const changed = await changedOffersSince(db, id, since);
        expect(changed.map((item) => item.id)).toContain(fixture.offerId);
      });
    }
    if (coverage.kind === "reset") {
      it(`${key}: marca catalog.reset`, async () => {
        const fixture = await publishedListing();
        const id = await connect();
        await coverage.run(fixture);
        expect((await connection(id)).noticeResetAt).not.toBeNull();
      });
    }
  }
});
