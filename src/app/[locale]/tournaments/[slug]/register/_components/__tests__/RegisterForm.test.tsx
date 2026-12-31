// @vitest-environment jsdom
import React from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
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
  within,
} from "@testing-library/react";
import type { TournamentDetail } from "@/app/[locale]/tournaments/[slug]/types";
import type { PlayerProfile } from "../../types";
import type { EntryFee } from "@/lib/tournaments/entry-fees";
import { feeRow } from "@/test/entry-fees";
import { prizeCategory } from "@/test/prizes";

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

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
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

function makeTournament(additional: EntryFee[] = []): TournamentDetail {
  return {
    id: TOURNAMENT_ID,
    slug: "test-open-2026",
    name: "Test Open 2026",
    venue: { name: "Chess Club", state: "Selangor", country: "MY" },
    timezone: "Asia/Kuala_Lumpur",
    start_date: "2026-07-01",
    end_date: "2026-07-02",
    registration_deadline: "2026-06-30",
    format: { type: "swiss", system: "swiss", rounds: 7 },
    is_fide_rated: false,
    is_national_rated: false,
    entry_fees: [feeRow({ amount_cents: 3000 }), ...additional],
    age_cutoff: "january_1",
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
  nationality: "MY",
  id_last4: "0001",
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
  nationality: "MY",
  id_last4: "0001",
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
  nationality: "MY",
  id_last4: "0001",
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
  nationality: "MY",
  id_last4: "0001",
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

    it("says that an OKU prize needs an approved card", () => {
      render(
        <RegisterForm
          tournament={{
            ...makeTournament(),
            prizes: [prizeCategory({ name: "Best OKU", is_oku: true })],
          }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(screen.getByText(/Best OKU is an OKU prize/)).toBeDefined();
      expect(
        screen
          .getByRole("link", { name: "Upload a card in Settings" })
          .getAttribute("href"),
      ).toBe("/settings");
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
      expect(selectEl(container).value).toBe("1");
    });

    it("selects the cheapest eligible tier, not standard, when a cheaper tier exists", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              max_rating: 3000,
              amount_cents: 2000,
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("2");
    });

    it("skips ineligible tiers when choosing the default", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1500,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("1");
    });

    it("selects the cheapest among multiple eligible tiers", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              max_rating: 3000,
              amount_cents: 2500,
            }),
            feeRow({
              id: 3,
              tier: "age_based",
              amount_cents: 2000,
              min_age: 10,
              max_age: 20,
            }),
          ])}
          userId="u1"
          playerProfile={YOUNG_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("3");
    });
  });

  // --- Sort order -----------------------------------------------------------

  describe("sort order", () => {
    it("places eligible tiers before ineligible tiers", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
            feeRow({
              id: 3,
              tier: "rating_based",
              max_rating: 3000,
              amount_cents: 2400,
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(optionValues(container)).toEqual(["3", "1", "2"]);
    });

    it("sorts eligible tiers cheapest to most expensive", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              max_rating: 3000,
              amount_cents: 2400,
            }),
            feeRow({
              id: 3,
              tier: "age_based",
              amount_cents: 1500,
              min_age: 5,
              max_age: 12,
            }),
          ])}
          userId="u1"
          playerProfile={ADULT_PROFILE}
        />,
      );
      expect(optionValues(container)).toEqual(["2", "1", "3"]);
    });

    it("sorts ineligible tiers cheapest to most expensive within their group", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1000,
              titles: ["WGM"],
            }),
            feeRow({
              id: 3,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(optionValues(container)).toEqual(["1", "2", "3"]);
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
        (o) => o.value === "1",
      );
      expect(stdOption?.disabled).toBe(false);
    });

    it("marks ineligible options as disabled", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const option = Array.from(selectEl(container).options).find(
        (o) => o.value === "2",
      );
      expect(option?.disabled).toBe(true);
    });

    it("labels ineligible options with (Ineligible)", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const option = Array.from(selectEl(container).options).find(
        (o) => o.value === "2",
      );
      expect(option?.text).toContain("(Ineligible)");
    });
  });

  // --- Eligibility: titles --------------------------------------------------

  describe("eligibility — titled players", () => {
    it("shows an error when a titled tier is selected by an untitled player", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1000,
              titles: ["GM", "IM"],
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
      });
      expect(
        screen.getByText("This fee is for titled players only (GM, IM)."),
      ).toBeDefined();
    });

    it("shows no error when a titled tier is selected by a matching titled player", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1000,
              titles: ["GM", "IM"],
            }),
          ])}
          userId="u1"
          playerProfile={GM_PROFILE}
        />,
      );
      // titled tier is cheapest eligible
      expect(selectEl(container).value).toBe("2");
      expect(screen.queryByText(/titled players only/)).toBeNull();
    });

    it("shows the titled-only error (no prompt) for a titled tier when profile is null", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1000,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={null}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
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
      // YOUNG_PROFILE, born 2016-01-01, is 10 on the 2026-01-01 cutoff.
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "age_based",
              amount_cents: 2000,
              min_age: 18,
            }),
          ])}
          userId="u1"
          playerProfile={YOUNG_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
      });
      expect(
        screen.getByText("You must be at least 18 years old on 1 Jan 2026."),
      ).toBeDefined();
    });

    it("shows an error when the player is too old for the maximum age", async () => {
      // ADULT_PROFILE, born 1990-01-01, is 36 on the 2026-01-01 cutoff.
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "age_based",
              amount_cents: 2000,
              max_age: 12,
            }),
          ])}
          userId="u1"
          playerProfile={ADULT_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
      });
      expect(
        screen.getByText("You must be under 12 years old on 1 Jan 2026."),
      ).toBeDefined();
    });

    it("shows no error when the player age is within the allowed range", () => {
      // YOUNG_PROFILE is 10 on the cutoff.
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "age_based",
              amount_cents: 1500,
              min_age: 5,
              max_age: 15,
            }),
          ])}
          userId="u1"
          playerProfile={YOUNG_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("2");
      expect(screen.queryByText(/years old/)).toBeNull();
    });

    it.each([
      ["2013-12-31", false],
      ["2014-01-01", true],
    ])(
      "judges a U12 fee on the age cutoff date: born %s",
      (date_of_birth, eligible) => {
        const { container } = render(
          <RegisterForm
            tournament={makeTournament([
              feeRow({
                id: 2,
                tier: "age_based",
                amount_cents: 1500,
                max_age: 12,
              }),
            ])}
            userId="u1"
            playerProfile={{ ...YOUNG_PROFILE, date_of_birth }}
          />,
        );
        expect(selectEl(container).value).toBe(eligible ? "2" : "1");
      },
    );

    it("prompts for date of birth when it is null for an age-restricted tier", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "age_based",
              amount_cents: 1500,
              max_age: 12,
            }),
          ])}
          userId="u1"
          playerProfile={NO_DOB_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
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
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              min_rating: 1800,
            }),
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
      });
      expect(
        screen.getByText("This fee requires a minimum rating of 1800."),
      ).toBeDefined();
    });

    it("shows an error when the player's rating exceeds the tier maximum", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              max_rating: 1500,
            }),
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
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
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              min_rating: 1800,
            }),
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      const option = Array.from(selectEl(container).options).find(
        (o) => o.value === "2",
      );
      expect(option?.text).toContain("(Ineligible)");
      expect(option?.disabled).toBe(true);
    });

    it("keeps a tier the player's rating falls inside selectable", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              min_rating: 1500,
              max_rating: 1800,
            }),
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      // Cheaper and eligible, so it sorts first and is selected by default.
      expect(selectEl(container).value).toBe("2");
      expect(screen.getByText("Rating 1500–1800")).toBeDefined();
      expect(screen.queryByText(/minimum rating/)).toBeNull();
    });

    it("blocks an unrated player from a tier with a rating floor", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              min_rating: 1800,
            }),
          ])}
          userId="u1"
          playerProfile={UNRATED}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
      });
      expect(
        screen.getByText(/no FIDE standard or national rating/),
      ).toBeDefined();
    });

    it("admits an unrated player to a tier that only caps the rating", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              max_rating: 1500,
            }),
          ])}
          userId="u1"
          playerProfile={UNRATED}
        />,
      );
      expect(selectEl(container).value).toBe("2");
      expect(screen.queryByText(/exceeds the maximum/)).toBeNull();
    });

    it("describes the tier's rating range under the selector", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              min_rating: 1500,
              max_rating: 1800,
            }),
          ])}
          userId="u1"
          playerProfile={RATED_1600}
        />,
      );
      expect(selectEl(container).value).toBe("2");
      expect(screen.getByText("Rating 1500–1800")).toBeDefined();
    });

    it("ignores a national rating on a FIDE-rated tournament", async () => {
      // Nationally 1600 but no FIDE standard rating → unrated for a FIDE-rated
      // event, so a tier with a floor is out of reach.
      const { container } = render(
        <RegisterForm
          tournament={{
            ...makeTournament([
              feeRow({
                id: 2,
                tier: "rating_based",
                amount_cents: 2000,
                min_rating: 1500,
              }),
            ]),
            is_fide_rated: true,
          }}
          userId="u1"
          playerProfile={NATIONAL_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
      });
      expect(screen.getByText(/no FIDE standard rating/)).toBeDefined();
    });

    it("accepts a national rating when neither federation rates the event", () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "rating_based",
              amount_cents: 2000,
              min_rating: 1500,
            }),
          ])}
          userId="u1"
          playerProfile={NATIONAL_1600}
        />,
      );
      expect(selectEl(container).value).toBe("2");
      expect(screen.getByText("Rating 1500+")).toBeDefined();
      expect(screen.queryByText(/no FIDE/)).toBeNull();
    });

    it("judges a national-rated tournament on the national rating", async () => {
      const { container } = render(
        <RegisterForm
          tournament={{
            ...makeTournament([
              feeRow({
                id: 2,
                tier: "rating_based",
                amount_cents: 2000,
                max_rating: 1500,
              }),
            ]),
            is_national_rated: true,
          }}
          userId="u1"
          playerProfile={NATIONAL_1600}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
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
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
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
            feeRow({
              id: 2,
              tier: "rating_based",
              max_rating: 3000,
              amount_cents: 2000,
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toEqual({
        items: [{ entry_fee_id: 2 }],
        total_cents: 2000,
      });
    });
  });

  // --- What a fee costs now ---------------------------------------------------

  describe("what a fee costs now", () => {
    function renderFee(fee: EntryFee, profile = MALE_PROFILE) {
      return render(
        <RegisterForm
          tournament={{ ...makeTournament(), entry_fees: [fee] }}
          userId="u1"
          playerProfile={profile}
        />,
      );
    }
    const total = () =>
      screen.getByText("Total").nextElementSibling?.textContent;

    it("charges the early-bird price and says when it ends", () => {
      renderFee(
        feeRow({
          amount_cents: 3000,
          early_bird_until: "2026-05-31T15:59:59Z",
          early_bird_discount_cents: 1000,
        }),
      );
      expect(total()).toBe("RM20.00");
      expect(
        screen.getByText(
          /^Early bird until 31 May 2026, 11:59\spm \(MYT\), then RM30\.00$/,
        ),
      ).toBeDefined();
    });

    it("charges the late fee once it has started", () => {
      renderFee(
        feeRow({
          amount_cents: 3000,
          late_from: "2026-05-11T00:00:00Z",
          late_fee_cents: 500,
        }),
      );
      expect(total()).toBe("RM35.00");
      expect(screen.getByText("Includes a late fee of RM5.00")).toBeDefined();
    });

    it("shows the new price and sends it once confirmed again, when the early bird ended while the page was open", async () => {
      const { container } = renderFee(
        feeRow({
          amount_cents: 10000,
          early_bird_until: "2026-05-12T00:05:00Z",
          early_bird_discount_cents: 2000,
        }),
      );
      expect(total()).toBe("RM80.00");

      const submit = () =>
        act(async () => {
          fireEvent.submit(container.querySelector("form")!);
        });
      const sentTotals = () =>
        mockFetch.mock.calls.map(
          ([, init]) => JSON.parse(init.body).total_cents,
        );

      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: async () => ({
          error: {
            code: "PRICE_CHANGED",
            message: "The price is now RM100.00.",
            total_cents: 10000,
            now: "2026-05-12T00:05:01Z",
          },
        }),
      });
      await submit();
      expect(screen.getByRole("alert").textContent).toBe(
        "The price is now RM100.00.",
      );
      expect(total()).toBe("RM100.00");
      expect(mockRefresh).toHaveBeenCalledOnce();

      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      await submit();
      expect(sentTotals()).toEqual([8000, 10000]);
    });

    it("offers a nationality fee to players of that country, and asks when it's unknown", () => {
      const renderFor = (nationality: string | null) =>
        render(
          <RegisterForm
            tournament={makeTournament([
              feeRow({
                id: 2,
                tier: "nationality",
                amount_cents: 1000,
                nationality: "MY",
              }),
            ])}
            userId="u1"
            playerProfile={{ ...MALE_PROFILE, nationality }}
          />,
        );
      const malaysian = renderFor("MY");
      expect(selectEl(malaysian.container).value).toBe("2");
      expect(screen.getByText("Malaysia")).toBeDefined();
      malaysian.unmount();

      const singaporean = renderFor("SG");
      expect(selectEl(singaporean.container).value).toBe("1");
      fireEvent.change(selectEl(singaporean.container), {
        target: { value: "2" },
      });
      expect(
        screen.getByText("This fee is for Malaysia players only."),
      ).toBeDefined();
      singaporean.unmount();

      renderFor(null);
      expect(
        screen.getByText("A few details are needed for this tournament"),
      ).toBeDefined();
    });

    it("offers the OKU fee to a player with a verified OKU card only", () => {
      const fees = [feeRow({ id: 2, tier: "oku", amount_cents: 1000 })];
      const verified = render(
        <RegisterForm
          tournament={makeTournament(fees)}
          userId="u1"
          playerProfile={{ ...MALE_PROFILE, oku_verified: true }}
        />,
      );
      expect(selectEl(verified.container).value).toBe("2");
      expect(selectEl(verified.container).options[0].text).toBe(
        "OKU — RM10.00",
      );
      verified.unmount();

      const { container } = render(
        <RegisterForm
          tournament={makeTournament(fees)}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(selectEl(container).value).toBe("1");
      fireEvent.change(selectEl(container), { target: { value: "2" } });
      expect(
        screen.getByText(/^This fee is for verified OKU players only/),
      ).toBeDefined();
    });

    it("tells two fees of one tier apart, and sends the chosen one", async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessFetch());
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1000,
              titles: ["GM"],
            }),
            feeRow({
              id: 3,
              tier: "titled_players",
              amount_cents: 1500,
              titles: ["GM", "IM"],
            }),
          ])}
          userId="u1"
          playerProfile={GM_PROFILE}
        />,
      );
      expect(
        Array.from(selectEl(container).options).map((o) => o.text),
      ).toEqual([
        "Titled Players (GM) — RM10.00",
        "Titled Players (GM, IM) — RM15.00",
        "Standard — RM30.00",
      ]);
      fireEvent.change(selectEl(container), { target: { value: "3" } });
      await act(async () => {
        fireEvent.submit(container.querySelector("form")!);
      });
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.items).toEqual([{ entry_fee_id: 3 }]);
    });
  });

  // --- UI details -----------------------------------------------------------

  describe("UI details", () => {
    it("shows the subtitle for a tier that has restrictions when no eligibility error", () => {
      render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={GM_PROFILE}
        />,
      );
      expect(screen.getByText("GM")).toBeDefined();
    });

    it("hides the subtitle when an eligibility error is displayed", async () => {
      const { container } = render(
        <RegisterForm
          tournament={makeTournament([
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      await act(async () => {
        fireEvent.change(selectEl(container), { target: { value: "2" } });
      });
      expect(screen.queryByText("GM")).toBeNull();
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
            feeRow({
              id: 2,
              tier: "rating_based",
              max_rating: 3000,
              amount_cents: 2000,
            }),
          ])}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      // Switch to standard (3000 cents = RM30.00)
      await act(async () => {
        fireEvent.change(selectEl(container), {
          target: { value: "1" },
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

    it("lets a player without a national rating ID check out of a national-rated tournament", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: vi.fn().mockResolvedValue({ error: { message: "stop here" } }),
      });
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_national_rated: true }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(
        screen.getByLabelText("National rating ID (optional)"),
      ).toBeDefined();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Confirm & Pay" }));
      });
      expect(mockFetch.mock.calls[0][0]).toMatch(/checkout$/);
    });

    it("doesn't check out with a national rating ID typed but not saved", async () => {
      render(
        <RegisterForm
          tournament={{ ...makeTournament(), is_national_rated: true }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      const input = screen.getByLabelText("National rating ID (optional)");
      fireEvent.change(input, { target: { value: "12345" } });
      const pay = () =>
        act(async () => {
          fireEvent.submit(input.closest("form")!);
        });
      await pay();
      expect(screen.getByRole("alert").textContent).toMatch(/haven't saved it/);
      expect(mockFetch).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: "" } });
      expect(screen.queryByRole("alert")).toBeNull();
      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: vi.fn().mockResolvedValue({ error: { message: "stop here" } }),
      });
      await pay();
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("still needs a FIDE ID in a tournament rated by both", () => {
      render(
        <RegisterForm
          tournament={{
            ...makeTournament(),
            is_fide_rated: true,
            is_national_rated: true,
          }}
          userId="u1"
          playerProfile={MALE_PROFILE}
        />,
      );
      expect(screen.getByLabelText("FIDE ID")).toBeDefined();
      expect(
        screen.getByLabelText("National rating ID (optional)"),
      ).toBeDefined();
      expect(screen.getByText("National rating country")).toBeDefined();
      expect(screen.getByText("Malaysia")).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "Confirm & Pay" }),
      ).toBeNull();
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

    it.each([
      ["date_of_birth", "Date of Birth"],
      ["gender", "Gender"],
      ["nationality", "Nationality"],
      ["id_last4", "Identity document"],
    ])(
      "prompts for a missing %s on an unrestricted tournament",
      (column, label) => {
        render(
          <RegisterForm
            tournament={makeTournament()}
            userId="u1"
            playerProfile={{ ...MALE_PROFILE, [column]: null }}
            restrictions={null}
          />,
        );
        expect(
          screen.getByText("A few details are needed for this tournament"),
        ).toBeDefined();
        expect(screen.getByLabelText(label)).toBeDefined();
        expect(
          screen.queryByRole("button", { name: "Confirm & Pay" }),
        ).toBeNull();
      },
    );

    it("doesn't ask a player with all four again", () => {
      render(
        <RegisterForm
          tournament={makeTournament()}
          userId="u1"
          playerProfile={MALE_PROFILE}
          restrictions={null}
        />,
      );
      expect(
        screen.queryByText("A few details are needed for this tournament"),
      ).toBeNull();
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
        total_cents: 3000,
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
      expect(body).toEqual({
        items: [{ entry_fee_id: 1 }],
        total_cents: 3000,
      });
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
            feeRow({
              id: 2,
              tier: "titled_players",
              amount_cents: 1800,
              titles: ["GM"],
            }),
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
        fireEvent.change(select, { target: { value: "2" } });
      });

      const note = document.getElementById("register-fee-tier-note")!;
      expect(note.getAttribute("aria-live")).toBe("polite");
      expect(note.textContent).toBe(
        "This fee is for titled players only (GM).",
      );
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
            entry_fees: [feeRow({ amount_cents: 0 })],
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
    feeRow({ id: 2, tier: "age_based", amount_cents: 1000, max_age: 12 }),
  ];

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
    expect(screen.getByText("Kai Kid — Age Based")).toBeDefined();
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
      total_cents: 4000,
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
        restrictions={{ max_age: 12 }}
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

  it("shows one fee form, where each fee changes only that player's", () => {
    renderCart(["u1", "kai", "lia"]);
    const fees = within(
      screen.getByRole("group", { name: "Select Entry Fee" }),
    );
    expect(fees.getAllByRole("combobox")).toHaveLength(3);
    fireEvent.change(fees.getByLabelText("Kai Kid"), {
      target: { value: "1" },
    });
    expect(screen.getByText("Kai Kid — Standard")).toBeDefined();
    expect(screen.getByText("Lia Kid — Age Based")).toBeDefined();
    expect(screen.getByText("RM70.00")).toBeDefined();
  });

  describe("with details missing", () => {
    function renderMissing(restrictions: { max_age: number } | null = null) {
      const [me, kai, lia] = players();
      return render(
        <RegisterForm
          tournament={{ ...makeTournament(JUNIOR), is_fide_rated: true }}
          userId="u1"
          players={[
            { ...me, profile: { ...MALE_PROFILE, fide_id: null } },
            { ...kai, profile: { ...YOUNG_PROFILE, fide_id: null } },
            { ...lia, profile: { ...YOUNG_PROFILE, fide_id: 5834569 } },
          ]}
          initialSelected={["u1", "kai", "lia"]}
          restrictions={restrictions}
        />,
      );
    }
    const typeId = (name: string, value: string) =>
      fireEvent.change(
        within(screen.getByRole("group", { name })).getByLabelText("FIDE ID"),
        { target: { value } },
      );
    const save = () =>
      act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Save & Continue" }),
        );
      });
    const saved = {
      ok: true,
      json: vi.fn().mockResolvedValue({ success: true }),
    };

    it("asks only the players who need it, with one save button", () => {
      renderMissing();
      expect(screen.getByRole("group", { name: "Myself" })).toBeDefined();
      expect(screen.getByRole("group", { name: "Kai Kid" })).toBeDefined();
      expect(screen.queryByRole("group", { name: "Lia Kid" })).toBeNull();
      expect(
        screen.getAllByRole("button", { name: "Save & Continue" }),
      ).toHaveLength(1);
      expect(
        screen.queryByRole("button", { name: "Confirm & Pay" }),
      ).toBeNull();
    });

    it("asks nothing of a player who can't enter", () => {
      renderMissing({ max_age: 12 });
      expect(screen.queryByRole("group", { name: "Myself" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Leave yourself out and continue" }),
      ).toBeDefined();
    });

    it("keeps what was typed when another player, or the same one, is unticked", () => {
      renderMissing();
      typeId("Kai Kid", "5834568");
      fireEvent.click(screen.getByRole("checkbox", { name: /Myself/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Kai Kid/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Kai Kid/ }));
      expect(
        within(screen.getByRole("group", { name: "Kai Kid" })).getByLabelText(
          "FIDE ID",
        ),
      ).toHaveProperty("value", "5834568");
    });

    it("keeps only the refused player, then moves on once they're saved too", async () => {
      renderMissing();
      typeId("Myself", "5834567");
      typeId("Kai Kid", "5834568");
      mockFetch.mockResolvedValueOnce(saved);
      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: vi
          .fn()
          .mockResolvedValue({ error: { message: "That ID is taken" } }),
      });
      await save();
      expect(screen.queryByRole("group", { name: "Myself" })).toBeNull();
      const refusal = screen.getByText("That ID is taken");
      expect(document.activeElement).toBe(refusal);

      mockFetch.mockClear();
      typeId("Kai Kid", "5834570");
      mockFetch.mockResolvedValueOnce(saved);
      await save();
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe("/api/v1/me/dependents/kai");
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Confirm & Pay" }),
      );
    });
  });
});
