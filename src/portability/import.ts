import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import {
  AttributeLimitError,
  createAttribute,
  DuplicateAttributeError,
  listAttributes,
} from "../catalog/catalog.js";
import {
  AREA_MAX,
  ATTRIBUTE_LABEL_MAX,
  ATTRIBUTE_LABEL_MIN,
  ATTRIBUTE_NUMBER_MAX,
  ATTRIBUTE_TEXT_MAX,
  ATTRIBUTE_UNIT_MAX,
  COUNT_MAX,
  DESCRIPTION_MAX,
  REFERENCE_MAX,
  SEO_DESCRIPTION_MAX,
  SEO_TITLE_MAX,
  TITLE_MAX,
  TITLE_MIN,
} from "../catalog/forms.js";
import { normalizeMediaUrl } from "../catalog/media-links.js";
import {
  conditionsFor,
  formatPriceInput,
  isSubtypeOf,
  MAX_GUESTS,
  MAX_MIN_NIGHTS,
  MAX_PRICE_CENTS,
  normalizeSearchText,
  OFFER_PURPOSE_LABELS,
  type OfferCondition,
  type PropertySubtype,
  parseCoordinate,
  SEASONAL_RULES_MAX,
} from "../catalog/model.js";
import {
  addOldSlugs,
  createNeighborhood,
  DuplicateNeighborhoodError,
  linkLegacyNeighborhoods,
  listNeighborhoods,
  NEIGHBORHOOD_DESCRIPTION_MAX,
  NEIGHBORHOOD_NAME_MAX,
} from "../catalog/neighborhoods.js";
import { MAX_PHOTO_BYTES, MAX_PHOTOS_PER_PROPERTY } from "../catalog/photos.js";
import { type City, findCity, listStates } from "../catalog/places.js";
import type { Database } from "../db/client.js";
import {
  demands,
  offerAvailabilityChecks,
  offers,
  properties,
  propertyAttributeValues,
  propertyPhotos,
} from "../db/schema.js";
import { parseDemand } from "../demands/forms.js";
import { excludeImported, lockDestinations } from "../destinations/selection.js";
import { markCatalogReset } from "../marketplace/notice-marks.js";
import {
  IMAGE_EXTENSIONS,
  type ImageRejection,
  type SanitizedImage,
  sanitizeImage,
} from "../media/images.js";
import type { VariantPregenerator } from "../media/pregenerate.js";
import { type MediaStorage, newStorageKey } from "../media/storage.js";
import { deleteWithVariants, PHOTO_VARIANTS } from "../media/variants.js";
import {
  loadSiteIdentity,
  parseSearchConsoleCode,
  parseSiteAbout,
  parseSiteProfile,
  replaceSiteImage,
  type SiteImageKind,
  saveSearchConsoleCode,
  saveSiteAbout,
  saveSiteProfile,
} from "../site/settings.js";
import {
  insertMember,
  listTeam,
  MAX_TEAM_MEMBERS,
  parseMember,
  setMemberPhoto,
} from "../site/team.js";
import { localDay } from "../stats/model.js";
import {
  DATA_ENTRY,
  EXPORT_MAJOR,
  ExportAttribute,
  ExportDemand,
  ExportEnvelope,
  type ExportImage,
  ExportNeighborhood,
  type ExportOffer,
  ExportProperty,
  ExportSite,
  ExportTeamMember,
  IMPORT_FORMATS,
  MANIFEST_ENTRY,
  MEDIA_PREFIX,
} from "./format.js";
import { ZipError, ZipReader } from "./zip.js";

/**
 * Importação de um pacote exportado (#25, ADR-012). Acrescenta e não apaga
 * nada: imóveis, ofertas e pessoas mantêm o id do pacote, e o que já existe
 * aqui é pulado (rodar de novo continua de onde parou). Bairros e campos
 * adicionais são casados pelo nome. Cada registro passa pelas mesmas regras do
 * painel; o que não passa é pulado e entra no relatório com uma mensagem fixa.
 * As imagens passam por sanitizeImage, como num envio pelo painel.
 */

/** Maior pacote aceito pela tela de importação. */
export const MAX_IMPORT_BYTES = 512 * 1024 * 1024;
/** Maior manifest.json e maior data.json aceitos, já descompactados. */
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_DATA_BYTES = 64 * 1024 * 1024;
/** Mais entradas que isso não cabem num pacote real (imagens + 2). */
const MAX_ENTRIES = 50_000;

/** Motivos de recusa do pacote inteiro; nada é gravado. */
export type RejectReason = "not-zip" | "not-export" | "newer-version" | "invalid-data";

export const REJECT_MESSAGES: Record<RejectReason, string> = {
  "not-zip": "O arquivo não é um ZIP válido. Escolha o arquivo .zip baixado em Exportar.",
  "not-export":
    "O ZIP não é uma exportação da Imobiliária Aberta: falta o manifest.json ou ele não é deste formato.",
  "newer-version":
    "A exportação foi feita por uma versão mais nova da Imobiliária Aberta. Atualize este site e importe de novo.",
  "invalid-data": "O data.json da exportação está corrompido ou fora do formato.",
};

