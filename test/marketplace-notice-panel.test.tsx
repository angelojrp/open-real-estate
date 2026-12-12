import { describe, expect, it } from "vitest";
import type { MarketplaceConnection } from "../src/marketplace/credentials.js";
import { noticeFailureLabel } from "../src/marketplace/notices.js";
import { ConnectionList } from "../src/routes/panel/marketplace.js";

/** Aviso de mudança no painel (#376): estado por conexão, sem dado sensível. */

const NOW = new Date("2026-12-11T12:00:00Z");
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);

function connection(overrides: Partial<MarketplaceConnection> = {}): MarketplaceConnection {
  return {
    id: "c1",
    kind: "oauth",
    name: "Marketplace Exemplo",
    origin: "https://marketplace.exemplo.test",
    clientId: "https://marketplace.exemplo.test/oauth/client.json",
    tokenHint: "abcd",
    status: "approved",
    statusMessage: null,
    statusCheckedAt: minutesAgo(1),
    statusActionUrl: null,
    statusAttemptedAt: minutesAgo(1),
    createdAt: minutesAgo(1000),
    lastUsedAt: null,
    receivesNotice: true,
    noticeDeliveredAt: null,
    noticeFailedAt: null,
    noticeFailure: null,
    noticePending: false,
    keepsSelection: true,
    ...overrides,
  };
}

const render = async (c: MarketplaceConnection) =>
  String(await (<ConnectionList connections={[c]} csrf="t" now={NOW} />));

describe("último aviso entregue no painel (#376)", () => {
  it("conexão com aviso mostra há quanto tempo o último foi entregue", async () => {
    const html = await render(connection({ noticeDeliveredAt: minutesAgo(3) }));
    expect(html).toContain("Último aviso entregue há 3 min");
    expect(html).not.toContain("Aviso pendente");
    expect(html).not.toContain("Não recebe avisos");
  });

  it("mostra a falha com data e motivo fixo, sem o erro bruto, e a pendência", async () => {
    const html = await render(
      connection({
        noticeDeliveredAt: minutesAgo(60),
        noticeFailedAt: minutesAgo(5),
        noticeFailure: "http-503",
        noticePending: true,
      }),
    );
    expect(html).toContain("Último aviso entregue há 1 h");
    expect(html).toContain("recusado");
    expect(html).toContain("Aviso pendente");
    expect(html).not.toContain("503");
  });

  it("falha anterior ao último aviso entregue não aparece", async () => {
    const html = await render(
      connection({
        noticeDeliveredAt: minutesAgo(2),
        noticeFailedAt: minutesAgo(30),
        noticeFailure: "timeout",
      }),
    );
    expect(html).not.toContain("Falha em");
  });

  it("conexão manual ou sem a capacidade não recebe avisos", async () => {
    const html = await render(
      connection({ kind: "manual", receivesNotice: false, origin: null, clientId: null }),
    );
    expect(html).toContain("Não recebe avisos; o marketplace lê o catálogo periodicamente.");
    expect(html).not.toContain("Último aviso");
  });

  it("agrupa os códigos de falha em três motivos", () => {
    expect(noticeFailureLabel("timeout")).toBe("sem resposta");
    expect(noticeFailureLabel("network")).toBe("sem resposta");
    expect(noticeFailureLabel("private-address")).toBe("endereço inválido");
    expect(noticeFailureLabel("origin")).toBe("endereço inválido");
    expect(noticeFailureLabel("http-410")).toBe("recusado");
    expect(noticeFailureLabel("redirect")).toBe("recusado");
  });
});
