import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { readComposeNumbers } = await vi.importActual<{
  readComposeNumbers(file: File): Promise<string[]>;
}>("../../../sms-gateway/src/lib/recipients");

// Use the portal's installed spreadsheet writer for actual binary fixtures.
const XLSX = createRequire(
  new URL("../../../sms-gateway/package.json", import.meta.url),
)("xlsx");

function workbook(rows: unknown[][], bookType: "xls" | "xlsx" = "xlsx") {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Numbers");
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([["Do not import this sheet"]]),
    "Notes",
  );
  return new File(
    [XLSX.write(book, { type: "array", bookType })],
    "list." + bookType,
  );
}

describe("Client Compose file upload", () => {
  it.each(["xlsx", "xls"] as const)(
    "reads 1,000 numeric rows from a real .%s workbook",
    async (bookType) => {
      const rows = Array.from({ length: 1000 }, (_, i) => [
        9170000000 + i,
        "ignore",
      ]);
      const file = workbook(
        [["Mobile number", "phone"], ...rows, [], ["+639170000000"]],
        bookType,
      );
      const numbers = await readComposeNumbers(file);
      expect(numbers).toEqual(rows.map(([number]) => "+63" + number));
    },
  );

  it("retains row one, handles CSV text, and removes equivalent numbers", async () => {
    const file = new File(
      ["09171234567,first\r\n+639171234567,second\r\n9281234567,third\r\n"],
      "mobiles.CSV",
    );
    expect(await readComposeNumbers(file)).toEqual([
      "+639171234567",
      "+639281234567",
    ]);
    expect(
      await readComposeNumbers(workbook([[639171234567], ["09281234567"]])),
    ).toEqual(["+639171234567", "+639281234567"]);
  });

  it("rejects a bad row without returning a partial list and preserves the cell reference", async () => {
    await expect(
      readComposeNumbers(workbook([["phone"], ["9171234567"], [], ["oops"]])),
    ).rejects.toThrow(/A4/);
    await expect(
      readComposeNumbers(workbook([[{ t: "n", f: "1+1", v: 9171234567 }]])),
    ).rejects.toThrow(/A1/);
  });

  it("rejects unrelated files, empty columns and headers without recipients", async () => {
    await expect(
      readComposeNumbers(new File(["9171234567"], "file.txt")),
    ).rejects.toThrow(/Excel/);
    await expect(
      readComposeNumbers(workbook([[null, "9171234567"]])),
    ).rejects.toThrow(/column A/);
    await expect(
      readComposeNumbers(workbook([["Phone number"]])),
    ).rejects.toThrow(/column A/);
  });
});
