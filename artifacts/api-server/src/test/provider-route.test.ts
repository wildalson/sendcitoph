import { managedCampaign, plan, stateSchema } from "@workspace/api-zod/studio";
import { describe, expect, it, vi } from "vitest";
import {
  assignGatewaySender,
  GatewayError,
  providerRoute,
  readGateway,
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

describe("gateway editor", () => {
  it.each([
    ["SMPP", "smpp.example.test,backup.example.test"],
    ["HTTPS", "https://api.example.test/send"],
  ])(
    "saves the %s client name independently from the provider address",
    (protocol, host) => {
      const data = { ...input, protocol, host };
      const first = providerRoute(
        { ...data, clientLabel: "  Main route  " },
        [],
        true,
      );
      expect(first.clientLabel).toBe("Main route");
      expect(first.name).toContain(".example.test");
      const assigned = { ...first, sender: "Example" };
      const edited = providerRoute(
        { ...data, clientLabel: "备用通道" },
        [assigned],
        true,
      );
      expect(edited).toEqual({ ...assigned, clientLabel: "备用通道" });
      expect(providerRoute(data, [edited], true)).toEqual(edited);
      expect(
        providerRoute({ ...data, clientLabel: " " }, [edited], true)
          .clientLabel,
      ).toBe("");
    },
  );

  it("checks names against other custom and automatic names for this client", () => {
    const first = providerRoute(input, [], true);
    const second = { ...input, id: "00000000-0000-4000-8000-000000000002" };
    for (const clientLabel of [" gateway 1 ", "Main"]) {
      const created = {
        ...first,
        clientLabel: clientLabel === "Main" ? "MAIN" : "",
      };
      expect(() =>
        providerRoute({ ...second, clientLabel }, [created], true),
      ).toThrow(/different client gateway name/);
    }
    expect(() =>
      providerRoute({ ...input, clientLabel: "a".repeat(49) }, [], true),
    ).toThrow();
  });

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
  it("applies the server-wide plain policy to new, restored and edited SMPP routes only", () => {
    vi.stubEnv("SENDCITO_PLAIN_SMPP_ROUTES", "all");
    try {
      const first = providerRoute(input, [], false);
      expect(first.smppTls).toBe(false);
      const restored = { ...first, smppTls: true, sender: "Example" };
      expect(readGateway(restored)).toMatchObject({
        smppTls: false,
        sender: "Example",
      });
      const edited = providerRoute(
        { ...restored, host: "backup.example.test, 1.1.1.1", port: 2785 },
        [restored],
        false,
      );
      expect(edited).toMatchObject({
        smppTls: false,
        enabled: true,
        port: 2785,
      });
      expect(verifyHost(edited)).toHaveLength(2);
      expect(() =>
        verifyHost({ ...edited, host: "primary.test,10.0.0.1" }),
      ).toThrow(GatewayError);
      const https = providerRoute({ ...input, protocol: "HTTPS" }, [], false);
      expect(https.smppTls).toBeUndefined();
      expect(verifyHost(https)[0].protocol).toBe("https:");
      expect(() => verifyHost({ ...https, protocol: "HTTP" })).toThrow(
        GatewayError,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not interpret a list containing all as a global setting", () => {
    vi.stubEnv("SENDCITO_PLAIN_SMPP_ROUTES", "all,other");
    try {
      expect(providerRoute(input, [], false).smppTls).toBe(true);
      expect(() =>
        providerRoute({ ...input, smppTls: false }, [], false),
      ).toThrow(GatewayError);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps TLS as default and rechecks the legacy exception on every use", () => {
    const config = { ...input, host: "1.1.1.1", port: 8001 };
    vi.stubEnv("SENDCITO_PLAIN_SMPP_ROUTES", `${input.id}@1.1.1.1:8001`);
    try {
      expect(providerRoute(config, [], false).smppTls).toBe(true);
      const plain = providerRoute({ ...config, smppTls: false }, [], false);
      expect(verifyHost(plain)).toHaveLength(1);
      expect(() => verifyHost({ ...plain, port: 2775 })).toThrow(GatewayError);
      vi.stubEnv("SENDCITO_PLAIN_SMPP_ROUTES", "");
      expect(() => verifyHost(plain)).toThrow(GatewayError);
      vi.stubEnv("SENDCITO_PLAIN_SMPP_ROUTES", `${input.id}@127.0.0.1:8001`);
      expect(() => verifyHost({ ...plain, host: "127.0.0.1" })).toThrow(
        GatewayError,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("saves preview routes paused with server-managed defaults", () => {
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

  it("accepts public SMPP primary and failover hosts on the aggregator port without server setup", () => {
    const route = providerRoute(
      { ...input, host: "1.1.1.1, smpp.example.test", port: 8001 },
      [],
      false,
    );
    expect(route).toMatchObject({ enabled: true, smppTls: true });
    expect(verifyHost(route).map((url) => url.host)).toEqual([
      "1.1.1.1:8001",
      "smpp.example.test:8001",
    ]);
  });

  it("keeps the HTTPS path and custom port for bare backup hosts", () => {
    const route = providerRoute(
      {
        ...input,
        protocol: "HTTPS",
        host: "api.example.test:8443/send, 8.8.8.8, https://backup.test/path",
      },
      [],
      false,
    );
    expect(verifyHost(route).map((url) => url.href)).toEqual([
      "https://api.example.test:8443/send",
      "https://8.8.8.8:8443/send",
      "https://backup.test/path",
    ]);
  });

  it.each([
    { protocol: "SMPP", host: "smpp.example.test, 127.0.0.1" },
    { protocol: "SMPP", host: "[::1]" },
    { protocol: "HTTPS", host: "https://0x7f000001/send" },
    { protocol: "HTTPS", host: "api.example.test/send, 169.254.169.254" },
    { protocol: "HTTPS", host: "https://[::ffff:10.0.0.1]/send" },
    { protocol: "SMPP", host: "localhost" },
    { protocol: "SMPP", host: "smpp.example.test", smppTls: false },
    { protocol: "HTTP", host: "api.example.test/send" },
  ])(
    "checks $protocol $host on activation and again before connecting",
    (patch) => {
      const config = { ...input, ...patch };
      const paused = providerRoute({ ...config, enabled: false }, [], false);
      expect(paused.enabled).toBe(false);
      expect(() => providerRoute(config, [], false)).toThrow(GatewayError);
      expect(() => verifyHost({ ...paused, enabled: true })).toThrow(
        GatewayError,
      );
    },
  );

  it("leaves the sender empty for the aggregator", () => {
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
