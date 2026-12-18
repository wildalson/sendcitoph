import { z } from "zod/v4";
import { parsePhoneNumberFromString } from "libphonenumber-js";

export function phone(value: string) {
  const raw = value.trim().replace(/[\s().-]/g, "");
  if (!/^\+?\d+$/.test(raw)) return;
  const number = parsePhoneNumberFromString(raw, "PH");
  if (
    number?.isValid() &&
    (number.country !== "PH" || /^\+639\d{9}$/.test(number.number))
  )
    return number;
  return undefined;
}

export const SMS_CHARACTER_LIMIT = 160;
export const characterCount = (text: string) => Array.from(text).length;

const basic =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const extended = "\f^{}\\[~]|€";
export function measure(body: string) {
  const chars = Array.from(body);
  const gsm = chars.every((c) => basic.includes(c) || extended.includes(c));
  const sizes = chars.map((c) =>
    gsm ? (extended.includes(c) ? 2 : 1) : c.length,
  );
  const units = sizes.reduce((a, b) => a + b, 0);
  const single = gsm ? 160 : 70;
  const capacity = units > single ? (gsm ? 153 : 67) : single;
  let used = 0,
    segments = units ? 1 : 0;
  for (const size of sizes) {
    if (used + size > capacity) {
      segments++;
      used = 0;
    }
    used += size;
  }
  return { units, segments, capacity, encoding: gsm ? "GSM-7" : "Unicode" };
}
const s = z.string().max(500);
const name = s.trim().min(1);
const body = z.string().max(5000);
const countries = name.regex(/^(ALL|[A-Z]{2}(,\s*[A-Z]{2})*)$/);
const rate = z.coerce.number().min(0).max(1000000);
export const campaign = z.object({
  id: z.uuid(),
  name,
  product: z.number().int(),
  body,
  lists: z.array(name),
  numbers: z.string(),
  gateway: s,
  previewGateway: z.uuid().optional(),
  sender: s,
  consent: z.boolean(),
});
export const gatewaySchema = z.object({
  id: z.uuid(),
  name,
  clientLabel: z.string().trim().max(48).optional(),
  protocol: z.enum(["Laaffic", "SMPP", "HTTPS", "HTTP"]),
  smppTls: z.boolean().optional(),
  host: s,
  port: z.coerce.number().int().min(1).max(65535),
  countries,
  priority: z.coerce.number().int().min(1),
  rate,
  enabled: z.boolean(),
  sender: s,
});
export type Gateway = z.infer<typeof gatewaySchema>;
export const fields = [
  "firstName",
  "lastName",
  "company",
  "city",
  "custom1",
] as const;
export const contact = z.object({
  phone: name.refine((v) => phone(v)?.number === v),
  firstName: s,
  lastName: s,
  company: s,
  city: s,
  custom1: s,
  tags: s,
  lists: z.array(name),
  consent: z.enum(["Pending", "Subscribed", "Blocked"]),
});
export const stateSchema = z.object({
  contacts: z
    .array(contact)
    .refine((rows) => new Set(rows.map((r) => r.phone)).size === rows.length)
    .default([]),
  lists: z.array(name).default([]),
  templates: z
    .array(
      z.object({
        name,
        body: body.trim().min(1),
        category: name,
        language: name,
      }),
    )
    .default([]),
  // A draft can remember an unfinished choice without creating a queue job.
  drafts: z
    .array(
      campaign.extend({
        schedule: z
          .object({
            date: z.union([z.iso.date(), z.literal("")]),
            time: z.union([z.iso.time({ precision: -1 }), z.literal("")]),
          })
          .optional(),
      }),
    )
    .default([]),
  senders: z
    .array(
      z.object({
        name: name.regex(
          /^(?=[a-zA-Z0-9 ]*[a-zA-Z])[a-zA-Z0-9 ]{3,11}$|^\+?\d{3,15}$/,
        ),
        status: z.enum(["Approved", "Pending", "Rejected"]),
        gateway: s,
        countries,
        expiry: z.union([z.literal(""), z.iso.date()]),
        reference: s,
        notes: s,
      }),
    )
    .default([]),
  rates: z
    .array(z.object({ gateway: name, country: s.regex(/^[A-Z]{2}$/), rate }))
    .default([]),
  invoices: z
    .array(
      z.object({
        gateway: name,
        month: name.regex(/^\d{4}-\d{2}$/),
        segments: z.coerce.number().int().min(0),
        amount: rate,
        reference: name,
      }),
    )
    .default([]),
  flows: z
    .array(
      campaign.extend({
        enabled: z.boolean(),
        trigger: z.enum(["Opt-in", "Daily"]),
        time: s.regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
      }),
    )
    .default([]),
  tickets: z
    .array(z.object({ name, body: body.min(1), closed: z.boolean(), date: s }))
    .default([]),
  timezone: name
    .refine((v) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: v });
        return true;
      } catch {
        return false;
      }
    })
    .default("Asia/Manila"),
  organization: s.default(""),
  backupTime: s.regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/).default(""),
  hidden: z.array(s).default([]),
  // Retain the client-facing label for historical charges, never the endpoint or login.
  deletedGatewayLabels: z.record(z.uuid(), z.string().max(48)).default({}),
});
export type State = z.infer<typeof stateSchema>;
export type Campaign = z.infer<typeof campaign>;
export type Contact = z.infer<typeof contact>;
export function approvedForGateway(
  s: State["senders"][number],
  g: Gateway,
  today: string,
) {
  return (
    s.status === "Approved" &&
    (!s.expiry || s.expiry >= today) &&
    (!s.gateway || s.gateway === g.id) &&
    (s.countries === "ALL" ||
      g.countries === "ALL" ||
      s.countries
        .split(/,\s*/)
        .some((country) => g.countries.split(/,\s*/).includes(country)))
  );
}

