import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import TournamentDetail from "../TournamentDetail";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/tournaments/kl-open-rapid-2026",
  useSearchParams: () => ({ get: () => null, toString: () => "" }),
}));
import type { TournamentDetail as TournamentDetailType } from "../../types";
import type { StartingRankPlayer } from "../../types";
import { prizeCategory, prizeRow } from "@/test/prizes";
import { feeRow } from "@/test/entry-fees";

// ── Fixtures ─────────────────────────────────────────────────

const base: TournamentDetailType = {
  id: "t1",
  slug: "kl-open-rapid-2026",
  name: "KL Open Rapid Championship 2026",
  description: "Annual rapid chess championship in Kuala Lumpur.",
  venue: {
    name: "Dewan Bandaraya KL",
    state: "W.P. Kuala Lumpur",
    city: "Bukit Bintang",
    country: "MY",
  },
  timezone: "Asia/Kuala_Lumpur",
  start_date: "2026-06-01",
  end_date: "2026-06-02",
  registration_deadline: "2026-12-28T08:00:00Z",
  format: { type: "rapid", system: "swiss", rounds: 7 },
  time_control: { base_minutes: 15, increment_seconds: 10, delay_seconds: 0 },
  is_fide_rated: true,
  is_national_rated: false,
  entry_fees: [
    feeRow({
      early_bird_until: "2026-05-01T15:59:59Z",
      early_bird_discount_cents: 1500,
    }),
  ],
  age_cutoff: null,
  prizes: [
    prizeCategory({
      prizes: [
        prizeRow({ id: "p1", placement: 1, cash_cents: 300000 }),
        prizeRow({ id: "p2", placement: 2, cash_cents: 200000 }),
        prizeRow({ id: "p3", placement: 3, cash_cents: 100000 }),
      ],
    }),
  ],
  restrictions: {
    max_rating: 2200,
    min_age: null,
    max_age: null,
  },
  max_participants: 120,
  current_participants: 78,
  status: "published",
  organization: {
    id: "org-1",
    name: "KL Chess Association",
    description: "Premier chess organization in KL.",
    links: [{ url: "https://klchess.org", label: "Website" }],
    email: "info@klchess.org",
    phone: "+60123456789",
  },
};

const samplePlayers: StartingRankPlayer[] = [
  {
    rank: 1,
    player_id: "u1",
    name: "Alice Wong",
    title: "WFM",
    fide_id: 123456,
    fide_rating_verified: true,
    fide_rating: 2100,
    national_rating: null,
    nationality: "MY",
    national_rating_id: 10001,
    gender: "female",
  },
  {
    rank: 2,
    player_id: "u2",
    name: "Bob Lee",
    title: null,
    fide_id: null,
    fide_rating_verified: false,
    fide_rating: null,
    national_rating: 1500,
    nationality: "SG",
    national_rating_id: null,
    gender: "male",
  },
];

// Before the fixture's early bird ends (2026-05-01), so it is still open.
const NOW = "2026-04-01T00:00:00.000Z";

function render(
  overrides: Partial<TournamentDetailType> = {},
  isAuthenticated = false,
  registrationStatus: string | null = null,
  canViewStartingRank = false,
  startingRank: StartingRankPlayer[] | null = null,
  now: string = NOW,
): string {
  return renderToStaticMarkup(
    <TournamentDetail
      tournament={{ ...base, ...overrides }}
      isAuthenticated={isAuthenticated}
      registrationStatus={registrationStatus}
      canViewStartingRank={canViewStartingRank}
      startingRank={startingRank}
      now={now}
    />,
  );
}

// ── Tab structure ─────────────────────────────────────────────

describe("tab structure", () => {
  it("renders Tournament Details tab", () => {
    const html = render();
    expect(html).toContain("Tournament Details");
  });

  it("renders Starting Rank tab", () => {
    const html = render();
    expect(html).toContain("Starting Rank");
  });
});

// ── Tournament header ─────────────────────────────────────────

describe("tournament header", () => {
  it("renders the tournament name", () => {
    const html = render();
    expect(html).toContain("KL Open Rapid Championship 2026");
  });

  it("renders the organizer name when organizer is present", () => {
    const html = render();
    expect(html).toContain("KL Chess Association");
  });

  it("does not render organizer line when organizer is null", () => {
    const html = render({ organization: null });
    expect(html).not.toContain("Organized by");
  });
});

