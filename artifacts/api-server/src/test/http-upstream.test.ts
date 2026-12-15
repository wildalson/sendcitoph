import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { submitHttp } from "../lib/http-upstream";

const headers = { "Idempotency-Key": "one-attempt" };
const body = JSON.stringify({ content: "test only" });
const endpoints = [
  "https://a.example.test/send",
  "https://b.example.test/send",
].map((s) => new URL(s));
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HTTP upstream failover", () => {
  it("delivers once to a local backup when the primary port refuses the connection", async () => {
    const requests: unknown[] = [];
    const primary = createServer();
    const backup = createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      requests.push([
        req.method,
        req.url,
        req.headers["idempotency-key"],
        text,
      ]);
      res.end(JSON.stringify({ messageId: "accepted" }));
    });
    const listen = (server: typeof primary) =>
      new Promise<URL>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () =>
          resolve(
            new URL(
              "http://127.0.0.1:" +
                (server.address() as AddressInfo).port +
                "/send",
            ),
          ),
        );
      });
    try {
      const urls = [await listen(primary), await listen(backup)];
      await new Promise<void>((resolve) => primary.close(() => resolve()));
      const response = await submitHttp(urls, headers, body);
      expect(await response?.json()).toEqual({ messageId: "accepted" });
      expect(requests).toEqual([["POST", "/send", "one-attempt", body]]);
    } finally {
      if (primary.listening) primary.close();
      backup.close();
      backup.closeAllConnections();
    }
  });

  it("keeps HTTPS and the request identity on a DNS failure", async () => {
    const failed = new TypeError("connection failed", {
      cause: Object.assign(new Error(), { code: "ENOTFOUND" }),
    });
    const send = vi
      .fn()
      .mockRejectedValueOnce(failed)
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", send);
    await submitHttp(endpoints, headers, body);
    expect(send).toHaveBeenNthCalledWith(
      2,
      endpoints[1],
      expect.objectContaining({ headers, body, redirect: "error" }),
    );
  });

  it.each([401, 403, 429, 500, 502, 503])(
    "does not repeat a POST after status %i",
    async (status) => {
      const send = vi.fn().mockResolvedValue(new Response(null, { status }));
      vi.stubGlobal("fetch", send);
      expect((await submitHttp(endpoints, headers, body))?.status).toBe(status);
      expect(send).toHaveBeenCalledOnce();
    },
  );

  it("does not replay an uncertain submission on a backup", async () => {
    const error = new TypeError("lost connection", {
      cause: Object.assign(new Error(), {
        code: "ECONNRESET",
        syscall: "read",
      }),
    });
    const send = vi.fn().mockRejectedValue(error);
    vi.stubGlobal("fetch", send);
    await expect(submitHttp(endpoints, headers, body)).rejects.toBe(error);
    expect(send).toHaveBeenCalledOnce();
  });
});
