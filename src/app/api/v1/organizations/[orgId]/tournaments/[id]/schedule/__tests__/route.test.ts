import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { builder, mockRpc, mockAuthorize, mockRevalidateTag } = vi.hoisted(
  () => {
    const builder: Record<string, unknown> & {
      result: { data: unknown; error: unknown };
    } = {
      result: { data: null, error: null },
    };
    for (const m of ["select", "eq", "maybeSingle"])
      builder[m] = vi.fn(() => builder);
    builder.then = (onfulfilled: (v: unknown) => unknown) =>
      Promise.resolve(builder.result).then(onfulfilled);
    return {
      builder,
      mockRpc: vi.fn(),
      mockAuthorize: vi.fn(),
      mockRevalidateTag: vi.fn(),
    };
  },
);

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: vi.fn(() => builder), rpc: mockRpc },
}));
vi.mock(
  "@/app/api/v1/organizations/_lib/authorize-org",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/app/api/v1/organizations/_lib/authorize-org")
    >()),
    authorizeOrgPermission: mockAuthorize,
  }),
);
vi.mock("next/cache", () => ({ revalidateTag: mockRevalidateTag }));

import { PUT } from "../route";

const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";

const ROUND_1 = {
  title: "Round 1",
  starts_at: "2026-08-01T09:00:00+08:00",
  ends_at: "2026-08-01T13:00:00+08:00",
};

function put(body: unknown, id = TOUR_ID) {
  return PUT(
    new NextRequest(
      `http://localhost/api/v1/organizations/${ORG_ID}/tournaments/${id}/schedule`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ orgId: ORG_ID, id }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-15T00:00:00Z"));
  mockAuthorize.mockResolvedValue({ ok: true, userId: "u1" });
  builder.result = {
    data: {
      status: "published",
      slug: "kl-open",
      start_date: "2026-08-01",
      end_date: "2026-08-02",
      timezone: "Asia/Kuala_Lumpur",
    },
    error: null,
  };
  mockRpc.mockResolvedValue({ data: 1, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PUT .../tournaments/[id]/schedule", () => {
  it("replaces the schedule and refreshes the tournament page", async () => {
    const res = await put({ items: [{ ...ROUND_1, title: " Round 1 " }] });
    expect(res.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("replace_tournament_schedule", {
      p_tournament_id: TOUR_ID,
      p_items: [ROUND_1],
    });
    expect(mockRevalidateTag).toHaveBeenCalledWith("tournament:kl-open", "max");
  });

  it("clears it with an empty list, without revalidating a draft that has no slug", async () => {
    builder.result = {
      data: { ...(builder.result.data as object), status: "draft", slug: null },
      error: null,
    };
    expect((await put({ items: [] })).status).toBe(200);
    expect(mockRevalidateTag).not.toHaveBeenCalled();
  });

  it("passes on the authorization failure", async () => {
    mockAuthorize.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "FORBIDDEN" } },
        { status: 403 },
      ),
    });
    expect((await put({ items: [] })).status).toBe(403);
  });

  it("validates the id and the body", async () => {
    expect((await put({ items: [] }, "nope")).status).toBe(400);
    expect((await put("{")).status).toBe(400);
    expect((await put({ items: "x" })).status).toBe(400);
    const tooMany = await put({
      items: Array.from({ length: 51 }, () => ROUND_1),
    });
    expect(tooMany.status).toBe(400);
    expect((await tooMany.json()).error.message).toMatch(/at most 50/);
  });

  it("is a 404 for another organization's tournament and a 500 when it can't be loaded", async () => {
    builder.result = { data: null, error: null };
    expect((await put({ items: [] })).status).toBe(404);
    builder.result = { data: null, error: { message: "boom" } };
    expect((await put({ items: [] })).status).toBe(500);
  });

  it("refuses once the tournament has started or was cancelled", async () => {
    vi.setSystemTime(new Date("2026-08-01T02:00:00Z"));
    expect((await put({ items: [] })).status).toBe(409);
    vi.setSystemTime(new Date("2026-06-15T00:00:00Z"));
    builder.result = {
      data: { ...(builder.result.data as object), status: "cancelled" },
      error: null,
    };
    expect((await put({ items: [] })).status).toBe(409);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("names the item that doesn't fit", async () => {
    const res = await put({
      items: [
        ROUND_1,
        {
          title: "Prize giving",
          starts_at: "2026-08-03T18:00:00+08:00",
          ends_at: "2026-08-03T19:00:00+08:00",
        },
      ],
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toBe(
      '"Prize giving" falls outside the tournament\'s dates.',
    );
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("maps the database's refusals", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0001", message: "SCHEDULE_LOCKED: started" },
    });
    expect((await put({ items: [] })).status).toBe(409);
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0001", message: "SCHEDULE_INVALID: outside_dates" },
    });
    expect((await put({ items: [] })).status).toBe(422);
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "XX000", message: "boom" },
    });
    expect((await put({ items: [] })).status).toBe(500);
  });
});
