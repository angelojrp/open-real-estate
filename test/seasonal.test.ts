import { eq } from "drizzle-orm";
import { Value } from "typebox/value";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runAgentTool } from "../src/agents/queries.js";
import { criteriaLabels } from "../src/alerts/model.js";
import {
  addOffer,
  createListing,
  findProperty,
  listPortalOffers,
  listPublishedListings,
  listPublishedOffers,
  publishOffer,
} from "../src/catalog/catalog.js";
import { type OfferTermsInput, type PropertyInput, parseOffer } from "../src/catalog/forms.js";
import {
  conditionsFor,
  formatOfferPrice,
  monthlyCosts,
  noConditions,
  OFFER_PURPOSES,
  type OfferPurpose,
  offerPriceLabel,
  SHARED_PURPOSES,
} from "../src/catalog/model.js";
import {
  appSettings,
  feedOfferChanges,
  marketplaceConnections,
  offers,
  portalFeedKeys,
} from "../src/db/schema.js";
import { FeedPage } from "../src/marketplace/contract.js";
import { createManualConnection } from "../src/marketplace/credentials.js";
import { loadFeedPage } from "../src/marketplace/feed.js";
import { changedOffersSince } from "../src/marketplace/notices.js";
import { createPortalKeys } from "../src/portals/keys.js";
import { loadVrsyncFeed } from "../src/portals/vrsync.js";
import { whatsappMessage } from "../src/routes/listing.js";
import { priceRangeText } from "../src/routes/panel/demands.js";
import { shareImageData, shareTexts } from "../src/share/texts.js";
import { identityRows, loadSiteIdentity, SITE_KEYS } from "../src/site/settings.js";
import { browse, csrfToken, loginWithLink, seedUsers } from "./auth-helpers.js";
import {
  createTestApp,
  resetAuthData,
  resetCatalogData,
  seedNeighborhood,
  TEST_BASE_URL,
} from "./helpers.js";

/** Anunciar imóveis para temporada (#241): diária "a partir de", hóspedes e contato. */

const PORTO_SEGURO = 2925303;

const house: PropertyInput = {
  type: "house",
  title: "Casa de praia",
  description: "",
  bedrooms: 3,
  bathrooms: 2,
  parkingSpaces: 2,
  builtArea: 120,
  landArea: null,
  cityCode: PORTO_SEGURO,
  city: "",
  neighborhoodId: null,
  reference: "",
  latitude: null,
  longitude: null,
  locationPrecision: "neighborhood",
};

/** Hospedagem pronta, para as ofertas criadas por código. */
function stayTerms(
  stay: Partial<NonNullable<OfferTermsInput["seasonal"]>> = {},
  conditions: Partial<ReturnType<typeof noConditions>> = {},
): OfferTermsInput {
  return {
    condoFeeCents: null,
    iptuCents: null,
    iptuPeriod: "month",
    conditions: { ...noConditions(), ...conditions },
    seasonal: { maxGuests: 6, minNights: null, cleaningFeeCents: null, rules: "", ...stay },
  };
}

/** Espaço não separável do formatador de moeda vira espaço comum, para comparar texto. */
const plain = (text: string) => text.replace(/ /g, " ");

