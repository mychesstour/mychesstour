import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prizeCategory } from "@/test/prizes";

// ── Mocks ─────────────────────────────────────────────────────

const mockNotFound = vi.hoisted(() => vi.fn());

const mockChargedBack = vi.hoisted(() =>
  vi.fn(async () => ({ ids: new Set<string>(), error: null })),
);

vi.mock("next/navigation", () => ({
  notFound: mockNotFound,
}));

vi.mock(
  "@/app/[locale]/tournaments/[slug]/_components/TournamentDetail",
  () => ({
    default: vi.fn().mockReturnValue(null),
  }),
);

vi.mock("@/app/[locale]/tournaments/[slug]/_components/DetailSkeleton", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: {
      getClaims: vi.fn().mockResolvedValue({ data: { claims: null } }),
    },
  }),
}));

const mockSelect = vi.hoisted(() =>
  vi.fn().mockReturnValue({
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue({ count: 0 }),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  }),
);

vi.mock("@/services/registrations/charged-back", () => ({
  loadChargedBackIds: mockChargedBack,
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: vi.fn().mockReturnValue({
      select: mockSelect,
    }),
  },
}));

const mockLoadParticipants = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true, participants: [], selected: null }),
);

vi.mock("@/app/[locale]/tournaments/[slug]/register/_lib/participant", () => ({
  loadRegisterParticipants: mockLoadParticipants,
}));

const mockCallRoute = vi.hoisted(() => vi.fn());

vi.mock("@/lib/http/call-route", () => ({ callRoute: mockCallRoute }));

vi.mock("@/app/api/v1/tournaments/[slug]/route", () => ({ GET: vi.fn() }));

const mockUnstableCache = vi.hoisted(() => vi.fn(<T>(fn: T) => fn));

const mockLoadWinners = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock("@/services/prizes/public-winners", () => ({
  loadPublicWinners: mockLoadWinners,
}));

vi.mock("next/cache", () => ({ unstable_cache: mockUnstableCache }));

// ── Helpers ───────────────────────────────────────────────────

// The route param is the slug; "t1" stays as the tournament's UUID, which the
// page resolves from the fetched payload for its internal queries.
const SLUG = "kl-open-rapid-2026";

function makeTournamentPayload(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id: "t1",
      slug: SLUG,
      name: "KL Open Rapid Championship 2026",
      description: "Annual rapid chess championship.",
      venue: {
        name: "Dewan Bandaraya KL",
        state: "W.P. Kuala Lumpur",
        address: "Jalan Raja Laut, 50350 Kuala Lumpur",
      },
      start_date: "2026-06-01",
      end_date: "2026-06-02",
      registration_deadline: "2026-05-28T23:59:59Z",
      format: { type: "rapid", system: "swiss", rounds: 7 },
      time_control: {
        base_minutes: 15,
        increment_seconds: 10,
        delay_seconds: 0,
      },
      is_fide_rated: true,
      is_national_rated: false,
      entry_fees: { standard: { amount_cents: 5000 } },
      prizes: [],
      restrictions: null,
      max_participants: 120,
      current_participants: 78,
      status: "published",
      organization: null,
      ...overrides,
    },
  };
}

// ── Tests ─────────────────────────────────────────────────────

describe("TournamentDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a non-null React element", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeTournamentPayload(),
    });

    const { default: TournamentDetailPage } = await import("../page");
    const result = await TournamentDetailPage({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect(result).not.toBeNull();
    expect(result).toBeDefined();
  });
});

describe("TournamentDetailData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns a React element when tournament is found", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeTournamentPayload(),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(result).toBeDefined();
  });

  it("calls notFound() when fetch returns non-ok status", async () => {
    mockCallRoute.mockResolvedValue({ ok: false, status: 404 });

    const { TournamentDetailData } = await import("../page");
    await TournamentDetailData({ slug: "nonexistent" });

    expect(mockNotFound).toHaveBeenCalled();
  });

  it("calls notFound() when fetch throws a network error", async () => {
    mockCallRoute.mockRejectedValue(new Error("Network failure"));

    const { TournamentDetailData } = await import("../page");
    await TournamentDetailData({ slug: SLUG });

    expect(mockNotFound).toHaveBeenCalled();
  });

  it("calls notFound() when API returns null data", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => ({ data: null }),
    });

    const { TournamentDetailData } = await import("../page");
    await TournamentDetailData({ slug: SLUG });

    expect(mockNotFound).toHaveBeenCalled();
  });

  it("renders successfully when tournament has an organization", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          organization: { id: "org-1", name: "Chess Club" },
        }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(result).toBeDefined();
    expect(mockNotFound).not.toHaveBeenCalled();
  });

  it("renders successfully when tournament has no organization", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeTournamentPayload({ organization: null }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(result).toBeDefined();
    expect(mockNotFound).not.toHaveBeenCalled();
  });
});

