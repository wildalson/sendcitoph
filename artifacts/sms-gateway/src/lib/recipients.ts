import { phone } from "@workspace/api-zod/studio";

// Preserve old, named contact columns only when the first row is a header.
// A plain numbers file always starts with a recipient, even on row one.
export function recipientRows(table: string[][]) {
  const first = table[0]?.[0]?.trim() ?? "";
  const hasHeader = /^(phone|mobile|mobile number|number|手机号)$/i.test(first);
  const keys = hasHeader ? table[0].map((key) => key.trim()) : ["phone"];
  keys[0] = "phone";
  const rows = hasHeader ? table.slice(1) : table;
  if (!rows.length) throw Error("Add mobile numbers in the first column.");
  return rows.map((row, i) => {
    const mobile = row[0]?.trim() ?? "";
    if (!phone(mobile)) {
      throw Error(
        "Invalid mobile number in column A, row " +
          (i + (hasHeader ? 2 : 1)) +
          ".",
      );
    }
    return Object.fromEntries(
      keys.map((key, j) => [key, row[j] ?? ""]),
    ) as Record<string, string>;
  });
}

export function sampleNumberCsv() {
  const numbers = new Set<string>();
  while (numbers.size < 10) {
    const suffix = Math.floor(Math.random() * 10_000_000)
      .toString()
      .padStart(7, "0");
    numbers.add("917" + suffix);
  }
  return Array.from(numbers).join("\r\n") + "\r\n";
}
