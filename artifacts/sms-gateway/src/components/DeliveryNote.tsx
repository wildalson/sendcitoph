import { useLang } from "@/hooks/useLang";
import { reasonText } from "@workspace/api-zod/record-text";
export function DeliveryNote({ reason }: { reason?: string | null }) {
  const { lang } = useLang();
  if (!reason) return null;
  return (
    <span className="mt-1 block whitespace-normal [overflow-wrap:anywhere] text-xs font-normal leading-5 text-slate-700">
      <span title={lang === "zh" ? reason : undefined}>
        {reasonText(reason, lang === "zh")}
      </span>
    </span>
  );
}
