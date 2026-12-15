import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

type Handler = (request: Request, response: Response) => void | Promise<void>;

const { handlers, query } = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  query: vi.fn(),
}));

vi.mock("@workspace/db", () => ({ pool: { query } }));
vi.mock("express", () => ({
  Router: () => ({
    get: (paths: string | string[], handler: Handler) => {
      for (const path of [paths].flat()) handlers.set(path, handler);
    },
  }),
}));

async function invoke(path: string, draining = false) {
  const handler = handlers.get(path);
  if (!handler) throw new Error(`Health route missing: ${path}`);
  const request = { app: { locals: { draining } } } as unknown as Request;
  const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler(request, response as unknown as Response);
  return response;
}

beforeEach(async () => {
  handlers.clear();
  query.mockReset();
  vi.resetModules();
  await import("../routes/health");
});

describe("health routes with isolated database probe", () => {
  it("reports liveness during a database outage", async () => {
    query.mockRejectedValue(Error("database unavailable"));
    const result = await invoke("/health/live");
    expect(result.json).toHaveBeenCalledWith({ status: "ok" });
    expect(query).not.toHaveBeenCalled();
  });

  it("reports dependency failure without disclosing database details", async () => {
    query.mockRejectedValue(Error("database unavailable"));
    const result = await invoke("/health/ready");
    expect(result.status).toHaveBeenCalledWith(503);
    expect(result.json).toHaveBeenCalledWith({
      status: "error",
      message: "Service unavailable",
    });
  });

  it("rejects readiness while draining without checking the pool", async () => {
    const result = await invoke("/health", true);
    expect(result.status).toHaveBeenCalledWith(503);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects readiness when the schema migration marker is absent", async () => {
    query.mockResolvedValue({ rowCount: 0 });
    const result = await invoke("/health/ready");
    expect(result.status).toHaveBeenCalledWith(503);
  });

  it("coalesces concurrent readiness probes", async () => {
    query.mockResolvedValue({ rowCount: 1 });
    const results = await Promise.all([
      invoke("/health/ready"),
      invoke("/health"),
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    for (const result of results)
      expect(result.json).toHaveBeenCalledWith({ status: "ok" });
  });
});
