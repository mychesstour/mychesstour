// @vitest-environment jsdom
import React from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";
import type { TournamentDetail } from "@/app/[locale]/tournaments/[slug]/types";
import type { PlayerProfile } from "../../types";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// ---------------------------------------------------------------------------
// Fix "now" so age calculations are deterministic (2026-05-12)
// ---------------------------------------------------------------------------

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-05-12T00:00:00.000Z"));
});

afterAll(() => {
  vi.useRealTimers();
});

import RegisterForm, { type UnavailableReason } from "../RegisterForm";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TOURNAMENT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function makeTournament(
  additional?: TournamentDetail["entry_fees"]["additional"],
): TournamentDetail {
  return {
    id: TOURNAMENT_ID,
    slug: "test-open-2026",
    name: "Test Open 2026",
    venue: { name: "Chess Club", state: "Selangor" },
    timezone: "Asia/Kuala_Lumpur",
    start_date: "2026-07-01",
    end_date: "2026-07-02",
    registration_deadline: "2026-06-30",
    format: { type: "swiss", system: "swiss", rounds: 7 },
    is_fide_rated: false,
    is_national_rated: false,
    entry_fees: {
      standard: { entry_fee_id: 1, amount_cents: 3000 },
      additional,
    },
    max_participants: 100,
    current_participants: 0,
    status: "published",
    organization: null,
  };
}

// Profiles — ages computed relative to the frozen date 2026-05-12
const MALE_PROFILE: PlayerProfile = {
  gender: "male",
  oku_verified: null,
  date_of_birth: "1990-01-01", // age 36
  title: null,
  fide_standard_rating: null,
  fide_rapid_rating: null,
  fide_blitz_rating: null,
  national_rating: null,
  fide_id: null,
  national_rating_id: null,
  nationality: null,
};
const FEMALE_PROFILE: PlayerProfile = {
  gender: "female",
  oku_verified: null,
  date_of_birth: "1990-01-01",
  title: null,
  fide_standard_rating: null,
  fide_rapid_rating: null,
  fide_blitz_rating: null,
  national_rating: null,
  fide_id: null,
  national_rating_id: null,
  nationality: null,
};
const OKU_PROFILE: PlayerProfile = {
  gender: "male",
  oku_verified: true,
  date_of_birth: "1990-01-01",
  title: null,
  fide_standard_rating: null,
  fide_rapid_rating: null,
  fide_blitz_rating: null,
  national_rating: null,
  fide_id: null,
  national_rating_id: null,
  nationality: null,
};
const GM_PROFILE: PlayerProfile = {
  gender: "male",
  oku_verified: null,
  date_of_birth: "1990-01-01",
  title: "GM",
  fide_standard_rating: null,
  fide_rapid_rating: null,
  fide_blitz_rating: null,
  national_rating: null,
  fide_id: null,
  national_rating_id: null,
  nationality: null,
};
// Age 10 on 2026-05-12 (born 2016-01-01 → 10 years old)
const YOUNG_PROFILE: PlayerProfile = {
  gender: "male",
  oku_verified: null,
  date_of_birth: "2016-01-01",
  title: null,
  fide_standard_rating: null,
  fide_rapid_rating: null,
  fide_blitz_rating: null,
  national_rating: null,
  fide_id: null,
  national_rating_id: null,
  nationality: null,
};
// Age 36 — reuse MALE_PROFILE
const ADULT_PROFILE = MALE_PROFILE;
// No DOB
const NO_DOB_PROFILE: PlayerProfile = {
  gender: "male",
  oku_verified: null,
  date_of_birth: null,
  title: null,
  fide_standard_rating: null,
  fide_rapid_rating: null,
  fide_blitz_rating: null,
  national_rating: null,
  fide_id: null,
  national_rating_id: null,
  nationality: null,
};

const REGISTRATION_ID = "reg-00000001";

function makeSuccessFetch() {
  return {
    ok: true,
    json: vi.fn().mockResolvedValue({
      data: { items: [{ registration_id: REGISTRATION_ID }] },
    }),
  };
}

