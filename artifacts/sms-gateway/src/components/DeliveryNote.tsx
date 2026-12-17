export function DeliveryNote({ reason }: { reason?: string | null }) {
  if (!reason) return null;
  return (
    <span className="mt-1 block min-w-44 max-w-64 whitespace-normal break-words text-xs font-normal leading-5 text-slate-700">
      {reason}
    </span>
  );
}
