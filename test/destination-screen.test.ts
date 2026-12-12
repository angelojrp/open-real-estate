import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addOffer, createListing, findProperty, publishOffer } from "../src/catalog/catalog.js";
import type { PropertyInput } from "../src/catalog/forms.js";
import { noConditions, type OfferPurpose } from "../src/catalog/model.js";
import {
  appSettings,
  destinationOffers,
  marketplaceConnections,
  offers,
  portalFeedKeys,
  propertyPhotos,
} from "../src/db/schema.js";
import { FEED_V2_PATH } from "../src/marketplace/contract.js";
import { createManualConnection } from "../src/marketplace/credentials.js";
import { createPortalKeys } from "../src/portals/keys.js";
import { identityRows, SITE_KEYS } from "../src/site/settings.js";
import {
  browse,
  type CookieJar,
  csrfToken,
  loginWithLink,
  type SeededUsers,
  seedBroker,
  seedUsers,
} from "./auth-helpers.js";
import { createTestApp, resetAuthData, resetCatalogData, seedNeighborhood } from "./helpers.js";

/**
 * Tela de cada destino (ADR-024, #400): escolha, contagem, filtro, seleção em
 * massa, pendências, ponto de partida e os destinos na tela do imóvel.
 */

const { app, db, config, mailer } = await createTestApp();
const portals = createPortalKeys(config.AUTH_SECRET, config.BASE_URL);

let users: SeededUsers;
let owner: CookieJar;

async function reset() {
  await db.delete(marketplaceConnections);
  await db.delete(portalFeedKeys);
  await resetCatalogData(db);
  await resetAuthData(db);
}

beforeEach(async () => {
  await reset();
  users = await seedUsers(db);
  await db
    .insert(appSettings)
    .values([
      ...identityRows({ name: "Imobiliária Exemplo", city: "Porto Seguro", color: "#1f5f8b" }),
      { key: SITE_KEYS.email, value: "contato@imobiliaria.example.com" },
    ]);
  owner = await loginWithLink(app, mailer, users.owner.email);
});

afterAll(async () => {
  await reset();
  await app.close();
});

/**
 * Imóvel com a venda (e, se pedido, o aluguel) publicada. Com 5 fotos, está
 * pronto para os portais; com menos, tem pendência no VRSync.
 */
async function listing(
  title: string,
  {
    rent = false,
    photos = 5,
    publish = true,
    ...property
  }: Partial<PropertyInput> & { rent?: boolean; photos?: number; publish?: boolean } = {},
) {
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
      ...property,
    },
    { purpose: "sale", priceCents: 45_000_000 },
  );
  const offerId = async (purpose: OfferPurpose) =>
    (await findProperty(db, propertyId))?.offers.find((o) => o.purpose === purpose)?.id ?? "";
  const saleId = await offerId("sale");
  if (publish) await publishOffer(db, propertyId, saleId);
  let rentId = "";
  if (rent) {
    await addOffer(db, propertyId, { purpose: "rent", priceCents: 280_000 });
    rentId = await offerId("rent");
    await publishOffer(db, propertyId, rentId);
  }
  const now = new Date();
  for (let position = 1; position <= photos; position++) {
    await db.insert(propertyPhotos).values({
      id: crypto.randomUUID(),
      propertyId,
      storageKey: `${crypto.randomUUID()}.jpg`,
      format: "jpeg",
      width: 1600,
      height: 1067,
      byteSize: 400_000,
      position,
      createdAt: now,
      updatedAt: now,
    });
  }
  return { propertyId, saleId, rentId };
}

async function portal(name: string) {
  const added = await portals.add(db, users.owner.id, name);
  if (added === "limit") throw new Error("limite");
  return added;
}

async function marketplace(name: string) {
  const created = await createManualConnection(db, users.owner.id, name);
  if (created === "limit") throw new Error("limite");
  return { id: created.id, key: created.token };
}

/** Imóveis (ListingID) no XML do portal. */
async function xmlIds({ url }: { url: string }): Promise<string[]> {
  const parsed = new URL(url);
  const response = await app.inject({ url: `${parsed.pathname}${parsed.search}` });
  return [...response.body.matchAll(/<ListingID>([^<]+)<\/ListingID>/g)].map((m) => m[1] ?? "");
}

/** Ids das ofertas no feed da conexão. */
async function feedIds({ key }: { key: string }): Promise<string[]> {
  const response = await app.inject({
    url: FEED_V2_PATH,
    headers: { authorization: `Bearer ${key}` },
  });
  return (response.json() as { offers: { id: string }[] }).offers.map((offer) => offer.id).sort();
}

const screenPath = (id: string, situacao?: string) =>
  `/painel/destinos/${id}${situacao ? `?situacao=${situacao}` : ""}`;