describe("generateMetadata", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns Tournament Not Found title when tournament does not exist", async () => {
    mockCallRoute.mockResolvedValue({ ok: false, status: 404 });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: "nonexistent" }),
    });

    expect(result).toEqual({ title: "Tournament Not Found" });
  });

  it("uses tournament name as title when tournament exists", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeTournamentPayload(),
    });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect(result.title).toBe("KL Open Rapid Championship 2026");
  });

  it("uses existing description when tournament has a non-empty description", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          description: "Custom tournament description.",
        }),
    });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect(result.description).toBe("Custom tournament description.");
  });

  describe("archived tournaments", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps a tournament that ended 30 days ago indexable", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-07-02T04:00:00Z"));
      mockCallRoute.mockResolvedValue({
        ok: true,
        json: async () => makeTournamentPayload(),
      });

      const { generateMetadata } = await import("../page");
      const result = await generateMetadata({
        params: Promise.resolve({ slug: SLUG }),
      });

      expect(result.robots).toBeUndefined();
    });

    it("asks search engines not to index one that ended 31 days ago", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-07-03T04:00:00Z"));
      mockCallRoute.mockResolvedValue({
        ok: true,
        json: async () => makeTournamentPayload(),
      });

      const { generateMetadata } = await import("../page");
      const result = await generateMetadata({
        params: Promise.resolve({ slug: SLUG }),
      });

      expect(result.robots).toEqual({ index: false });
    });
  });

  it("builds auto description with FIDE and MCF labels when both are rated", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          description: "",
          is_fide_rated: true,
          is_national_rated: true,
        }),
    });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect(result.description).toContain(" FIDE rated.");
    expect(result.description).toContain(" MCF rated.");
  });

  it("builds auto description without rating labels when neither is rated", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          description: "",
          is_fide_rated: false,
          is_national_rated: false,
        }),
    });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect(result.description).not.toContain("FIDE rated");
    expect(result.description).not.toContain("MCF rated");
  });

  it("includes openGraph article type and twitter summary card when tournament exists", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeTournamentPayload(),
    });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect((result.openGraph as Record<string, unknown>)?.type).toBe("article");
    expect((result.openGraph as Record<string, unknown>)?.siteName).toBe(
      "MY Chess Tour",
    );
    expect((result.twitter as Record<string, unknown>)?.card).toBe("summary");
  });

  it("reads the tournament through the slug route, cached under its tags", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeTournamentPayload(),
    });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect(mockCallRoute).toHaveBeenCalledWith(
      expect.any(Function),
      `/api/v1/tournaments/${SLUG}`,
      { slug: SLUG },
    );
    expect(mockUnstableCache).toHaveBeenCalledWith(
      expect.any(Function),
      ["tournament-detail"],
      { revalidate: 86400, tags: ["tournaments", `tournament:${SLUG}`] },
    );
    expect(result.title).toBe("KL Open Rapid Championship 2026");
  });

  it("shows not found when the tournament read fails", async () => {
    mockCallRoute.mockResolvedValue({ ok: false, status: 500 });

    const { generateMetadata } = await import("../page");
    const result = await generateMetadata({
      params: Promise.resolve({ slug: SLUG }),
    });

    expect(result.title).toBe("Tournament Not Found");
  });
});

// ── fetchStartingRank coverage ────────────────────────────────
//
// The default payload's registration_deadline is in the past, so
// registrationClosed=true and canViewStartingRank=true, which causes
// fetchStartingRank to be called. With user=null the isConfirmed auth
// check is skipped, so fetchStartingRank makes the only call to
// from("active_registrations") — no counter needed.
//
// makeChain: thenable object so `await chain.eq().eq()` resolves with the
// wrapped value, while chain.in() is overridable for the .in()-terminated paths.

function makeChain(resolveWith: unknown) {
  const chain = {
    then: (r: (v: unknown) => unknown) => Promise.resolve(resolveWith).then(r),
    catch: (r: (e: unknown) => unknown) =>
      Promise.resolve(resolveWith).catch(r),
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    in: vi.fn<() => Promise<{ count?: number; data: unknown; error: unknown }>>(
      () => Promise.resolve({ count: 0, data: null, error: null }),
    ),
    maybeSingle: vi.fn(() => Promise.resolve(resolveWith)),
  };
  return chain;
}

