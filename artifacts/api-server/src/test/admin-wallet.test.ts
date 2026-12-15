import { describe, expect, it } from "vitest";
import { adjustmentKey, decimalAmount } from "../lib/admin-wallet";

describe("Admin wallet inputs", () => {
  it("keeps exact decimal precision and rejects over-precise or invalid inputs", () => {
    expect(decimalAmount("0.000001", 6, 9999.999999)).toBe("0.000001");
    expect(decimalAmount(-0.125, 4, 100000000, true)).toBe("-0.1250");
    for (const invalid of [
      null,
      {},
      false,
      "1e2",
      "1.00001",
      "-1.00",
      "Infinity",
      "100000001",
    ]) {
      expect(decimalAmount(invalid, 4, 100000000)).toBeNull();
    }
  });
  it("scopes retry keys to a single client", () => {
    expect(adjustmentKey(1, "ref-10")).toBe("wallet:1:ref-10");
    expect(adjustmentKey(2, "ref-10")).not.toBe(adjustmentKey(1, "ref-10"));
    for (const invalid of ["", "has space", "a".repeat(101), undefined])
      expect(adjustmentKey(1, invalid)).toBeNull();
  });
});