describe("temporada: regras", () => {
  it("a finalidade nova fica fora dos contratos dos feeds", () => {
    expect(OFFER_PURPOSES).toEqual(["sale", "rent", "seasonal"]);
    expect(SHARED_PURPOSES).toEqual(["sale", "rent"]);
  });

  it("a diária sai sempre com a unidade, e o rótulo leva o “a partir de”", () => {
    expect(plain(formatOfferPrice("seasonal", 50_000))).toBe("R$ 500,00/diária");
    expect(plain(offerPriceLabel("seasonal", 50_000))).toBe("A partir de R$ 500,00/diária");
    expect(plain(offerPriceLabel("rent", 250_000))).toBe("R$ 2.500,00/mês");
    expect(plain(offerPriceLabel("sale", 45_000_000))).toBe("R$ 450.000,00");
  });

  it("a temporada só tem “aceita animais”, e nunca o bloco de custos mensais", () => {
    expect(conditionsFor("seasonal")).toEqual(["acceptsPets"]);
    expect(
      monthlyCosts({
        purpose: "seasonal",
        priceCents: 50_000,
        condoFeeCents: 45_000,
        iptuCents: 10_000,
        iptuPeriod: "month",
      }),
    ).toBeNull();
  });

  it("exige o máximo de hóspedes e descarta condomínio, IPTU e as condições de outra finalidade", () => {
    const parsed = parseOffer({
      purpose: "seasonal",
      price: "500",
      maxGuests: "8",
      minNights: "2",
      cleaningFee: "150",
      seasonalRules: "  Alta temporada: R$ 900.\r\nEntrada às 14h.  ",
      condoFee: "450",
      iptu: "1.200",
      acceptsPets: "1",
      furnished: "1",
      documentsOk: "1",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toEqual({
      purpose: "seasonal",
      priceCents: 50_000,
      terms: {
        condoFeeCents: null,
        iptuCents: null,
        iptuPeriod: "month",
        conditions: { ...noConditions(), acceptsPets: true },
        seasonal: {
          maxGuests: 8,
          minNights: 2,
          cleaningFeeCents: 15_000,
          rules: "Alta temporada: R$ 900.\nEntrada às 14h.",
        },
      },
    });

    const missing = parseOffer({ purpose: "seasonal", price: "500" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.maxGuests).toContain("hóspedes");
    // O rascunho do cadastro (#253) não tem o campo: a temporada nasce sem hóspedes.
    const draft = parseOffer({ purpose: "seasonal", price: "500" }, { draft: true });
    expect(draft.ok && draft.value.terms?.seasonal?.maxGuests).toBeNull();

    const invalid = parseOffer({
      purpose: "seasonal",
      price: "500",
      maxGuests: "0",
      minNights: "120",
      cleaningFee: "barato",
      seasonalRules: "x".repeat(2001),
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(Object.keys(invalid.errors).sort()).toEqual([
        "cleaningFee",
        "maxGuests",
        "minNights",
        "seasonalRules",
      ]);
    }
    // Fora da temporada, os campos da hospedagem são ignorados.
    const rent = parseOffer({ purpose: "rent", price: "2.500", maxGuests: "8" });
    expect(rent.ok && rent.value.terms?.seasonal).toBeNull();
  });

  it("o alerta e a demanda mostram a faixa da temporada como diária", () => {
    const labels = criteriaLabels({
      purpose: "seasonal",
      propertyType: null,
      locality: null,
      neighborhoodId: null,
      maxPriceCents: 60_000,
    });
    expect(labels.map(plain)).toEqual(["Temporada", "Até R$ 600,00/diária"]);
    expect(
      plain(priceRangeText({ purpose: "seasonal", minPriceCents: null, maxPriceCents: 60_000 })),
    ).toBe("Até R$ 600,00/diária");
  });
});

describe("temporada: painel, anúncio, busca e feeds", async () => {
  const { app, db, config, mailer } = await createTestApp();
  const resetDestinations = async () => {
    await db.delete(marketplaceConnections);
    await db.delete(portalFeedKeys);
  };
  afterAll(async () => {
    await resetDestinations();
    await resetCatalogData(db);
    await resetAuthData(db);
    await app.close();
  });
  beforeEach(async () => {
    await resetDestinations();
    await resetCatalogData(db);
    await resetAuthData(db);
    await db.delete(appSettings);
    await db
      .insert(appSettings)
      .values([
        ...identityRows({ name: "Imobiliária Exemplo", city: "Porto Seguro", color: "#1f5f8b" }),
        { key: SITE_KEYS.whatsapp, value: "5573999990000" },
      ]);
    mailer.messages.length = 0;
  });

  /** Imóvel com a oferta publicada; devolve os ids. */
  async function seed(
    title: string,
    purpose: OfferPurpose,
    priceCents: number,
    options: { terms?: OfferTermsInput; property?: Partial<PropertyInput> } = {},
  ) {
    const id = await createListing(
      db,
      { ...house, title, ...options.property },
      { purpose, priceCents, ...(options.terms ? { terms: options.terms } : {}) },
    );
    const offer = (await findProperty(db, id))?.offers[0];
    if (!offer) throw new Error("oferta não criada");
    expect(await publishOffer(db, id, offer.id)).toBe("changed");
    return { id, offerId: offer.id };
  }

  /** Um marketplace e um portal ligados, sem nada tirado: recebem todas as ofertas (#398). */
  async function connectDestinations(userId: string) {
    const connection = await createManualConnection(db, userId, "Marketplace Exemplo");
    const portals = createPortalKeys(config.AUTH_SECRET, TEST_BASE_URL);
    const portal = await portals.add(db, userId, "Portal Exemplo");
    if (connection === "limit" || portal === "limit") throw new Error("limite");
    return { connectionId: connection.id, portalId: portal.id };
  }

  const titles = (body: string) =>
    [...body.matchAll(/<a class="card-link" href="[^"]*">([^<]*)<\/a>/g)].map((m) => m[1]);
  const search = async (url: string) => titles((await app.inject({ url })).body).sort();

  it("o corretor cadastra a temporada, só publica com os hóspedes e mantém a venda ao lado", async () => {
    const users = await seedUsers(db);
    const jar = await loginWithLink(app, mailer, users.owner.email);
    const csrf = await csrfToken(app, jar, "/painel/imoveis/novo");
    const created = await browse(app, jar, {
      method: "POST",
      url: "/painel/imoveis",
      form: {
        _csrf: csrf,
        purpose: "seasonal",
        type: "house",
        price: "500",
        title: "Casa pé na areia",
        state: "BA",
        cityCode: String(PORTO_SEGURO),
        neighborhoodId: "",
      },
    });
    expect(created.statusCode).toBe(303);
    const id = /\/painel\/imoveis\/([0-9a-f-]{36})\/preco/.exec(
      String(created.headers.location),
    )?.[1];
    if (!id) throw new Error("imóvel não criado");
    const [offer] = (await findProperty(db, id))?.offers ?? [];
    if (!offer) throw new Error("oferta não criada");
    expect(offer).toMatchObject({ purpose: "seasonal", priceCents: 50_000, maxGuests: null });

    // A aba Preço e condições pede a hospedagem, com o lembrete da lei, e não os custos mensais.
    const tab = plain((await browse(app, jar, { url: `/painel/imoveis/${id}/preco` })).body);
    expect(tab).toContain("Diária a partir de (R$)");
    expect(tab).toContain('name="maxGuests"');
    expect(tab).toContain("Lei 8.245/1991, art. 48");
    expect(tab).toContain("Condições da temporada");
    expect(tab).not.toContain('name="condoFee"');
    expect(tab).not.toContain('name="documentsOk"');

    // Sem o máximo de hóspedes, não publica: volta à aba com o aviso.
    const summary = await browse(app, jar, { url: `/painel/imoveis/${id}` });
    expect(summary.body).toContain("data-missing-guests");
    const refused = await browse(app, jar, {
      method: "POST",
      url: `/painel/imoveis/${id}/ofertas/${offer.id}/publicar`,
      form: { _csrf: csrf },
    });
    expect(refused.headers.location).toBe(
      `/painel/imoveis/${id}/preco?finalidade=seasonal&aviso=oferta-incompleta`,
    );
    expect((await findProperty(db, id))?.offers[0]?.status).toBe("draft");
    const notice = await browse(app, jar, { url: String(refused.headers.location) });
    expect(notice.body).toContain("informe quantos hóspedes o imóvel recebe");

    // Salvar sem os hóspedes é recusado; com eles, grava a hospedagem.
    const noGuests = await browse(app, jar, {
      method: "POST",
      url: `/painel/imoveis/${id}/ofertas/${offer.id}`,
      form: { _csrf: csrf, price: "500" },
    });
    expect(noGuests.statusCode).toBe(400);
    const saved = await browse(app, jar, {
      method: "POST",
      url: `/painel/imoveis/${id}/ofertas/${offer.id}`,
      form: {
        _csrf: csrf,
        price: "500",
        maxGuests: "6",
        minNights: "2",
        cleaningFee: "150",
        seasonalRules: "Feriados: mínimo de 4 noites.",
        acceptsPets: "1",
        condoFee: "450",
      },
    });
    expect(saved.statusCode).toBe(303);
    const [stored] = await db.select().from(offers).where(eq(offers.id, offer.id));
    expect(stored).toMatchObject({
      maxGuests: 6,
      minNights: 2,
      cleaningFeeCents: 15_000,
      seasonalRules: "Feriados: mínimo de 4 noites.",
      acceptsPets: true,
      condoFeeCents: null,
    });

    const published = await browse(app, jar, {
      method: "POST",
      url: `/painel/imoveis/${id}/ofertas/${offer.id}/publicar`,
      form: { _csrf: csrf },
    });
    expect(published.headers.location).toBe(`/painel/imoveis/${id}?aviso=oferta-publicada`);

    // A venda entra no mesmo imóvel, com preço e publicação próprios.
    const sale = await browse(app, jar, {
      method: "POST",
      url: `/painel/imoveis/${id}/ofertas`,
      form: { _csrf: csrf, purpose: "sale", price: "900.000" },
    });
    expect(sale.statusCode).toBe(303);
    const property = await findProperty(db, id);
    expect(property?.offers.map((item) => item.purpose).sort()).toEqual(["sale", "seasonal"]);
    const saleOffer = property?.offers.find((item) => item.purpose === "sale");
    if (!saleOffer) throw new Error("venda não criada");
    await publishOffer(db, id, saleOffer.id);

    const panel = plain((await browse(app, jar, { url: `/painel/imoveis/${id}` })).body);
    expect(panel).toContain("A partir de R$ 500,00/diária");
    expect(panel).toContain("Até 6 hóspedes · Mínimo de 2 noites · Taxa de limpeza R$ 150,00");
    // A marca da temporada fala do anúncio, não de datas livres.
    expect(panel).toContain("Continua anunciado");
  });

  it("o anúncio mostra a diária como diária, a hospedagem e o contato sobre datas", async () => {
    const { id, offerId } = await seed("Casa pé na areia", "seasonal", 50_000, {
      terms: stayTerms(
        { minNights: 2, cleaningFeeCents: 15_000, rules: "Alta temporada: R$ 900,00 a diária." },
        { acceptsPets: true },
      ),
    });
    const page = plain((await app.inject({ url: `/imoveis/${id}` })).body);
    expect(page).toContain("Diária na temporada");
    expect(page).toMatch(/A partir de <\/span><span>R\$ 500,00<\/span><span class="per">\/diária/);
    expect(page).toContain("Consulte datas e valores com o corretor.");
    expect(page).toContain("Hospedagem");
    expect(page).toContain("Até 6 hóspedes");
    expect(page).toContain("Mínimo de 2 noites");
    expect(page).toContain("Taxa de limpeza R$ 150,00");
    expect(page).toContain("Alta temporada: R$ 900,00 a diária.");
    expect(page).toContain("Aceita animais");
    // Nada do aluguel mensal: sem custos por mês, sem garantias, sem "Disponível".
    expect(page).not.toContain("Quanto custa por mês");
    expect(page).not.toContain("Aluguel mensal");
    expect(page).not.toContain("/mês");
    expect(page).not.toContain('class="avail"');
    // Contato: os mesmos canais, com o texto da temporada e sem campos de data.
    expect(page).toContain("Quero alugar para temporada");
    expect(page).toContain("Consultar datas e valores");
    expect(page).not.toMatch(/type="date"/);
    expect(page).toContain(`/whatsapp/${offerId}`);
    // Título, prévia e dados do Google: diária por dia, nunca venda nem mês.
    expect(page).toContain("<title>Casa pé na areia · A partir de R$ 500,00/diária");
    const jsonLd = JSON.parse(
      /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(
        (await app.inject({ url: `/imoveis/${id}` })).body,
      )?.[1] ?? "{}",
    );
    expect(jsonLd.offers).toHaveLength(1);
    expect(jsonLd.offers[0]).toMatchObject({
      price: 500,
      businessFunction: "http://purl.org/goodrelations/v1#LeaseOut",
      priceSpecification: {
        price: 500,
        minPrice: 500,
        referenceQuantity: { unitCode: "DAY" },
      },
    });
    expect(jsonLd.occupancy).toEqual({ "@type": "QuantitativeValue", maxValue: 6 });
    expect(plain(jsonLd.description)).toContain("para temporada a partir de R$ 500,00/diária");

    const listing = (await listPublishedListings(db, { propertyId: id }))[0];
    if (!listing) throw new Error("anúncio não listado");
    const message = plain(whatsappMessage(listing, `${TEST_BASE_URL}/imoveis/${id}`));
    expect(message).toContain(
      "para temporada, a partir de R$ 500,00/diária. Quais datas estão livres?",
    );

    // Textos e imagens de divulgação.
    const texts = shareTexts(listing, TEST_BASE_URL);
    expect(plain(texts.whatsapp)).toContain("Casa para temporada · A partir de R$ 500,00/diária");
    expect(plain(texts.whatsapp)).toContain("Consulte datas e valores com o corretor.");
    expect(plain(shareImageData(listing, "Imobiliária Exemplo").price)).toBe(
      "A partir de R$ 500,00/diária",
    );

    // Cartão da busca.
    const home = plain((await app.inject({ url: "/" })).body);
    expect(home).toContain('<span class="chip chip-solid">Temporada</span>');
    expect(home).toContain("Consulte datas e valores com o corretor.");
  });

  it("a busca por temporada filtra por localidade, diária máxima e hóspedes", async () => {
    const centro = await seedNeighborhood(db, "Centro");
    const praia = await seedNeighborhood(db, "Taperapuan");
    await seed("Casa para 4", "seasonal", 40_000, {
      terms: stayTerms({ maxGuests: 4 }),
      property: { neighborhoodId: centro },
    });
    await seed("Casa para 10", "seasonal", 90_000, {
      terms: stayTerms({ maxGuests: 10 }, { acceptsPets: true }),
      property: { neighborhoodId: praia },
    });
    await seed("Apto para alugar", "rent", 80_000, { property: { neighborhoodId: centro } });
    await seed("Casa à venda", "sale", 45_000_000, { property: { neighborhoodId: praia } });

    expect(await search("/?finalidade=seasonal")).toEqual(["Casa para 10", "Casa para 4"]);
    expect(await search("/?finalidade=seasonal&hospedes=6")).toEqual(["Casa para 10"]);
    expect(await search("/?finalidade=seasonal&preco=500")).toEqual(["Casa para 4"]);
    expect(await search("/?finalidade=seasonal&local=taperapuan")).toEqual(["Casa para 10"]);
    expect(await search("/?finalidade=seasonal&local=centro&hospedes=6")).toEqual([]);
    // Hóspedes só existem na temporada.
    expect(await search("/?hospedes=2")).toEqual(["Casa para 10", "Casa para 4"]);
    // Sem finalidade, o preço não mistura a diária com o aluguel mensal nem com a venda.
    expect(await search("/?preco=1.000")).toEqual(["Apto para alugar"]);
    expect(await search("/?preco_min=300&preco=1.000")).toEqual(["Apto para alugar"]);
    expect(await search("/?finalidade=rent&preco=1.000")).toEqual(["Apto para alugar"]);
    // "Aceita animais" vale para aluguel e temporada.
    expect(await search("/?animais=1")).toEqual(["Casa para 10"]);
    // A ordem por preço sem finalidade não compara a diária com venda nem aluguel
    // mensal: a temporada vem depois, na mesma ordem de preço.
    const ordered = async (url: string) => titles((await app.inject({ url })).body);
    expect(await ordered("/?ordem=menor-preco")).toEqual([
      "Apto para alugar",
      "Casa à venda",
      "Casa para 4",
      "Casa para 10",
    ]);
    expect(await ordered("/?ordem=maior-preco")).toEqual([
      "Casa à venda",
      "Apto para alugar",
      "Casa para 10",
      "Casa para 4",
    ]);
    expect(await ordered("/?finalidade=seasonal&ordem=menor-preco")).toEqual([
      "Casa para 4",
      "Casa para 10",
    ]);

    const results = plain((await app.inject({ url: "/?finalidade=seasonal&hospedes=6" })).body);
    expect(results).toContain("Imóveis para temporada");
    expect(results).toContain("6+ hóspedes");
    // O chip da faixa de preço diz que é a diária (#364); sem a temporada, não.
    const daily = plain((await app.inject({ url: "/?finalidade=seasonal&preco=500" })).body);
    expect(daily).toContain("Até R$ 500,00/diária");
    const monthly = plain((await app.inject({ url: "/?finalidade=rent&preco=1.000" })).body);
    expect(monthly).toContain("Até R$ 1.000,00");
    expect(monthly).not.toContain("/diária</");
    expect(results).toContain('name="hospedes"');
    expect((await app.inject({ url: "/?hospedes=muitos" })).statusCode).toBe(400);
    expect((await app.inject({ url: "/?hospedes=0" })).statusCode).toBe(400);

    // Página do bairro e mapa do site reconhecem a temporada.
    const listed = await listPublishedOffers(db, { purpose: "seasonal" });
    expect(listed).toHaveLength(2);
    const sitemap = (await app.inject({ url: "/sitemap.xml" })).body;
    expect(sitemap).toContain("/?finalidade=seasonal");
    const hood = (await app.inject({ url: "/bairros/taperapuan" })).body;
    expect(hood).toContain('<li class="chip chip-brand">1 para temporada</li>');
    expect(hood).toContain("1 à venda e 1 para temporada");
  });

  it("os feeds do marketplace e dos portais não mudam com a temporada publicada", async () => {
    const neighborhoodId = await seedNeighborhood(db, "Centro");
    const { id } = await seed("Casa à venda", "sale", 45_000_000, {
      property: { neighborhoodId, postalCode: "45810000" },
    });
    const identity = await loadSiteIdentity(db, "Imobiliária Exemplo");
    const now = new Date("2026-12-10T12:00:00Z");
    const users = await seedUsers(db);
    const { connectionId, portalId } = await connectDestinations(users.owner.id);
    const loadFeed = async () => {
      const { body } = await loadFeedPage(
        db,
        connectionId,
        identity,
        TEST_BASE_URL,
        { limit: 500 },
        now,
      );
      return { ...body, nextCursor: null };
    };
    const feedBefore = await loadFeed();
    const portalsBefore = await loadVrsyncFeed(db, portalId, identity, TEST_BASE_URL, now);
    expect(feedBefore.offers).toHaveLength(1);

    // Temporada no mesmo imóvel e num imóvel só de temporada, as duas publicadas.
    expect(
      await addOffer(db, id, { purpose: "seasonal", priceCents: 50_000, terms: stayTerms() }),
    ).toBe("added");
    const seasonal = (await findProperty(db, id))?.offers.find((o) => o.purpose === "seasonal");
    if (!seasonal) throw new Error("temporada não criada");
    expect(await publishOffer(db, id, seasonal.id)).toBe("changed");
    const only = await seed("Só temporada", "seasonal", 60_000, {
      terms: stayTerms(),
      property: { neighborhoodId },
    });

    // Publicar a temporada marca o imóvel como alterado (o anúncio mudou), e a data
    // de alteração da venda acompanha, como com qualquer oferta do imóvel. O resto
    // do feed fica igual.
    const withoutDates = (feed: typeof feedBefore) => ({
      ...feed,
      offers: feed.offers.map(({ updatedAt: _updatedAt, ...offer }) => offer),
    });
    const feedAfter = await loadFeed();
    expect(withoutDates(feedAfter)).toEqual(withoutDates(feedBefore));
    expect(Value.Check(FeedPage, feedAfter)).toBe(true);
    expect(await loadVrsyncFeed(db, portalId, identity, TEST_BASE_URL, now)).toBe(portalsBefore);
    const selections = [
      { destinationId: connectionId },
      { destinationId: portalId },
      { startingPoint: "marketplace" },
      { startingPoint: "portal" },
    ] as const;
    for (const selection of selections) {
      const shared = await listPublishedOffers(db, { selection });
      expect(shared.map((offer) => offer.purpose)).toEqual(["sale"]);
    }
    expect((await listPortalOffers(db)).map((offer) => offer.purpose)).toEqual(["sale"]);

    // As telas de escolha do marketplace e dos portais não oferecem a temporada;
    // a dos agentes oferece (#364).
    const jar = await loginWithLink(app, mailer, users.owner.email);
    for (const url of [
      "/painel/destinos",
      `/painel/destinos/${connectionId}`,
      `/painel/destinos/${portalId}`,
    ]) {
      const body = (await browse(app, jar, { url })).body;
      expect(body).not.toContain(`data-offer="${seasonal.id}"`);
      expect(body).not.toContain(`data-offer="${only.offerId}"`);
    }
    const agents = (await browse(app, jar, { url: "/painel/agentes" })).body;
    expect(agents).toContain(`data-offer="${seasonal.id}"`);
    expect(agents).toContain(`data-offer="${only.offerId}"`);
  });

  it("os agentes de IA recebem a diária como diária, com a hospedagem (#364)", async () => {
    await seed("Casa à venda", "sale", 45_000_000);
    await seed("Apto para alugar", "rent", 80_000);
    const small = await seed("Casa para 4", "seasonal", 40_000, {
      terms: stayTerms({
        maxGuests: 4,
        minNights: 2,
        cleaningFeeCents: 15_000,
        rules: "Feriados: 5 noites.",
      }),
    });
    await seed("Casa para 10", "seasonal", 90_000, { terms: stayTerms({ maxGuests: 10 }) });
    const identity = await loadSiteIdentity(db, "Imobiliária Exemplo");
    const deps = { db, site: { identity: async () => identity } as never, baseUrl: TEST_BASE_URL };
    type Found = { total: number; offers: { title: string; price: number; priceUnit: string }[] };
    const run = async (input: Record<string, unknown>) =>
      (await runAgentTool(deps, "search_offers", input)) as Found;
    const names = (found: Found) => found.offers.map((offer) => offer.title).sort();

    const all = await run({});
    expect(all.total).toBe(4);
    const units = Object.fromEntries(all.offers.map((offer) => [offer.title, offer.priceUnit]));
    expect(units).toEqual({
      "Casa à venda": "total",
      "Apto para alugar": "month",
      "Casa para 4": "day",
      "Casa para 10": "day",
    });
    expect(all.offers.find((offer) => offer.title === "Casa para 4")?.price).toBe(400);

    expect(names(await run({ purpose: "seasonal" }))).toEqual(["Casa para 10", "Casa para 4"]);
    expect(names(await run({ purpose: "seasonal", maxPrice: 500 }))).toEqual(["Casa para 4"]);
    expect(names(await run({ minGuests: 6 }))).toEqual(["Casa para 10"]);
    // Sem purpose=seasonal, o preço máximo não compara a diária com aluguel e venda.
    expect(names(await run({ maxPrice: 1_000 }))).toEqual(["Apto para alugar"]);
    expect(names(await run({ purpose: "rent", maxPrice: 1_000 }))).toEqual(["Apto para alugar"]);

    const detail = (await runAgentTool(deps, "get_offer", { id: small.offerId })) as Record<
      string,
      unknown
    >;
    expect(detail).toMatchObject({
      purpose: "seasonal",
      price: 400,
      priceUnit: "day",
      condoFee: null,
      iptu: null,
      stay: { maxGuests: 4, minNights: 2, cleaningFee: 150, rules: "Feriados: 5 noites." },
    });
    expect(String(detail.url)).toContain("finalidade=seasonal");
    const sale = (await run({ purpose: "sale" })).offers[0] as unknown as { id: string };
    const saleDetail = (await runAgentTool(deps, "get_offer", { id: sale.id })) as Record<
      string,
      unknown
    >;
    expect(saleDetail).toMatchObject({ priceUnit: "total", stay: null });
    await expect(run({ minGuests: 0 })).rejects.toThrow("Argumentos inválidos");
  });

  it("os avisos de mudança ao marketplace deixam a temporada de fora (#363)", async () => {
    // Os avisos (ADR-023, #374 e #375) vieram depois da temporada: a oferta de
    // temporada não vai no offers.changed, nem pela data nem pelo registro
    // explícito (bairro ou município ligado), como não vai no feed.
    const since = new Date(Date.now() - 60_000);
    const sale = await seed("Casa à venda", "sale", 45_000_000);
    expect(
      await addOffer(db, sale.id, { purpose: "seasonal", priceCents: 50_000, terms: stayTerms() }),
    ).toBe("added");
    const sameProperty = (await findProperty(db, sale.id))?.offers.find(
      (o) => o.purpose === "seasonal",
    );
    if (!sameProperty) throw new Error("temporada não criada");
    expect(await publishOffer(db, sale.id, sameProperty.id)).toBe("changed");
    const only = await seed("Só temporada", "seasonal", 60_000, { terms: stayTerms() });

    const { connectionId } = await connectDestinations((await seedUsers(db)).owner.id);
    const changedIds = async () =>
      (await changedOffersSince(db, connectionId, since)).map((item) => item.id);
    expect(await changedIds()).toEqual([sale.offerId]);

    try {
      const now = new Date();
      await db.insert(feedOfferChanges).values(
        [sale.offerId, sameProperty.id, only.offerId].map((offerId) => ({
          offerId,
          changedAt: now,
        })),
      );
      expect(await changedIds()).toEqual([sale.offerId]);
    } finally {
      await db.delete(feedOfferChanges);
    }
  });

  it("ofertas e links de busca antigos continuam iguais", async () => {
    await seed("Casa à venda", "sale", 45_000_000);
    await seed("Apto para alugar", "rent", 250_000);
    expect(await search("/?finalidade=sale")).toEqual(["Casa à venda"]);
    expect(await search("/?finalidade=rent&preco=3.000")).toEqual(["Apto para alugar"]);
    expect(await search("/?preco=3.000")).toEqual(["Apto para alugar"]);
    const listings = await listPublishedListings(db);
    expect(listings.every((listing) => listing.featured.terms.seasonal === null)).toBe(true);
  });
});
