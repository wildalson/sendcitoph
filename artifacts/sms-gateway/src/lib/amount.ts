// Round the display only. Keep six-place ledger amounts intact for calculations.
const decimals = new Intl.NumberFormat("en-PH", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

export function amountText(value: number | string) {
  const formatted = decimals.format(Number(value));
  return formatted === "-0.00" ? "0.00" : formatted;
}

export function formatPhp(value?: string | number | null) {
  if (value == null) return "—";
  const [whole, fraction] = amountText(value).split(".");
  const grouped = whole.replace(/^-/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (whole.startsWith("-") ? "-" : "") + "₱" + grouped + "." + fraction;
}