// ── Rating badges ─────────────────────────────────────────────

describe("rating badges", () => {
  it("shows FIDE badge when FIDE rated", () => {
    const html = render({ is_fide_rated: true, is_national_rated: false });
    expect(html).toContain("FIDE");
  });

  it("shows national badge when national rated", () => {
    const html = render({ is_fide_rated: false, is_national_rated: true });
    expect(html).toContain("National Rated");
  });

  it("shows Unrated badge when neither FIDE nor national rated", () => {
    const html = render({ is_fide_rated: false, is_national_rated: false });
    expect(html).toContain("Unrated");
  });
});

// ── Tournament details section ────────────────────────────────

describe("tournament details section", () => {
  it("renders the venue name and state", () => {
    const html = render();
    expect(html).toContain("Dewan Bandaraya KL");
    expect(html).toContain("W.P. Kuala Lumpur");
  });

  it("shows the format with the rounds, and the time control without its category", () => {
    const html = render();
    expect(html).toContain("Swiss · 7 rounds");
    expect(html).toContain(">15 min + 10 sec<");
  });

  it("names a round robin", () => {
    const html = render({
      format: { type: "classical", system: "round_robin", rounds: 9 },
    });
    expect(html).toContain("Round Robin · 9 rounds");
  });

  it("renders the time control with increment", () => {
    const html = render();
    expect(html).toContain("15 min");
    expect(html).toContain("10 sec");
  });

  it("renders time control without increment when increment is 0", () => {
    const html = render({
      time_control: {
        base_minutes: 90,
        increment_seconds: 0,
        delay_seconds: 0,
      },
    });
    expect(html).toContain("90 min");
    expect(html).not.toContain("+ 0 sec");
  });

  it.each([
    [0, 0, "90 min"],
    [30, 0, "90 min + 30 sec"],
    [0, 10, "90 min + 10 sec delay"],
    [30, 10, "90 min + 30 sec + 10 sec delay"],
  ])(
    "shows increment %i and delay %i as %s",
    (increment_seconds, delay_seconds, text) => {
      const html = render({
        time_control: { base_minutes: 90, increment_seconds, delay_seconds },
      });
      expect(html).toContain(`>${text}<`);
    },
  );

  it("renders capacity with spots remaining", () => {
    const html = render({ max_participants: 120, current_participants: 78 });
    expect(html).toContain("120");
    expect(html).toContain("42");
  });

  it("shows no limit, and stays open, without a maximum", () => {
    const html = render({ max_participants: null, current_participants: 500 });
    expect(html).toContain("No limit");
    expect(html).not.toMatch(/spots? (left|remaining)/);
    expect(html).toContain("/auth/login");
  });

  it("renders date range when start and end differ", () => {
    const html = render({ start_date: "2026-06-01", end_date: "2026-06-02" });
    expect(html).toContain("–");
  });

  it("renders single date when start and end are the same", () => {
    const html = render({ start_date: "2026-06-01", end_date: "2026-06-01" });
    expect(html).not.toContain("–");
  });

  it("renders the venue city when present", () => {
    const html = render();
    expect(html).toContain("Bukit Bintang");
  });

  it("omits the venue city when not present", () => {
    const html = render({ venue: { ...base.venue, city: null } });
    expect(html).not.toContain("Bukit Bintang");
  });
});

// ── Entry fees section ────────────────────────────────────────

