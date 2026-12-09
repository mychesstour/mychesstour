import { describe, it, expect } from "vitest";
import {
  PRIZE_FUNDING_SOURCES,
  declaredFunders,
  needsPrizeFunding,
  isPrizeDistribution,
  isPrizeFundingSource,
  totalDeclaredPrizeCents,
  type PrizesJson,
} from "../prize-funding";
import {
  validateFunderContacts,
  validatePrizeFunding,
  validatePrizeStructure,
} from "../prize-validation";

const SPONSORED = { source: "sponsor" as const, funder_name: "ACME Sdn Bhd" };

describe("funding sources", () => {
  it("never accepts entry fees as a prize funding source", () => {
    expect(PRIZE_FUNDING_SOURCES).not.toContain("entry_fees");
    expect(isPrizeFundingSource("entry_fees")).toBe(false);
  });

  it("accepts the three external sources and nothing else", () => {
    expect(isPrizeFundingSource("sponsor")).toBe(true);
    expect(isPrizeFundingSource("grant")).toBe(true);
    expect(isPrizeFundingSource("organizer")).toBe(true);
    expect(isPrizeFundingSource("registrations")).toBe(false);
    expect(isPrizeFundingSource(null)).toBe(false);
  });

  it("validates distribution modes", () => {
    expect(isPrizeDistribution("organizer")).toBe(true);
    expect(isPrizeDistribution("platform")).toBe(true);
    expect(isPrizeDistribution("sponsor")).toBe(false);
  });
});

describe("totalDeclaredPrizeCents", () => {
  it("is 0 for null/empty prizes", () => {
    expect(totalDeclaredPrizeCents(null)).toBe(0);
    expect(totalDeclaredPrizeCents({})).toBe(0);
  });

  it("sums categories and special prizes together", () => {
    const prizes: PrizesJson = {
      categories: [
        {
          name: "Open",
          funding: SPONSORED,
          entries: [{ amount_cents: 80000 }, { amount_cents: 48000 }],
        },
      ],
      special: [
        { name: "Best Female", funding: SPONSORED, amount_cents: 20000 },
      ],
    };
    expect(totalDeclaredPrizeCents(prizes)).toBe(148000);
  });

  it("ignores entries with no amount", () => {
    const prizes: PrizesJson = {
      categories: [{ name: "Open", entries: [{ place: "1st" }] }],
    };
    expect(totalDeclaredPrizeCents(prizes)).toBe(0);
  });
});

describe("validatePrizeFunding", () => {
  it("passes when there are no prizes at all", () => {
    expect(validatePrizeFunding(null)).toEqual([]);
    expect(validatePrizeFunding({ categories: [], special: [] })).toEqual([]);
  });

  it("passes when every funded prize names its source", () => {
    const prizes: PrizesJson = {
      categories: [
        {
          name: "Open",
          funding: SPONSORED,
          entries: [{ amount_cents: 50000 }],
        },
      ],
      special: [
        { name: "Best Junior", funding: SPONSORED, amount_cents: 10000 },
      ],
      distribution: "organizer",
    };
    expect(validatePrizeFunding(prizes)).toEqual([]);
  });

  it("rejects a funded category with no funding declared", () => {
    const prizes: PrizesJson = {
      categories: [{ name: "Open", entries: [{ amount_cents: 50000 }] }],
    };
    const errors = validatePrizeFunding(prizes);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Open");
  });

  it("rejects a declared source with no funder named", () => {
    const prizes: PrizesJson = {
      categories: [
        {
          name: "Open",
          funding: { source: "sponsor", funder_name: "   " },
          entries: [{ amount_cents: 50000 }],
        },
      ],
    };
    expect(validatePrizeFunding(prizes)[0]).toMatch(/name the sponsor/i);
  });

  it("ignores a category with no money attached", () => {
    const prizes: PrizesJson = {
      categories: [{ name: "Open", entries: [{ place: "1st" }] }],
    };
    expect(validatePrizeFunding(prizes)).toEqual([]);
  });

  it("reports every offending prize, not just the first", () => {
    const prizes: PrizesJson = {
      categories: [
        { name: "Open", entries: [{ amount_cents: 50000 }] },
        { name: "Under-12", entries: [{ amount_cents: 20000 }] },
      ],
      special: [{ name: "Best Veteran", amount_cents: 10000 }],
    };
    expect(validatePrizeFunding(prizes)).toHaveLength(3);
  });

  it("falls back to a generic label for an unnamed category", () => {
    const prizes: PrizesJson = {
      categories: [{ entries: [{ amount_cents: 50000 }] }],
    };
    expect(validatePrizeFunding(prizes)[0]).toMatch(/^Prize category/);
  });

  it("rejects an unknown distribution mode", () => {
    const prizes = {
      distribution: "sponsor",
    } as unknown as PrizesJson;
    expect(validatePrizeFunding(prizes)[0]).toMatch(/organizer or platform/);
  });
});