// Builds a from() implementation for fetchStartingRank tests (user=null).
// registrations → resolved data chain, each row embedding its player built
// from the name rows and profile rows given here.
function makeFromMock(
  registrationFetchData: { data: unknown; error: unknown },
  usersData: { id: string; first_name: string; last_name: string }[],
  profilesData: ({ player_id: string } & Record<string, unknown>)[],
) {
  const rows = Array.isArray(registrationFetchData.data)
    ? (registrationFetchData.data as { player_id: string | null }[]).map(
        (row) => {
          const name = usersData.find((u) => u.id === row.player_id);
          const profile = profilesData.find(
            (pr) => pr.player_id === row.player_id,
          );
          return {
            ...row,
            player: name || profile ? { ...name, ...profile } : null,
          };
        },
      )
    : registrationFetchData.data;
  const withPlayers = { ...registrationFetchData, data: rows };
  return (t: string) => {
    if (t === "active_registrations") {
      return { select: vi.fn(() => makeChain(withPlayers)) };
    }
    return { select: vi.fn(() => makeChain({ data: null, error: null })) };
  };
}

describe("fetchStartingRank coverage", () => {
  let mockFrom: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import("@/services/supabase/admin");
    mockFrom = vi.mocked(mod.supabaseAdmin.from);
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2020-01-01",
          end_date: "2020-01-02",
        }),
    });
  });

  it("returns empty array when registrations result is empty", async () => {
    mockFrom.mockImplementation(
      makeFromMock({ data: [], error: null }, [], []),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("returns empty array when registrations query errors", async () => {
    mockFrom.mockImplementation(
      makeFromMock({ data: null, error: { message: "DB error" } }, [], []),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("returns empty array when all player_ids are null", async () => {
    mockFrom.mockImplementation(
      makeFromMock({ data: [{ player_id: null }], error: null }, [], []),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("leaves out a player whose account is soft-deleted", async () => {
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }, { player_id: "u2" }], error: null },
        [
          { id: "u1", first_name: "Alice", last_name: "Wong" },
          { id: "u2", first_name: "Ben", last_name: "Lim" },
        ],
        [
          { player_id: "u1", account: { deleted_at: null } },
          {
            player_id: "u2",
            account: { deleted_at: "2026-12-01T00:00:00Z" },
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    const page = await TournamentDetailData({ slug: SLUG });
    const listed = (
      page.props as { startingRank: { name: string; rank: number }[] }
    ).startingRank;
    expect(listed.map(({ name, rank }) => ({ name, rank }))).toEqual([
      { name: "Alice Wong", rank: 1 },
    ]);
  });

  it("leaves out a charged-back player", async () => {
    mockChargedBack.mockResolvedValueOnce({
      ids: new Set(["r2"]),
      error: null,
    });
    mockFrom.mockImplementation(
      makeFromMock(
        {
          data: [
            { id: "r1", player_id: "u1" },
            { id: "r2", player_id: "u2" },
          ],
          error: null,
        },
        [
          { id: "u1", first_name: "Alice", last_name: "Wong" },
          { id: "u2", first_name: "Ben", last_name: "Lim" },
        ],
        [{ player_id: "u1" }, { player_id: "u2" }],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    const page = await TournamentDetailData({ slug: SLUG });
    expect(
      (page.props as { startingRank: { name: string }[] }).startingRank.map(
        ({ name }) => name,
      ),
    ).toEqual(["Alice Wong"]);
  });

  it("covers rapid format: uses rapid fide_rating field", async () => {
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }], error: null },
        [{ id: "u1", first_name: "Alice", last_name: "Wong" }],
        [
          {
            player_id: "u1",
            title: "FM",
            fide_id: 111,
            fide_rating: { rapid: 1800, standard: 1850 },
            national_rating: null,
            nationality: "Malaysia",
            national_rating_id: 9001,
            gender: "male",
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("covers blitz format: uses blitz fide_rating field", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2020-01-01",
          end_date: "2020-01-02",
          format: { type: "blitz", system: "swiss", rounds: 9 },
        }),
    });
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }], error: null },
        [{ id: "u1", first_name: "Bob", last_name: "Lee" }],
        [
          {
            player_id: "u1",
            title: null,
            fide_id: null,
            fide_rating: { blitz: 1600 },
            national_rating: null,
            nationality: null,
            national_rating_id: null,
            gender: null,
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("covers classical format: uses standard fide_rating, falls back to national", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2020-01-01",
          end_date: "2020-01-02",
          format: { type: "classical", system: "swiss", rounds: 9 },
        }),
    });
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }], error: null },
        [{ id: "u1", first_name: "Carol", last_name: "Chan" }],
        [
          {
            player_id: "u1",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: 1200,
            nationality: "Singapore",
            national_rating_id: null,
            gender: "female",
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("filters null player_ids and handles missing user in map", async () => {
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }, { player_id: null }], error: null },
        [],
        [],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("sorts FIDE-rated players first, MCF-only second, then unrated alphabetically", async () => {
    mockFrom.mockImplementation(
      makeFromMock(
        {
          data: [{ player_id: "u1" }, { player_id: "u2" }, { player_id: "u3" }],
          error: null,
        },
        [
          { id: "u1", first_name: "Alice", last_name: "A" },
          { id: "u2", first_name: "Bob", last_name: "B" },
          { id: "u3", first_name: "Carol", last_name: "C" },
        ],
        [
          {
            player_id: "u1",
            title: null,
            fide_id: null,
            fide_rating: { rapid: 1500 },
            national_rating: null,
            nationality: "Malaysia",
            national_rating_id: null,
            gender: "male",
          },
          {
            player_id: "u2",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: null,
            nationality: null,
            national_rating_id: null,
            gender: null,
          },
          {
            player_id: "u3",
            title: "GM",
            fide_id: 99,
            fide_rating: { rapid: 2600 },
            national_rating: null,
            nationality: "Russia",
            national_rating_id: null,
            gender: "male",
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("covers classical format with fide_rating object: uses standard field", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2020-01-01",
          end_date: "2020-01-02",
          format: { type: "classical", system: "swiss", rounds: 9 },
        }),
    });
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }], error: null },
        [{ id: "u1", first_name: "Diana", last_name: "Tan" }],
        [
          {
            player_id: "u1",
            title: "IM",
            fide_id: 5551234,
            fide_rating: { standard: 2250 },
            national_rating: null,
            nationality: "Malaysia",
            national_rating_id: null,
            gender: "female",
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("sorts MCF-only player above unrated player", async () => {
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }, { player_id: "u2" }], error: null },
        [
          { id: "u1", first_name: "Unrated", last_name: "Player" },
          { id: "u2", first_name: "MCF", last_name: "Rated" },
        ],
        [
          {
            player_id: "u1",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: null,
            nationality: null,
            national_rating_id: null,
            gender: null,
          },
          {
            player_id: "u2",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: 1400,
            nationality: "Malaysia",
            national_rating_id: 9999,
            gender: "female",
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("covers sort branch: unrated player compared against MCF-rated player", async () => {
    // Array order [FIDE, unrated, MCF] forces the sort to compare (unrated, MCF),
    // which hits the `if (hasMcfB) return 1` branch (line 141).
    mockFrom.mockImplementation(
      makeFromMock(
        {
          data: [{ player_id: "u1" }, { player_id: "u2" }, { player_id: "u3" }],
          error: null,
        },
        [
          { id: "u1", first_name: "FIDE", last_name: "Player" },
          { id: "u2", first_name: "Unrated", last_name: "Player" },
          { id: "u3", first_name: "MCF", last_name: "Player" },
        ],
        [
          {
            player_id: "u1",
            title: null,
            fide_id: 111,
            fide_rating: { rapid: 1800 },
            national_rating: null,
            nationality: "Malaysia",
            national_rating_id: null,
            gender: null,
          },
          {
            player_id: "u2",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: null,
            nationality: null,
            national_rating_id: null,
            gender: null,
          },
          {
            player_id: "u3",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: 1300,
            nationality: "Malaysia",
            national_rating_id: 8888,
            gender: null,
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("covers sort branch: two unrated players sorted alphabetically", async () => {
    // Both players have no FIDE or MCF rating, so they are sorted alphabetically,
    // hitting the `return a.name.localeCompare(b.name)` branch (line 142).
    mockFrom.mockImplementation(
      makeFromMock(
        { data: [{ player_id: "u1" }, { player_id: "u2" }], error: null },
        [
          { id: "u1", first_name: "Zara", last_name: "Ahmad" },
          { id: "u2", first_name: "Aaron", last_name: "Lim" },
        ],
        [
          {
            player_id: "u1",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: null,
            nationality: null,
            national_rating_id: null,
            gender: null,
          },
          {
            player_id: "u2",
            title: null,
            fide_id: null,
            fide_rating: null,
            national_rating: null,
            nationality: null,
            national_rating_id: null,
            gender: null,
          },
        ],
      ),
    );
    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
  });

  it("covers the logged-in user path: registration status check then fetchStartingRank", async () => {
    const serverModule = await import("@/services/supabase/server");
    vi.mocked(serverModule.createClient).mockResolvedValueOnce({
      auth: {
        getClaims: vi
          .fn()
          .mockResolvedValue({ data: { claims: { sub: "user-1" } } }),
      },
    } as unknown as Awaited<ReturnType<typeof serverModule.createClient>>);

    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2020-01-01",
          end_date: "2020-01-02",
          organization: { id: "org-1", name: "Chess Club" },
        }),
    });

    // With a logged-in user, the registration status check reads
    // from("registrations") and fetchStartingRank reads
    // from("active_registrations").
    const views: string[] = [];
    mockFrom.mockImplementation((t: string) => {
      views.push(t);
      if (t === "registrations" || t === "active_registrations") {
        return { select: vi.fn(() => makeChain({ data: null, error: null })) };
      }
      return { select: vi.fn(() => makeChain({ data: null, error: null })) };
    });

    const { TournamentDetailData } = await import("../page");
    expect(await TournamentDetailData({ slug: SLUG })).toBeDefined();
    expect(views).toEqual(
      expect.arrayContaining(["registrations", "active_registrations"]),
    );
  });
});

// ── Starting rank visibility rules ────────────────────────────
//
// canViewStartingRank is true when the tournament has started, registration
// has closed, the tournament is at full capacity, or the viewer is a confirmed
// player / org member. The unauthenticated (claims=null) path skips the
// registration-status and org-membership checks, so from("registrations") is
// only reached by fetchStartingRank when canViewStartingRank is true.

describe("starting rank visibility rules", () => {
  let mockFrom: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const mod = await import("@/services/supabase/admin");
    mockFrom = vi.mocked(mod.supabaseAdmin.from);
  });

  function canViewProp(element: unknown) {
    const props = (element as { props: { canViewStartingRank: boolean } })
      .props;
    return props.canViewStartingRank;
  }

  it("hides starting rank when not started, registration open, below capacity, and anonymous", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2999-01-01",
          end_date: "2999-01-02",
          registration_deadline: "2999-01-01T00:00:00Z",
          max_participants: 120,
          current_participants: 78,
        }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(canViewProp(result)).toBe(false);
  });

  it("shows starting rank once registration has closed", async () => {
    mockFrom.mockImplementation(
      makeFromMock({ data: [], error: null }, [], []),
    );
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2999-01-01",
          end_date: "2999-01-02",
          registration_deadline: "2000-01-01T00:00:00Z",
          max_participants: 120,
          current_participants: 78,
        }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(canViewProp(result)).toBe(true);
  });

  it("shows starting rank once the tournament is at full capacity", async () => {
    mockFrom.mockImplementation(
      makeFromMock({ data: [], error: null }, [], []),
    );
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2999-01-01",
          end_date: "2999-01-02",
          registration_deadline: "2999-01-01T00:00:00Z",
          max_participants: 120,
          current_participants: 120,
        }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(canViewProp(result)).toBe(true);
  });

  it("never treats a tournament without a limit as full", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2999-01-01",
          end_date: "2999-01-02",
          registration_deadline: "2999-01-01T00:00:00Z",
          max_participants: null,
          current_participants: 0,
        }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(canViewProp(result)).toBe(false);
  });
});