const screen = (id: string, situacao?: string, jar = owner) =>
  browse(app, jar, { url: screenPath(id, situacao) });

/** Ofertas listadas na tela e, delas, as marcadas. */
function listOf(body: string): { shown: string[]; marked: string[] } {
  const section = body.split('id="ofertas"')[1]?.split("</section>")[0] ?? "";
  const items = section.split('<li data-offer="').slice(1);
  const id = (item: string) => item.slice(0, 36);
  return {
    shown: items.map(id).sort(),
    marked: items
      .filter((item) => /name="enviar"[^>]* checked/.test(item))
      .map(id)
      .sort(),
  };
}

/** "Selecionado" ou "Indo agora", como a tela escreve. */
const countOf = (body: string, which: "selected" | "sent") =>
  body.split(`data-count="${which}">`)[1]?.match(/<b>([^<]+)<\/b>/)?.[1];

/** Envia um formulário com campos repetidos, com o CSRF de quem está logado. */
async function send(url: string, fields: [string, string][], jar = owner) {
  const csrf = await csrfToken(app, jar, "/painel/seguranca");
  return browse(app, jar, { method: "POST", url, form: [["_csrf", csrf], ...fields] });
}

const fields = (shown: string[], marked: string[] = []): [string, string][] => [
  ...shown.map((id): [string, string] => ["oferta", id]),
  ...marked.map((id): [string, string] => ["enviar", id]),
];

const choose = (id: string, shown: string[], marked: string[] = []) =>
  send(`/painel/destinos/${id}/ofertas`, fields(shown, marked));

const sorted = (...ids: string[]) => [...ids].sort();

