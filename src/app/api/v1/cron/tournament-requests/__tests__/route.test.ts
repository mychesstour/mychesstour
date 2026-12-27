import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockClose } = vi.hoisted(() => ({
  mockClose: vi.fn(),
}));

vi.mock("@/services/tournaments/unreviewed-requests", () => ({
  closeStartedRequests: mockClose,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";

function makeReq(auth?: string) {
  return new NextRequest("http://localhost/api/v1/cron/tournament-requests", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

const authed = () => POST(makeReq(`Bearer ${SECRET}`));

describe("POST /api/v1/cron/tournament-requests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockClose.mockResolvedValue({ cancellations: 0, reschedules: 0 });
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
    expect(mockClose).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong secret", async () => {
    for (const auth of [undefined, "Bearer nope", SECRET]) {
      const res = await POST(makeReq(auth));
      expect(res.status).toBe(401);
    }
    expect(mockClose).not.toHaveBeenCalled();
  });

  it("closes the requests and returns their counts", async () => {
    const stats = { cancellations: 2, reschedules: 1 };
    mockClose.mockResolvedValue(stats);

    const res = await authed();

    expect(res.status).toBe(200);
    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ data: { closed: stats } });
  });

  it("is a 500 when the requests can't be closed", async () => {
    mockClose.mockRejectedValue(new Error("db down"));

    const res = await authed();

    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("INTERNAL_ERROR");
  });
});
