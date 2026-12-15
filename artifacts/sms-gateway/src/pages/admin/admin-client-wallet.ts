// Keep one unresolved operation per administrator and client for this tab.
// Returning to either admin screen after a dropped response reuses the key.
type Pending = { key: string; amount: string; description: string };
const storageName = (actor: number, client: number) =>
  `sendcitoph:wallet:${actor}:${client}`;

export function pendingAdjustment(
  actor: number,
  client: number,
): Pending | null {
  const raw = sessionStorage.getItem(storageName(actor, client));
  return raw ? JSON.parse(raw) : null;
}

export async function adjustClientWallet(
  actor: number,
  client: number,
  token: string,
  amount: string,
  note: string,
) {
  const decimal = amount.trim();
  if (
    !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/.test(decimal) ||
    Number(decimal) === 0 ||
    Math.abs(Number(decimal)) > 100000000
  ) {
    throw Error(
      "Enter a non-zero PHP amount up to 100,000,000 with up to four decimals.",
    );
  }
  const description = note.trim();
  const storage = storageName(actor, client);
  const pending = pendingAdjustment(actor, client);
  if (
    pending &&
    (pending.amount !== decimal || pending.description !== description)
  ) {
    throw Error(
      "An adjustment is awaiting confirmation. Reopen the balance form and retry the saved amount and note.",
    );
  }
  const operation = pending ?? {
    key: crypto.randomUUID(),
    amount: decimal,
    description,
  };
  sessionStorage.setItem(storage, JSON.stringify(operation));
  const response = await fetch(`/api/admin/clients/${client}/balance`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": operation.key,
    },
    body: JSON.stringify({ amount: decimal, description }),
  }).catch(() => {
    throw Error(
      "Connection interrupted. Retry this saved adjustment to confirm its outcome.",
    );
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if ([400, 403, 404, 409, 422].includes(response.status) && body?.error)
      sessionStorage.removeItem(storage);
    throw Error(
      body?.error ||
        "Balance adjustment could not be confirmed. Retry this saved adjustment.",
    );
  }
  if (!Number.isInteger(body?.transactionId))
    throw Error("Missing transaction receipt. Retry this saved adjustment.");
  sessionStorage.removeItem(storage);
}