describe("validatePrizeStructure", () => {
  const SPECIAL = [
    { name: "Best Female Player", funding: SPONSORED, amount_cents: 20000 },
  ];

  it("accepts special prizes alongside a filled category", () => {
    const prizes: PrizesJson = {
      categories: [
        { name: "Open", funding: SPONSORED, entries: [{ amount_cents: 50000 }] },
      ],
      special: SPECIAL,
    };
    expect(validatePrizeStructure(prizes)).toEqual([]);
  });

  it("rejects special prizes with no categories at all", () => {
    expect(validatePrizeStructure({ categories: [], special: SPECIAL })).toEqual(
      [
        "Add at least one prize category with a placing — special prizes cannot be the only prizes a tournament awards",
      ],
    );
  });

  it("rejects special prizes when the categories key is absent", () => {
    expect(validatePrizeStructure({ special: SPECIAL })).toHaveLength(1);
  });

  it("rejects special prizes when every category is empty", () => {
    const prizes: PrizesJson = {
      categories: [{ name: "Open", entries: [] }, { name: "Under-12" }],
      special: SPECIAL,
    };
    expect(validatePrizeStructure(prizes)).toHaveLength(1);
  });

  it("accepts a non-monetary category as filled", () => {
    const prizes: PrizesJson = {
      categories: [{ name: "Open", entries: [{ place: "1st" }] }],
      special: SPECIAL,
    };
    expect(validatePrizeStructure(prizes)).toEqual([]);
  });

  it("ignores tournaments with no special prizes", () => {
    expect(validatePrizeStructure({ categories: [], special: [] })).toEqual([]);
    expect(validatePrizeStructure({ categories: [] })).toEqual([]);
  });

  it("ignores a tournament with no prizes declared", () => {
    expect(validatePrizeStructure(null)).toEqual([]);
    expect(validatePrizeStructure(undefined)).toEqual([]);
  });
});

describe("platform-distributed pools", () => {
  const POOL: PrizesJson = {
    categories: [
      {
        name: "Open",
        funding: { source: "sponsor", funder_name: "ACME Sdn Bhd" },
        entries: [
          { place: "1st", amount_cents: 30000 },
          { place: "2nd", amount_cents: 15000 },
        ],
      },
      {
        name: "Veterans",
        funding: { source: "sponsor", funder_name: "Placeholder Co" },
        entries: [{ place: "1st", amount_cents: 0 }],
      },
    ],
    special: [
      {
        name: "Best Junior",
        funding: { source: "sponsor", funder_name: " acme sdn bhd " },
        amount_cents: 5000,
      },
      {
        name: "Best Female",
        funding: { source: "grant", funder_name: "Ministry" },
        amount_cents: 2000,
      },
    ],
    distribution: "platform",
  };

  it("gives each funder one share, matched ignoring case and spaces", () => {
    expect(declaredFunders(POOL)).toEqual([
      { key: "acme sdn bhd", name: "ACME Sdn Bhd", amount_cents: 50000 },
      { key: "ministry", name: "Ministry", amount_cents: 2000 },
    ]);
  });

  it("waits for funding only when the platform pays out real money", () => {
    expect(needsPrizeFunding(POOL)).toBe(true);
    expect(needsPrizeFunding({ ...POOL, distribution: "organizer" })).toBe(false);
    expect(needsPrizeFunding({ ...POOL, distribution: undefined })).toBe(false);
    expect(
      needsPrizeFunding({
        distribution: "platform",
        categories: [{ name: "Open", entries: [{ place: "1st", amount_cents: 0 }] }],
      }),
    ).toBe(false);
    expect(needsPrizeFunding(null)).toBe(false);
  });

  it("asks for an address for every funder of a platform pool", () => {
    expect(
      validateFunderContacts(POOL, [
        { funder_name: "acme SDN bhd", funder_email: "pay@acme.test" },
        { funder_name: "Ministry", funder_email: "not-an-email" },
      ]),
    ).toEqual(["Ministry: add the email address their payment link is sent to"]);
    expect(validateFunderContacts(POOL, [])).toHaveLength(2);
  });

  it("needs no addresses when the organizer pays the winners", () => {
    expect(validateFunderContacts({ ...POOL, distribution: "organizer" }, [])).toEqual([]);
  });
});
