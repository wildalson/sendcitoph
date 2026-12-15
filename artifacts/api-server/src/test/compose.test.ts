import { describe, expect, it, vi } from "vitest";
import {
  characterCount,
  managedCampaign,
  plan,
  stateSchema,
  type Campaign,
  type Gateway,
} from "@workspace/api-zod/studio";

const { recipientRows, sampleNumberCsv } = await vi.importActual<{
  recipientRows(table: string[][]): Record<string, string>[];
  sampleNumberCsv(): string;
}>("../../../sms-gateway/src/lib/recipients");
const { formatPhp } = await vi.importActual<{
  formatPhp(value: string | number | null): string;
}>("../../../sms-gateway/src/lib/amount");

const input: Campaign = {
  id: "00000000-0000-4000-8000-000000000001",
  product: 1,
  name: "Test",
  body: "Sample",
  numbers: "+639171234567, 9281234567, 9171234567",
  sender: "",
  lists: [],
  gateway: "test",
  consent: true,
};
const sandbox: Gateway = {
  id: "test",
  name: "Test",
  countries: "ALL",
  enabled: true,
  protocol: "Laaffic",
  port: 443,
  host: "",
  rate: 0,
  sender: "",
  priority: 1,
};
const state = stateSchema.parse({});

describe("Client compose", () => {
  it("normalizes comma-separated PH numbers and removes equivalent duplicates", () => {
    const result = plan(input, state, [sandbox]);
    expect(result.error).toBe("");
    expect(result.messages.map((m) => m.recipient)).toEqual([
      "+639171234567",
      "+639281234567",
    ]);
    expect(state.timezone).toBe("Asia/Manila");
  });
  it("keeps row one, ignores unrelated columns and supports older contact headers", () => {
    expect(
      recipientRows([
        ["9171234567", "first"],
        ["+639281234567", "second"],
      ]),
    ).toEqual([{ phone: "9171234567" }, { phone: "+639281234567" }]);
    expect(
      recipientRows([
        ["phone", "firstName"],
        ["9171234567", "Sam"],
      ]),
    ).toEqual([{ phone: "9171234567", firstName: "Sam" }]);
    expect(() => recipientRows([["Sam", "9171234567"]])).toThrow(
      /column A, row 1/,
    );
    expect(() => recipientRows([["9171234567"], [""]])).toThrow(/row 2/);
  });
  it("generates ten unique, headerless mobiles that can be imported again", () => {
    const samples = sampleNumberCsv().trim().split("\r\n");
    expect(new Set(samples).size).toBe(10);
    expect(samples.every((v) => /^9\d{9}$/.test(v))).toBe(true);
    expect(recipientRows(samples.map((v) => [v]))).toHaveLength(10);
  });
  it("checks 160 characters before sending and after personalization", () => {
    expect(characterCount("👍")).toBe(1);
    expect(
      plan({ ...input, body: "a".repeat(160) }, state, [sandbox]).error,
    ).toBe("");
    expect(
      plan({ ...input, body: "a".repeat(161) }, state, [sandbox]).error,
    ).toMatch(/160/);
    const audience = stateSchema.parse({
      contacts: [
        {
          phone: "+639171234567",
          firstName: "Alexandra Patricia",
          lastName: "",
          company: "",
          city: "",
          custom1: "",
          tags: "",
          lists: [],
          consent: "Subscribed",
        },
      ],
    });
    const message = {
      ...input,
      numbers: "9171234567",
      body: "a".repeat(147) + "{{firstName}}",
    };
    expect(plan(message, audience, [sandbox]).error).toMatch(/160/);
  });
  it("uses the approved route sender even if the client supplies a different ID", () => {
    const gateway = { ...sandbox, id: "live", sender: "ACME" };
    const current = managedCampaign(
      { ...input, sender: "OVERRIDE", numbers: "9171234567" },
      [gateway],
      false,
    );
    const audience = stateSchema.parse({
      contacts: [
        {
          phone: "+639171234567",
          firstName: "",
          lastName: "",
          company: "",
          city: "",
          custom1: "",
          tags: "",
          lists: [],
          consent: "Subscribed",
        },
      ],
      senders: [
        {
          name: "ACME",
          status: "Approved",
          countries: "PH",
          gateway: "live",
          expiry: "",
          notes: "",
          reference: "",
        },
      ],
    });
    expect(
      plan(current, audience, [gateway]).messages[0].routes[0].sender,
    ).toBe("ACME");
    expect(plan(current, state, [gateway]).messages).toEqual([]);
  });
  it("shows the applicable admin sender for a simulation and excludes expired IDs", () => {
    const approved = {
      name: "DEMO",
      status: "Approved",
      countries: "PH",
      gateway: "",
      notes: "",
      reference: "",
      expiry: "",
    };
    const sample = stateSchema.parse({
      senders: [
        approved,
        { ...approved, name: "EXPIRED", expiry: "2000-01-01" },
      ],
    });
    const result = plan(input, sample, [sandbox]);
    expect(result.messages[0].routes[0].sender).toBe("DEMO");
    expect(
      plan({ ...input, numbers: "+12025550100" }, sample, [sandbox]).messages[0]
        .routes[0].sender,
    ).toBe("");
  });
  it("displays PHP to two places without altering stored amounts", () => {
    expect(formatPhp("500.000000")).toBe("₱500.00");
    expect(formatPhp("1250.555000")).toBe("₱1,250.56");
    expect(formatPhp("-0.125000")).toBe("-₱0.13");
    expect(formatPhp(null)).toBe("—");
  });
});
