import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));

vi.mock("@/services/commission/notify", () => ({
  sendCommissionChangeEmails: mockSend,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";

function makeReq(auth?: string) {
  return new NextRequest("http://localhost/api/v1/cron/commission-emails", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

const authed = () => POST(makeReq(`Bearer ${SECRET}`));

describe("POST /api/v1/cron/commission-emails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockSend.mockResolvedValue({ claimed: 0, sent: 0, failed: 0, more: false });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is a 500 when CRON_SECRET isn't configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await authed();
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("MISCONFIGURED");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong secret", async () => {
    for (const auth of [undefined, "Bearer nope", SECRET]) {
      expect((await POST(makeReq(auth))).status).toBe(401);
    }
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends a batch of queued emails and returns the counts", async () => {
    const stats = { claimed: 100, sent: 98, failed: 2, more: true };
    mockSend.mockResolvedValue(stats);
    const res = await authed();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: stats });
  });

  it("is a 500 when the run fails", async () => {
    mockSend.mockRejectedValue(new Error("claim failed"));
    const res = await authed();
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("INTERNAL_ERROR");
  });
});
