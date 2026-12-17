import { Agent, request } from "node:https";
import { Readable } from "node:stream";
import {
  connectionFailure,
  GatewayError,
  gatewayTls,
  requirePublicHost,
} from "./gateway-network";

// Keep the supplier socket pool separate from other HTTP clients. Use the
// guarded DNS lookup on every new connection and never follow redirects.
const agent = new Agent({ keepAlive: true, timeout: 5000, ...gatewayTls });

function post(
  url: URL,
  headers: Record<string, string>,
  body: string,
): Promise<Response | string> {
  if (url.protocol !== "https:")
    throw new GatewayError("The aggregator API requires HTTPS.");
  requirePublicHost(url.hostname);
  return new Promise((resolve, reject) => {
    let tcpConnected = false;
    let connected = false;
    const req = request(
      url,
      {
        agent,
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
      },
      (res) => {
        const status = res.statusCode!;
        if (status < 200 || status >= 300 || status === 204 || status === 205) {
          res.destroy();
          if (status < 200 || status > 599)
            return reject(new Error("Invalid provider status"));
          resolve(new Response(null, { status }));
          return;
        }
        resolve(
          new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
            status,
          }),
        );
      },
    );
    req.on("socket", (socket) => {
      if (req.reusedSocket || !socket.connecting) connected = true;
      else {
        socket.once("connect", () => {
          tcpConnected = true;
        });
        socket.once("secureConnect", () => {
          connected = true;
        });
      }
    });
    req.once("error", (error) => {
      // Only retry if TLS never completed. The provider may have accepted
      // a POST on an established socket even if no response arrived.
      if (connected || req.reusedSocket) reject(error);
      else resolve(connectionFailure(error, tcpConnected));
    });
    req.end(body);
  });
}

export async function submitHttp(
  endpoints: URL[],
  headers: Record<string, string>,
  body: string,
  onFailure?: (reason: string) => void,
): Promise<Response | undefined> {
  let failure = "No gateway endpoint is available.";
  for (const url of endpoints) {
    const response = await post(url, headers, body);
    if (typeof response !== "string") return response;
    failure = response;
  }
  onFailure?.(failure);
  return undefined;
}
