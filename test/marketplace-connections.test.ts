import { randomBytes, randomUUID } from "node:crypto";
import { isNull, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { decryptSecret } from "../src/auth/email-settings.js";
import { runMigrations } from "../src/db/migrate.js";
import { marketplaceConnections } from "../src/db/schema.js";
import { listShareableDemands } from "../src/demands/demands.js";
import { loadFacts } from "../src/install-stats/collect.js";
import { FEED_V2_PATH } from "../src/marketplace/contract.js";
import {
  activateConnectionKey,
  adoptLegacyConnections,
  type ConnectionTarget,
  createManualConnection,
  generateToken,
  hashToken,
  listConnections,
  type OAuthConnectionDetails,
  revokeConnection,
} from "../src/marketplace/credentials.js";
import { MAX_MARKETPLACE_CONNECTIONS } from "../src/marketplace/protocol.js";
import { createStorage } from "../src/media/storage.js";
import { loadInstallationProfile } from "../src/news/audience.js";
import { exportEntries } from "../src/portability/export.js";
import { browse, loginWithLink, type SeededUsers, seedUsers } from "./auth-helpers.js";
import { createTestApp, resetAuthData } from "./helpers.js";

const MARKETPLACE = "https://marketplace.exemplo.test";
const OTHER = "https://vitrine.exemplo.test";
const SECRET = "segredo-de-teste-0123456789abcdef0123";

/** Chave no formato de antes da #331. */
const legacyToken = () => `ore_feed_${randomBytes(32).toString("base64url")}`;

function oauthTarget(origin: string, connectionToken = "mkt_conexao_exemplo_1"): ConnectionTarget {
  const details: OAuthConnectionDetails = {
    clientId: `${origin}/oauth/cliente.json`,
    policyUri: `${origin}/privacidade`,
    region: { states: ["BA"] },
    capabilities: ["feed.read"],
    statusEndpoint: `${origin}/api/conexoes/status`,
    connectionToken,
    secret: SECRET,
  };
  return { kind: "oauth", name: "Marketplace Exemplo", origin, details };
}

describe("conexões a marketplaces (#331)", async () => {
  const { app, db, mailer, config } = await createTestApp();
  let users: SeededUsers;
  afterAll(() => app.close());

  beforeEach(async () => {
    await db.delete(marketplaceConnections);
    await resetAuthData(db);
    users = await seedUsers(db);
  });

  const feed = (token: string) =>
    app.inject({ url: FEED_V2_PATH, headers: { authorization: `Bearer ${token}` } });

  /**
   * Grava uma linha como a versão anterior gravava: só as colunas que ela
   * conhecia. Prova também que a migração só acrescentou colunas opcionais.
   */
  async function insertLegacy(token: string, connectedVia: "manual" | "redirect", revoked = false) {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO marketplace_credentials
        (id, token_hash, token_hint, created_by_user_id, connected_via, created_at, revoked_at)
      VALUES
        (${id}, ${hashToken(token)}, ${token.slice(-4)}, ${users.owner.id}, ${connectedVia},
         ${new Date()}, ${revoked ? new Date() : null})
    `);
    return id;
  }

  describe("migração da chave atual", () => {
    it("a chave copiada vira conexão migrada, sem origem, e continua lendo o feed", async () => {
      const token = legacyToken();
      const id = await insertLegacy(token, "manual");

      await runMigrations(db, { marketplaceUrl: MARKETPLACE });

      const [row] = await db.select().from(marketplaceConnections);
      expect(row?.id).toBe(id);
      expect(row?.connectedVia).toBe("migrated");
      expect(row?.origin).toBeNull();
      expect([row?.name, row?.clientId, row?.status, row?.connectionToken]).toEqual([
        null,
        null,
        null,
        null,
      ]);
      expect(row?.tokenHash).toBe(hashToken(token));
      expect((await feed(token)).statusCode).toBe(200);
      const [after] = await db.select().from(marketplaceConnections);
      expect(after?.lastUsedAt).toBeInstanceOf(Date);
    });

    it("a chave da conexão por redirecionamento recebe a origem de MARKETPLACE_URL", async () => {
      const token = legacyToken();
      await insertLegacy(token, "redirect");
      const revoked = legacyToken();
      await insertLegacy(revoked, "redirect", true);

      await runMigrations(db, { marketplaceUrl: `${MARKETPLACE}/caminho/` });

      const rows = await db.select().from(marketplaceConnections);
      expect(rows.map((row) => [row.connectedVia, row.origin])).toEqual([
        ["migrated", MARKETPLACE],
        ["migrated", MARKETPLACE],
      ]);
      expect((await feed(token)).statusCode).toBe(200);
      expect((await feed(revoked)).statusCode).toBe(401);
      const [connection] = await listConnections(db);
      expect(connection).toMatchObject({ kind: "migrated", origin: MARKETPLACE, clientId: null });
    });

    it("só com IDENTITY_PROVIDER_URL, a conexão por redirecionamento recebe a origem dela (#350)", async () => {
      const token = legacyToken();
      await insertLegacy(token, "redirect");

      await runMigrations(db, { marketplaceUrl: "", identityProviderUrl: `${MARKETPLACE}/` });

      const [row] = await db.select().from(marketplaceConnections);
      expect([row?.connectedVia, row?.origin]).toEqual(["migrated", MARKETPLACE]);
      expect((await feed(token)).statusCode).toBe(200);
    });

    it("apaga o connection_token das conexões revogadas antes da #383, menos a com connection.revoked pendente", async () => {
      const activate = async (origin: string, connectionToken: string) => {
        const result = await activateConnectionKey(
          db,
          generateToken(),
          oauthTarget(origin, connectionToken),
          users.owner.id,
        );
        if (result === "limit") throw new Error("limite");
        return result.id;
      };
      const active = await activate(MARKETPLACE, "mkt_conexao_ativa383");
      const old = await activate(OTHER, "mkt_conexao_antiga383");
      const pending = await activate("https://portal.exemplo.test", "mkt_conexao_pendente383");
      // Como a versão anterior gravava: revoked_at sem apagar o token.
      await db
        .update(marketplaceConnections)
        .set({ revokedAt: new Date(), status: "ended" })
        .where(sql`${marketplaceConnections.id} = ${old}`);
      // Desligada pelo dono, com o connection.revoked ainda a enviar (#375).
      await db
        .update(marketplaceConnections)
        .set({ revokedAt: new Date(), noticeRevokeAt: new Date() })
        .where(sql`${marketplaceConnections.id} = ${pending}`);

      await runMigrations(db, { migrator: async () => undefined });

      const rows = await db.select().from(marketplaceConnections);
      const tokenOf = (id: string) => rows.find((row) => row.id === id)?.connectionToken ?? null;
      expect(tokenOf(old)).toBeNull();
      expect(decryptSecret(tokenOf(active) ?? "", SECRET)).toBe("mkt_conexao_ativa383");
      expect(decryptSecret(tokenOf(pending) ?? "", SECRET)).toBe("mkt_conexao_pendente383");
    });

    it("MARKETPLACE_URL vale mais que IDENTITY_PROVIDER_URL na conversão", async () => {
      await insertLegacy(legacyToken(), "redirect");
      await runMigrations(db, { marketplaceUrl: MARKETPLACE, identityProviderUrl: OTHER });
      const [row] = await db.select().from(marketplaceConnections);
      expect(row?.origin).toBe(MARKETPLACE);
    });

    it("sem endereço, a conexão por redirecionamento espera, lendo o feed, e é convertida depois (#350)", async () => {
      const token = legacyToken();
      await insertLegacy(token, "redirect");

      await runMigrations(db, {});

      const [waiting] = await db.select().from(marketplaceConnections);
      expect([waiting?.connectedVia, waiting?.origin]).toEqual(["redirect", null]);
      expect((await listConnections(db))[0]?.kind).toBe("migrated");
      expect((await feed(token)).statusCode).toBe(200);

      await runMigrations(db, { identityProviderUrl: MARKETPLACE });
      const [converted] = await db.select().from(marketplaceConnections);
      expect([converted?.connectedVia, converted?.origin]).toEqual(["migrated", MARKETPLACE]);
    });

    it("rodar de novo não muda nada, e a conexão manual com nome não é migrada", async () => {
      const legacy = legacyToken();
      await insertLegacy(legacy, "manual");
      const manual = await createManualConnection(db, users.owner.id, "Portal Exemplo");
      if (manual === "limit") throw new Error("limite");
      await adoptLegacyConnections(db, MARKETPLACE);
      const first = await db.select().from(marketplaceConnections);
      await adoptLegacyConnections(db, OTHER);
      const second = await db.select().from(marketplaceConnections);
      expect(second).toEqual(first);
      expect(second.map((row) => row.connectedVia).sort()).toEqual(["manual", "migrated"]);
    });

    it("antes da conversão, a linha antiga já aparece como migrada e lê o feed", async () => {
      const token = legacyToken();
      await insertLegacy(token, "redirect");
      const [connection] = await listConnections(db);
      expect(connection?.kind).toBe("migrated");
      expect((await feed(token)).statusCode).toBe(200);
    });

    it("a tela mostra a conexão migrada, com o botão de desligar", async () => {
      const token = legacyToken();
      const id = await insertLegacy(token, "manual");
      await adoptLegacyConnections(db, MARKETPLACE);
      const owner = await loginWithLink(app, mailer, users.owner.email);
      const page = await browse(app, owner, { url: "/painel/destinos" });
      expect(page.body).toContain("Chave copiada antes da atualização");
      expect(page.body).toContain(`chave terminada em ${token.slice(-4)}`);
      expect(page.body).toContain(`/painel/marketplace/conexoes/${id}/desligar`);
    });

    it("a versão anterior, se o site voltar a ela, ainda encontra a chave ativa", async () => {
      const token = legacyToken();
      await insertLegacy(token, "manual");
      await adoptLegacyConnections(db, MARKETPLACE);
      await createManualConnection(db, users.owner.id, "Portal Exemplo");
      // A consulta da versão anterior: chave ativa pelo hash, sem as colunas novas.
      const [rows] = (await db.execute(sql`
        SELECT id FROM marketplace_credentials
        WHERE token_hash = ${hashToken(token)} AND revoked_at IS NULL
      `)) as unknown as [{ id: string }[]];
      expect(rows).toHaveLength(1);
    });
  });

  describe("chaves", () => {
    it("as chaves novas não usam mais o prefixo antigo", () => {
      expect(generateToken()).toMatch(/^imobiliaria_aberta_feed_[A-Za-z0-9_-]{43}$/);
    });

    it("chaves dos dois prefixos convivem no feed", async () => {
      const legacy = legacyToken();
      await insertLegacy(legacy, "manual");
      await adoptLegacyConnections(db, null);
      const manual = await createManualConnection(db, users.owner.id, "Portal Exemplo");
      if (manual === "limit") throw new Error("limite");
      const oauth = generateToken();
      await activateConnectionKey(db, oauth, oauthTarget(MARKETPLACE), users.owner.id);

      const statuses = await Promise.all([feed(legacy), feed(manual.token), feed(oauth)]);
      expect(statuses.map((response) => response.statusCode)).toEqual([200, 200, 200]);
    });

    it("revogar uma conexão faz só a chave dela falhar, a partir da leitura seguinte", async () => {
      const first = generateToken();
      const second = generateToken();
      const a = await activateConnectionKey(db, first, oauthTarget(MARKETPLACE), users.owner.id);
      await activateConnectionKey(db, second, oauthTarget(OTHER), users.owner.id);
      if (a === "limit") throw new Error("limite");
      expect((await feed(first)).statusCode).toBe(200);

      expect(await revokeConnection(db, a.id)).toBe(true);
      expect(await revokeConnection(db, a.id)).toBe(false);
      expect((await feed(first)).statusCode).toBe(401);
      expect((await feed(second)).statusCode).toBe(200);
      expect((await listConnections(db)).map((item) => item.origin)).toEqual([OTHER]);
    });
  });

  describe("uma conexão por origem", () => {
    it("reconectar a mesma origem troca a chave da conexão existente", async () => {
      const first = generateToken();
      const created = await activateConnectionKey(
        db,
        first,
        oauthTarget(MARKETPLACE, "mkt_conexao_primeira"),
        users.owner.id,
        new Date("2026-12-01T12:00:00Z"),
      );
      expect(created).toMatchObject({ outcome: "created" });
      await db
        .update(marketplaceConnections)
        .set({ status: "approved", statusMessage: "Aprovado", statusCheckedAt: new Date() });

      const second = generateToken();
      const replaced = await activateConnectionKey(
        db,
        second,
        oauthTarget(MARKETPLACE, "mkt_conexao_segunda"),
        users.owner.id,
      );
      expect(replaced).toEqual({ id: (created as { id: string }).id, outcome: "replaced" });

      expect((await feed(first)).statusCode).toBe(401);
      expect((await feed(second)).statusCode).toBe(200);
      const rows = await db.select().from(marketplaceConnections);
      expect(rows).toHaveLength(1);
      const row = rows[0];
      // A conexão continua a mesma; a autorização nova zera o status até a próxima consulta.
      expect(row?.createdAt.toISOString()).toBe("2026-12-01T12:00:00.000Z");
      expect([row?.status, row?.statusMessage, row?.statusCheckedAt]).toEqual([null, null, null]);
      expect(decryptSecret(row?.connectionToken ?? "", SECRET)).toBe("mkt_conexao_segunda");
    });

    it("guarda o documento do cliente e o connection_token só cifrado", async () => {
      await activateConnectionKey(db, generateToken(), oauthTarget(MARKETPLACE), users.owner.id);
      const [row] = await db.select().from(marketplaceConnections);
      expect(row).toMatchObject({
        connectedVia: "oauth",
        name: "Marketplace Exemplo",
        origin: MARKETPLACE,
        clientId: `${MARKETPLACE}/oauth/cliente.json`,
        policyUri: `${MARKETPLACE}/privacidade`,
        statusEndpoint: `${MARKETPLACE}/api/conexoes/status`,
      });
      expect(JSON.parse(row?.region ?? "null")).toEqual({ states: ["BA"] });
      expect(JSON.parse(row?.capabilities ?? "null")).toEqual(["feed.read"]);
      expect(row?.connectionToken).not.toContain("mkt_conexao_exemplo_1");
      expect(decryptSecret(row?.connectionToken ?? "", SECRET)).toBe("mkt_conexao_exemplo_1");
    });

    it("a autorização pelo OAuth assume a conexão migrada da mesma origem", async () => {
      const legacy = legacyToken();
      const id = await insertLegacy(legacy, "redirect");
      await adoptLegacyConnections(db, MARKETPLACE);

      const token = generateToken();
      const result = await activateConnectionKey(
        db,
        token,
        oauthTarget(MARKETPLACE),
        users.owner.id,
      );
      expect(result).toEqual({ id, outcome: "replaced" });
      expect((await feed(legacy)).statusCode).toBe(401);
      expect((await feed(token)).statusCode).toBe(200);
      const [connection] = await listConnections(db);
      expect(connection).toMatchObject({ kind: "oauth", origin: MARKETPLACE });
    });

    it("a origem de uma conexão desligada pode conectar de novo, numa conexão nova", async () => {
      const first = await activateConnectionKey(
        db,
        generateToken(),
        oauthTarget(MARKETPLACE),
        users.owner.id,
      );
      if (first === "limit") throw new Error("limite");
      await revokeConnection(db, first.id);
      const second = await activateConnectionKey(
        db,
        generateToken(),
        oauthTarget(MARKETPLACE),
        users.owner.id,
      );
      expect(second).toMatchObject({ outcome: "created" });
      expect(second).not.toMatchObject({ id: first.id });
    });

    it("duas autorizações da mesma origem ao mesmo tempo deixam uma conexão só", async () => {
      const tokens = [generateToken(), generateToken(), generateToken()];
      const results = await Promise.all(
        tokens.map((token) =>
          activateConnectionKey(db, token, oauthTarget(MARKETPLACE), users.owner.id),
        ),
      );
      expect(
        results.filter((result) => result !== "limit" && result.outcome === "created"),
      ).toHaveLength(1);
      const active = await db
        .select()
        .from(marketplaceConnections)
        .where(isNull(marketplaceConnections.revokedAt));
      expect(active).toHaveLength(1);
      const statuses = await Promise.all(
        tokens.map(async (token) => (await feed(token)).statusCode),
      );
      expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    });
  });

  describe("limite", () => {
    it(`aceita até ${MAX_MARKETPLACE_CONNECTIONS} conexões ativas, contando manuais e migradas`, async () => {
      await insertLegacy(legacyToken(), "manual");
      await adoptLegacyConnections(db, null);
      await activateConnectionKey(db, generateToken(), oauthTarget(MARKETPLACE), users.owner.id);
      for (let i = 3; i <= MAX_MARKETPLACE_CONNECTIONS; i++) {
        expect(await createManualConnection(db, users.owner.id, `Portal ${i}`)).not.toBe("limit");
      }
      expect(await createManualConnection(db, users.owner.id, "Portal a mais")).toBe("limit");
      expect(
        await activateConnectionKey(db, generateToken(), oauthTarget(OTHER), users.owner.id),
      ).toBe("limit");
      // A origem que já tem conexão só troca a chave, mesmo no limite.
      expect(
        await activateConnectionKey(db, generateToken(), oauthTarget(MARKETPLACE), users.owner.id),
      ).toMatchObject({ outcome: "replaced" });
      expect(await listConnections(db)).toHaveLength(MAX_MARKETPLACE_CONNECTIONS);
    });

    it("pedidos ao mesmo tempo não passam do limite", async () => {
      for (let i = 1; i <= MAX_MARKETPLACE_CONNECTIONS - 2; i++) {
        await createManualConnection(db, users.owner.id, `Portal ${i}`);
      }
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          createManualConnection(db, users.owner.id, `Portal extra ${i}`),
        ),
      );
      expect(results.filter((result) => result === "limit")).toHaveLength(3);
      expect(await listConnections(db)).toHaveLength(MAX_MARKETPLACE_CONNECTIONS);
    });
  });

  describe("o que olha para qualquer conexão ativa", () => {
    it("estatísticas, Novidades e demandas consideram qualquer conexão", async () => {
      expect((await loadFacts(db)).marketplace).toBe(false);
      expect((await loadInstallationProfile(db)).marketplace).toBe(false);

      const a = await createManualConnection(db, users.owner.id, "Portal Exemplo");
      const b = await createManualConnection(db, users.owner.id, "Vitrine Exemplo");
      if (a === "limit" || b === "limit") throw new Error("limite");
      expect((await loadFacts(db)).marketplace).toBe(true);
      expect((await loadInstallationProfile(db)).marketplace).toBe(true);

      await revokeConnection(db, a.id);
      expect((await loadFacts(db)).marketplace).toBe(true);
      await revokeConnection(db, b.id);
      expect((await loadFacts(db)).marketplace).toBe(false);
      expect((await loadInstallationProfile(db)).marketplace).toBe(false);
      expect(await listShareableDemands(db)).toEqual([]);
    });

    it("a exportação não leva as conexões nem as chaves", async () => {
      await insertLegacy(legacyToken(), "manual");
      const manual = await createManualConnection(db, users.owner.id, "Portal Sentinela331");
      if (manual === "limit") throw new Error("limite");
      await activateConnectionKey(
        db,
        generateToken(),
        oauthTarget(MARKETPLACE, "mkt_conexao_sentinela331"),
        users.owner.id,
      );
      const hashes = (await db.select().from(marketplaceConnections)).map((row) => row.tokenHash);
      const names: string[] = [];
      for await (const entry of exportEntries(db, createStorage(config))) {
        names.push(entry.name);
        const text = entry.data.toString();
        expect(text, entry.name).not.toMatch(/sentinela331|marketplace\.exemplo\.test/i);
        expect(text, entry.name).not.toContain(manual.token);
        for (const hash of hashes) expect(text, entry.name).not.toContain(hash);
      }
      expect(names.some((name) => /marketplace|conex/i.test(name))).toBe(false);
    });
  });

  it("a migração só acrescenta colunas anuláveis, e a origem tem índice", async () => {
    const [columns] = (await db.execute(sql`
      SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'marketplace_credentials'
    `)) as unknown as [{ name: string; nullable: string }[]];
    const added = [
      "name",
      "origin",
      "client_id",
      "policy_uri",
      "region",
      "capabilities",
      "status_endpoint",
      "connection_token",
      "status",
      "status_message",
      "status_checked_at",
      "status_action_url",
      "status_updated_at",
      "status_attempted_at",
    ];
    for (const name of added) {
      expect(columns.find((column) => column.name === name)?.nullable, name).toBe("YES");
    }
    const [indexes] = (await db.execute(sql`
      SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'marketplace_credentials'
        AND COLUMN_NAME = 'origin'
    `)) as unknown as [{ name: string }[]];
    expect(indexes.map((index) => index.name)).toContain("marketplace_credentials_origin_idx");
  });
});
