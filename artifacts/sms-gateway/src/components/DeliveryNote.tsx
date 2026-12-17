export function DeliveryNote({ reason }: { reason?: string | null }) {
  if (!reason) return null;
  return (
    <span className="mt-1 block whitespace-normal [overflow-wrap:anywhere] text-xs font-normal leading-5 text-slate-700">
      {reason}
    </span>
  );
}