describe("entry fees section", () => {
  it("renders the standard fee", () => {
    const html = render({ entry_fees: [feeRow({ amount_cents: 5000 })] });
    expect(html).toContain("RM50");
  });

  it("renders 'Free' for zero standard fee", () => {
    const html = render({ entry_fees: [feeRow({ amount_cents: 0 })] });
    expect(html).toContain("Free");
  });

  it("shows the early-bird price and what it becomes", () => {
    const html = render();
    expect(html).toContain("RM35.00");
    expect(html).toMatch(/Early bird until 1 May 2026, 11:59\spm \(MYT\), then RM50\.00/);
  });

  it("shows only the regular price once the early bird has ended", () => {
    const html = render({}, false, null, false, null, "2026-06-01T00:00:00.000Z");
    expect(html).toContain("RM50.00");
    expect(html).not.toContain("Early bird");
  });

  it("says when a late fee starts, and includes it once it has", () => {
    const late = {
      entry_fees: [
        feeRow({ late_from: "2026-05-30T16:00:00Z", late_fee_cents: 1000 }),
      ],
    };
    expect(render(late)).toMatch(/RM60\.00 from 31 May 2026/);
    const html = render(late, false, null, false, null, "2026-05-31T00:00:00.000Z");
    expect(html).toContain("RM60.00");
    expect(html).toContain("Includes a late fee of RM10.00");
  });

  it("lists every fee with its conditions", () => {
    const html = render({
      entry_fees: [
        feeRow(),
        feeRow({ id: 2, tier: "oku", amount_cents: 2000 }),
        feeRow({ id: 3, tier: "age_based", amount_cents: 2500, max_age: 12 }),
        feeRow({
          id: 4,
          tier: "age_based",
          amount_cents: 3000,
          min_age: 12,
          max_age: 18,
        }),
        feeRow({
          id: 5,
          tier: "titled_players",
          amount_cents: 1000,
          titles: ["GM", "IM"],
        }),
      ],
    });
    for (const text of [
      "OKU",
      "Under 12",
      "Age 12–17",
      "Titled Players",
      "GM, IM",
    ]) {
      expect(html).toContain(text);
    }
  });

  // The fee table, not the sidebar: the part of the page after its heading.
  const feeTable = (html: string) => {
    const start = html.indexOf("Entry Fees");
    return html.slice(start, html.indexOf("</table>", start));
  };

  it("lists fees from lowest to highest (#353)", () => {
    const html = feeTable(
      render({
        entry_fees: [
          feeRow(),
          feeRow({
            id: 2,
            tier: "titled_players",
            amount_cents: 4500,
            titles: ["FM"],
          }),
          feeRow({ id: 3, tier: "age_based", amount_cents: 2000, max_age: 18 }),
          feeRow({ id: 4, tier: "oku", amount_cents: 3500 }),
        ],
      }),
    );
    const order = ["RM20.00", "RM35.00", "RM45.00", "RM50.00"].map((p) => html.indexOf(p));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

// ── Register card price ───────────────────────────────────────

describe("register card price", () => {
  // The card is the aside; the price is its first figure.
  const card = (html: string) => html.slice(html.indexOf("Register for this tournament"));

  // The Selangor case from #258.
  const selangor = {
    entry_fees: [
      feeRow({
        amount_cents: 4000,
        early_bird_until: "2026-05-01T00:00:00Z",
        early_bird_discount_cents: 800,
      }),
      feeRow({ id: 2, tier: "age_based", amount_cents: 2400, max_age: 12 }),
    ],
  };

  it("leads with an early bird while it's open", () => {
    const html = card(render(selangor));
    expect(html).toContain("RM32.00");
    expect(html).toContain("Early bird until");
  });

  it("leads with the standard fee once the early bird has ended (#258)", () => {
    const html = card(render(selangor, false, null, false, null, "2026-06-01T00:00:00.000Z"));
    expect(html).toContain("RM40.00");
    expect(html).not.toContain("RM32.00");
    expect(html).not.toContain("Early bird");
  });

  it("never leads with a tier only some players qualify for, but mentions it", () => {
    const html = card(render(selangor, false, null, false, null, "2026-06-01T00:00:00.000Z"));
    expect(html.indexOf("RM40.00")).toBeLessThan(html.indexOf("RM24.00"));
    expect(html).toContain("From RM24.00 for eligible players");
  });

  it("says when eligible players enter free", () => {
    const html = card(
      render({
        entry_fees: [
          feeRow({ amount_cents: 3000 }),
          feeRow({
            id: 2,
            tier: "titled_players",
            amount_cents: 0,
            titles: ["GM"],
          }),
        ],
      }),
    );
    expect(html).toContain("RM30.00");
    expect(html).toContain("Free entry for eligible players");
  });

  it("shows Free for a free tournament", () => {
    const html = card(render({ entry_fees: [feeRow({ amount_cents: 0 })] }));
    expect(html).toContain("Free");
    expect(html).not.toContain("eligible players");
  });
});

// ── Prizes section ────────────────────────────────────────────

describe("prizes section", () => {
  const special = (name: string, prize = {}) =>
    prizeCategory({
      id: name,
      name,
      sort_order: 5,
      prizes: [prizeRow({ id: `${name}-p`, placement: null, ...prize })],
    });

  it("renders prizes section when prizes are present", () => {
    const html = render();
    expect(html).toContain("Prizes");
    expect(html).toContain("1st");
    expect(html).toContain("RM3,000");
  });

  it("renders prize category headers", () => {
    const html = render();
    expect(html).toContain("Open");
  });

  it("hides prizes section when there are no prizes", () => {
    const html = render({ prizes: [] });
    expect(html).not.toContain("Prizes");
  });

  it("renders multiple categories when provided", () => {
    const html = render({
      prizes: [
        prizeCategory(),
        prizeCategory({
          id: "u12",
          name: "Under-12",
          sort_order: 1,
          prizes: [prizeRow({ id: "u12-1", cash_cents: 50000 })],
        }),
      ],
    });
    expect(html).toContain("Open");
    expect(html).toContain("Under-12");
    expect(html).toContain("RM500");
  });

  it("says that an OKU prize needs an approved card, and where to upload one", () => {
    const html = render({
      prizes: [prizeCategory(), { ...special("Best OKU"), is_oku: true }],
    });
    expect(html).toContain("Best OKU is an OKU prize.");
    expect(html).toContain('href="/settings"');
  });

  it("doesn't take a category for an OKU prize because of its name", () => {
    const html = render({ prizes: [prizeCategory(), special("OKU")] });
    expect(html).not.toContain("OKU prize");
  });

  it("renders special prizes alongside categories", () => {
    const html = render({
      prizes: [
        prizeCategory(),
        special("Best Under-1500", { cash_cents: 20000 }),
        special("Best Female Player", { cash_cents: 25000 }),
      ],
    });
    expect(html).toContain("Special");
    expect(html).toContain("Best Under-1500");
    expect(html).toContain("RM200");
    expect(html).toContain("Best Female Player");
    expect(html).toContain("RM250");
  });

  it("renders the prizes section when there are special prizes but no categories", () => {
    const html = render({ prizes: [special("Best Veteran", { cash_cents: 15000 })] });
    expect(html).toContain("Prizes");
    expect(html).toContain("Best Veteran");
    expect(html).toContain("RM150");
  });

  it("shows items and a description beside or instead of cash", () => {
    const html = render({
      prizes: [
        prizeCategory({
          prizes: [
            prizeRow({ id: "a", placement: 1, items: ["trophy"] }),
            prizeRow({
              id: "b",
              placement: 2,
              cash_cents: null,
              items: ["medal", "other"],
              description: "A chess clock",
            }),
          ],
        }),
      ],
    });
    expect(html).toContain("RM300.00 · Trophy");
    expect(html).toContain("Medal · A chess clock");
    expect(html).not.toContain("Free");
  });

  it("leaves the Special heading out when there are no special prizes", () => {
    const html = render();
    expect(html).toContain("Open");
    expect(html).not.toContain("Special");
  });
});

// ── Restrictions section ──────────────────────────────────────

describe("restrictions section", () => {
  it.each([
    [{ min_age: 50 }, "50+ years", "31 Dec 1976 or earlier"],
    [{ max_age: 12 }, "Under 12 years", "1 Jan 2015 or later"],
    [
      { min_age: 8, max_age: 12 },
      "8 – 11 years",
      "1 Jan 2015 – 31 Dec 2018",
    ],
  ])("says who may enter by birth date for %o (#1277)", (ages, years, born) => {
    const html = render({ restrictions: ages, age_cutoff: "december_31" });
    expect(html).toContain(years);
    expect(html).toContain(born);
  });

  it("renders restrictions section when restrictions are present", () => {
    const html = render({ restrictions: { max_rating: 2200 } });
    expect(html).toContain("2200");
  });

  it("hides restrictions section when restrictions are null", () => {
    const html = render({ restrictions: null });
    // Section header should not appear when no restrictions
    expect(html).not.toContain("Restrictions");
  });

  it("shows 'Open to All' badge when restrictions are null", () => {
    const html = render({ restrictions: null });
    expect(html).toContain("Open to All");
  });

  it("renders the max rating when set", () => {
    const html = render({ restrictions: { max_rating: 2200 } });
    expect(html).toContain("2200");
  });

  it("renders max age restriction when set", () => {
    const html = render({
      restrictions: {
        max_rating: null,
        min_age: null,
        max_age: 18,
      },
    });
    expect(html).toContain("Under 18 years");
  });

  it("renders gender restriction and hides 'Open to All' badge", () => {
    const html = render({ restrictions: { gender: "female" } });
    expect(html).toContain("Female");
    expect(html).not.toContain("Open to All");
  });

  it("renders nationality restriction resolved to a country name", () => {
    const html = render({ restrictions: { nationality: "MY" } });
    expect(html).toContain("Malaysia");
    expect(html).not.toContain("Open to All");
  });

  it("renders titles restriction", () => {
    const html = render({
      restrictions: { titles: ["GM", "IM"] },
    });
    expect(html).toContain("GM, IM");
    expect(html).not.toContain("Open to All");
  });
});

// ── Description section ───────────────────────────────────────

describe("description section", () => {
  it("renders description when present", () => {
    const html = render();
    expect(html).toContain("Annual rapid chess championship in Kuala Lumpur.");
  });

  it("hides description section when description is null", () => {
    const html = render({ description: null });
    expect(html).not.toContain("Annual rapid chess championship");
  });
});

// ── Organizer section ─────────────────────────────────────────

describe("organizer section", () => {
  it("renders organizer description when present", () => {
    const html = render();
    expect(html).toContain("Premier chess organization in KL.");
  });

  it("renders organizer email", () => {
    const html = render();
    expect(html).toContain("info@klchess.org");
  });

  it("renders organizer phone when present", () => {
    const html = render();
    expect(html).toContain("+60123456789");
  });

  it("omits phone when not present", () => {
    const html = render({
      organization: { ...base.organization!, phone: null },
    });
    expect(html).not.toContain("+60123456789");
  });

  it("hides organizer section when organizer is null", () => {
    const html = render({ organization: null });
    expect(html).not.toContain("info@klchess.org");
  });

  it("renders organizer links when present as array", () => {
    const html = render();
    expect(html).toContain("Website");
  });
});

// ── Register card (sidebar) ───────────────────────────────────

describe("register card", () => {
  it("shows the lowest applicable fee in the register card", () => {
    const html = render();
    // Early Bird at RM35 is lower than standard RM50
    expect(html).toContain("RM35");
  });

  it("shows spots remaining", () => {
    const html = render({ max_participants: 120, current_participants: 78 });
    expect(html).toContain("42");
  });

  it("shows full status when no spots remain", () => {
    const html = render(
      { max_participants: 100, current_participants: 100 },
      true,
    );
    expect(html).toContain("Full Capacity");
  });

  it("applies low-spots colour class when spots ratio is at or below 20%", () => {
    // 4 spots left out of 100 → 4% ≤ 20%, not full
    const html = render({ max_participants: 100, current_participants: 96 });
    expect(html).toContain("text-amber-400");
  });

  it("shows registration deadline", () => {
    const html = render();
    expect(html).toContain("28 Dec");
  });
});

// ── CTA button auth states ────────────────────────────────────

describe("CTA button auth states", () => {
  it("shows 'Register Now' when authenticated and spots available", () => {
    const html = render({}, true);
    expect(html).toContain("Register Now");
  });

  it("shows 'Sign In to Register' when not authenticated and spots available", () => {
    const html = render({}, false);
    expect(html).toContain("Sign In to Register");
  });

  it("links a signed-out player to sign in and back to registration", () => {
    const html = render({}, false);
    expect(html).toContain(
      'href="/auth/login?redirectTo=%2Ftournaments%2Fkl-open-rapid-2026%2Fregister&amp;message=login-required"',
    );
    expect(html).not.toContain("disabled");
  });

  it("hides decorative symbols and names the register card as a heading", () => {
    const html = render({}, false);
    expect(html).toContain('<span aria-hidden="true">✉</span>');
    expect(html).toContain('<span aria-hidden="true">↗</span>');
    expect(html).toContain(
      '<span class="sr-only"> (opens in a new tab)</span>',
    );
    expect(html).toContain('<span aria-hidden="true">⏰ </span>');
    expect(html).toMatch(/<h2[^>]*>Register for this tournament<\/h2>/);
  });

  it("shows 'Full Capacity' and disables button for authenticated when no spots remain", () => {
    const htmlAuth = render(
      { max_participants: 100, current_participants: 100 },
      true,
    );
    expect(htmlAuth).toContain("Full Capacity");
    expect(htmlAuth).toContain("disabled");
  });

  it("shows 'Full Capacity' over 'Sign In to Register' for unauthenticated users when no spots remain", () => {
    const htmlNoAuth = render(
      { max_participants: 100, current_participants: 100 },
      false,
    );
    expect(htmlNoAuth).toContain("Full Capacity");
    expect(htmlNoAuth).not.toContain("Sign In to Register");
    expect(htmlNoAuth).toContain("disabled");
  });

  it("shows 'Registration Closed' when deadline has passed", () => {
    const pastDeadline = new Date(Date.parse(NOW) - 1000).toISOString();
    const html = render({ registration_deadline: pastDeadline }, true);
    expect(html).toContain("Registration Closed");
    expect(html).toContain("disabled");
  });

  it("shows 'Registration Closed' for unauthenticated users when deadline has passed", () => {
    const pastDeadline = new Date(Date.parse(NOW) - 1000).toISOString();
    const html = render({ registration_deadline: pastDeadline }, false);
    expect(html).toContain("Registration Closed");
    expect(html).not.toContain("Sign In to Register");
    expect(html).toContain("disabled");
  });

  it("shows 'Registered' when authenticated user is confirmed", () => {
    const html = render({}, true, "confirmed");
    expect(html).toContain("Registered");
    expect(html).toContain("disabled");
  });

  it("shows 'Complete Payment' when the user has a pending_payment registration", () => {
    const html = render({}, true, "pending_payment");
    expect(html).toContain("Complete Payment");
    expect(html).not.toContain("Registered");
  });

  it("shows 'Register Now' when the user's previous payment failed", () => {
    const html = render({}, true, "cancelled");
    expect(html).toContain("Register Now");
  });

  it("shows 'Registration Closed' over 'Full Capacity' when deadline passed and tournament is full", () => {
    const pastDeadline = new Date(Date.parse(NOW) - 1000).toISOString();
    const html = render(
      {
        max_participants: 100,
        current_participants: 100,
        registration_deadline: pastDeadline,
      },
      true,
    );
    expect(html).toContain("Registration Closed");
    expect(html).not.toContain("Full Capacity");
  });

  it("shows 'Registered' over 'Registration Closed' when user is confirmed and deadline passed", () => {
    const pastDeadline = new Date(Date.parse(NOW) - 1000).toISOString();
    const html = render(
      { registration_deadline: pastDeadline },
      true,
      "confirmed",
    );
    expect(html).toContain("Registered");
    expect(html).not.toContain("Registration Closed");
  });

  it("shows 'Registered' over 'Full Capacity' when user is confirmed and tournament is full", () => {
    const html = render(
      { max_participants: 100, current_participants: 100 },
      true,
      "confirmed",
    );
    expect(html).toContain("Registered");
    expect(html).not.toContain("Full Capacity");
  });
});

describe("registration paused", () => {
  const paused = { registration_paused: true };

  it.each([
    ["a signed-in player", true, null],
    ["a visitor", false, null],
    ["a player whose payment failed", true, "cancelled"],
  ])("tells %s, and offers no way to register", (_who, signedIn, status) => {
    const html = render(paused, signedIn, status);
    expect(html).toContain("Registration is paused");
    expect(html).not.toMatch(/Register Now|Sign In to Register|cancell/i);
  });

  it("still lets a player finish a payment they started", () => {
    const html = render(paused, true, "pending_payment");
    expect(html).toContain("Complete Payment");
  });

  it("shows 'Registered' to a confirmed player", () => {
    const html = render(paused, true, "confirmed");
    expect(html).toContain(">Registered<");
    expect(html).not.toContain("Registration is paused");
  });

  it("shows 'Registration Closed' once registration has closed", () => {
    const html = render(
      { ...paused, registration_closed_at: "2026-03-01T00:00:00Z" },
      true,
    );
    expect(html).toContain("Registration Closed");
  });
});

describe("registering a dependent (#774)", () => {
  function renderGuardian(
    overrides: Partial<TournamentDetailType> = {},
    dependentToRegisterId: string | null = "dep-1",
  ): string {
    return renderToStaticMarkup(
      <TournamentDetail
        tournament={{ ...base, ...overrides }}
        isAuthenticated
        registrationStatus="confirmed"
        dependentToRegisterId={dependentToRegisterId}
        canViewStartingRank={false}
        startingRank={null}
        now={NOW}
      />,
    );
  }

  it("lets a registered guardian register a dependent who isn't yet", () => {
    const html = renderGuardian();
    expect(html).toContain("You&#x27;re registered for this tournament.");
    expect(html).toContain("Register a Dependent");
    expect(html).toContain(
      `href="/tournaments/${base.slug}/register?participant=dep-1"`,
    );
    expect(html).not.toContain(">Registered<");
  });

  it("shows 'Registered' when every dependent is registered too", () => {
    const html = renderGuardian({}, null);
    expect(html).toContain(">Registered<");
    expect(html).not.toContain("Register a Dependent");
  });

  it("shows 'Registered' while registration is paused", () => {
    const html = renderGuardian({ registration_paused: true });
    expect(html).toContain(">Registered<");
    expect(html).not.toContain("Register a Dependent");
  });

  it("shows 'Registered' once registration has closed", () => {
    const pastDeadline = new Date(Date.parse(NOW) - 1000).toISOString();
    const html = renderGuardian({ registration_deadline: pastDeadline });
    expect(html).toContain(">Registered<");
    expect(html).not.toContain("Register a Dependent");
  });

  it("shows 'Registered' when the tournament is full", () => {
    const html = renderGuardian({
      max_participants: 100,
      current_participants: 100,
    });
    expect(html).toContain(">Registered<");
    expect(html).not.toContain("Register a Dependent");
  });
});

describe("a player refunded after a date change (#1332)", () => {
  const refunded =
    "Your entry was refunded after the date change, so you can&#x27;t register for this tournament again.";

  function renderRefunded(
    overrides: Partial<TournamentDetailType> = {},
    dependentToRegisterId: string | null = null,
  ): string {
    return renderToStaticMarkup(
      <TournamentDetail
        tournament={{ ...base, ...overrides }}
        isAuthenticated
        registrationStatus="withdrawn"
        dependentToRegisterId={dependentToRegisterId}
        canViewStartingRank={false}
        startingRank={null}
        now={NOW}
      />,
    );
  }

  it("says why they can't register, with no link to the form", () => {
    const html = renderRefunded();
    expect(html).toContain(refunded);
    expect(html).not.toContain(`/tournaments/${base.slug}/register`);
  });

  it("still offers a dependent who can register", () => {
    const html = renderRefunded({}, "dep-1");
    expect(html).toContain(refunded);
    expect(html).not.toContain("You&#x27;re registered for this tournament.");
    expect(html).toContain(
      `href="/tournaments/${base.slug}/register?participant=dep-1"`,
    );
  });

  it("shows 'Full Capacity' when the tournament is full", () => {
    const html = renderRefunded(
      { max_participants: 100, current_participants: 100 },
      "dep-1",
    );
    expect(html).toContain("Full Capacity");
    expect(html).not.toContain("Register a Dependent");
  });
});

// ── Starting rank tab visibility ──────────────────────────────
// StartingRankTab display logic is tested in StartingRankTab.test.tsx.
// Here we only verify it renders without error under various prop combinations.

describe("starting rank tab integration", () => {
  it("renders without error when startingRank is null", () => {
    const html = render({}, false, null, false, null);
    expect(html).toContain("Starting Rank");
  });

  it("renders without error when startingRank is an empty array", () => {
    const html = render({}, true, "confirmed", true, []);
    expect(html).toContain("Starting Rank");
  });

  it("renders without error when startingRank has players", () => {
    const html = render({}, true, "confirmed", true, samplePlayers);
    expect(html).toContain("Starting Rank");
  });
});

describe("schedule", () => {
  it("is left out when the organizer hasn't added one", () => {
    expect(render()).not.toContain(">Schedule<");
    expect(render({ schedule: [] })).not.toContain(">Schedule<");
  });

  it("lists the items at the venue's clock", () => {
    const html = render({
      schedule: [
        { title: "Round 1", starts_at: "2026-05-10T09:00:00", ends_at: "2026-05-10T13:00:00" },
      ],
    });
    expect(html).toContain(">Schedule<");
    expect(html).toContain("Round 1");
    expect(html).toContain("9:00 am – 1:00 pm");
  });
});