export class ImportRejected extends Error {
  constructor(readonly reason: RejectReason) {
    super(REJECT_MESSAGES[reason]);
  }
}

/** Registro pulado: de que se trata e por quê. */
export interface ImportIssue {
  subject: string;
  reason: string;
}

export interface ImportReport {
  /** replaced: identidade trocada; kept: o dono pediu para manter; absent: sem identidade no pacote; invalid: não passou na validação. */
  identity: "replaced" | "kept" | "absent" | "invalid";
  team: { added: number; existing: number };
  neighborhoods: { added: number; matched: number };
  attributes: { added: number; matched: number };
  properties: { added: number; existing: number };
  /** Demandas (#28), desde a versão 1.1 do formato. */
  demands: { added: number; existing: number };
  offers: number;
  photos: number;
  skipped: ImportIssue[];
}

export interface ImportOptions {
  /** Substitui a identidade do site pela do pacote. */
  replaceIdentity: boolean;
  /**
   * Guarda as fotos dos imóveis com a chave do pacote, em vez de uma nova. Só para
   * a restauração da demonstração (src/demo/restore.ts), que reimporta o mesmo
   * pacote: os arquivos e as versões reduzidas já gravados continuam valendo.
   */
  keepPhotoKeys?: boolean;
  /**
   * Gera as versões reduzidas das fotos de cada imóvel em segundo plano, depois
   * que o imóvel entra (#388). A restauração da demonstração não passa: roda
   * numa transação só, e as variantes do pacote já estão gravadas.
   */
  variants?: VariantPregenerator;
}

/** De onde saem os arquivos do pacote: o ZIP enviado ou a pasta da demonstração. */
export type PackageSource = Pick<ZipReader, "read">;

const IMAGE_MESSAGES: Record<ImageRejection | "missing" | "unreadable", string> = {
  unsupported: "a imagem não é JPEG, PNG nem WebP.",
  invalid: "a imagem está corrompida ou incompleta.",
  animated: "a imagem é animada.",
  dimensions: "a imagem é grande demais.",
  missing: "o arquivo da imagem não está no pacote.",
  unreadable: `o arquivo da imagem está corrompido ou passa de ${MAX_PHOTO_BYTES / (1024 * 1024)} MB.`,
};

type OfferRow = typeof offers.$inferInsert;

const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

/** O registro, sem os campos que esta versão não conhece, se ele seguir o schema. */
function checked<T extends TSchema>(schema: T, value: unknown): unknown | null {
  if (value === null || typeof value !== "object") return null;
  const cleaned = Value.Clean(schema, structuredClone(value));
  return Value.Check(schema, cleaned) ? cleaned : null;
}

function parseJson(data: Buffer): unknown {
  try {
    return JSON.parse(data.toString("utf8"));
  } catch {
    return undefined;
  }
}

/** Confere o manifest: o formato e um MAJOR que esta versão lê. */
async function readManifest(zip: PackageSource): Promise<void> {
  let data: Buffer | null;
  try {
    data = await zip.read(MANIFEST_ENTRY, MAX_MANIFEST_BYTES);
  } catch {
    throw new ImportRejected("not-export");
  }
  const manifest = data ? parseJson(data) : undefined;
  if (!manifest || typeof manifest !== "object") throw new ImportRejected("not-export");
  const { format, version } = manifest as { format?: unknown; version?: unknown };
  if (
    typeof format !== "string" ||
    !IMPORT_FORMATS.includes(format) ||
    typeof version !== "string"
  ) {
    throw new ImportRejected("not-export");
  }
  const match = version.match(/^(\d+)\.(\d+)$/);
  if (!match) throw new ImportRejected("not-export");
  if (Number(match[1]) > EXPORT_MAJOR) throw new ImportRejected("newer-version");
}

async function readData(zip: PackageSource) {
  let data: Buffer | null;
  try {
    data = await zip.read(DATA_ENTRY, MAX_DATA_BYTES);
  } catch {
    throw new ImportRejected("invalid-data");
  }
  const parsed = data ? parseJson(data) : undefined;
  if (!Value.Check(ExportEnvelope, parsed)) throw new ImportRejected("invalid-data");
  return parsed;
}

/** Lê e confere uma imagem do pacote; devolve a imagem limpa ou o motivo da recusa. */
async function loadImage(zip: PackageSource, ref: ExportImage): Promise<SanitizedImage | string> {
  let data: Buffer | null;
  try {
    data = await zip.read(ref.file, MAX_PHOTO_BYTES);
  } catch (error) {
    if (error instanceof ZipError) return IMAGE_MESSAGES.unreadable;
    throw error;
  }
  if (!data) return IMAGE_MESSAGES.missing;
  const result = sanitizeImage(data);
  if (!result.ok) return IMAGE_MESSAGES[result.reason];
  return { format: result.format, width: result.width, height: result.height, data: result.data };
}

