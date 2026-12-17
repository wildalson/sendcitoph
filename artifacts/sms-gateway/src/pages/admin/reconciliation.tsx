import { amountText as heldAmount } from "@/lib/amount";
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAuth } from "@/hooks/useAuth";

type Outcome = "delivered" | "failed";

interface Attempt {
  id: number;
  clientId: number;
  username: string;
  taskId: number;
  recipient: string;
  amount: string;
  prepaid: boolean;
  segments: number;
  status: "unknown" | "submitted";
  messageId: string;
  providerRef: string | null;
  attemptId: string | null;
  route: string;
  sendingAt: string | null;
  createdAt: string;
  reason: string | null;
}

interface QueuePage {
  total: number;
  page: number;
  pageSize: number;
  rows: Attempt[];
}

function ReviewAttempt({
  attempt,
  token,
  onClose,
  onSettled,
}: {
  attempt: Attempt;
  token: string;
  onClose: () => void;
  onSettled: (outcome: Outcome) => void;
}) {
  const [outcome, setOutcome] = useState<Outcome | "">("");
  const [reference, setReference] = useState("");
  const referenceValid =
    reference.trim().length >= 5 && reference.trim().length <= 200;
  const settlement = useMutation({
    retry: false,
    mutationFn: async (decision: Outcome) => {
      const response = await fetch(`/api/admin/reconciliation/${attempt.id}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          outcome: decision,
          reference: reference.trim(),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.ok !== true) {
        throw new Error(
          result?.error ||
            "Settlement could not be confirmed. Refresh the queue to check this attempt.",
        );
      }
      return decision;
    },
    onSuccess: onSettled,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!outcome || !referenceValid || settlement.isPending) return;
    settlement.mutate(outcome);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !settlement.isPending) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Reconcile delivery</DialogTitle>
          <DialogDescription>
            Confirm the final delivery outcome with the supplier. This action
            updates billing without sending another message.
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-md border bg-muted/30 p-3 text-sm [&_dt]:text-muted-foreground [&_dd]:break-all">
          <dt>Client</dt>
          <dd>
            {attempt.username} (#{attempt.clientId})
          </dd>
          <dt>Recipient</dt>
          <dd>{attempt.recipient}</dd>
          <dt>Internal message ID</dt>
          <dd>{attempt.messageId}</dd>
          <dt>Supplier route</dt>
          <dd>{attempt.route}</dd>
          <dt>Submission time</dt>
          <dd>
            {attempt.sendingAt
              ? new Date(attempt.sendingAt).toISOString()
              : "Unavailable"}
          </dd>
          {attempt.attemptId && (
            <>
              <dt>Attempt ID</dt>
              <dd>{attempt.attemptId}</dd>
            </>
          )}
          <dt>Provider reference</dt>
          <dd>{attempt.providerRef || "Unavailable"}</dd>
          <dt>{attempt.prepaid ? "Amount charged" : "Amount held"}</dt>
          <dd>
            PHP {heldAmount(attempt.amount)} · {attempt.segments}{" "}
            {attempt.segments === 1 ? "segment" : "segments"}
          </dd>
        </dl>
        <form onSubmit={submit} className="space-y-4">
          {Number(attempt.amount) === 0 && (
            <p className="text-sm text-amber-800">
              No funds are held. A confirmed delivery requires separate ledger
              review. Only mark failed with supplier confirmation.
            </p>
          )}
          <fieldset
            disabled={settlement.isPending}
            className="space-y-2 text-sm"
          >
            <legend className="mb-2 font-medium">
              Supplier-confirmed outcome
            </legend>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="outcome"
                required
                disabled={Number(attempt.amount) === 0}
                checked={outcome === "delivered"}
                onChange={() => setOutcome("delivered")}
                className="mt-1 accent-primary"
              />
              <span>
                <strong>Delivered</strong> —{" "}
                {attempt.prepaid
                  ? "keep the existing charge."
                  : `charge PHP ${heldAmount(attempt.amount)} from the held balance.`}
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="outcome"
                required
                checked={outcome === "failed"}
                onChange={() => setOutcome("failed")}
                className="mt-1 accent-primary"
              />
              <span>
                <strong>Failed</strong> —{" "}
                {attempt.prepaid ? "refund" : "release"} PHP{" "}
                {heldAmount(attempt.amount)} to the client’s available balance.
              </span>
            </label>
          </fieldset>
          <div className="space-y-1">
            <label htmlFor="supplier-evidence" className="text-sm font-medium">
              Supplier evidence reference
            </label>
            <Input
              id="supplier-evidence"
              required
              minLength={5}
              maxLength={200}
              autoComplete="off"
              disabled={settlement.isPending}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              aria-describedby="evidence-help"
            />
            <p id="evidence-help" className="text-xs text-muted-foreground">
              Enter the delivery receipt or supplier support ticket confirming
              this outcome (5–200 characters).
            </p>
          </div>
          {settlement.isError && (
            <p role="alert" className="text-sm text-destructive">
              {settlement.error.message}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={settlement.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!outcome || !referenceValid || settlement.isPending}
            >
              {settlement.isPending
                ? "Saving…"
                : outcome === "delivered"
                  ? "Confirm charge"
                  : outcome === "failed"
                    ? "Confirm release"
                    : "Confirm settlement"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminReconciliation() {
  const { token, user } = useAuth();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Attempt | null>(null);
  const [notice, setNotice] = useState("");
  const queries = useQueryClient();
  const queueKey = ["admin-reconciliation", user?.id];
  const queue = useQuery({
    queryKey: [...queueKey, page],
    enabled: Boolean(token),
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }): Promise<QueuePage> => {
      const response = await fetch(`/api/admin/reconciliation?page=${page}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (!response.ok)
        throw new Error("Unable to load the reconciliation queue.");
      return response.json();
    },
  });
  const data = queue.data;
  const pages = data
    ? Math.max(1, Math.ceil(data.total / data.pageSize))
    : undefined;

  useEffect(() => {
    if (pages && page > pages) setPage(pages);
  }, [page, pages]);

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold">Delivery reconciliation</h1>
          <p className="text-sm text-muted-foreground">
            Review charges for messages with an unknown outcome or a delivery
            receipt pending for at least 24 hours.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={queue.isFetching}
          onClick={() => void queue.refetch()}
        >
          Refresh queue
        </Button>
      </div>
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}
      {queue.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {queue.error.message}
        </p>
      ) : !data ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading charges…
        </p>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table className="text-xs">
            <TableHeader>
              <TableRow className="bg-muted/30">
                {[
                  "Client",
                  "Message",
                  "Recipient",
                  "Status",
                  "Amount (PHP)",
                  "Created",
                  "Action",
                ].map((label) => (
                  <TableHead key={label}>{label}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <span className="font-medium">{row.username}</span>
                    <div className="text-muted-foreground">
                      Client #{row.clientId}
                    </div>
                  </TableCell>
                  <TableCell className="min-w-40 max-w-72 break-all">
                    <div>{row.messageId}</div>
                    <div className="text-muted-foreground">
                      Task #{row.taskId}
                    </div>
                    {row.providerRef && (
                      <div className="text-muted-foreground">
                        Provider ref {row.providerRef}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="font-mono">{row.recipient}</TableCell>
                  <TableCell className="min-w-32 max-w-72">
                    <span className="font-medium">
                      {row.status === "unknown"
                        ? "Unknown"
                        : "Awaiting receipt"}
                    </span>
                    {row.reason && (
                      <div className="break-words text-muted-foreground">
                        {row.reason}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {heldAmount(row.amount)} {row.prepaid ? "charged" : "held"}
                    <div className="text-muted-foreground">
                      {row.segments}{" "}
                      {row.segments === 1 ? "segment" : "segments"}
                    </div>
                  </TableCell>
                  <TableCell>
                    <time dateTime={row.createdAt}>
                      {new Date(row.createdAt).toLocaleString("en-PH", {
                        timeZone: "Asia/Manila",
                      })}
                    </time>
                  </TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Review message ${row.messageId} for ${row.username}`}
                      onClick={() => {
                        setNotice("");
                        setSelected(row);
                      }}
                    >
                      Review
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {!data.rows.length && (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="py-12 text-center text-muted-foreground"
                  >
                    No messages require reconciliation.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {pages && pages > 1 && (
            <div className="flex items-center justify-between gap-2 border-t p-3 text-xs">
              <span>
                {data.total} messages · Page {data.page} of {pages}
              </span>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {selected && token && (
        <ReviewAttempt
          key={selected.id}
          attempt={selected}
          token={token}
          onClose={() => setSelected(null)}
          onSettled={(outcome) => {
            setNotice(
              `Message ${selected.messageId} marked ${outcome}. ${outcome === "delivered" ? "Client charge confirmed." : selected.prepaid ? "Charge refunded." : "Balance hold released."}`,
            );
            setSelected(null);
            void queries.invalidateQueries({ queryKey: queueKey });
          }}
        />
      )}
    </div>
  );
}