function makeErrorFetch(message: string) {
  return {
    ok: false,
    json: vi.fn().mockResolvedValue({ error: { message } }),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function selectEl(container: HTMLElement) {
  return container.querySelector("select") as HTMLSelectElement;
}

function optionValues(container: HTMLElement) {
  return Array.from(selectEl(container).options).map((o) => o.value);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("RegisterForm", () => {
  // --- Rendering ------------------------------------------------------------

  describe("rendering", () => {
    it("renders a dropdown select element", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(selectEl(container)).toBeTruthy();
    });

    it("renders the tournament name in the heading", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(screen.getByText(/Test Open 2026/)).toBeDefined();
    });

    it("renders the Confirm & Pay submit button", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(
        screen.getByRole("button", { name: "Confirm & Pay" }),
      ).toBeDefined();
    });
  });

  // --- Default selection / cheapest eligible --------------------------------

  describe("default selection", () => {
    it("selects standard when there are no additional tiers", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("standard");
    });

    it("selects the cheapest eligible tier, not standard, when a cheaper tier exists", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "early_bird", amount_cents: 2000 },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("early_bird");
    });

    it("skips ineligible tiers when choosing the default", () => {
      // women tier is cheaper but ineligible for male profile; standard wins
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1500,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("standard");
    });

    it("selects the cheapest among multiple eligible tiers", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "early_bird", amount_cents: 2500 },
            {
              entry_fee_id: 2,
              type: "youth",
              amount_cents: 2000,
              age_min: 10,
              age_max: 20,
            },
          ])}
          userId="u1"
          playerProfile={YOUNG_PROFILE} // age 10 — eligible for youth tier
        />,
      );
      expect(selectEl(container).value).toBe("youth");
    });
  });

  // --- Sort order -----------------------------------------------------------

  describe("sort order", () => {
    it("places eligible tiers before ineligible tiers", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
            { entry_fee_id: 2, type: "early_bird", amount_cents: 2400 },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const values = optionValues(container);
      const earlyIdx = values.indexOf("early_bird");
      const womenIdx = values.indexOf("women");
      expect(earlyIdx).toBeLessThan(womenIdx);
    });

    it("sorts eligible tiers cheapest to most expensive", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "early_bird", amount_cents: 2400 },
            {
              entry_fee_id: 2,
              type: "junior",
              amount_cents: 1500,
              age_min: 5,
              age_max: 12,
            },
          ])}
          userId="u1"
          // adult male — only standard and early_bird are eligible
          playerProfile={ADULT_PROFILE}
        />,
      );
      const values = optionValues(container);
      // eligible: early_bird (2400) < standard (3000); junior is ineligible (age 36 > 12)
      expect(values.indexOf("early_bird")).toBeLessThan(
        values.indexOf("standard"),
      );
      expect(values.indexOf("standard")).toBeLessThan(values.indexOf("junior"));
    });

    it("sorts ineligible tiers cheapest to most expensive within their group", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "oku", amount_cents: 1000, oku: true },
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE} // ineligible for both oku and women
        />,
      );
      const values = optionValues(container);
      // both oku (1000) and women (1800) ineligible; oku should come first
      expect(values.indexOf("oku")).toBeLessThan(values.indexOf("women"));
    });

    it("marks eligible options as not disabled", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const stdOption = Array.from(selectEl(container).options).find(
        (o) => o.value === "standard",
      );
      expect(stdOption?.disabled).toBe(false);
    });

    it("marks ineligible options as disabled", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const womenOption = Array.from(selectEl(container).options).find(
        (o) => o.value === "women",
      );
      expect(womenOption?.disabled).toBe(true);
    });

    it("labels ineligible non-expired options with (Ineligible)", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const womenOption = Array.from(selectEl(container).options).find(
        (o) => o.value === "women",
      );
      expect(womenOption?.text).toContain("(Ineligible)");
    });

    it("labels expired options with (Expired)", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "early_bird",
              amount_cents: 2000,
              valid_until: "2025-01-01",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const option = Array.from(selectEl(container).options).find(
        (o) => o.value === "early_bird",
      );
      expect(option?.text).toContain("(Expired)");
    });
  });

  // --- Eligibility: gender --------------------------------------------------

  describe("eligibility — gender", () => {
    beforeEach(() => {
      mockFetch.mockResolvedValue(makeSuccessFetch());
    });

    it("shows an error when a female-only tier is selected by a non-female player", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "women" } });
      });
      expect(
        screen.getByText("This fee is for female players only."),
      ).toBeDefined();
    });

    it("shows no error when a female-only tier is selected by a female player", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={FEMALE_PROFILE}
        />,
      );
      // women tier should be the cheapest eligible → selected by default
      expect(selectEl(container).value).toBe("women");
      expect(
        screen.queryByText("This fee is for female players only."),
      ).toBeNull();
    });

    it("prompts to complete gender when a female-only tier is selected with no gender set", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={null}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "women" } });
      });
      expect(
        screen.getByText("A few details are needed for this tournament"),
      ).toBeDefined();
      expect(screen.getByText("Gender")).toBeDefined();
    });
  });

  // --- Eligibility: OKU -----------------------------------------------------

  describe("eligibility — OKU", () => {
    it("shows an error when an OKU tier is selected by a non-OKU player", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "oku", amount_cents: 1500, oku: true },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "oku" } });
      });
      expect(
        screen.getByText(
          "This fee is for verified OKU players only — get verified in Settings.",
        ),
      ).toBeDefined();
    });

    it("shows no error when an OKU tier is selected by an OKU player", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "oku", amount_cents: 1500, oku: true },
          ])}
          userId="u1"
          playerProfile={OKU_PROFILE}
        />,
      );
      // oku tier is cheapest eligible for OKU player
      expect(selectEl(container).value).toBe("oku");
      expect(
        screen.queryByText(
          "This fee is for verified OKU players only — get verified in Settings.",
        ),
      ).toBeNull();
    });

    it("shows the OKU-only error (no prompt) for an OKU tier when profile is null", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "oku", amount_cents: 1500, oku: true },
          ])}
          userId="u1"
          playerProfile={null}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "oku" } });
      });
      // OKU is not self-serviceable, so it stays a hard block — no prompt.
      expect(
        screen.getByText(
          "This fee is for verified OKU players only — get verified in Settings.",
        ),
      ).toBeDefined();
      expect(
        screen.queryByText("A few details are needed for this tournament"),
      ).toBeNull();
    });
  });

  // --- Eligibility: titles --------------------------------------------------

  describe("eligibility — titled players", () => {
    it("shows an error when a titled tier is selected by an untitled player", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "titled",
              amount_cents: 1000,
              titles: ["GM", "IM"],
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "titled" } });
      });
      expect(
        screen.getByText("This fee is for titled players only (GM, IM)."),
      ).toBeDefined();
    });

    it("shows no error when a titled tier is selected by a matching titled player", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "titled",
              amount_cents: 1000,
              titles: ["GM", "IM"],
            },
          ])}
          userId="u1"
          playerProfile={GM_PROFILE}
        />,
      );
      // titled tier is cheapest eligible
      expect(selectEl(container).value).toBe("titled");
      expect(screen.queryByText(/titled players only/)).toBeNull();
    });

    it("shows the titled-only error (no prompt) for a titled tier when profile is null", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "titled",
              amount_cents: 1000,
              titles: ["GM"],
            },
          ])}
          userId="u1"
          playerProfile={null}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "titled" } });
      });
      // Title is admin-set, not self-serviceable — stays a hard block.
      expect(
        screen.getByText("This fee is for titled players only (GM)."),
      ).toBeDefined();
      expect(
        screen.queryByText("A few details are needed for this tournament"),
      ).toBeNull();
    });
  });

  // --- Eligibility: age -----------------------------------------------------

  describe("eligibility — age", () => {
    it("shows an error when the player is too young for the minimum age", async () => {
      // YOUNG_PROFILE DOB 2016-01-01 → age 10 on the 2026-07-01 start; age_min=18 fails
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "adult", amount_cents: 2000, age_min: 18 },
          ])}
          userId="u1"
          playerProfile={YOUNG_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "adult" } });
      });
      expect(
        screen.getByText(
          "You must be at least 18 years old on the tournament start date for this tier.",
        ),
      ).toBeDefined();
    });

    it("shows an error when the player is too old for the maximum age", async () => {
      // ADULT_PROFILE DOB 1990-01-01 → turned 12 long before the start; age_max=12 fails
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "junior",
              amount_cents: 2000,
              age_max: 12,
            },
          ])}
          userId="u1"
          playerProfile={ADULT_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "junior" } });
      });
      expect(
        screen.getByText(
          "You must not turn 12 before the tournament start date for this tier.",
        ),
      ).toBeDefined();
    });

    it("shows no error when the player age is within the allowed range", () => {
      // YOUNG_PROFILE age 10; age_min=5, age_max=15 → eligible
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "junior",
              amount_cents: 1500,
              age_min: 5,
              age_max: 15,
            },
          ])}
          userId="u1"
          playerProfile={YOUNG_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("junior");
      expect(screen.queryByText(/years old/)).toBeNull();
    });

    it("rejects a 12y5m player for an age_max 12 tier, judged at the start date (regression)", async () => {
      // start_date 2026-07-01. Born 2014-02-01 → 12 years 5 months on the start
      // date → already turned 12 → ineligible for an "under 12" tier, even though
      // registration happens earlier (frozen 2026-05-12).
      const profile: PlayerProfile = {
        ...YOUNG_PROFILE,
        date_of_birth: "2014-02-01",
      };
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "junior",
              amount_cents: 1500,
              age_max: 12,
            },
          ])}
          userId="u1"
          playerProfile={profile}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "junior" } });
      });
      expect(
        screen.getByText(
          "You must not turn 12 before the tournament start date for this tier.",
        ),
      ).toBeDefined();
    });

    it("admits a player who turns the cap age exactly on the start date (boundary)", () => {
      // Born 2014-07-01 → turns 12 exactly on the 2026-07-01 start date → eligible.
      const profile: PlayerProfile = {
        ...YOUNG_PROFILE,
        date_of_birth: "2014-07-01",
      };
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "junior",
              amount_cents: 1500,
              age_max: 12,
            },
          ])}
          userId="u1"
          playerProfile={profile}
        />,
      );
      expect(selectEl(container).value).toBe("junior");
      expect(screen.queryByText(/tournament start date/)).toBeNull();
    });

    it("prompts for date of birth when it is null for an age-restricted tier", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "junior",
              amount_cents: 1500,
              age_max: 12,
            },
          ])}
          userId="u1"
          playerProfile={NO_DOB_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "junior" } });
      });
      expect(
        screen.getByText("A few details are needed for this tournament"),
      ).toBeDefined();
      expect(screen.getByText("Date of Birth")).toBeDefined();
    });
  });

  // --- Rating ---------------------------------------------------------------

  describe("eligibility — rating", () => {
    // makeTournament's format type is "swiss" and it is rated by neither
    // federation, so ratings resolve to the FIDE standard list, then the
    // national one (see resolvePlayerRating).
    const RATED_1600: PlayerProfile = {
      ...MALE_PROFILE,
      fide_standard_rating: 1600,
      fide_rapid_rating: null,
      fide_blitz_rating: null,
    };
    const UNRATED = MALE_PROFILE;
    const NATIONAL_1600: PlayerProfile = {
      ...MALE_PROFILE,
      national_rating: 1600,
    };

    it("shows an error when the player's rating is below the tier minimum", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "masters",
              amount_cents: 2000,
              rating_min: 1800,
            },
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "masters" } });
      });
      expect(
        screen.getByText("This fee requires a minimum rating of 1800."),
      ).toBeDefined();
    });

    it("shows an error when the player's rating exceeds the tier maximum", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "amateur",
              amount_cents: 2000,
              rating_max: 1500,
            },
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "amateur" } });
      });
      expect(
        screen.getByText(
          "Your rating exceeds the maximum for this fee (1500).",
        ),
      ).toBeDefined();
    });

    it("marks a rating-based tier the player misses as (Ineligible)", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "masters",
              amount_cents: 2000,
              rating_min: 1800,
            },
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      const option = Array.from(selectEl(container).options).find(
        (o) => o.value === "masters",
      );
      expect(option?.text).toContain("(Ineligible)");
      expect(option?.disabled).toBe(true);
    });

    it("keeps a tier the player's rating falls inside selectable", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "amateur",
              amount_cents: 2000,
              rating_min: 1500,
              rating_max: 1800,
            },
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      // Cheaper and eligible, so it sorts first and is selected by default.
      expect(selectEl(container).value).toBe("amateur");
      expect(screen.queryByText(/rating/i)).not.toBeNull();
      expect(screen.queryByText(/minimum rating/)).toBeNull();
    });

    it("blocks an unrated player from a tier with a rating floor", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "masters",
              amount_cents: 2000,
              rating_min: 1800,
            },
          ])}
          userId="u1"
          playerProfile={UNRATED}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "masters" } });
      });
      expect(
        screen.getByText(/no FIDE standard or national rating/),
      ).toBeDefined();
    });

    it("admits an unrated player to a tier that only caps the rating", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "amateur",
              amount_cents: 2000,
              rating_max: 1500,
            },
          ])}
          userId="u1"
          playerProfile={UNRATED}
        />,
      );
      expect(selectEl(container).value).toBe("amateur");
      expect(screen.queryByText(/exceeds the maximum/)).toBeNull();
    });

    it("describes the tier's rating range under the selector", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "amateur",
              amount_cents: 2000,
              rating_min: 1500,
              rating_max: 1800,
            },
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      expect(selectEl(container).value).toBe("amateur");
      expect(screen.getByText("rating 1500–1800")).toBeDefined();
    });

    it("ignores a national rating on a FIDE-rated tournament", async () => {
      // Nationally 1600 but no FIDE standard rating → unrated for a FIDE-rated
      // event, so a tier with a floor is out of reach.
      const { container } = render(
        <RegisterForm
          tournament={{
            ...makeTournament([
              {
                entry_fee_id: 2,
                type: "masters",
                amount_cents: 2000,
                rating_min: 1500,
              },
            ]),
            is_fide_rated: true,
          }}
          userId="u1"
          playerProfile={NATIONAL_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "masters" } });
      });
      expect(screen.getByText(/no FIDE standard rating/)).toBeDefined();
    });

    it("accepts a national rating when neither federation rates the event", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "masters",
              amount_cents: 2000,
              rating_min: 1500,
            },
          ])}
          userId="u1"
          playerProfile={NATIONAL_1600}
        />,
      );
      expect(selectEl(container).value).toBe("masters");
      expect(screen.queryByText(/rating/i)).not.toBeNull();
      expect(screen.queryByText(/no FIDE/)).toBeNull();
    });

    it("judges an MCF-rated tournament on the national rating", async () => {
      const { container } = render(
        <RegisterForm
          tournament={{
            ...makeTournament([
              {
                entry_fee_id: 2,
                type: "amateur",
                amount_cents: 2000,
                rating_max: 1500,
              },
            ]),
            is_national_rated: true,
          }}
          userId="u1"
          playerProfile={NATIONAL_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "amateur" } });
      });
      expect(
        screen.getByText(
          "Your rating exceeds the maximum for this fee (1500).",
        ),
      ).toBeDefined();
    });
  });

  // --- Submit behaviour -----------------------------------------------------

  describe("submit behaviour", () => {
    it("disables the submit button when there is an eligibility error", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "women" } });
      });
      const btn = screen.getByRole("button", {
        name: "Confirm & Pay",
      }) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
    });

    it("enables the submit button for an eligible tier", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const btn = screen.getByRole("button", {
        name: "Confirm & Pay",
      }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });

    it("shows the success state after a successful API response", async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      expect(screen.getByText("Registration Submitted")).toBeDefined();
      expect(screen.getAllByText(/pending/i).length).toBeGreaterThan(0);
    });

    it("shows the registration reference ID in the success state", async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      expect(screen.getByText(REGISTRATION_ID)).toBeDefined();
    });

    it("shows a generic error when an OK response names no registration", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: { items: [] } }),
      });
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      expect(
        screen.getByText("Registration failed. Please try again."),
      ).toBeDefined();
    });

    it("shows the API error message on a failed response", async () => {
      mockFetch.mockResolvedValueOnce(makeErrorFetch("Tournament is full"));
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      expect(screen.getByText("Tournament is full")).toBeDefined();
    });

    it("shows a generic error on API failure with no message", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: vi.fn().mockResolvedValue({}),
      });
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      expect(
        screen.getByText("Registration failed. Please try again."),
      ).toBeDefined();
    });

    it("shows a network error message when fetch throws", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network failure"));
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      expect(
        screen.getByText("A network error occurred. Please try again."),
      ).toBeDefined();
    });

    it("calls fetch with the chosen fee's entry_fee_id in the request body", async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "early_bird", amount_cents: 2000 },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      // early_bird is cheapest eligible → already selected
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.items).toEqual([{ entry_fee_id: 2 }]);
    });
  });

  // --- UI details -----------------------------------------------------------

  describe("UI details", () => {
    it("shows the subtitle for a tier that has restrictions when no eligibility error", () => {
      // Female player selects women tier — eligible, subtitle should show
      render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={FEMALE_PROFILE}
        />,
      );
      expect(screen.getByText(/female only/)).toBeDefined();
    });

    it("hides the subtitle when an eligibility error is displayed", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "women" } });
      });
      expect(screen.queryByText(/female only/)).toBeNull();
    });

    it("shows the cost summary section", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(screen.getByText("Summary")).toBeDefined();
      expect(screen.getByText("Total")).toBeDefined();
    });

    it("totals the entry fee with no fee added on top", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(screen.queryByText("Processing Fee")).toBeNull();
      expect(screen.getByText("Total").nextElementSibling?.textContent).toBe(
        "RM30.00",
      );
    });

    it("updates the summary entry fee when the selection changes", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            { entry_fee_id: 2, type: "early_bird", amount_cents: 2000 },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      // Switch to standard (3000 cents = RM30.00)
      await act(async () => {
        fireEvent.change(selectEl(container), {
          target: { value: "standard" },
        });
      });
      expect(screen.getAllByText("RM30.00").length).toBeGreaterThan(0);
    });
  });

  // --- Just-in-time profile completion --------------------------------------

  describe("just-in-time profile completion", () => {
    it("prompts for a FIDE ID on a FIDE-rated tournament when missing", () => {
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_fide_rated: true }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(
        screen.getByText("A few details are needed for this tournament"),
      ).toBeDefined();
      expect(screen.getByText("FIDE ID")).toBeDefined();
      // The submit button is replaced by the prompt until the field is filled.
      expect(
        screen.queryByRole("button", { name: "Confirm & Pay" }),
      ).toBeNull();
    });

    it("prompts for an MCF ID on an MCF-rated tournament when missing", () => {
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_national_rated: true }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(screen.getByText("MCF ID")).toBeDefined();
    });

    it("does not prompt when the required FIDE ID is already set", () => {
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_fide_rated: true }}
          userId="u1"
          playerProfile={{ ...MALE_PROFILE, fide_id: 5834567 }}
        />,
      );
      expect(
        screen.queryByText("A few details are needed for this tournament"),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Confirm & Pay" }),
      ).toBeDefined();
    });

    it("PATCHes the profile and unblocks Confirm & Pay after inline completion", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({ success: true }),
      });
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_fide_rated: true }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );

      await act(async () => {
        fireEvent.change(screen.getByPlaceholderText("e.g. 5834567"), {
          target: { value: "5834567" },
        });
      });
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Save & Continue" }),
        );
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "/api/v1/profile",
        expect.objectContaining({ method: "PATCH" }),
      );
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.fide_id).toBe(5834567);
      expect(
        screen.getByRole("button", { name: "Confirm & Pay" }),
      ).toBeDefined();
    });

    it("prompts for nationality on a nationality-restricted tournament when missing", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
          restrictions={{ nationality: "MY" }}
        />,
      );
      expect(
        screen.getByText("A few details are needed for this tournament"),
      ).toBeDefined();
      expect(screen.getByText("Nationality")).toBeDefined();
    });

    it("hard-blocks when the player's nationality does not match the restriction", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={{ ...MALE_PROFILE, nationality: "SG" }}
          restrictions={{ nationality: "MY" }}
        />,
      );
      expect(
        screen.getByText("This tournament is for Malaysia players only."),
      ).toBeDefined();
      expect(
        screen.queryByText("A few details are needed for this tournament"),
      ).toBeNull();
    });
  });

  describe("RegisterForm for a dependent", () => {
    const DEPENDENT = { id: "dep-1", firstName: "Aina", isSelf: false };

    it("names the player in the heading", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
          participant={DEPENDENT}
        />,
      );
      expect(screen.getByText("Register Aina — Test Open 2026")).toBeDefined();
    });

    it("sends the dependent as participant_id", async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
          participant={DEPENDENT}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toEqual({
        items: [{ entry_fee_id: 1, participant_id: "dep-1" }],
      });
    });

    it("sends no participant_id when registering yourself", async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      const { container } = render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
          participant={{ id: "u1", firstName: "You", isSelf: true }}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toEqual({ items: [{ entry_fee_id: 1 }] });
    });

    it("completes the dependent's profile, not the guardian's", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: {} }),
      });
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_fide_rated: true }}
          userId="u1"
          playerProfile={MALE_PROFILE}
          participant={DEPENDENT}
        />,
      );
      expect(
        screen.getByText(
          "A few of Aina's details are needed for this tournament",
        ),
      ).toBeDefined();

      await act(async () => {
        fireEvent.change(screen.getByPlaceholderText("e.g. 5834567"), {
          target: { value: "5834567" },
        });
      });
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Save & Continue" }),
        );
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "/api/v1/me/dependents/dep-1",
        expect.objectContaining({ method: "PATCH" }),
      );
    });
  });

  describe("accessibility", () => {
    it("labels the fee select and describes it with the tier note", async () => {
      render(
        <RegisterForm
          tournament={makeTournament([
            {
              entry_fee_id: 2,
              type: "women",
              amount_cents: 1800,
              gender: "female",
            },
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const select = screen.getByLabelText("Select Entry Fee");
      expect(select.tagName).toBe("SELECT");
      expect(select.getAttribute("aria-describedby")).toBe(
        "register-fee-tier-note",
      );

      await act(async () => {
        fireEvent.change(select, { target: { value: "women" } });
      });

      const note = document.getElementById("register-fee-tier-note")!;
      expect(note.getAttribute("aria-live")).toBe("polite");
      expect(note.textContent).toBe("This fee is for female players only.");
      expect(select.getAttribute("aria-invalid")).toBe("true");
    });

    it("explains the CHIP redirect before a paid checkout", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const button = screen.getByRole("button", { name: "Confirm & Pay" });
      expect(button.getAttribute("aria-describedby")).toBe(
        "register-payment-note",
      );
      expect(
        document.getElementById("register-payment-note")?.textContent,
      ).toMatch(/pay on CHIP, our payment provider/);
    });

    it("doesn't mention CHIP for a free entry", () => {
      render(
        <RegisterForm
          tournament={{
            ...makeTournament(),
            entry_fees: { standard: { entry_fee_id: 1, amount_cents: 0 } },
          }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(document.getElementById("register-payment-note")).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Confirm & Pay" })
          .getAttribute("aria-describedby"),
      ).toBeNull();
    });

    it("announces the redirect to CHIP", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({
          data: { checkout_url: "#chip-checkout" },
        }),
      });
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Confirm & Pay" }));
      });

      expect(screen.getByRole("status").textContent).toBe(
        "Taking you to CHIP to pay…",
      );
    });

    it("announces a checkout failure", async () => {
      mockFetch.mockResolvedValueOnce(makeErrorFetch("Tournament is full."));
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Confirm & Pay" }));
      });

      expect(screen.getByRole("alert").textContent).toBe("Tournament is full.");
    });

    it("moves focus to Confirm & Pay once the missing details are saved", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValue({ success: true }),
      });
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_fide_rated: true }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );

      await act(async () => {
        fireEvent.change(screen.getByLabelText("FIDE ID"), {
          target: { value: "5834567" },
        });
      });
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Save & Continue" }),
        );
      });

      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Confirm & Pay" }),
      );
    });

    it("moves focus to the pending registration when checkout returns one", async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Confirm & Pay" }));
      });

      expect(document.activeElement?.textContent).toContain(
        "Registration Submitted",
      );
    });
  });
});