function firstError(errors: Record<string, string | undefined>): string {
  return Object.values(errors).find(Boolean) ?? "dados fora do formato.";
}

class Importer {
  readonly report: ImportReport = {
    identity: "absent",
    team: { added: 0, existing: 0 },
    neighborhoods: { added: 0, matched: 0 },
    attributes: { added: 0, matched: 0 },
    properties: { added: 0, existing: 0 },
    demands: { added: 0, existing: 0 },
    offers: 0,
    photos: 0,
    skipped: [],
  };
  /** id do bairro no pacote → id aqui; nome do bairro no pacote, para o texto de reserva. */
  private readonly areaIds = new Map<string, string>();
  private readonly areaNames = new Map<string, string>();
  /** Município de cada bairro daqui casado ou criado. */
  private readonly areaCities = new Map<string, number>();
  /** id do campo no pacote → campo aqui (ou null, se os valores dele são pulados). */
  private readonly attributeIds = new Map<
    string,
    { id: string; propertyType: string; valueType: string; label: string } | null
  >();
  private readonly cityCache = new Map<number, City | undefined>();
  private memberIds = new Set<string>();

  constructor(
    private readonly db: Database,
    private readonly storage: MediaStorage,
    private readonly zip: PackageSource,
    private readonly options: ImportOptions,
  ) {}

  private skip(subject: string, reason: string): void {
    this.report.skipped.push({ subject, reason });
  }

  private async city(code: number): Promise<City | undefined> {
    if (!this.cityCache.has(code)) this.cityCache.set(code, await findCity(this.db, code));
    return this.cityCache.get(code);
  }

  async identity(raw: unknown): Promise<void> {
    if (raw === null || raw === undefined) return;
    if (!this.options.replaceIdentity) {
      this.report.identity = "kept";
      return;
    }
    const subject = "Identidade do site";
    const site = checked(ExportSite, raw) as ExportSite | null;
    if (!site) {
      this.report.identity = "invalid";
      return this.skip(subject, "dados fora do formato.");
    }
    const states = await listStates(this.db);
    // O prazo de retorno (#167) não vai no pacote: a importação mantém o do site.
    const current = await loadSiteIdentity(this.db, site.name);
    const profile = parseSiteProfile(
      {
        name: site.name,
        cities: site.cities.join("\n"),
        color: site.color,
        whatsapp: site.whatsapp ?? "",
        instagram: site.instagram ?? "",
        facebook: site.facebook ?? "",
        youtube: site.youtube ?? "",
        tagline: site.tagline ?? "",
        email: site.email ?? "",
        phone: site.phone ?? "",
        address: site.address ?? "",
        hours: site.hours ?? "",
        appearance: site.appearance,
        state: site.defaultState ?? "",
        replyDeadline: current.replyDeadline ?? "",
      },
      states.map((state) => state.code),
    );
    const about = parseSiteAbout({
      aboutText: site.aboutText ?? "",
      activeSince: site.activeSince === null ? "" : String(site.activeSince),
      creci: site.creci ?? "",
    });
    if (!profile.ok || !about.ok) {
      this.report.identity = "invalid";
      return this.skip(
        subject,
        firstError({ ...(profile.ok ? {} : profile.errors), ...(about.ok ? {} : about.errors) }),
      );
    }
    await saveSiteProfile(this.db, profile.profile);
    await saveSiteAbout(this.db, about.about);
    await saveSearchConsoleCode(this.db, parseSearchConsoleCode(site.searchConsoleCode ?? ""));
    this.report.identity = "replaced";
    const images: [SiteImageKind, ExportImage | null, string][] = [
      ["logo", site.logo, "Logotipo"],
      ["portrait", site.portrait, "Foto profissional"],
      ["cover", site.cover, "Foto de capa"],
      ["about", site.aboutPhoto, "Foto da página Sobre"],
    ];
    for (const [kind, ref, label] of images) {
      if (!ref) continue;
      const image = await loadImage(this.zip, ref);
      if (typeof image === "string") this.skip(label, image);
      else await replaceSiteImage(this.db, this.storage, kind, image);
    }
  }

