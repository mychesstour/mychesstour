import { describe, it, expect } from "vitest";
import {
  validatePublishable,
  type PublishableTournament,
} from "../publish-validation";

const TODAY = "2026-11-15";
const NOW = "2026-11-15T04:00:00.000Z";

const COMPLETE: PublishableTournament = {
  name: "KL Open",
  venue_name: "Dewan",
  venue_state: "Selangor",
  venue_address: "1 Jalan",
  start_date: "2026-12-01",
  end_date: "2026-12-02",
  registration_deadline: "2026-11-30T15:59:00+00:00",
  format_type: "rapid",
  rounds: 7,
  pairing_system: "swiss",
  base_minutes: 15,
  max_participants: 64,
  entry_fees: { standard: { amount_cents: 5000 } },
  prizes: null,
};

const opts = { today: TODAY, now: NOW };

describe("validatePublishable", () => {
  it("passes a complete tournament", () => {
    expect(validatePublishable(COMPLETE, opts)).toEqual([]);
  });

  it("needs every funder's address for a platform pool, when contacts are given", () => {
    const platform: PublishableTournament = {
      ...COMPLETE,
      prizes: {
        categories: [
          {
            name: "Open",
            funding: { source: "sponsor", funder_name: "ACME" },
            entries: [{ place: "1st", amount_cents: 10000 }],
          },
        ],
        distribution: "platform",
      },
    };
    expect(validatePublishable(platform, opts)).toEqual([]);
    expect(validatePublishable(platform, { ...opts, funderContacts: [] })).toEqual([
      "ACME: add the email address their payment link is sent to",
    ]);
    expect(
      validatePublishable(platform, {
        ...opts,
        funderContacts: [{ funder_name: "ACME", funder_email: "pay@acme.test" }],
      }),
    ).toEqual([]);
  });

  it("reports blanked required fields", () => {
    expect(
      validatePublishable({ ...COMPLETE, venue_address: "  " }, opts),
    ).toEqual(["Venue address is required"]);
  });

  it("refuses a draft's unset dates, venue and capacity", () => {
    expect(
      validatePublishable(
        {
          ...COMPLETE,
          venue_name: null,
          start_date: null,
          end_date: null,
          registration_deadline: null,
          max_participants: null,
        },
        opts,
      ),
    ).toEqual([
      "Venue name is required",
      "Start date must be a future date",
      "End date is required",
      "Registration deadline must be a future date",
      "Maximum participants must be at least 2",
    ]);
  });

  it("requires future dates by default", () => {
    expect(
      validatePublishable(
        {
          ...COMPLETE,
          start_date: TODAY,
          registration_deadline: "2026-11-15T03:00:00+00:00",
        },
        opts,
      ),
    ).toEqual([
      "Start date must be a future date",
      "Registration deadline must be a future date",
    ]);
  });

  it("can skip the future-date checks for dates that aren't changing", () => {
    expect(
      validatePublishable(
        { ...COMPLETE, registration_deadline: "2026-11-15T03:00:00+00:00" },
        { ...opts, requireFutureDeadline: false },
      ),
    ).toEqual([]);
    expect(
      validatePublishable(
        { ...COMPLETE, start_date: TODAY },
        { ...opts, requireFutureStartDate: false },
      ),
    ).toEqual([]);
  });

  it("compares the deadline as an instant, not as text", () => {
    expect(
      validatePublishable(
        { ...COMPLETE, registration_deadline: "2026-11-15T12:00:00+08:00" },
        opts,
      ),
    ).toEqual(["Registration deadline must be a future date"]);
  });
});
