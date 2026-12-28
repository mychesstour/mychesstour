import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockClose, mockRemind } = vi.hoisted(() => ({
  mockClose: vi.fn(),
  mockRemind: vi.fn(),
}));

vi.mock("@/services/tournaments/unreviewed-requests", () => ({
  closeStartedRequests: mockClose,
}));
vi.mock("@/services/tournaments/request-alerts", () => ({
  sendRequestReminders: mockRemind,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";
const CLOSED = { cancellations: 2, reschedules: 1 };
const REMINDERS = { reminders: 3, failed: 0 };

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
    mockClose.mockResolvedValue(CLOSED);
    mockRemind.mockResolvedValue(REMINDERS);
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
      expect((await POST(makeReq(auth))).status).toBe(401);
    }
    expect(mockClose).not.toHaveBeenCalled();
    expect(mockRemind).not.toHaveBeenCalled();
  });

  it("closes the started requests, then reminds admins of the others", async () => {
    const res = await authed();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { closed: CLOSED, reminders: REMINDERS },
    });
    expect(mockClose.mock.invocationCallOrder[0]).toBeLessThan(
      mockRemind.mock.invocationCallOrder[0],
    );
  });

  it.each([
    [
      "closing",
      () => mockClose.mockRejectedValue(new Error("db down")),
      { closed: null, reminders: REMINDERS },
    ],
    [
      "reminder",
      () => mockRemind.mockRejectedValue(new Error("db down")),
      { closed: CLOSED, reminders: null },
    ],
  ])(
    "is a 500 when the %s pass fails, and still runs the other",
    async (_pass, fail, data) => {
      fail();

      const res = await authed();

      expect(res.status).toBe(500);
      expect((await res.json()).data).toEqual(data);
    },
  );
});
