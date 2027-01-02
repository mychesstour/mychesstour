import { beforeEach, describe, expect, it, vi } from "vitest";

const { calls, respond, mockCounts } = vi.hoisted(() => ({
  calls: [] as [string, ...unknown[]][],
  respond: vi.fn(),
  mockCounts: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => {
  const builder: Record<string, unknown> = {
    then: (resolve: (value: unknown) => void) => resolve(respond()),
  };
  for (const method of ["select", "ilike", "eq", "order", "range"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  return { supabaseAdmin: { from: () => builder } };
});
vi.mock("@/services/registrations/participant-counts", () => ({
  loadParticipantCounts: mockCounts,
}));

import { loadAdminTournaments } from "../admin-list";

const ALL = { query: "", status: null, page: 1 };

function row(id: string, status = "published") {
  return {
    id,
    name: `Open ${id}`,
    start_date: "2027-03-01",
    status,
    max_participants: 64,
    organizer: { name: "KL Chess Club" },
  };
}

const called = (method: string) => calls.filter(([name]) => name === method);

describe("loadAdminTournaments", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
    respond.mockReturnValue({ data: [row("a")], count: 1, error: null });
    mockCounts.mockResolvedValue({ counts: { a: 12 }, error: null });
  });

  it("returns the tournaments with their organizer and participants", async () => {
    expect(await loadAdminTournaments(ALL)).toEqual({
      kind: "ok",
      total: 1,
      tournaments: [
        {
          id: "a",
          name: "Open a",
          organization_name: "KL Chess Club",
          start_date: "2027-03-01",
          status: "published",
          current_participants: 12,
          max_participants: 64,
        },
      ],
    });
    expect(called("ilike")).toEqual([]);
    expect(called("eq")).toEqual([]);
    expect(called("range")).toEqual([["range", 0, 19]]);
  });

  it("searches, filters and pages", async () => {
    await loadAdminTournaments({
      query: "50%_open",
      status: "draft",
      page: 3,
    });
    expect(called("ilike")).toEqual([["ilike", "name", "%50\\%\\_open%"]]);
    expect(called("eq")).toEqual([["eq", "status", "draft"]]);
    expect(called("range")).toEqual([["range", 40, 59]]);
  });

  it("doesn't count the participants of a cancelled tournament", async () => {
    respond.mockReturnValue({
      data: [row("a"), row("b", "cancelled")],
      count: 2,
      error: null,
    });
    await loadAdminTournaments(ALL);
    expect(mockCounts).toHaveBeenCalledWith(["a"]);
  });

  it.each([
    { data: null, count: null, error: { code: "PGRST103" } },
    { data: [], count: 20, error: null },
  ])("says when the page is past the end", async (response) => {
    respond.mockReturnValue(response);
    expect(await loadAdminTournaments({ ...ALL, page: 2 })).toEqual({
      kind: "past_end",
    });
  });

  it("returns an empty first page as a result", async () => {
    respond.mockReturnValue({ data: [], count: 0, error: null });
    expect(await loadAdminTournaments(ALL)).toEqual({
      kind: "ok",
      total: 0,
      tournaments: [],
    });
  });

  it("reports a failed read or count", async () => {
    mockCounts.mockResolvedValue({ counts: {}, error: { message: "down" } });
    expect(await loadAdminTournaments(ALL)).toEqual({ kind: "error" });
    respond.mockReturnValue({ data: null, error: { code: "57014" } });
    expect(await loadAdminTournaments(ALL)).toEqual({ kind: "error" });
  });
});
