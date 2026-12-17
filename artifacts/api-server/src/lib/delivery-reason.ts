// Earlier dispatchers discarded the transport error. Report the observed
// duration without guessing which stage failed or modifying the ledger.
export function deliveryReason(record: {
  failReason: string | null;
  sendingAt: Date | null;
  finishedAt: Date | null;
}) {
  const { failReason, sendingAt, finishedAt } = record;
  if (failReason !== "No route accepted submission") return failReason;
  const seconds =
    sendingAt && finishedAt
      ? Math.round((finishedAt.getTime() - sendingAt.getTime()) / 1000)
      : 0;
  const timing = seconds > 0 ? ` after ${seconds}s` : "";
  return `No gateway accepted this SMS${timing}. The exact cause was not recorded.`;
}
