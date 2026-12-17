import { managedCampaign, plan, stateSchema } from "@workspace/api-zod/studio";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assignGatewaySender,
  GatewayError,
  providerRoute,
  verifyHost,
} from "../lib/provider-route";

type SavedAddress = { protocol: "HTTP" | "HTTPS" | "SMPP"; host: string };
const { gatewayAddress, gatewayHostInput } = await vi.importActual<{
  gatewayAddress(
    kind: "HTTP API" | "SMPP",
    value: string,
    saved?: SavedAddress,
  ): SavedAddress & { mixed: boolean };
  gatewayHostInput(saved?: SavedAddress): string;
}>("../../../sms-gateway/src/lib/gateway-address");

const input = {
  id: "00000000-0000-4000-8000-000000000001",
  protocol: "SMPP",
  host: "smpp.example.test",
  port: 2775,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("gateway editor", () => {
  it.each([
    ["https://api.example.test/send, backup.test", "HTTPS", 443],
    ["192.0.2.10/messages,192.0.2.11", "HTTPS", 443],
    ["HTTP://api.example.test/send, backup.test", "HTTP", 80],
    ["http://192.0.2.10:8080/messages,192.0.2.11", "HTTP", 8080],
  ])("derives the transport and port from %s", (value, protocol, port) => {
    const address = gatewayAddress("HTTP API", value);
    expect(address.mixed).toBe(false);
    expect(providerRoute({ ...input, ...address }, [], true)).toMatchObject({
      protocol,
      port,
    });
  });

  it("rejects backup URLs with a different transport", () => {
    const value = "api.example.test/send, http://backup.test/send";
    expect(gatewayAddress("HTTP API", value).mixed).toBe(true);
  });

  it("preserves a legacy HTTP host and switches to HTTPS only after a change", () => {
    const saved = {
      protocol: "HTTP" as const,
      host: "primary.test/send,backup.test",
    };
    const displayed = gatewayHostInput(saved);
    expect(displayed).toBe("http://primary.test/send, backup.test");
    expect(gatewayAddress("HTTP API", displayed, saved)).toMatchObject(saved);
    expect(gatewayAddress("HTTP API", saved.host, saved).protocol).toBe(
      "HTTPS",
    );
  });

  it("keeps SMPP addresses separate from HTTP detection", () => {
    const saved = {
      protocol: "SMPP" as const,
      host: "smpp.example.test,192.0.2.11",
    };
    expect(
      gatewayAddress("SMPP", gatewayHostInput(saved), saved),
    ).toMatchObject(saved);
  });
});

describe("client gateway selection", () => {
  const first = { ...providerRoute(input, [], true), enabled: true };
  const second = {
    ...first,
    id: "00000000-0000-4000-8000-000000000002",
    priority: 2,
  };
  const state = stateSchema.parse({
    contacts: [
      {
        phone: "+639171234567",
        consent: "Subscribed",
        lists: [],
        tags: "",
        firstName: "",
        lastName: "",
        city: "",
        company: "",
        custom1: "",
      },
    ],
  });
  const settings = { id: second.id, clientLabel: "Alerts", sender: "NOTICE" };
  const assigned = assignGatewaySender([first, second], state, {
    ...settings,
    confirmApproved: true,
  });
  const owner = { ...state, senders: assigned.senders };
  const routes = [first, assigned.gateway];
  const message = {
    id: "00000000-0000-4000-8000-000000000003",
    name: "Selected gateway",
    product: 1,
    body: "Hello",
    numbers: "9171234567",
    lists: [],
    gateway: second.id,
    consent: true,
    sender: "FORGED",
  };

  it("requires approval and limits newly recorded SIDs to the selected gateway", () => {
    expect(() => assignGatewaySender([first, second], state, settings)).toThrow(
      /Confirm/,
    );
    expect(assigned.gateway).toEqual({ ...second, ...settings });
    expect(assigned.senders[0]).toMatchObject({
      name: "NOTICE",
      gateway: second.id,
      status: "Approved",
      countries: "PH",
    });
    const other = { ...settings, id: first.id, clientLabel: "Other" };
    expect(() => assignGatewaySender(routes, owner, other)).toThrow(/Confirm/);
    const both = assignGatewaySender(routes, owner, {
      ...other,
      confirmApproved: true,
    });
    expect(both.senders.map((s) => s.gateway)).toEqual([second.id, first.id]);
    expect(both.senders[0]).toEqual(owner.senders[0]);
    const updated = [both.gateway, assigned.gateway];
    const approvals = { ...owner, senders: both.senders };
    expect(assignGatewaySender(updated, approvals, other).senders).toHaveLength(
      2,
    );
    for (const gateway of updated) {
      const pick = managedCampaign(
        { ...message, gateway: gateway.id },
        updated,
        false,
      );
      expect(plan(pick, approvals, updated).error).toBe("");
      const revoked = {
        ...approvals,
        senders: approvals.senders.filter((s) => s.gateway !== gateway.id),
      };
      expect(plan(pick, revoked, updated).error).toMatch(/approval/);
    }
    expect(() => assignGatewaySender([first], owner, settings)).toThrow(
      /assigned/,
    );
    expect(
      assignGatewaySender(routes, owner, { ...settings, sender: "" }).gateway
        .sender,
    ).toBe("");
  });

  it("rejects expired, pending and out-of-country SIDs even when confirmed", () => {
    for (const patch of [
      { expiry: "2001-01-01" },
      { status: "Pending" },
      { countries: "US" },
    ]) {
      const changed = stateSchema.parse({
        senders: [{ ...owner.senders[0], ...patch }],
      });
      expect(() =>
        assignGatewaySender(routes, changed, {
          ...settings,
          confirmApproved: true,
        }),
      ).toThrow(/approval/);
      const live = managedCampaign(message, routes, false);
      expect(
        plan(live, { ...state, senders: changed.senders }, routes).error,
      ).toMatch(/approval/);
    }
  });

  it("uses only the selected gateway and its assigned SID, preserving automatic priority when requested", () => {
    const live = managedCampaign(message, routes, false);
    expect(live).toMatchObject({
      gateway: second.id,
      consent: false,
      sender: "",
    });
    const result = plan(live, owner, routes);
    expect(result.error).toBe("");
    expect(result.messages[0].routes).toMatchObject([
      { g: { id: second.id }, sender: "NOTICE" },
    ]);
    const automatic = managedCampaign(
      { ...message, gateway: "priority" },
      routes,
      false,
    );
    expect(plan(automatic, owner, routes).messages[0].routes[0].g.id).toBe(
      first.id,
    );
  });

  it("rejects missing or paused choices at both queue and dispatch without rerouting", () => {
    const queued = managedCampaign(message, routes, false);
    for (const changed of [
      [first],
      [first, { ...assigned.gateway, enabled: false }],
      [],
    ]) {
      const current = managedCampaign(message, changed, false);
      expect(plan(current, owner, changed).error).toMatch(
        /no longer available/,
      );
      expect(plan(queued, owner, changed).messages[0].routes).toHaveLength(0);
    }
  });

  it("blocks production without a live route instead of simulating or charging", () => {
    const paused = routes.map((g) => ({ ...g, enabled: false }));
    const current = managedCampaign(
      { ...message, gateway: "priority" },
      paused,
      false,
    );
    expect(current.gateway).toBe("priority");
    expect(current.consent).toBe(false);
    expect(plan(current, owner, paused).error).toMatch(/No active gateway/);
  });

  it("keeps a selection in preview without enabling the supplier route", () => {
    const paused = routes.map((g) => ({ ...g, enabled: false }));
    const draft = managedCampaign(message, paused, true);
    const queued = managedCampaign(draft, paused, true);
    expect(queued).toMatchObject({
      gateway: "test",
      previewGateway: second.id,
      sender: "",
    });
    expect(plan(queued, owner, paused).messages[0].routes).toMatchObject([
      { g: { id: second.id, enabled: false }, sender: "NOTICE" },
    ]);
    expect(plan(queued, owner, [first]).error).toMatch(/no longer available/);
  });
});

describe("aggregator routes", () => {
  it("saves preview routes paused with server-managed defaults", () => {
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "");
    const route = providerRoute(
      {
        ...input,
        enabled: true,
        sender: "custom",
        rate: 99,
        priority: 4,
        countries: "ALL",
        name: "custom",
      },
      [],
      true,
    );
    expect(route).toMatchObject({
      name: "smpp.example.test:2775",
      enabled: false,
      smppTls: true,
      sender: "",
      rate: 0,
      priority: 1,
      countries: "PH",
    });
  });

  it("requires the exact host and port both when enabling a route and when submitting", () => {
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "smpp.example.test:3550");
    expect(() => providerRoute(input, [], false)).toThrow(GatewayError);
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "smpp.example.test:2775");
    const route = providerRoute(input, [], false);
    expect(route.enabled).toBe(true);
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "");
    expect(() => verifyHost(route)).toThrow(GatewayError);
  });

  it("checks all SMPP addresses on activation and retains explicit plain transport on edit", () => {
    const values = {
      ...input,
      host: "192.0.2.1, backup.example.test",
      smppTls: false,
    };
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "192.0.2.1:2775");
    expect(() => providerRoute(values, [], false)).toThrow(
      /backup.example.test/,
    );
    vi.stubEnv(
      "ORBIT_GATEWAY_HOSTS",
      "192.0.2.1:2775, backup.example.test:2775",
    );
    const route = providerRoute(values, [], false);
    expect(route.smppTls).toBe(false);
    expect(verifyHost(route).map((url) => url.host)).toEqual([
      "192.0.2.1:2775",
      "backup.example.test:2775",
    ]);
    expect(
      providerRoute({ ...input, host: route.host }, [route], false).smppTls,
    ).toBe(false);
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "192.0.2.1:2775");
    expect(() => verifyHost(route)).toThrow(GatewayError);
  });

  it.each(["HTTPS", "HTTP"])(
    "checks all %s addresses and resolves bare backup IPs",
    (protocol) => {
      const scheme = protocol.toLowerCase();
      const host =
        "api.example.test:8080/send, 192.0.2.12, " +
        scheme +
        "://backup.test/path";
      vi.stubEnv(
        "ORBIT_GATEWAY_HOSTS",
        "api.example.test:8080,192.0.2.12:8080",
      );
      expect(() =>
        providerRoute({ ...input, protocol, host }, [], false),
      ).toThrow(/backup.test/);
      vi.stubEnv(
        "ORBIT_GATEWAY_HOSTS",
        "api.example.test:8080,192.0.2.12:8080,backup.test" +
          (protocol === "HTTP" ? ":80" : ""),
      );
      const route = providerRoute({ ...input, protocol, host }, [], false);
      expect(verifyHost(route).map((url) => url.href)).toEqual([
        scheme + "://api.example.test:8080/send",
        scheme + "://192.0.2.12:8080/send",
        scheme + "://backup.test/path",
      ]);
    },
  );

  it("never uses an existing HTTPS approval for plain HTTP", () => {
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "api.example.test");
    const route = { ...input, protocol: "HTTP", host: "api.example.test/send" };
    expect(() => providerRoute(route, [], false)).toThrow(
      /api.example.test:80/,
    );
  });

  it("leaves the sender empty for the aggregator", () => {
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "smpp.example.test:2775");
    const route = providerRoute(input, [], false);
    const result = plan(
      {
        id: input.id,
        name: "Sample",
        product: 1,
        numbers: "9171234567",
        body: "Hello",
        lists: [],
        gateway: "priority",
        sender: "",
        consent: true,
      },
      stateSchema.parse({}),
      [route],
    );
    expect(result.error).toBe("");
    expect(result.messages[0].routes[0].sender).toBe("");
  });

  it("uses the HTTPS URL port and retains the submission path", () => {
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "api.example.test:8443");
    const host = "https://api.example.test:8443/send";
    const route = providerRoute(
      { ...input, protocol: "HTTPS", host },
      [],
      false,
    );
    expect(route).toMatchObject({ host, port: 8443, enabled: true });
  });

  it.each([
    ["HTTPS", "http://example.test"],
    ["HTTPS", "ok.test, http://backup.test"],
    ["HTTP", "https://api.example.test"],
    ["SMPP", "ok.test, ,backup.test"],
    ["SMPP", "ok.test, ok.test"],
    ["SMPP", "ok.test, 300.300.300.1"],
    ["HTTPS", "https://user:passwd@api.example.test/send"],
    ["SMPP", "https://api.example.test"],
    ["SMPP", "smpp.example.test:2775"],
    ["Laaffic", "api.example.test"],
  ])("rejects invalid %s configuration even in preview", (protocol, host) => {
    expect(() => providerRoute({ ...input, protocol, host }, [], true)).toThrow(
      GatewayError,
    );
  });
});