// An explicit selection stays pinned. Only the server can supply the sender.
export function managedCampaign(
  campaign: Campaign,
  _gateways: Gateway[],
  sandboxOnly: boolean,
): Campaign {
  const selected =
    campaign.gateway === "test"
      ? campaign.previewGateway
      : ["", "priority", "account", "cheapest"].includes(campaign.gateway)
        ? undefined
        : campaign.gateway;
  return {
    ...campaign,
    gateway: sandboxOnly ? "test" : (selected ?? "priority"),
    previewGateway: sandboxOnly ? selected : undefined,
    sender: "",
    consent: sandboxOnly,
  };
}

export function plan(
  c: Campaign,
  state: State,
  gateways: Gateway[],
  at = new Date(),
  { directNumbers = false }: { directNumbers?: boolean } = {},
) {
  // A preview can use a saved route's coverage and SID, but remains a
  // test job even after the workspace switches to live sending.
  const preview = c.gateway === "test" ? c.previewGateway : undefined;
  const requested = preview || c.gateway;
  const pinned = !["test", "priority", "cheapest"].includes(requested);
  const candidates = gateways.filter(
    (g) =>
      (g.enabled || !!preview) &&
      (pinned || requested === "test" ? g.id === requested : g.id !== "test"),
  );
  const contacts = new Map(state.contacts.map((r) => [r.phone, r]));
  const selected = new Set(
    state.contacts
      .filter((r) => r.lists.some((l) => c.lists.includes(l)))
      .map((r) => r.phone),
  );
  let invalid = 0,
    excluded = 0;
  for (const raw of c.numbers.split(/[,;\n]/).filter((n) => n.trim())) {
    const n = phone(raw);
    if (n) selected.add(n.number);
    else invalid++;
  }
  const today = at.toLocaleDateString("sv-SE", { timeZone: state.timezone });
  const messages = [];
  for (const recipient of selected) {
    const record = contacts.get(recipient);
    // Only explicitly supplied numbers can be absent from the directory.
    // Never infer or write a subscription, or override an existing status.
    if (
      record ? record.consent !== "Subscribed" : !directNumbers && !c.consent
    ) {
      excluded++;
      continue;
    }
    const country = phone(recipient)?.country;
    const supports = (codes: string) =>
      codes === "ALL" || codes.split(/,\s*/).includes(country ?? "");
    // Only an unassigned simulation can infer a sender.
    const simulated =
      requested === "test" && !c.sender
        ? state.senders.filter(
            (s) =>
              s.status === "Approved" &&
              (!s.expiry || s.expiry >= today) &&
              supports(s.countries),
          )
        : [];
    const content = c.body.replace(
      /\{\{(\w+)\}\}/g,
      (tag, key) =>
        (fields.includes(key) && record?.[key as (typeof fields)[number]]) ||
        tag,
    );
    const info = measure(content);
    const routes = candidates
      .filter(
        (g) =>
          (g.protocol !== "SMPP" || info.segments === 1) &&
          supports(g.countries),
      )
      .map((g) => ({
        g,
        sender:
          c.sender ||
          g.sender ||
          (simulated.length &&
          simulated.every((s) => s.name === simulated[0].name)
            ? simulated[0].name
            : ""),
        price:
          state.rates.find((r) => r.country === country && r.gateway === g.id)
            ?.rate ?? g.rate,
      }))
      .filter(
        ({ g, sender }) =>
          g.id === "test" ||
          !sender ||
          state.senders.some(
            (r) =>
              r.name === sender &&
              r.status === "Approved" &&
              (!r.gateway || r.gateway === g.id) &&
              supports(r.countries) &&
              (!r.expiry || r.expiry >= today),
          ),
      )
      .sort(
        (a, b) =>
          (c.gateway === "cheapest" ? a.price - b.price : 0) ||
          a.g.priority - b.g.priority,
      );
    messages.push({ recipient, content, info, routes, known: !!record });
  }
  const tooLong =
    characterCount(c.body) > SMS_CHARACTER_LIMIT ||
    messages.some((m) => characterCount(m.content) > SMS_CHARACTER_LIMIT);
  const error =
    pinned && !candidates.length
      ? "This gateway is no longer available. Choose another gateway."
      : requested !== "test" && !candidates.length
        ? "No active gateway. Contact your administrator."
        : tooLong
          ? "SMS content must be 160 characters or fewer after personalization."
          : invalid
            ? "Check invalid phone numbers"
            : !messages.length
              ? "No eligible recipients"
              : messages.some(
                    (m) => !m.content.trim() || m.content.includes("{{"),
                  )
                ? "Complete the message and missing contact fields"
                : messages.some((m) => !m.routes.length)
                  ? "Check gateway coverage, sender approval and message length"
                  : "";
  return { messages, excluded, invalid, error };
}
