import { EventEmitter } from "node:events";
import { deliveryReason } from "../lib/delivery-reason";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchLaafficReports,
  sendMessagesOverLaafficHttp,
} from "../lib/laaffic-reports";
import {
  queryMessagesOverSmpp,
  sendMessagesOverSmpp,
} from "../lib/smpp-client";

const smpp = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("node:module", () => ({ createRequire: () => () => smpp }));

const recipient = "639171234567";
const message = { recipient, content: "Test alert", senderId: "Example" };
const laafficCredentials = { appId: "app", apiKey: "key", apiSecret: "secret" };
const smppCredentials = {
  host: "smpp.example.test",
  port: 3550,
  systemId: "id",
  smppTls: true,
  password: "secret",
};

function smppSession() {
  return Object.assign(new EventEmitter(), {
    bind_transceiver: vi.fn(),
    submit_sm: vi.fn(),
    query_sm: vi.fn(),
    destroy: vi.fn(),
  });
}

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("delivery reports", () => {
  it("explains the recorded duration without inferring a historical TLS error", () => {
    const times = { sendingAt: new Date(0), finishedAt: new Date(10010) };
    expect(
      deliveryReason({ ...times, failReason: "No route accepted submission" }),
    ).toBe(
      "No gateway accepted this SMS after 10s. The exact cause was not recorded.",
    );
    expect(deliveryReason({ ...times, failReason: "Delivery failed" })).toBe(
      "Delivery failed",
    );
    expect(deliveryReason({ ...times, failReason: null })).toBeNull();
  });
});

describe("upstream SMPP", () => {
  it.each([
    ["ENOTFOUND", "DNS"],
    ["ECONNREFUSED", "refused"],
    ["ETIMEOUT", "timed out"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "certificate"],
    ["unexpected", "Could not connect"],
  ])("reports a safe reason for %s", async (code, fragment) => {
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    const pending = sendMessagesOverSmpp(smppCredentials, [message]);
    session.emit(
      "error",
      Object.assign(new Error("secret smpp.example.test"), { code }),
    );
    const [result] = await pending;
    expect(result.status).toBe("failed");
    expect(result.error).toContain(fragment);
    expect(result.error).not.toMatch(/secret|example/);
    expect(session.bind_transceiver).not.toHaveBeenCalled();
  });

  it("distinguishes a login timeout from a connection timeout", async () => {
    vi.useFakeTimers();
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    const pending = sendMessagesOverSmpp(smppCredentials, [message]);
    session.emit("secureConnect");
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toMatchObject([
      { status: "failed", error: "The gateway login (SMPP bind) timed out." },
    ]);
    expect(session.submit_sm).not.toHaveBeenCalled();
  });

  it("keeps the SMPP rejection status without copying provider text", async () => {
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    session.bind_transceiver.mockImplementation((_opts, cb) =>
      cb({ command_status: 0 }),
    );
    session.submit_sm.mockImplementation((_opts, cb) =>
      cb({ command_status: 88, message_id: "secret" }),
    );
    const pending = sendMessagesOverSmpp(smppCredentials, [message]);
    session.emit("secureConnect");
    await expect(pending).resolves.toMatchObject([
      {
        status: "failed",
        error: "The gateway rejected the message (SMPP status 88).",
      },
    ]);
  });

  it.each([{ host: "127.0.0.1" }, { smppTls: false }])(
    "never binds or polls an unsafe route",
    async (patch) => {
      const config = { ...smppCredentials, ...patch };
      await expect(
        sendMessagesOverSmpp(config, [message]),
      ).resolves.toMatchObject([{ status: "failed" }]);
      await expect(
        queryMessagesOverSmpp(config, [{ messageId: "id", senderId: "" }]),
      ).rejects.toThrow();
      expect(smpp.connect).not.toHaveBeenCalled();
    },
  );

  it("waits for a certificate-verified handshake before sending a bind", async () => {
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    session.bind_transceiver.mockImplementation((_options, response) =>
      response({ command_status: 0 }),
    );
    session.submit_sm.mockImplementation((_options, response) =>
      response({ command_status: 0, message_id: "provider-id" }),
    );

    const result = sendMessagesOverSmpp({ ...smppCredentials, smppTls: true }, [
      message,
    ]);
    expect(smpp.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        tls: true,
        servername: smppCredentials.host,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        lookup: expect.any(Function),
      }),
    );
    session.emit("connect");
    await Promise.resolve();
    expect(session.bind_transceiver).not.toHaveBeenCalled();

    session.emit("secureConnect");
    await expect(result).resolves.toEqual([
      { recipient, status: "submitted", messageId: "provider-id" },
    ]);
    expect(session.destroy).toHaveBeenCalledOnce();
  });

  it("keeps a missing submit reply unknown and destroys the old session", async () => {
    vi.useFakeTimers();
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    session.bind_transceiver.mockImplementation((_options, response) =>
      response({ command_status: 0 }),
    );

    const result = sendMessagesOverSmpp(
      { ...smppCredentials, host: "primary.test,backup.test" },
      [message],
    );
    session.emit("secureConnect");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(smpp.connect).toHaveBeenCalledOnce();
    await expect(result).resolves.toMatchObject([
      { status: "unknown", messageId: "" },
    ]);
    expect(session.destroy).toHaveBeenCalledOnce();
  });

  it("binds the next host over the same transport before sending", async () => {
    const first = smppSession();
    const second = smppSession();
    smpp.connect.mockReturnValueOnce(first).mockReturnValueOnce(second);
    second.bind_transceiver.mockImplementation((_opts, callback) =>
      callback({ command_status: 0 }),
    );
    second.submit_sm.mockImplementation((_opts, callback) =>
      callback({ command_status: 0, message_id: "receipt" }),
    );
    const pending = sendMessagesOverSmpp(
      { ...smppCredentials, host: "primary.test, backup.test", smppTls: true },
      [message],
    );
    first.emit("error", new Error("refused"));
    await vi.waitFor(() => expect(smpp.connect).toHaveBeenCalledTimes(2));
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(first.submit_sm).not.toHaveBeenCalled();
    expect(smpp.connect).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        host: "backup.test",
        tls: true,
        servername: "backup.test",
        rejectUnauthorized: true,
      }),
    );
    second.emit("secureConnect");
    await expect(pending).resolves.toMatchObject([
      { status: "submitted", messageId: "receipt" },
    ]);
    expect(second.submit_sm).toHaveBeenCalledOnce();
    expect(second.destroy).toHaveBeenCalledOnce();
  });

  it("does not rotate hosts on a rejected bind", async () => {
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    session.bind_transceiver.mockImplementation((_opts, callback) =>
      callback({ command_status: 14 }),
    );
    const pending = sendMessagesOverSmpp(
      { ...smppCredentials, host: "one.test,two.test" },
      [message],
    );
    session.emit("secureConnect");
    await expect(pending).resolves.toMatchObject([
      {
        status: "failed",
        error: "The gateway rejected the login (SMPP status 14).",
      },
    ]);
    expect(smpp.connect).toHaveBeenCalledOnce();
    expect(session.submit_sm).not.toHaveBeenCalled();
  });

  it("keeps a TLS handshake within a deadline even after TCP connects", async () => {
    vi.useFakeTimers();
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    const result = sendMessagesOverSmpp({ ...smppCredentials, smppTls: true }, [
      message,
    ]);
    session.emit("connect");
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toMatchObject([
      {
        status: "failed",
        messageId: "",
        error:
          "The gateway’s secure connection (TLS) timed out before the SMS was sent.",
      },
    ]);
    expect(session.bind_transceiver).not.toHaveBeenCalled();
    expect(session.destroy).toHaveBeenCalledOnce();
  });

  it("does not submit multipart text even on a directly called adapter", async () => {
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    session.bind_transceiver.mockImplementation((_options, response) =>
      response({ command_status: 0 }),
    );

    const result = sendMessagesOverSmpp(smppCredentials, [
      { ...message, content: "a".repeat(161) },
    ]);
    session.emit("secureConnect");
    await expect(result).resolves.toMatchObject([{ status: "failed" }]);
    expect(session.submit_sm).not.toHaveBeenCalled();
  });

  it("ignores a receipt that names a different provider message", async () => {
    const session = smppSession();
    smpp.connect.mockReturnValue(session);
    session.bind_transceiver.mockImplementation((_options, response) =>
      response({ command_status: 0 }),
    );
    session.query_sm.mockImplementation((_options, response) =>
      response({
        command_status: 0,
        message_id: "different-id",
        message_state: 2,
      }),
    );

    const result = queryMessagesOverSmpp(smppCredentials, [
      { messageId: "provider-id", senderId: message.senderId },
    ]);
    session.emit("secureConnect");
    await expect(result).resolves.toEqual(new Map());
  });
});

