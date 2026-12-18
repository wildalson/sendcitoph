import { phone } from "@workspace/api-zod/studio";

const phoneHeader =
  /^(phone|phone number|mobile|mobile number|number|手机号|手机号码|电话号码)$/i;

// Preserve old, named contact columns only when the first row is a header.
// A plain numbers file always starts with a recipient, even on row one.
export function recipientRows(table: string[][]) {
  const first = table[0]?.[0]?.trim() ?? "";
  const hasHeader = phoneHeader.test(first);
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

// Compose imports only column A into the draft. Never interpret another column
// as a contact field or persist it in the client's address book.
export async function readComposeNumbers(file: File) {
  if (!/\.(xlsx?|csv)$/i.test(file.name))
    throw Error("Choose an Excel (.xlsx or .xls) or CSV file.");
  const XLSX = await import("xlsx");
  const book = XLSX.read(await file.arrayBuffer(), {
    raw: true,
    sheets: 0,
    cellHTML: false,
    cellText: false,
  });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) throw Error("The first worksheet is empty.");
  // Sparse sheets may start at B or contain large gaps. Keep the real row
  // numbers for error messages and read numeric cells before Excel formatting.
  const rows = Object.keys(sheet)
    .filter((key) => /^A[1-9]\d*$/.test(key))
    .map((key) => Number(key.slice(1)))
    .sort((a, b) => a - b);
  const numbers = new Set<string>();
  let first = true;
  for (const row of rows) {
    const cell = sheet["A" + row];
    const value = String(cell.v ?? "").trim();
    if (!value && !cell.f) continue;
    if (first && phoneHeader.test(value)) {
      first = false;
      continue;
    }
    first = false;
    const mobile = phone(value);
    if (!mobile || cell.f || !["s", "n"].includes(cell.t)) {
      throw Error(
        "Check the mobile number in cell A" +
          row +
          ". Use a number or text value.",
      );
    }
    numbers.add(mobile.number);
  }
  if (!numbers.size)
    throw Error("Add mobile numbers in column A of the first worksheet.");
  return [...numbers];
}
