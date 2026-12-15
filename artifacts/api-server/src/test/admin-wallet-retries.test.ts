import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The browser implementation belongs to a separate TypeScript project.
const { adjustClientWallet, pendingAdjustment } = await vi.importActual<{
  adjustClientWallet(
    actor: number,
    client: number,
    token: string,
    amount: string,
    note: string,
  ): Promise<void>;
  pendingAdjustment(
    actor: number,
    client: number,
  ): { key: string; amount: string } | null;
}>("../../../sms-gateway/src/pages/admin/admin-client-wallet");

describe("Admin wallet lost-response retries", () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("replays the same key across screens after a lost reply and clears it after a receipt", async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error("request interrupted"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ transactionId: 12, balance: 100 }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetcher);
    await expect(
      adjustClientWallet(3, 9, "test", "25", "transfer"),
    ).rejects.toThrow(/interrupted/);
    const first = pendingAdjustment(3, 9)!;
    expect(first.amount).toBe("25");
    expect(pendingAdjustment(4, 9)).toBeNull();
    await expect(
      adjustClientWallet(3, 9, "test", "40", "transfer"),
    ).rejects.toThrow(/awaiting confirmation/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await adjustClientWallet(3, 9, "test", "25", "transfer");
    expect(fetcher.mock.calls[0][1].headers["Idempotency-Key"]).toBe(first.key);
    expect(fetcher.mock.calls[1][1].headers["Idempotency-Key"]).toBe(first.key);
    expect(pendingAdjustment(3, 9)).toBeNull();
  });
  it("keeps the key for an ambiguous response and clears it on a definitive validation failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response("gateway unavailable", { status: 502 }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ error: "Insufficient available balance" }),
            { status: 422 },
          ),
        ),
    );
    await expect(
      adjustClientWallet(1, 2, "test", "-25", "correction"),
    ).rejects.toThrow(/could not be confirmed/);
    expect(pendingAdjustment(1, 2)).toBeTruthy();
    await expect(
      adjustClientWallet(1, 2, "test", "-25", "correction"),
    ).rejects.toThrow(/Insufficient/);
    expect(pendingAdjustment(1, 2)).toBeNull();
  });
});
