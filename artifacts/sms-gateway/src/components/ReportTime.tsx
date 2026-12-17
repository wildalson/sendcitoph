// Reuse formatters across rows, including workspaces with a custom time zone.
const formats = new Map<string, ReturnType<typeof clock>>();
function clock(timeZone: string) {
  return {
    day: new Intl.DateTimeFormat("en-PH", { timeZone, dateStyle: "medium" }),
    minute: new Intl.DateTimeFormat("en-PH", { timeZone, timeStyle: "short" }),
    second: new Intl.DateTimeFormat("en-PH", { timeZone, timeStyle: "medium" }),
  };
}
export function ReportTime({
  value,
  seconds = false,
  zone = "Asia/Manila",
}: {
  value?: string | null;
  seconds?: boolean;
  zone?: string;
}) {
  if (!value) return <>—</>;
  const when = new Date(value);
  if (!Number.isFinite(when.getTime())) return <>—</>;
  if (!formats.has(zone)) formats.set(zone, clock(zone));
  const { day, minute, second } = formats.get(zone)!;
  return (
    <time dateTime={value} className="whitespace-nowrap tabular-nums">
      {day.format(when)}
      <span className="block text-muted-foreground">
        {(seconds ? second : minute).format(when)}
      </span>
    </time>
  );
}