describe("RegisterForm for several players", () => {
  const JUNIOR = [
    { entry_fee_id: 2, type: "junior", amount_cents: 1000, age_max: 12 },
  ] as TournamentDetail["entry_fees"]["additional"];

  function players(
    overrides: { liaUnavailable?: UnavailableReason | null } = {},
  ) {
    return [
      {
        id: "u1",
        firstName: "You",
        name: "Myself",
        isSelf: true,
        profile: MALE_PROFILE,
        unavailable: null,
      },
      {
        id: "kai",
        firstName: "Kai",
        name: "Kai Kid",
        isSelf: false,
        profile: YOUNG_PROFILE,
        unavailable: null,
      },
      {
        id: "lia",
        firstName: "Lia",
        name: "Lia Kid",
        isSelf: false,
        profile: YOUNG_PROFILE,
        unavailable: overrides.liaUnavailable ?? null,
      },
    ];
  }

  function renderCart(
    selected: string[] = ["u1", "kai"],
    overrides: { liaUnavailable?: UnavailableReason | null } = {},
  ) {
    return render(
      <RegisterForm
        tournament={makeTournament(JUNIOR)}
        userId="u1"
        players={players(overrides)}
        initialSelected={selected}
      />,
    );
  }

  it("lists who can play, with the ones who can't disabled", () => {
    renderCart(["u1"], { liaUnavailable: "confirmed" });
    expect(screen.getByRole("checkbox", { name: /Myself/ })).toHaveProperty(
      "checked",
      true,
    );
    expect(screen.getByRole("checkbox", { name: /Kai Kid/ })).toHaveProperty(
      "checked",
      false,
    );
    const lia = screen.getByRole("checkbox", { name: /Lia Kid/ });
    expect(lia).toHaveProperty("disabled", true);
    expect(screen.getByText("(already registered)")).toBeDefined();
  });

  it("adds up everyone ticked into one total", () => {
    renderCart();
    expect(screen.getByText("Myself — Standard")).toBeDefined();
    expect(screen.getByText("Kai Kid — Junior")).toBeDefined();
    expect(screen.getByText("RM40.00")).toBeDefined();
  });

  it("sends one checkout with every player and their tier", async () => {
    mockFetch.mockResolvedValueOnce(makeSuccessFetch());
    const { container } = renderCart();
    await act(async () => {
      fireEvent.submit(container.querySelector("form")!);
    });
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body).toEqual({
      items: [{ entry_fee_id: 1 }, { entry_fee_id: 2, participant_id: "kai" }],
    });
  });

  it("names each dependent in full on the pending registrations (#862)", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        data: {
          items: [
            { registration_id: "reg-u1", participant_id: "u1" },
            { registration_id: "reg-kai", participant_id: "kai" },
          ],
        },
      }),
    });
    const { container } = renderCart();
    await act(async () => {
      fireEvent.submit(container.querySelector("form")!);
    });
    expect(
      [...container.querySelectorAll(".session-val")]
        .map((el) => el.textContent)
        .filter((text) => text === "You" || text?.startsWith("Kai")),
    ).toEqual(["You", "Kai Kid"]);
  });

  it("drops a player when they're unticked", async () => {
    mockFetch.mockResolvedValueOnce(makeSuccessFetch());
    const { container } = renderCart(["u1", "kai", "lia"]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Lia Kid/ }));
    await act(async () => {
      fireEvent.submit(container.querySelector("form")!);
    });
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(
      body.items.map((i: { participant_id?: string }) => i.participant_id),
    ).toEqual([undefined, "kai"]);
  });

  it("lets an ineligible player be left out instead of dead-ending", () => {
    render(
      <RegisterForm
        tournament={makeTournament(JUNIOR)}
        userId="u1"
        players={players()}
        initialSelected={["u1", "kai"]}
        restrictions={{ max_age: 12 } as never}
      />,
    );
    const confirm = screen.getByRole("button", { name: "Confirm & Pay" });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.click(
      screen.getByRole("button", { name: "Leave yourself out and continue" }),
    );
    expect(screen.getByRole("checkbox", { name: /Myself/ })).toHaveProperty(
      "checked",
      false,
    );
    expect(
      screen.getByRole("button", { name: "Confirm & Pay" }),
    ).toHaveProperty("disabled", false);
  });

  it("shows the server's reason next to the player it's about", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: vi.fn().mockResolvedValue({
        error: {
          code: "CART_INVALID",
          message: "Some of these players can't be registered",
          items: [
            {
              participant_id: "kai",
              code: "ALREADY_REGISTERED",
              message: "Kai is already registered for this tournament",
            },
          ],
        },
      }),
    });
    const { container } = renderCart();
    await act(async () => {
      fireEvent.submit(container.querySelector("form")!);
    });
    expect(
      screen.getByText("Kai is already registered for this tournament"),
    ).toBeDefined();
    expect(
      screen.getByText("Some of these players can't be registered"),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Leave Kai out and continue" }),
    ).toBeDefined();
  });
});