  async team(records: unknown[]): Promise<void> {
    const current = await listTeam(this.db);
    this.memberIds = new Set(current.map((member) => member.id));
    for (const [index, raw] of records.entries()) {
      const member = checked(ExportTeamMember, raw) as ExportTeamMember | null;
      if (!member) {
        this.skip(`Pessoa nº ${index + 1} da equipe`, "dados fora do formato.");
        continue;
      }
      const subject = `Pessoa da equipe "${collapse(member.name)}"`;
      if (this.memberIds.has(member.id)) {
        this.report.team.existing++;
        this.skip(subject, "já existe neste site; não foi alterada.");
        continue;
      }
      const parsed = parseMember({
        name: member.name,
        role: member.role,
        creci: member.creci ?? "",
        whatsapp: member.whatsapp,
        instagram: member.instagram ?? "",
        isPublic: member.isPublic ? "1" : "",
      });
      if (!parsed.ok) {
        this.skip(subject, firstError(parsed.errors));
        continue;
      }
      const id = await this.db.transaction((tx) =>
        insertMember(tx, parsed.member, null, member.id),
      );
      if (!id) {
        this.skip(subject, `a equipe já tem o máximo de ${MAX_TEAM_MEMBERS} pessoas.`);
        continue;
      }
      this.memberIds.add(id);
      this.report.team.added++;
      if (member.photo) {
        const image = await loadImage(this.zip, member.photo);
        if (typeof image === "string") this.skip(`Foto de ${collapse(member.name)}`, image);
        else await setMemberPhoto(this.db, this.storage, id, image);
      }
    }
  }

  async neighborhoods(records: unknown[]): Promise<void> {
    let current = await listNeighborhoods(this.db);
    const find = (cityCode: number, name: string) =>
      current.find(
        (item) =>
          item.cityCode === cityCode &&
          normalizeSearchText(item.name) === normalizeSearchText(name),
      );
    for (const [index, raw] of records.entries()) {
      const area = checked(ExportNeighborhood, raw) as ExportNeighborhood | null;
      if (!area) {
        this.skip(`Bairro nº ${index + 1}`, "dados fora do formato.");
        continue;
      }
      const name = collapse(area.name);
      const subject = `Bairro "${name}"`;
      this.areaNames.set(area.id, name.slice(0, NEIGHBORHOOD_NAME_MAX));
      const city = await this.city(area.cityCode);
      if (!city) {
        this.skip(subject, "o município não está na lista do IBGE deste site.");
        continue;
      }
      const description = area.description.trim();
      if (!normalizeSearchText(name) || name.length > NEIGHBORHOOD_NAME_MAX) {
        this.skip(subject, `o nome precisa ter de 1 a ${NEIGHBORHOOD_NAME_MAX} caracteres.`);
        continue;
      }
      if (description.length > NEIGHBORHOOD_DESCRIPTION_MAX) {
        this.skip(subject, `o texto passa de ${NEIGHBORHOOD_DESCRIPTION_MAX} caracteres.`);
        continue;
      }
      // Os links para a página do bairro no site de origem continuam a funcionar (#274).
      const oldSlugs = [area.slug, ...(area.previousSlugs ?? [])];
      const existing = find(city.ibgeCode, name);
      if (existing) {
        this.areaIds.set(area.id, existing.id);
        this.areaCities.set(existing.id, existing.cityCode);
        this.report.neighborhoods.matched++;
        await addOldSlugs(this.db, existing.id, oldSlugs);
        continue;
      }
      try {
        const id = await createNeighborhood(this.db, city, { name, description });
        this.areaIds.set(area.id, id);
        this.areaCities.set(id, city.ibgeCode);
        this.report.neighborhoods.added++;
        await addOldSlugs(this.db, id, oldSlugs);
      } catch (error) {
        if (!(error instanceof DuplicateNeighborhoodError)) throw error;
        // Criado ao mesmo tempo por outra tela: lê a lista de novo e usa o que está lá.
        current = await listNeighborhoods(this.db);
        const again = find(city.ibgeCode, name);
        if (again) {
          this.areaIds.set(area.id, again.id);
          this.areaCities.set(again.id, again.cityCode);
          this.report.neighborhoods.matched++;
        } else this.skip(subject, "não foi possível criar o bairro.");
      }
    }
  }

  async attributes(records: unknown[]): Promise<void> {
    const current = await listAttributes(this.db);
    for (const [index, raw] of records.entries()) {
      const attribute = checked(ExportAttribute, raw) as ExportAttribute | null;
      if (!attribute) {
        this.skip(`Campo adicional nº ${index + 1}`, "dados fora do formato.");
        continue;
      }
      const label = collapse(attribute.label);
      const unit = collapse(attribute.unit);
      const subject = `Campo adicional "${label}"`;
      if (label.length < ATTRIBUTE_LABEL_MIN || label.length > ATTRIBUTE_LABEL_MAX) {
        this.attributeIds.set(attribute.id, null);
        this.skip(
          subject,
          `o nome precisa ter de ${ATTRIBUTE_LABEL_MIN} a ${ATTRIBUTE_LABEL_MAX} caracteres.`,
        );
        continue;
      }
      if (unit.length > ATTRIBUTE_UNIT_MAX) {
        this.attributeIds.set(attribute.id, null);
        this.skip(subject, `a unidade passa de ${ATTRIBUTE_UNIT_MAX} caracteres.`);
        continue;
      }
      const existing = current.find(
        (item) =>
          item.propertyType === attribute.propertyType &&
          normalizeSearchText(item.label) === normalizeSearchText(label),
      );
      if (existing) {
        if (existing.valueType !== attribute.valueType) {
          this.attributeIds.set(attribute.id, null);
          this.skip(
            subject,
            "já existe neste site um campo com esse nome em outro formato; os valores dele não foram importados.",
          );
          continue;
        }
        this.attributeIds.set(attribute.id, { ...existing });
        this.report.attributes.matched++;
        continue;
      }
      try {
        const id = await createAttribute(this.db, {
          propertyType: attribute.propertyType,
          valueType: attribute.valueType,
          label,
          unit,
          isPublic: attribute.isPublic,
        });
        this.attributeIds.set(attribute.id, {
          id,
          propertyType: attribute.propertyType,
          valueType: attribute.valueType,
          label,
        });
        this.report.attributes.added++;
      } catch (error) {
        if (error instanceof AttributeLimitError || error instanceof DuplicateAttributeError) {
          this.attributeIds.set(attribute.id, null);
          this.skip(
            subject,
            `${error.message.replace(/\.$/, "")}; os valores dele não foram importados.`,
          );
          continue;
        }
        throw error;
      }
    }
  }