describe("Laaffic HTTP", () => {
  it("distinguishes explicit throttling from a gateway error and an abort", async () => {
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fetchStub);

    const result = await sendMessagesOverLaafficHttp(laafficCredentials, [
      message,
      message,
      message,
    ]);
    expect(result.map(({ status }) => status)).toEqual([
      "failed",
      "unknown",
      "unknown",
    ]);
    expect(fetchStub).toHaveBeenLastCalledWith(
      expect.any(URL),
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        redirect: "error",
      }),
    );
  });

  it("preserves distinct content and only reports successful submission when the provider supplies an ID", async () => {
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          status: 0,
          array: [{ number: "+" + recipient, msgId: 42 }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ status: "0", array: [{ number: recipient }] }),
      );
    vi.stubGlobal("fetch", fetchStub);

    const result = await sendMessagesOverLaafficHttp(laafficCredentials, [
      message,
      { ...message, content: "Second message" },
    ]);
    expect(result.map(({ status, messageId }) => [status, messageId])).toEqual([
      ["submitted", "42"],
      ["unknown", ""],
    ]);
    expect(JSON.parse(fetchStub.mock.calls[1][1].body).content).toBe(
      "Second message",
    );
  });

  it("discards provider reports outside the current request or with an unexpected status", async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      Response.json({
        status: 0,
        array: [
          { msgId: "expected-id", status: 0, receiveTime: "invalid-date" },
          { msgId: "unexpected-status", status: "INGESTION_IN_PROGRESS" },
          { msgId: "other-account-id", status: 0 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchStub);

    const reports = await fetchLaafficReports(laafficCredentials, [
      "expected-id",
      "unexpected-status",
    ]);
    expect(Array.from(reports.keys())).toEqual(["expected-id"]);
    expect(reports.get("expected-id")).toMatchObject({
      sendResult: "delivered",
      deliveredAt: null,
    });
    expect(fetchStub).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        redirect: "error",
      }),
    );
  });
});
