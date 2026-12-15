import type { Gateway } from "@workspace/api-zod/studio";

type SavedAddress = Pick<Gateway, "protocol" | "host">;
export type GatewayKind = "HTTP API" | "SMPP";

const plainHttp = /^http:\/\//i;

export function gatewayHostInput(saved?: SavedAddress) {
  if (!saved) return "";
  // Older HTTP routes could store bare addresses. Make the transport explicit
  // when opening one, so the editor never silently changes its meaning.
  const prefix =
    saved.protocol === "HTTP" && !plainHttp.test(saved.host) ? "http://" : "";
  return prefix + saved.host.split(",").join(", ");
}

export function gatewayAddress(
  kind: GatewayKind,
  input: string,
  saved?: SavedAddress,
) {
  const addresses = input.split(",").map((value) => value.trim());
  const protocol =
    kind === "SMPP" ? "SMPP" : plainHttp.test(addresses[0]) ? "HTTP" : "HTTPS";
  const mixed =
    kind === "HTTP API" &&
    addresses.some(
      (address) =>
        /^https?:\/\//i.test(address) &&
        plainHttp.test(address) !== (protocol === "HTTP"),
    );
  const normalized = addresses.join(",");
  // Keep the original stored value on a no-op edit so the encrypted login
  // remains attached to the same destination.
  const host =
    saved?.protocol === protocol &&
    normalized === gatewayHostInput(saved).split(", ").join(",")
      ? saved.host
      : normalized;
  return { protocol, host, mixed };
}
