import { describe, expect, it } from "vitest";
import { applyChanges, draftsOf, readNationalRatingIds } from "../drafts";
import { nationalColumnsFor, nationalRatingIdsOf } from "../ids";

const SG = {
  country: "SG",
  national_rating_id: 77,
  verified: false,
  current: null,
};
const MY = {
  country: "MY",
  national_rating_id: 4242,
  verified: true,
  current: { rating: 1500 },
};

describe("nationalRatingIdsOf", () => {
  it("lists the IDs by country with their current rating", () => {
    expect(nationalRatingIdsOf([SG, MY])).toEqual([
      { country: "MY", national_rating_id: 4242, verified: true, rating: 1500 },
      { country: "SG", national_rating_id: 77, verified: false, rating: null },
    ]);
    expect(nationalRatingIdsOf(null)).toEqual([]);
  });
});

describe("nationalColumnsFor", () => {
  it("reads only the given country's ID, never another's", () => {
    expect(nationalColumnsFor([SG, MY], "MY")).toEqual({
      national_rating_id: 4242,
      national_rating_verified: true,
      national_rating: 1500,
    });
    expect(nationalColumnsFor([MY], "SG")).toEqual({
      national_rating_id: null,
      national_rating_verified: false,
      national_rating: null,
    });
  });
});

describe("readNationalRatingIds", () => {
  const saved = nationalRatingIdsOf([SG, MY]);
  const [singapore] = draftsOf(saved);
  const added = {
    key: 1,
    country: "TH",
    national_rating_id: "88",
    added: true,
  };

  it("offers only the unconfirmed IDs for editing", () => {
    expect(draftsOf(saved)).toEqual([
      { key: 0, country: "SG", national_rating_id: "77", added: false },
    ]);
  });

  it("sends the changed, added and cleared IDs, and marks the accepted one", () => {
    expect(readNationalRatingIds(saved, [singapore, added], [])).toEqual({
      changes: [{ country: "TH", national_rating_id: 88 }],
      problem: null,
    });
    const cleared = { ...singapore, national_rating_id: " " };
    expect(readNationalRatingIds(saved, [cleared, added], ["TH:88"])).toEqual({
      changes: [
        { country: "SG", national_rating_id: null },
        { country: "TH", national_rating_id: 88, accept_unlisted: true },
      ],
      problem: null,
    });
  });

  it("ignores an added row left empty", () => {
    const empty = { ...added, country: "", national_rating_id: "" };
    expect(readNationalRatingIds(saved, [empty], [])).toEqual({
      changes: [],
      problem: null,
    });
  });

  it.each([
    ["an ID without a country", { country: "" }, "country"],
    [
      "a country without an ID",
      { national_rating_id: "" },
      "national_rating_id",
    ],
    ["an ID of zero", { national_rating_id: "0" }, "national_rating_id"],
    ["a country that already has an ID", { country: "MY" }, "duplicate"],
  ])("points at %s", (_, changes, field) => {
    expect(
      readNationalRatingIds(saved, [{ ...added, ...changes }], []),
    ).toEqual({
      changes: [],
      problem: { key: 1, field },
    });
  });

  it("points at the second of two added IDs for one country", () => {
    const second = { ...added, key: 2 };
    expect(readNationalRatingIds(saved, [added, second], []).problem).toEqual({
      key: 2,
      field: "duplicate",
    });
  });
});

describe("applyChanges", () => {
  it("confirms only what a rating list we import can confirm", () => {
    const kept = nationalRatingIdsOf([SG]);
    expect(
      applyChanges(kept, [
        { country: "MY", national_rating_id: 1 },
        { country: "TH", national_rating_id: 88 },
        { country: "SG", national_rating_id: null },
      ]),
    ).toEqual([
      { country: "MY", national_rating_id: 1, verified: true, rating: null },
      { country: "TH", national_rating_id: 88, verified: false, rating: null },
    ]);
    expect(
      applyChanges(kept, [
        { country: "MY", national_rating_id: 1, accept_unlisted: true },
      ])[0].verified,
    ).toBe(false);
  });
});
