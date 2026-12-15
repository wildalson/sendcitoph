// Only retry failures known to precede the HTTP request. A dropped response,
// abort or server error may mean the SMS was already accepted.
function failedToConnect(cause: unknown): boolean {
  if (cause instanceof AggregateError)
    return cause.errors.length > 0 && cause.errors.every(failedToConnect);
  if (!(cause instanceof Error)) return false;
  const { code, syscall } = cause as NodeJS.ErrnoException;
  return (
    syscall === "connect" ||
    [
      "ENOTFOUND",
      "EAI_AGAIN",
      "ECONNREFUSED",
      "ENETUNREACH",
      "EHOSTUNREACH",
      "UND_ERR_CONNECT_TIMEOUT",
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "CERT_HAS_EXPIRED",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
      "SELF_SIGNED_CERT_IN_CHAIN",
    ].includes(code ?? "")
  );
}

export async function submitHttp(
  endpoints: URL[],
  headers: Record<string, string>,
  body: string,
): Promise<Response | undefined> {
  for (const url of endpoints) {
    try {
      return await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers,
        body,
      });
    } catch (error) {
      if (!(error instanceof TypeError && failedToConnect(error.cause)))
        throw error;
    }
  }
  return undefined;
}
