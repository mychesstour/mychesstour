import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockPurge } = vi.hoisted(() => ({ mockPurge: vi.fn() }));

vi.mock("@/services/accounts/purge", () => ({
  purgeDueAccounts: mockPurge,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";

const RESULT = { deleted: 2, closed: 1, blocked: 0, failed: 0, more: false };

function makeReq(auth?: string) {
  return new NextRequest("http://localhost/api/v1/cron/accounts", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

const authed = () => POST(makeReq(`Bearer ${SECRET}`));

describe("POST /api/v1/cron/accounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockPurge.mockResolvedValue(RESULT);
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
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("is a 401 without the secret", async () => {
    const res = await POST(makeReq("Bearer wrong"));
    expect(res.status).toBe(401);
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("runs the purge and returns its result", async () => {
    const res = await authed();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: RESULT });
    expect(console.info).toHaveBeenCalledWith(
      "Account purge: 2 deleted, 1 closed, 0 held back, 0 failed",
    );
  });

  it("is a 500 with no error detail when the purge fails", async () => {
    mockPurge.mockRejectedValue(
      new Error("accounts_due_for_purge failed: boom"),
    );
    const res = await authed();
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(json)).not.toContain("boom");
  });
});