describe("escolha na tela do destino", () => {
  it("o dono escolhe ofertas diferentes para dois destinos do mesmo tipo", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const [one, two] = [await portal("Portal Um"), await portal("Portal Dois")];
    const [first, second] = [await marketplace("Vitrine Um"), await marketplace("Vitrine Dois")];
    const both = [a.saleId, b.saleId];

    const saved = await choose(one.id, both, [a.saleId]);
    expect(saved.statusCode).toBe(303);
    expect(saved.headers.location).toBe(`/painel/destinos/${one.id}?aviso=salva`);
    await choose(two.id, both, [b.saleId]);
    await choose(first.id, both, [b.saleId]);
    await choose(second.id, both, [a.saleId]);

    expect(await xmlIds(one)).toEqual([a.propertyId]);
    expect(await xmlIds(two)).toEqual([b.propertyId]);
    expect(await feedIds(first)).toEqual([b.saleId]);
    expect(await feedIds(second)).toEqual([a.saleId]);
    expect(listOf((await screen(one.id)).body).marked).toEqual([a.saleId]);
    expect(listOf((await screen(two.id)).body).marked).toEqual([b.saleId]);
    // O ponto de partida não muda com a escolha de um destino.
    const rows = await db.select().from(offers);
    expect(rows.every((offer) => offer.shareOnPortals && offer.shareOnMarketplace)).toBe(true);
  });

  it("a pendência do VRSync aparece no portal e não bloqueia a oferta no marketplace", async () => {
    const short = await listing("Apartamento sem fotos", { photos: 2 });
    const site = await portal("Portal Um");
    const connection = await marketplace("Vitrine Um");

    const onPortal = await screen(site.id);
    expect(onPortal.body).toContain("Pelo menos 5 fotos (tem 2)");
    expect(onPortal.body).toContain(`href="/painel/imoveis/${short.propertyId}/fotos"`);
    expect(listOf((await screen(site.id, "pendencia")).body).shown).toEqual([short.saleId]);
    expect(await xmlIds(site)).toEqual([]);

    const onMarketplace = await screen(connection.id);
    expect(onMarketplace.body).not.toContain("Pelo menos 5 fotos");
    expect(onMarketplace.body).not.toContain("Com pendência");
    expect(listOf((await screen(connection.id, "no-feed")).body).shown).toEqual([short.saleId]);
    expect(await feedIds(connection)).toEqual([short.saleId]);
    // O filtro de pendência não existe no marketplace: mostra todas.
    expect(listOf((await screen(connection.id, "pendencia")).body).shown).toEqual([short.saleId]);
  });

  it("o portal conta anúncios, como o XML, e o marketplace conta ofertas, como o feed", async () => {
    const both = await listing("Apartamento com venda e aluguel", { rent: true });
    const sale = await listing("Apartamento à venda");
    const pending = await listing("Apartamento incompleto", { photos: 1 });
    const site = await portal("Portal Um");
    const connection = await marketplace("Vitrine Um");

    let page = await screen(site.id);
    expect(countOf(page.body, "selected")).toBe("3 anúncios");
    expect(countOf(page.body, "sent")).toBe("2 anúncios");
    expect((await xmlIds(site)).sort()).toEqual(sorted(both.propertyId, sale.propertyId));

    page = await screen(connection.id);
    expect(countOf(page.body, "selected")).toBe("4 ofertas");
    expect(countOf(page.body, "sent")).toBe("4 ofertas");
    expect(await feedIds(connection)).toEqual(
      sorted(both.saleId, both.rentId, sale.saleId, pending.saleId),
    );

    // Sem a venda, o imóvel continua um anúncio, pelo aluguel.
    await choose(site.id, [both.saleId]);
    page = await screen(site.id);
    expect(countOf(page.body, "selected")).toBe("3 anúncios");
    expect(countOf(page.body, "sent")).toBe("2 anúncios");
    expect(await xmlIds(site)).toHaveLength(2);
  });

  it("a seleção em massa muda só as ofertas mostradas pelo filtro", async () => {
    const ready = await listing("Apartamento pronto");
    const other = await listing("Apartamento também pronto");
    const pending = await listing("Apartamento incompleto", { photos: 1 });
    const site = await portal("Portal Um");

    const page = await screen(site.id, "pendencia");
    expect(page.body).toContain("Tirar todas as mostradas (1)");
    // O formulário em massa leva só as mostradas pelo filtro.
    const bulk = page.body.match(/<form[^>]*data-bulk[\s\S]*?<\/form>/)?.[0] ?? "";
    expect([...bulk.matchAll(/name="oferta" value="([^"]+)"/g)].map((m) => m[1])).toEqual([
      pending.saleId,
    ]);

    const url = `/painel/destinos/${site.id}/ofertas?situacao=pendencia`;
    const removed = await send(url, [...fields([pending.saleId]), ["acao", "desmarcar"]]);
    expect(removed.headers.location).toBe(
      `/painel/destinos/${site.id}?situacao=pendencia&aviso=salva`,
    );
    expect(listOf((await screen(site.id, "fora")).body).shown).toEqual([pending.saleId]);
    expect(listOf((await screen(site.id, "no-feed")).body).shown).toEqual(
      sorted(ready.saleId, other.saleId),
    );
    expect((await screen(site.id, "pendencia")).body).toContain("Nenhuma oferta nesta situação.");

    // Marcar em massa ignora as caixas: vale para todas as mostradas.
    await send(`/painel/destinos/${site.id}/ofertas`, [
      ...fields([pending.saleId]),
      ["acao", "marcar"],
    ]);
    expect(listOf((await screen(site.id)).body).marked).toHaveLength(3);

    const refused = await send(url, [...fields([ready.saleId]), ["acao", "apagar"]]);
    expect(refused.statusCode).toBe(400);
  });

  it("indisponível e rascunho aparecem como tal, e a temporada não aparece", async () => {
    const a = await listing("Apartamento A");
    const draft = await listing("Apartamento em rascunho", { publish: false });
    await addOffer(db, a.propertyId, {
      purpose: "seasonal",
      priceCents: 50_000,
      terms: {
        condoFeeCents: null,
        iptuCents: null,
        iptuPeriod: "month",
        conditions: noConditions(),
        seasonal: { maxGuests: 6, minNights: 2, cleaningFeeCents: null, rules: "" },
      },
    });
    const site = await portal("Portal Um");

    const page = await screen(site.id);
    expect(listOf(page.body).shown).toEqual(sorted(a.saleId, draft.saleId));
    expect(page.body).toContain("Venda · Rascunho");
    expect(listOf((await screen(site.id, "indisponivel")).body).shown).toEqual([draft.saleId]);
  });

  it("só o dono vê e muda a escolha, e o POST exige CSRF", async () => {
    const a = await listing("Apartamento A");
    const site = await portal("Portal Um");
    const connection = await marketplace("Vitrine Um");
    const assistant = await loginWithLink(app, mailer, users.assistant.email);
    const broker = await seedBroker(db);
    const brokerJar = await loginWithLink(app, mailer, broker.email);
    for (const id of [site.id, connection.id]) {
      for (const jar of [assistant, brokerJar]) {
        expect((await screen(id, undefined, jar)).statusCode).toBe(403);
        const refused = await send(`/painel/destinos/${id}/ofertas`, fields([a.saleId]), jar);
        expect(refused.statusCode).toBe(403);
      }
      const anonymous = await app.inject({ url: screenPath(id) });
      expect(anonymous.statusCode).toBe(303);
      expect(anonymous.headers.location).toContain("/entrar");
      const noToken = await browse(app, owner, {
        method: "POST",
        url: `/painel/destinos/${id}/ofertas`,
        form: fields([a.saleId]),
      });
      expect(noToken.statusCode).toBe(403);
    }
    expect(await db.select().from(destinationOffers)).toEqual([]);
  });

  it("destino desligado ou desconhecido volta à lista, sem gravar", async () => {
    const a = await listing("Apartamento A");
    const site = await portal("Portal Um");
    await portals.disable(db, site.id);
    const gone = "/painel/destinos?aviso=destino-desligado";
    for (const id of [site.id, crypto.randomUUID()]) {
      expect((await screen(id)).headers.location).toBe(gone);
      expect((await choose(id, [a.saleId])).headers.location).toBe(gone);
    }
    expect((await browse(app, owner, { url: gone })).body).toContain("já não está ligado");
    expect(await db.select().from(destinationOffers)).toEqual([]);
  });
});

