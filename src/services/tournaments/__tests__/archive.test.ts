import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({ rpc: mockRpc }),
}));

import {
  ARCHIVE_PAGE_SIZE,
  parseArchiveFilters,
} from "@/lib/tournaments/archive-filters";
import { searchArchivedTournaments } from "../archive";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    slug: "penang-open-2025",
    name: "Penang Open 2025",
    venue_name: "Dewan",
    venue_state: "Penang",
    venue_country: "MY",
    timezone: "Asia/Kuala_Lumpur",
    start_date: "2025-03-01",
    end_date: "2025-03-02",
    format: { type: "rapid" },
    time_control: { base_minutes: 15 },
    is_fide_rated: false,
    is_national_rated: true,
    organization_name: "Penang Chess Club",
    total_count: 30,
    ...overrides,
  };
}

describe("parseArchiveFilters", () => {
  it("reads filters from the URL", () => {
    expect(
      parseArchiveFilters(
        new URLSearchParams(
          "q=+penang+&state=Penang&format=Rapid&year=2025&page=2",
        ),
      ),
    ).toEqual({
      q: "penang",
      state: "Penang",
      format: "rapid",
      year: 2025,
      page: 2,
    });
  });

  it("drops values it can't use", () => {
    expect(
      parseArchiveFilters({
        format: "bullet",
        year: "abc",
        page: "-1",
        q: ["a", "b"],
      }),
    ).toEqual({ q: "a", state: "", format: "", year: null, page: 1 });
  });
});

describe("searchArchivedTournaments", () => {
  beforeEach(() => {
    mockRpc.mockReset();
  });

  it("asks for one page with the filters and shapes the rows", async () => {
    mockRpc.mockResolvedValue({ data: [row()], error: null });

    const result = await searchArchivedTournaments({
      q: "penang",
      state: "",
      format: "rapid",
      year: null,
      page: 2,
    });

    expect(mockRpc).toHaveBeenCalledWith("search_archived_tournaments", {
      p_query: "penang",
      p_state: undefined,
      p_format: "rapid",
      p_year: undefined,
      p_limit: ARCHIVE_PAGE_SIZE,
      p_offset: ARCHIVE_PAGE_SIZE,
    });
    expect(result).toEqual({
      data: {
        tournaments: [
          expect.objectContaining({
            slug: "penang-open-2025",
            venue: { name: "Dewan", state: "Penang", country: "MY" },
            organization_name: "Penang Chess Club",
          }),
        ],
        total: 30,
        page: 2,
        pageCount: 2,
      },
    });
  });

  it("reports one empty page when nothing matches", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });

    const result = await searchArchivedTournaments(parseArchiveFilters({}));

    expect(result).toEqual({
      data: { tournaments: [], total: 0, page: 1, pageCount: 1 },
    });
  });

  it("passes the database error through", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });

    expect(await searchArchivedTournaments(parseArchiveFilters({}))).toEqual({
      error: { message: "boom" },
    });
  });
});