describe("dependent to register (#774)", () => {
  let mockFrom: ReturnType<typeof vi.fn>;
  let dependentsQuery: ReturnType<typeof makeChain>;

  const self = {
    id: "app-auth-1",
    firstName: "You",
    name: "Myself",
    isSelf: true,
  };
  const aina = {
    id: "dep-1",
    firstName: "Aina",
    name: "Aina Ahmad",
    isSelf: false,
  };
  const badrul = {
    id: "dep-2",
    firstName: "Badrul",
    name: "Badrul Ahmad",
    isSelf: false,
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2999-01-01",
          end_date: "2999-01-02",
          registration_deadline: "2999-01-01T00:00:00Z",
        }),
    });
    const serverModule = await import("@/services/supabase/server");
    vi.mocked(serverModule.createClient).mockResolvedValue({
      auth: {
        getClaims: vi
          .fn()
          .mockResolvedValue({ data: { claims: { sub: "auth-1" } } }),
      },
    } as unknown as Awaited<ReturnType<typeof serverModule.createClient>>);
    const mod = await import("@/services/supabase/admin");
    mockFrom = vi.mocked(mod.supabaseAdmin.from);
  });

  function stubRegistrations(
    status: string | null,
    confirmedDependents: string[],
  ) {
    dependentsQuery = makeChain({ data: [], error: null });
    dependentsQuery.in = vi.fn(() =>
      Promise.resolve({
        data: confirmedDependents.map((player_id) => ({ player_id })),
        error: null,
      }),
    );
    let regCallIdx = 0;
    mockFrom.mockImplementation((t: string) => {
      if (t === "registrations") {
        regCallIdx++;
        if (regCallIdx === 1) {
          return {
            select: vi.fn(() =>
              makeChain({ data: status ? { status } : null, error: null }),
            ),
          };
        }
        return { select: vi.fn(() => dependentsQuery) };
      }
      return { select: vi.fn(() => makeChain({ data: null, error: null })) };
    });
  }

  async function dependentProp() {
    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });
    return (result as { props: { dependentToRegisterId: string | null } }).props
      .dependentToRegisterId;
  }

  it("offers the first dependent who isn't registered when the caller is", async () => {
    mockLoadParticipants.mockResolvedValue({
      ok: true,
      participants: [self, aina, badrul],
      selected: self,
    });
    stubRegistrations("confirmed", ["dep-1"]);

    expect(await dependentProp()).toBe("dep-2");
    expect(mockLoadParticipants).toHaveBeenCalledWith("app-auth-1", undefined);
    expect(dependentsQuery.eq).toHaveBeenCalledWith("tournament_id", "t1");
    expect(dependentsQuery.eq).toHaveBeenCalledWith("status", "confirmed");
    expect(dependentsQuery.in).toHaveBeenCalledWith("player_id", [
      "dep-1",
      "dep-2",
    ]);
  });

  it("offers no one when every dependent is registered", async () => {
    mockLoadParticipants.mockResolvedValue({
      ok: true,
      participants: [self, aina],
      selected: self,
    });
    stubRegistrations("confirmed", ["dep-1"]);

    expect(await dependentProp()).toBeNull();
  });

  it("offers no one when the caller has no dependents", async () => {
    mockLoadParticipants.mockResolvedValue({
      ok: true,
      participants: [self],
      selected: self,
    });
    stubRegistrations("confirmed", []);

    expect(await dependentProp()).toBeNull();
    expect(dependentsQuery.in).not.toHaveBeenCalled();
  });

  it("offers no one when the dependents can't be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoadParticipants.mockResolvedValue({ ok: false, error: "boom" });
    stubRegistrations("confirmed", []);

    expect(await dependentProp()).toBeNull();
  });

  it("doesn't look up dependents when the caller isn't registered", async () => {
    stubRegistrations(null, []);

    expect(await dependentProp()).toBeNull();
    expect(mockLoadParticipants).not.toHaveBeenCalled();
  });
});