  /** Linha de properties pronta para gravar, ou o motivo da recusa. */
  private async propertyRow(property: ExportProperty) {
    const title = collapse(property.title);
    if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
      return `o título precisa ter de ${TITLE_MIN} a ${TITLE_MAX} caracteres.`;
    }
    const description = property.description.trim();
    if (description.length > DESCRIPTION_MAX) {
      return `a descrição passa de ${DESCRIPTION_MAX} caracteres.`;
    }
    const seoTitle = collapse(property.seoTitle);
    const seoDescription = collapse(property.seoDescription);
    if (seoTitle.length > SEO_TITLE_MAX || seoDescription.length > SEO_DESCRIPTION_MAX) {
      return "o título ou a descrição para o Google passam do tamanho aceito.";
    }
    const counts = [property.bedrooms, property.bathrooms, property.parkingSpaces];
    if (counts.some((value) => value !== null && value > COUNT_MAX)) {
      return `quartos, banheiros e vagas vão de 0 a ${COUNT_MAX}.`;
    }
    const areas = [property.builtArea, property.landArea];
    if (areas.some((value) => value !== null && value > AREA_MAX)) {
      return "a área passa do máximo aceito.";
    }
    const subtype = property.subtype;
    if (subtype !== null && !isSubtypeOf(property.type, subtype)) {
      return "o subtipo não é do tipo do imóvel.";
    }
    const { location } = property;
    let cityCode: number | null = null;
    if (location.cityCode !== null) {
      const city = await this.city(location.cityCode);
      if (!city) return "o município não está na lista do IBGE deste site.";
      cityCode = city.ibgeCode;
    }
    const reference = collapse(location.reference);
    if (reference.length > REFERENCE_MAX) {
      return `a referência passa de ${REFERENCE_MAX} caracteres.`;
    }
    const latitude = location.latitude === null ? null : parseCoordinate(location.latitude, 90);
    const longitude = location.longitude === null ? null : parseCoordinate(location.longitude, 180);
    if (
      (latitude === null) !== (location.latitude === null) ||
      (longitude === null) !== (location.longitude === null) ||
      (latitude === null) !== (longitude === null)
    ) {
      return "a latitude e a longitude precisam vir juntas e em graus decimais.";
    }
    if (location.postalCode !== null && !/^\d{8}$/.test(location.postalCode)) {
      return "o CEP precisa ter 8 dígitos.";
    }
    // Vídeo e tour (#173, formato 1.2): a mesma conferência do formulário.
    const videoUrl = normalizeMediaUrl(property.videoUrl ?? undefined);
    const tourUrl = normalizeMediaUrl(property.tourUrl ?? undefined);
    if (videoUrl === undefined || tourUrl === undefined) {
      return "o link do vídeo ou do tour precisa ser um endereço https.";
    }
    // Bairro: o da lista daqui, se ele foi casado e é do mesmo município; senão,
    // o nome vira o texto antigo, que linkLegacyNeighborhoods leva para a lista.
    let neighborhoodId: string | null = null;
    let neighborhoodText = collapse(location.neighborhoodText).slice(0, NEIGHBORHOOD_NAME_MAX);
    if (location.neighborhoodId !== null) {
      const mapped = this.areaIds.get(location.neighborhoodId);
      if (mapped && this.areaCities.get(mapped) === cityCode) {
        neighborhoodId = mapped;
        neighborhoodText = "";
      } else if (!neighborhoodText) {
        neighborhoodText = this.areaNames.get(location.neighborhoodId) ?? "";
      }
    }
    return {
      id: property.id,
      type: property.type,
      subtype: subtype as PropertySubtype | null,
      title,
      description,
      bedrooms: property.bedrooms,
      bathrooms: property.bathrooms,
      parkingSpaces: property.parkingSpaces,
      builtArea: property.builtArea === null ? null : Math.round(property.builtArea * 10) / 10,
      landArea: property.landArea === null ? null : Math.round(property.landArea * 10) / 10,
      cityCode,
      city: cityCode === null ? collapse(location.cityText).slice(0, 100) : "",
      neighborhoodId,
      neighborhood: neighborhoodText,
      reference,
      latitude,
      longitude,
      postalCode: location.postalCode,
      locationPrecision: location.precision,
      videoUrl,
      tourUrl,
      seoTitle,
      seoDescription,
      responsibleMemberId:
        property.responsibleMemberId && this.memberIds.has(property.responsibleMemberId)
          ? property.responsibleMemberId
          : null,
      createdByUserId: null,
      createdAt: new Date(property.createdAt),
      updatedAt: new Date(property.updatedAt),
    };
  }

  /**
   * Linha de offers, ou o motivo da recusa. Na temporada (#241), condomínio e
   * IPTU ficam de fora e a hospedagem segue as regras do painel; fora dela, a
   * hospedagem fica nula. A temporada publicada sem hóspedes é recusada, como
   * no painel.
   */
  private offerRow(propertyId: string, offer: ExportOffer): OfferRow | string {
    const seasonal = offer.purpose === "seasonal";
    const cleaningFeeCents = seasonal ? (offer.cleaningFeeCents ?? null) : null;
    const amounts = [offer.priceCents, offer.condoFeeCents, offer.iptuCents, cleaningFeeCents];
    if (amounts.some((value) => value !== null && value > MAX_PRICE_CENTS)) {
      return "o valor passa do máximo aceito.";
    }
    const maxGuests = seasonal ? (offer.maxGuests ?? null) : null;
    const minNights = seasonal ? (offer.minNights ?? null) : null;
    const rules = seasonal ? (offer.seasonalRules ?? "").trim() : "";
    if (maxGuests !== null && maxGuests > MAX_GUESTS) {
      return `o máximo de hóspedes passa de ${MAX_GUESTS}.`;
    }
    if (minNights !== null && minNights > MAX_MIN_NIGHTS) {
      return `o mínimo de noites passa de ${MAX_MIN_NIGHTS}.`;
    }
    if (rules.length > SEASONAL_RULES_MAX) {
      return `os valores e regras passam de ${SEASONAL_RULES_MAX} caracteres.`;
    }
    if (seasonal && offer.status === "published" && maxGuests === null) {
      return "a oferta de temporada publicada não tem o máximo de hóspedes.";
    }
    const allowed = new Set<OfferCondition>(conditionsFor(offer.purpose));
    const conditions = Object.fromEntries(
      Object.entries(offer.conditions).map(([code, value]) => [
        code,
        value && allowed.has(code as OfferCondition),
      ]),
    ) as Record<OfferCondition, boolean>;
    const updatedAt = new Date(offer.updatedAt);
    return {
      id: offer.id,
      propertyId,
      purpose: offer.purpose,
      priceCents: offer.priceCents,
      condoFeeCents: seasonal ? null : offer.condoFeeCents,
      iptuCents: seasonal ? null : offer.iptuCents,
      iptuPeriod: seasonal ? "month" : offer.iptuPeriod,
      ...conditions,
      maxGuests,
      minNights,
      cleaningFeeCents,
      seasonalRules: rules || null,
      status: offer.status,
      // Publicada sem data (pacote editado à mão): a data da última alteração.
      publishedAt:
        offer.publishedAt !== null
          ? new Date(offer.publishedAt)
          : offer.status === "published"
            ? updatedAt
            : null,
      available: offer.available,
      availabilityCheckedAt:
        offer.availabilityCheckedAt === null ? null : new Date(offer.availabilityCheckedAt),
      shareOnMarketplace: offer.shareOnMarketplace,
      shareOnPortals: offer.shareOnPortals,
      // Pacote anterior à 1.4: o padrão da oferta nova.
      shareWithAgents: offer.shareWithAgents ?? true,
      createdAt: new Date(offer.createdAt),
      updatedAt,
    };
  }

  async properties(records: unknown[]): Promise<void> {
    for (const [index, raw] of records.entries()) {
      const property = checked(ExportProperty, raw) as ExportProperty | null;
      if (!property) {
        this.skip(`Imóvel nº ${index + 1}`, "dados fora do formato.");
        continue;
      }
      const subject = `Imóvel "${collapse(property.title)}"`;
      const [existing] = await this.db
        .select({ id: properties.id })
        .from(properties)
        .where(eq(properties.id, property.id))
        .limit(1);
      if (existing) {
        this.report.properties.existing++;
        this.skip(subject, "já existe neste site; não foi alterado.");
        continue;
      }
      const row = await this.propertyRow(property);
      if (typeof row === "string") {
        this.skip(subject, row);
        continue;
      }
      const offerRows: OfferRow[] = [];
      const purposes = new Set<string>();
      for (const offer of property.offers) {
        const label = `${subject}: oferta de ${OFFER_PURPOSE_LABELS[offer.purpose].toLowerCase()}`;
        if (purposes.has(offer.purpose)) {
          this.skip(label, "o imóvel já tem uma oferta com essa finalidade.");
          continue;
        }
        const offerRow = this.offerRow(property.id, offer);
        if (typeof offerRow === "string") {
          this.skip(label, offerRow);
          continue;
        }
        purposes.add(offer.purpose);
        offerRows.push(offerRow);
      }
      const valueRows = this.valueRows(property, subject, row.updatedAt);
      const photos = await this.storePhotos(property, subject);
      try {
        await this.db.transaction(async (tx) => {
          // Antes de tudo: um destino ligado agora não perde a escolha.
          await lockDestinations(tx);
          await tx.insert(properties).values(row);
          if (offerRows.length > 0) {
            await tx.insert(offers).values(offerRows);
            await excludeImported(tx, offerRows, new Date());
          }
          // A última confirmação vira o primeiro dia do histórico do relatório
          // ao proprietário (#177), como na migração 0029.
          const checks = offerRows.flatMap((offer) =>
            offer.available && offer.availabilityCheckedAt
              ? [{ offerId: offer.id, day: localDay(offer.availabilityCheckedAt) }]
              : [],
          );
          if (checks.length > 0) await tx.insert(offerAvailabilityChecks).values(checks);
          if (valueRows.length > 0) await tx.insert(propertyAttributeValues).values(valueRows);
          if (photos.length > 0) {
            await tx.insert(propertyPhotos).values(
              photos.map((photo, position) => ({
                id: randomUUID(),
                propertyId: property.id,
                storageKey: photo.key,
                format: photo.format,
                width: photo.width,
                height: photo.height,
                byteSize: photo.byteSize,
                position: position + 1,
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
              })),
            );
          }
        });
      } catch (error) {
        if (!this.options.keepPhotoKeys) {
          for (const photo of photos) {
            await deleteWithVariants(this.storage, photo.key, PHOTO_VARIANTS);
          }
        }
        if (!isDuplicateKey(error)) throw error;
        this.skip(subject, "uma oferta do imóvel tem o mesmo identificador de outra deste site.");
        continue;
      }
      this.report.properties.added++;
      this.report.offers += offerRows.length;
      this.report.photos += photos.length;
      this.options.variants?.schedule(photos);
    }
  }

  /**
   * Demandas (#28): cada uma passa pelas regras do formulário do painel
   * (parseDemand), com o bairro casado pela lista importada. Entram sem quem
   * cadastrou, porque os acessos não vão no pacote: no site novo, só o dono e
   * o assistente as veem.
   */
  async demands(records: unknown[]): Promise<void> {
    for (const [index, raw] of records.entries()) {
      const demand = checked(ExportDemand, raw) as ExportDemand | null;
      const subject = `Demanda nº ${index + 1}`;
      if (!demand) {
        this.skip(subject, "dados fora do formato.");
        continue;
      }
      const [existing] = await this.db
        .select({ id: demands.id })
        .from(demands)
        .where(eq(demands.id, demand.id))
        .limit(1);
      if (existing) {
        this.report.demands.existing++;
        this.skip(subject, "já existe neste site; não foi alterada.");
        continue;
      }
      const city = await this.city(demand.cityCode);
      if (!city) {
        this.skip(subject, "o município não está na lista do IBGE deste site.");
        continue;
      }
      let neighborhoodId = "";
      if (demand.neighborhoodId !== null) {
        const local = this.areaIds.get(demand.neighborhoodId);
        if (!local) {
          this.skip(subject, "o bairro da demanda não entrou neste site.");
          continue;
        }
        neighborhoodId = local;
      }
      const money = (cents: number | null) => (cents === null ? "" : formatPriceInput(cents));
      const parsed = parseDemand(
        {
          purpose: demand.purpose,
          propertyType: demand.propertyType ?? "",
          state: city.stateCode,
          cityCode: String(city.ibgeCode),
          neighborhoodId,
          minPrice: money(demand.minPriceCents),
          maxPrice: money(demand.maxPriceCents),
          clientName: demand.clientName,
          clientContact: demand.clientContact,
          notes: demand.notes,
          visibility: demand.visibility,
        },
        city,
        neighborhoodId === ""
          ? undefined
          : {
              id: neighborhoodId,
              cityCode: this.areaCities.get(neighborhoodId) ?? 0,
              name: "",
              slug: "",
              description: "",
            },
      );
      if (!parsed.ok) {
        this.skip(subject, firstError(parsed.errors));
        continue;
      }
      const updatedAt = new Date(demand.updatedAt);
      try {
        await this.db.insert(demands).values({
          id: demand.id,
          ...parsed.value,
          status: demand.status,
          createdByUserId: null,
          createdAt: new Date(demand.createdAt),
          updatedAt,
          // Encerrada sem data (pacote editado à mão): a data da última alteração.
          closedAt:
            demand.status === "closed"
              ? demand.closedAt === null
                ? updatedAt
                : new Date(demand.closedAt)
              : null,
        });
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        this.report.demands.existing++;
        this.skip(subject, "já existe neste site; não foi alterada.");
        continue;
      }
      this.report.demands.added++;
    }
  }

  private valueRows(property: ExportProperty, subject: string, updatedAt: Date) {
    const rows = [];
    const seen = new Set<string>();
    for (const item of property.attributeValues) {
      const attribute = this.attributeIds.get(item.attributeId);
      if (attribute === null) continue; // Campo pulado: o motivo já está no relatório.
      const label = `${subject}: campo "${attribute?.label ?? "desconhecido"}"`;
      if (!attribute || attribute.propertyType !== property.type || seen.has(attribute.id)) {
        this.skip(label, "o campo não é do tipo do imóvel neste pacote.");
        continue;
      }
      let textValue: string | null = null;
      let numberValue: number | null = null;
      if (attribute.valueType === "number") {
        if (typeof item.value !== "number" || item.value > ATTRIBUTE_NUMBER_MAX) {
          this.skip(label, `o valor precisa ser um número inteiro de 0 a ${ATTRIBUTE_NUMBER_MAX}.`);
          continue;
        }
        numberValue = item.value;
      } else {
        const text = typeof item.value === "string" ? collapse(item.value) : "";
        if (!text || text.length > ATTRIBUTE_TEXT_MAX) {
          this.skip(label, `o valor precisa ser um texto de até ${ATTRIBUTE_TEXT_MAX} caracteres.`);
          continue;
        }
        textValue = text;
      }
      seen.add(attribute.id);
      rows.push({
        propertyId: property.id,
        attributeId: attribute.id,
        textValue,
        numberValue,
        updatedAt,
      });
    }
    return rows;
  }

  /**
   * Confere e grava as fotos uma a uma, para a memória guardar só uma por vez.
   * Até a transação do imóvel confirmar, os arquivos gravados são descartáveis.
   */
  private async storePhotos(property: ExportProperty, subject: string) {
    const stored: {
      key: string;
      format: SanitizedImage["format"];
      width: number;
      height: number;
      byteSize: number;
    }[] = [];
    for (const [index, ref] of property.photos.entries()) {
      const label = `${subject}: foto ${index + 1}`;
      if (index >= MAX_PHOTOS_PER_PROPERTY) {
        this.skip(label, `o imóvel já tem ${MAX_PHOTOS_PER_PROPERTY} fotos, o máximo.`);
        continue;
      }
      const image = await loadImage(this.zip, ref);
      if (typeof image === "string") {
        this.skip(label, image);
        continue;
      }
      const key = this.options.keepPhotoKeys
        ? ref.file.slice(MEDIA_PREFIX.length)
        : newStorageKey(IMAGE_EXTENSIONS[image.format]);
      // Com a chave do pacote, o arquivo pode já estar lá: só grava se mudou.
      const current = this.options.keepPhotoKeys ? await this.storage.get(key) : null;
      if (!current?.equals(image.data)) {
        if (current) await deleteWithVariants(this.storage, key, PHOTO_VARIANTS);
        await this.storage.put(key, image.data);
      }
      stored.push({
        key,
        format: image.format,
        width: image.width,
        height: image.height,
        byteSize: image.data.length,
      });
    }
    return stored;
  }
}

