import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));

vi.mock("@/services/accounts/notify", () => ({
  sendAccountDeletionEmails: mockSend,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";

const RESULT = { sent: 2, failed: 1, more: false };

function makeReq(auth?: string) {
  return new NextRequest("http://localhost/api/v1/cron/account-emails", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

const authed = () => POST(makeReq(`Bearer ${SECRET}`));

describe("POST /api/v1/cron/account-emails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockSend.mockResolvedValue(RESULT);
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
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("is a 401 without the secret", async () => {
    const res = await POST(makeReq("Bearer wrong"));
    expect(res.status).toBe(401);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends the emails and returns how many", async () => {
    const res = await authed();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: RESULT });
    expect(console.info).toHaveBeenCalledWith(
      "Account deletion emails: 2 sent, 1 failed",
    );
  });

  it("is a 500 with no error detail when the run fails", async () => {
    mockSend.mockRejectedValue(
      new Error("claim_account_deletion_emails failed: boom"),
    );
    const res = await authed();
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(json)).not.toContain("boom");
  });
});
