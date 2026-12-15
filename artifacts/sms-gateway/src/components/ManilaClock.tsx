import { useEffect, useState } from "react";
import { Clock3 } from "lucide-react";
import { useLang } from "@/hooks/useLang";

const formatter = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export default function ManilaClock() {
  const { lang } = useLang();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10000);
    return () => window.clearInterval(timer);
  }, []);
  const label = lang === "zh" ? "菲律宾时间" : "Philippine time";
  return (
    <time
      dateTime={now.toISOString()}
      title={label + " (Asia/Manila, UTC+8)"}
      className="ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground tabular-nums"
    >
      <Clock3 size={14} className="hidden sm:block" aria-hidden="true" />
      <span className="hidden lg:inline">{label}</span>
      <span className="lg:hidden">PHT</span>
      <span className="font-semibold text-foreground">
        {formatter.format(now)}
      </span>
    </time>
  );
}
