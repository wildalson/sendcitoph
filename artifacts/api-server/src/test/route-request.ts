import type { Router, Request, Response } from "express";

// Drive Express routing and middleware in memory. Responses settle on json(), or
// reject if Express reaches an error or exhausts its routes without responding.
export function callRoute(
  router: Router,
  method: "GET" | "POST" | "PUT",
  path: string,
  options: {
    body?: unknown;
    user?: { id: number; username: string; role: "client" | "admin" };
    token?: string;
    query?: Record<string, string>;
  } = {},
): Promise<{ status: number; body: unknown }> {
  const request = {
    method,
    url: path,
    ip: "192.0.2.1",
    headers: options.token ? { authorization: "Bearer " + options.token } : {},
    body: options.body,
    user: options.user,
    query: options.query ?? {},
    app: { locals: {} },
  } as unknown as Request;
  return new Promise((resolve, reject) => {
    let status = 200;
    const response = {
      set() {
        return this;
      },
      status(code: number) {
        status = code;
        return this;
      },
      json(body: unknown) {
        resolve({ status, body });
      },
    };
    router(request, response as unknown as Response, (error?: unknown) =>
      reject(error ?? new Error(`No response for ${method} ${path}`)),
    );
  });
}
