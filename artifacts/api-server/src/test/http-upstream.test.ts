import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as network from "../lib/gateway-network";

// Give the local HTTPS fixture its own trust anchor and DNS. Exercise real
// TLS, SNI, socket reuse and failover without connecting to a supplier.
function localCertificate() {
  const dir = mkdtempSync(join(tmpdir(), "sendcitoph-https-"));
  const path = join(dir, "key.pem");
  try {
    const cert = execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=api.example.test",
        "-keyout",
        path,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    return { cert, key: readFileSync(path) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}
const fixture = localCertificate();
const lookup: LookupFunction = (_, options, resolve) => {
  const address = "127.0.0.1";
  if (options.all) resolve(null, [{ address, family: 4 }]);
  else resolve(null, address, 4);
};
vi.doMock("../lib/gateway-network", () => ({
  ...network,
  gatewayTls: { ...network.gatewayTls, ca: fixture.cert, lookup },
}));
const { submitHttp } = await import("../lib/http-upstream");

const headers = { "Idempotency-Key": "one-attempt" };
const body = JSON.stringify({ content: "test only" });
const servers: ReturnType<typeof createServer>[] = [];
const requests: unknown[] = [];
async function listen(status: number) {
  const server = createServer(fixture, async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    requests.push([req.method, req.url, req.headers["idempotency-key"], text]);
    if (!status) {
      req.socket.destroy();
      return;
    }
    if (status === 307) res.setHeader("Location", "/redirected");
    res.writeHead(status);
    res.end(JSON.stringify({ messageId: "accepted" }));
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return new URL("https://api.example.test:" + port + "/send");
}
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
  requests.length = 0;
});

describe("HTTP upstream failover", () => {
  it("delivers only to the backup after a failed TLS identity check", async () => {
    const primary = await listen(200);
    primary.hostname = "other.example.test";
    const response = await submitHttp(
      [primary, await listen(200)],
      headers,
      body,
    );
    expect(await response?.json()).toEqual({ messageId: "accepted" });
    expect(requests).toEqual([["POST", "/send", "one-attempt", body]]);
  });

  it("fails before sending if no certificate matches", async () => {
    const url = await listen(200);
    url.hostname = "wrong.example.test";
    const rejected = vi.fn();
    await expect(
      submitHttp([url], headers, body, rejected),
    ).resolves.toBeUndefined();
    expect(rejected).toHaveBeenCalledWith(
      "The gateway’s TLS certificate could not be verified.",
    );
    expect(requests).toHaveLength(0);
  });

  it.each(["http://api.example.test/send", "https://127.0.0.1/send"])(
    "refuses %s before making a request",
    async (address) => {
      await expect(
        submitHttp([new URL(address)], headers, body),
      ).rejects.toThrow(network.GatewayError);
    },
  );

  it.each([307, 401, 403, 429, 500, 502, 503])(
    "never follows or repeats a POST after status %i",
    async (status) => {
      const response = await submitHttp(
        [await listen(status), await listen(200)],
        headers,
        body,
      );
      expect(response?.status).toBe(status);
      expect(requests).toHaveLength(1);
    },
  );

  it("does not replay an uncertain submission on a backup", async () => {
    await expect(
      submitHttp([await listen(0), await listen(200)], headers, body),
    ).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });
});
