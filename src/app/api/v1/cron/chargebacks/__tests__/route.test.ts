import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockRemind } = vi.hoisted(() => ({
  mockRemind: vi.fn(),
}));

vi.mock("@/services/chargebacks/chargebacks", () => ({
  remindAdminsOfOpenChargebacks: mockRemind,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";

function makeReq(auth?: string) {
  return new NextRequest("http://localhost/api/v1/cron/chargebacks", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

const authed = () => POST(makeReq(`Bearer ${SECRET}`));

describe("POST /api/v1/cron/chargebacks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockRemind.mockResolvedValue({ open: 0, recipients: 0 });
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
    expect(mockRemind).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong secret", async () => {
    for (const auth of [undefined, "Bearer nope", SECRET]) {
      const res = await POST(makeReq(auth));
      expect(res.status).toBe(401);
    }
    expect(mockRemind).not.toHaveBeenCalled();
  });

  it("sends the reminders and returns their counts", async () => {
    const stats = { open: 2, recipients: 3 };
    mockRemind.mockResolvedValue(stats);

    const res = await authed();

    expect(res.status).toBe(200);
    expect(mockRemind).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ data: stats });
  });

  it("is a 500 when the reminders can't be sent", async () => {
    mockRemind.mockRejectedValue(new Error("db down"));

    const res = await authed();

    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("INTERNAL_ERROR");
  });
});