describe("ofertas para destinos novos", () => {
  const startingList = (body: string, type: string) =>
    body.split(`data-starting-point="${type}"`)[1]?.split("</details>")[0] ?? "";

  it("o dono vê e muda o ponto de partida sem mexer nos destinos ligados", async () => {
    const [a, b] = [await listing("Apartamento A"), await listing("Apartamento B")];
    const site = await portal("Portal Um");
    const connection = await marketplace("Vitrine Um");
    let page = await browse(app, owner, { url: "/painel/destinos" });
    expect(page.body).toContain("Ofertas para destinos novos");
    expect(page.body).toContain(`href="/painel/destinos/${site.id}"`);
    expect(page.body).toContain(`href="/painel/destinos/${connection.id}"`);
    expect(page.body).toContain("Um portal novo começa enviando 2 anúncios.");

    const saved = await send("/painel/portais/ofertas", fields([a.saleId, b.saleId], [a.saleId]));
    expect(saved.headers.location).toBe("/painel/destinos?aviso=salva-portais");
    page = await browse(app, owner, { url: "/painel/destinos" });
    expect(page.body).toContain("Um portal novo começa enviando 1 anúncio.");
    expect(page.body).toContain("Um marketplace novo começa enviando 2 ofertas.");
    expect(startingList(page.body, "portal")).toContain("1 de 2");
    expect(startingList(page.body, "marketplace")).toContain("2 de 2");

    expect((await xmlIds(site)).sort()).toEqual(sorted(a.propertyId, b.propertyId));
    expect(await feedIds(connection)).toEqual(sorted(a.saleId, b.saleId));
    expect(await xmlIds(await portal("Portal Dois"))).toEqual([a.propertyId]);
  });

  it("existe sem nenhum destino ligado", async () => {
    await listing("Apartamento A");
    const page = await browse(app, owner, { url: "/painel/destinos" });
    expect(page.body).toContain('data-starting-point="marketplace"');
    expect(page.body).toContain('data-starting-point="portal"');
  });
});

describe("destinos na tela do imóvel", () => {
  const destinationsOf = (body: string) =>
    [...body.matchAll(/data-destination="([^"]+)" data-situation="([^"]+)"/g)].map((m) => [
      m[1],
      m[2],
    ]);

  it("o dono vê em quais destinos a oferta está; assistente e corretor não", async () => {
    const a = await listing("Apartamento A", { photos: 1 });
    const site = await portal("Portal Um");
    const connection = await marketplace("Vitrine Um");
    const other = await marketplace("Vitrine Dois");
    await choose(other.id, [a.saleId]);

    const expected = [
      [connection.id, "sent"],
      [other.id, "excluded"],
      [site.id, "pending"],
    ];
    for (const url of [
      `/painel/imoveis/${a.propertyId}`,
      `/painel/imoveis/${a.propertyId}/preco?finalidade=sale`,
    ]) {
      const page = await browse(app, owner, { url });
      expect(destinationsOf(page.body), url).toEqual(expected);
      expect(page.body).toContain(`href="/painel/destinos/${site.id}"`);

      const assistant = await loginWithLink(app, mailer, users.assistant.email);
      const seen = await browse(app, assistant, { url });
      expect(seen.statusCode).toBe(200);
      expect(seen.body).not.toContain("data-offer-destinations");
      expect(seen.body).not.toContain("Portal Um");
    }
  });

  it("sem destino, a tela do imóvel não fala deles", async () => {
    const a = await listing("Apartamento A");
    const page = await browse(app, owner, { url: `/painel/imoveis/${a.propertyId}` });
    expect(page.body).not.toContain("data-offer-destinations");
  });
});

describe("desligar diz o que acontece com a escolha (ADR-024 §5)", () => {
  it("portal e conexão manual: a escolha é apagada", async () => {
    const site = await portal("Portal Um");
    const connection = await marketplace("Vitrine Um");
    for (const url of [
      `/painel/portais/${site.id}/desligar`,
      `/painel/marketplace/conexoes/${connection.id}/desligar`,
    ]) {
      expect((await browse(app, owner, { url })).body, url).toContain("é apagada");
    }
  });
});