function isDuplicateKey(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } }).cause ?? error;
  return (cause as { code?: string }).code === "ER_DUP_ENTRY";
}

/**
 * Importa o pacote gravado em `path`. Lança ImportRejected se o pacote inteiro
 * não servir (nada é gravado); senão, devolve o relatório com o que entrou e o
 * que foi pulado.
 */
export async function importArchive(
  db: Database,
  storage: MediaStorage,
  path: string,
  options: ImportOptions,
): Promise<ImportReport> {
  let zip: ZipReader;
  try {
    zip = await ZipReader.open(path, MAX_ENTRIES);
  } catch (error) {
    if (error instanceof ZipError || (error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ImportRejected("not-zip");
    }
    throw error;
  }
  try {
    return await importPackage(db, storage, zip, options);
  } finally {
    await zip.close();
  }
}

/** Importa um pacote já aberto, com as mesmas regras de importArchive. */
export async function importPackage(
  db: Database,
  storage: MediaStorage,
  source: PackageSource,
  options: ImportOptions,
): Promise<ImportReport> {
  await readManifest(source);
  const data = await readData(source);
  const importer = new Importer(db, storage, source, options);
  await importer.identity(data.site);
  await importer.team(data.team);
  await importer.neighborhoods(data.neighborhoods);
  await importer.attributes(data.attributes);
  await importer.properties(data.properties);
  await importer.demands(data.demands ?? []);
  // Bairros que não casaram ficaram como texto: a lista os cria e liga.
  await linkLegacyNeighborhoods(db);
  // Os imóveis importados guardam as datas do pacote, que a marca d'água do
  // aviso não vê: um catalog.reset, e não um aviso por oferta (#375).
  if (importer.report.properties.added > 0) await markCatalogReset(db);
  return importer.report;
}
