import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockRange, mockSelect, mockFrom, mockSyncFidePlayer } = vi.hoisted(() => {
  const mockRange = vi.fn();
  const query = { order: () => query, range: mockRange };
  const not = vi.fn(() => query);
  const mockSelect = vi.fn(() => ({ not }));
  const mockFrom = vi.fn(() => ({ select: mockSelect }));
  return { mockRange, mockSelect, mockFrom, mockSyncFidePlayer: vi.fn() };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/fide/fide", () => ({
  syncFidePlayer: mockSyncFidePlayer,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";

function makeReq(auth?: string) {
  return new NextRequest("http://localhost/api/v1/cron/fide-ratings", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

describe("POST /api/v1/cron/fide-ratings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockSyncFidePlayer.mockResolvedValue("updated");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("401s without the bearer secret", async () => {
    const res = await POST(makeReq());
    expect(res.status).toBe(401);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("401s with a wrong secret", async () => {
    const res = await POST(makeReq("Bearer nope"));
    expect(res.status).toBe(401);
    expect(mockSyncFidePlayer).not.toHaveBeenCalled();
  });

  it("500s when CRON_SECRET is not configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await POST(makeReq("Bearer whatever"));
    expect(res.status).toBe(500);
  });

  it("syncs every player with a FIDE ID and returns a summary", async () => {
    const rows = [
      { id: "u1", fide_id: 1503014, fide_rating_verified: true },
      { id: "u2", fide_id: 35700001, fide_rating_verified: false },
    ];
    mockRange.mockResolvedValue({ data: rows, error: null });
    mockSyncFidePlayer
      .mockResolvedValueOnce("updated")
      .mockResolvedValueOnce("verified");

    const res = await POST(makeReq(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(mockSelect).toHaveBeenCalledWith(
      "id, first_name, last_name, fide_id, fide_rating_verified",
    );
    expect(mockSyncFidePlayer).toHaveBeenCalledTimes(2);
    for (const row of rows)
      expect(mockSyncFidePlayer).toHaveBeenCalledWith(row, expect.any(String));
    const body = await res.json();
    expect(body.data).toEqual({
      processed: 2,
      updated: 2,
      verified: 1,
      not_found: 0,
      failed: 0,
    });
  });

  it("counts not_found and failed results without aborting the run", async () => {
    mockRange.mockResolvedValue({
      data: [
        { id: "a", fide_id: 1 },
        { id: "b", fide_id: 2 },
        { id: "c", fide_id: 3 },
      ],
      error: null,
    });
    mockSyncFidePlayer
      .mockResolvedValueOnce("updated")
      .mockResolvedValueOnce("not_found")
      .mockResolvedValueOnce("failed");

    const res = await POST(makeReq(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      processed: 3,
      updated: 1,
      verified: 0,
      not_found: 1,
      failed: 1,
    });
  });

  it("returns 500 when the player query errors", async () => {
    mockRange.mockResolvedValue({ data: null, error: { message: "db down" } });
    const res = await POST(makeReq(`Bearer ${SECRET}`));
    expect(res.status).toBe(500);
  });
});
