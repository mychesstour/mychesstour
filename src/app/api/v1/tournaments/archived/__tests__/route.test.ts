import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({ rpc: mockRpc }),
}));

import { GET } from "../route";

function request(query = "") {
  return new NextRequest(
    `http://localhost/api/v1/tournaments/archived${query}`,
  );
}

describe("GET /api/v1/tournaments/archived", () => {
  beforeEach(() => {
    mockRpc.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns one page of archived tournaments, marked noindex", async () => {
    mockRpc.mockResolvedValue({
      data: [
        {
          id: "t1",
          slug: "old-open",
          name: "Old Open",
          venue_name: "Hall",
          venue_state: "Selangor",
          venue_country: "MY",
          timezone: "Asia/Kuala_Lumpur",
          start_date: "2025-01-01",
          end_date: "2025-01-02",
          format: { type: "blitz" },
          time_control: {},
          is_fide_rated: false,
          is_national_rated: false,
          organization_name: "Club",
          total_count: 1,
        },
      ],
      error: null,
    });

    const res = await GET(request("?state=Selangor&page=1"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(json).toMatchObject({ page: 1, page_count: 1, total: 1 });
    expect(json.data[0]).toMatchObject({
      slug: "old-open",
      organization_name: "Club",
    });
    expect(mockRpc).toHaveBeenCalledWith(
      "search_archived_tournaments",
      expect.objectContaining({ p_state: "Selangor", p_offset: 0 }),
    );
  });

  it("returns 500 when the search fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });

    const res = await GET(request());

    expect(res.status).toBe(500);
  });
});