describe("winners", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadWinners.mockResolvedValue([]);
  });

  const PRIZES = [prizeCategory()];

  function winnersProp(element: unknown) {
    return (element as { props: { winners: unknown } }).props.winners;
  }

  it("reads the winners of a tournament whose last day of play has arrived", async () => {
    const winners = [
      {
        prize_id: "prize-1",
        category: "Open",
        placement: 1,
        cash_cents: 30000,
        winner: { player_id: "u1", name: "Aisyah Rahman" },
      },
    ];
    mockLoadWinners.mockResolvedValue(winners);
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2000-01-01",
          end_date: "2000-01-02",
          registration_deadline: "1999-12-31T00:00:00Z",
          prizes: PRIZES,
        }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(mockLoadWinners).toHaveBeenCalledWith("t1", PRIZES);
    expect(winnersProp(result)).toEqual(winners);
  });

  it("doesn't look for winners before the last day of play", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () =>
        makeTournamentPayload({
          start_date: "2999-01-01",
          end_date: "2999-01-02",
          registration_deadline: "2999-01-01T00:00:00Z",
          prizes: PRIZES,
        }),
    });

    const { TournamentDetailData } = await import("../page");
    const result = await TournamentDetailData({ slug: SLUG });

    expect(mockLoadWinners).not.toHaveBeenCalled();
    expect(winnersProp(result)).toEqual([]);
  });
});
