import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { malayTranslator } from "@/test/intl";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

import TournamentCard from "../TournamentCard";
import type { Tournament } from "../../types";
import { feeRow } from "@/test/entry-fees";

const base: Tournament = {
  id: "1",
  slug: "test-tournament",
  name: "Test Tournament",
  venue: { name: "Test Venue", state: "Selangor" },
  timezone: "Asia/Kuala_Lumpur",
  start_date: "2026-06-01",
  end_date: "2026-06-02",
  registration_deadline: "2026-05-31",
  format: { type: "rapid", system: "swiss", rounds: 7 },
  time_control: { base_minutes: 15, increment_seconds: 10, delay_seconds: 0 },
  is_fide_rated: false,
  is_national_rated: false,
  entry_fees: [feeRow({ amount_cents: 5000 })],
  max_participants: 100,
  current_participants: 50,
  status: "published",
  organizer: null,
};

const NOW = "2026-04-01T00:00:00.000Z";

function render(overrides: Partial<Tournament>, now: string = NOW) {
  return renderToStaticMarkup(
    <TournamentCard tournament={{ ...base, ...overrides }} now={now} />,
  );
}

// ── Spots badge ──────────────────────────────────────────────

describe("spots badge", () => {
  it("shows available state when spots remain above 20%", () => {
    const html = render({ max_participants: 100, current_participants: 50 });
    expect(html).toContain("spots-available");
    expect(html).toContain("50 spots left");
  });

  it("shows no badge when there is no limit", () => {
    const html = render({ max_participants: null, current_participants: 500 });
    expect(html).not.toContain("spots");
    expect(html).not.toContain("Full");
  });

  it("uses singular 'spot' when exactly 1 remains", () => {
    const html = render({ max_participants: 100, current_participants: 99 });
    expect(html).toContain("1 spot left");
  });

  it("shows low state when spots ratio is at or below 20%", () => {
    const html = render({ max_participants: 100, current_participants: 80 });
    expect(html).toContain("spots-low");
    expect(html).toContain("20 spots left");
  });

  it("shows full state when no spots remain", () => {
    const html = render({ max_participants: 100, current_participants: 100 });
    expect(html).toContain("spots-full");
  });

  it("keeps the View link enabled even when no spots remain", () => {
    const html = render({ max_participants: 100, current_participants: 100 });
    expect(html).toContain("card-btn-view");
    expect(html).not.toContain("card-btn-full");
  });
});

// ── Date range ───────────────────────────────────────────────

describe("date range", () => {
  it("renders a single date when start and end are the same day", () => {
    const html = render({ start_date: "2026-06-01", end_date: "2026-06-01" });
    // Should not contain the en-dash separator used for ranges
    expect(html).not.toContain("–");
  });

  it("renders a date range when start and end differ", () => {
    const html = render({ start_date: "2026-06-01", end_date: "2026-06-03" });
    expect(html).toContain("–");
  });
});

// ── Entry fee ────────────────────────────────────────────────

describe("entry fee", () => {
  it("shows formatted price", () => {
    const html = render({ entry_fees: [feeRow({ amount_cents: 3000 })] });
    expect(html).toContain("RM30");
  });

  it("shows Free when entry fee is zero", () => {
    const html = render({ entry_fees: [feeRow({ amount_cents: 0 })] });
    expect(html).toContain("Free");
  });

  it("shows 'starting from' label when multiple fees exist", () => {
    const html = render({
      entry_fees: [
        feeRow(),
        feeRow({ id: 2, tier: "age_based", amount_cents: 3000, max_age: 18 }),
      ],
    });
    expect(html).toContain("starting from");
  });

  it("omits 'starting from' label for single fee", () => {
    const html = render({ entry_fees: [feeRow({ amount_cents: 5000 })] });
    expect(html).not.toContain("starting from");
  });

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

  it("starts from an open early bird, not a restricted tier", () => {
    const html = render(selangor);
    expect(html).toContain("RM32.00");
    expect(html).not.toContain("RM24.00");
  });

  it("starts from the standard fee once the early bird has ended (#258)", () => {
    const html = render(selangor, "2026-06-01T00:00:00.000Z");
    expect(html).toContain("RM40.00");
    expect(html).not.toContain("RM32.00");
  });
});

// ── Rating badges ────────────────────────────────────────────

describe("rating badges", () => {
  it("shows FIDE badge when FIDE rated", () => {
    const html = render({ is_fide_rated: true, is_national_rated: false });
    expect(html).toContain("badge-fide");
    expect(html).not.toContain("badge-unrated");
  });

  it("shows national badge when national rated", () => {
    const html = render({ is_fide_rated: false, is_national_rated: true });
    expect(html).toContain("badge-national");
    expect(html).not.toContain("badge-unrated");
  });

  it("shows unrated badge when neither FIDE nor national", () => {
    const html = render({ is_fide_rated: false, is_national_rated: false });
    expect(html).toContain("badge-unrated");
  });
});

// ── Time control ─────────────────────────────────────────────

describe("time control", () => {
  it("renders base minutes and increment", () => {
    const html = render({
      time_control: {
        base_minutes: 15,
        increment_seconds: 10,
        delay_seconds: 0,
      },
    });
    expect(html).toContain("15 min + 10 sec");
  });

  it("renders base minutes without increment when increment is 0", () => {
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

  it("words the delay in Malay as the wizard does", () => {
    const time = malayTranslator("Chess");
    expect(time("timeControl", { base: 90, increment: 0, delay: 10 })).toBe(
      "90 min + lengah 10 saat",
    );
    expect(time("timeControl", { base: 90, increment: 30, delay: 0 })).toBe(
      "90 min + 30 saat",
    );
  });

  it("renders Swiss rounds when no time control is set", () => {
    const html = render({ time_control: undefined });
    expect(html).toContain("7 rounds");
  });
});

// ── Format fallback ───────────────────────────────────────────
describe("format fallback", () => {
  it("shows '—' when format type is empty string", () => {
    const html = render({ format: { type: "", system: "swiss", rounds: 7 } });
    expect(html).toContain("—");
  });
});

// ── Time control null fallback ────────────────────────────────
describe("time control null fallback", () => {
  it("renders nothing for time/rounds when both time_control and rounds are absent", () => {
    const html = render({
      time_control: undefined,
      format: { type: "rapid", system: "swiss", rounds: 0 },
    });
    expect(html).not.toContain("Swiss ·");
    expect(html).not.toContain("min");
  });
});
