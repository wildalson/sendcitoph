// Reuse formatters across rows, including workspaces with a custom time zone.
const formats = new Map<string, ReturnType<typeof clock>>();
function clock(timeZone: string, locale: string) {
  return {
    day: new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium" }),
    minute: new Intl.DateTimeFormat(locale, { timeZone, timeStyle: "short" }),
    second: new Intl.DateTimeFormat(locale, { timeZone, timeStyle: "medium" }),
  };
}
export function ReportTime({
  value,
  seconds = false,
  zh = false,
  zone = "Asia/Manila",
}: {
  value?: string | null;
  seconds?: boolean;
  zh?: boolean;
  zone?: string;
}) {
  if (!value) return <>—</>;
  const when = new Date(value);
  if (!Number.isFinite(when.getTime())) return <>—</>;
  const locale = zh ? "zh-CN" : "en-PH";
  const key = locale + zone;
  if (!formats.has(key)) formats.set(key, clock(zone, locale));
  const { day, minute, second } = formats.get(key)!;
  return (
    <time dateTime={value} className="whitespace-nowrap tabular-nums">
      {day.format(when)}
      <span className="block text-muted-foreground">
        {(seconds ? second : minute).format(when)}
      </span>
    </time>
  );
}
