import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverEmail } from "../transport";
import { countMetric } from "@/services/sentry/metrics";

const mockFetch = vi.fn();

const MESSAGE = {
  to: "player@example.com",
  subject: "Your MY Chess Tour verification code",
  html: "<p>123456</p>",
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sent(result: Record<string, unknown> = {}) {
  return jsonResponse(200, {
    success: true,
    errors: [],
    messages: [],
    result: {
      message_id: "<abc@mychesstour.com>",
      delivered: [MESSAGE.to],
      permanent_bounces: [],
      queued: [],
      suppressed_recipients: [],
      ...result,
    },
  });
}

beforeEach(() => {
  vi.mocked(countMetric).mockClear();
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
  vi.stubEnv("CLOUDFLARE_EMAIL_ACCOUNT_ID", "account-123");
  vi.stubEnv("CLOUDFLARE_EMAIL_API_TOKEN", "token-abc");
  vi.stubEnv("EMAIL_FROM_ADDRESS", "noreply@mychesstour.com");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("deliverEmail", () => {
  it("posts the email to the account's Email Sending endpoint", async () => {
    mockFetch.mockResolvedValue(sent());

    const result = await deliverEmail(MESSAGE);

    expect(result).toEqual({ error: null });
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/account-123/email/sending/send",
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer token-abc",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(init.body)).toEqual({
      from: { address: "noreply@mychesstour.com", name: "MY Chess Tour" },
      to: MESSAGE.to,
      subject: MESSAGE.subject,
      html: MESSAGE.html,
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("counts a queued delivery as sent", async () => {
    mockFetch.mockResolvedValue(sent({ delivered: [], queued: [MESSAGE.to] }));

    expect(await deliverEmail(MESSAGE)).toEqual({ error: null });
  });

  it.each([
    "CLOUDFLARE_EMAIL_ACCOUNT_ID",
    "CLOUDFLARE_EMAIL_API_TOKEN",
    "EMAIL_FROM_ADDRESS",
  ])("fails without calling Cloudflare when %s is missing", async (name) => {
    vi.stubEnv(name, "");

    const result = await deliverEmail(MESSAGE);

    expect(result.error?.message).toContain("isn't configured");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("reports Cloudflare's error codes when the request is refused", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse(403, {
        success: false,
        errors: [
          {
            code: 10102,
            message: "email.sending.error.authentication.forbidden",
          },
        ],
        messages: [],
        result: null,
      }),
    );

    const result = await deliverEmail(MESSAGE);

    expect(result.error?.message).toBe(
      "Cloudflare Email Service refused the email (HTTP 403): email.sending.error.authentication.forbidden (10102)",
    );
  });

  it("fails when the body isn't JSON", async () => {
    mockFetch.mockResolvedValue(new Response("Bad Gateway", { status: 502 }));

    const result = await deliverEmail(MESSAGE);

    expect(result.error?.message).toBe(
      "Cloudflare Email Service refused the email (HTTP 502): no error details",
    );
  });

  it("fails when a 200 response doesn't report success", async () => {
    mockFetch.mockResolvedValue(
      jsonResponse(200, { success: false, errors: [], result: null }),
    );

    const result = await deliverEmail(MESSAGE);

    expect(result.error?.message).toContain("refused the email (HTTP 200)");
  });

  it("fails when the request itself fails", async () => {
    mockFetch.mockRejectedValue(new TypeError("fetch failed"));

    const result = await deliverEmail(MESSAGE);

    expect(result.error?.message).toBe(
      "Cloudflare Email Service request failed: fetch failed",
    );
  });

  it("fails when the recipient bounced permanently", async () => {
    mockFetch.mockResolvedValue(
      sent({ delivered: [], permanent_bounces: ["Player@Example.com"] }),
    );

    const result = await deliverEmail(MESSAGE);

    expect(result.error?.message).toBe(
      "The recipient's mail server permanently rejected the email",
    );
  });

  it("fails when the recipient was dropped as suppressed", async () => {
    mockFetch.mockResolvedValue(
      sent({ delivered: [], suppressed_recipients: [MESSAGE.to] }),
    );

    const result = await deliverEmail(MESSAGE);

    expect(result.error?.message).toBe(
      "The recipient is on the suppression list, so nothing was sent",
    );
  });

  it.each([
    ["sent", () => mockFetch.mockResolvedValue(sent())],
    ["refused", () => mockFetch.mockResolvedValue(jsonResponse(403, {}))],
    [
      "request_failed",
      () => mockFetch.mockRejectedValue(new Error("network down")),
    ],
    [
      "bounced",
      () =>
        mockFetch.mockResolvedValue(
          sent({ delivered: [], permanent_bounces: [MESSAGE.to] }),
        ),
    ],
    [
      "suppressed",
      () =>
        mockFetch.mockResolvedValue(
          sent({ delivered: [], suppressed_recipients: [MESSAGE.to] }),
        ),
    ],
    ["not_configured", () => vi.stubEnv("CLOUDFLARE_EMAIL_API_TOKEN", "")],
  ])("counts the delivery as %s", async (outcome, arrange) => {
    arrange();

    await deliverEmail(MESSAGE);

    expect(countMetric).toHaveBeenCalledExactlyOnceWith("email.delivery", {
      outcome,
    });
  });
});
