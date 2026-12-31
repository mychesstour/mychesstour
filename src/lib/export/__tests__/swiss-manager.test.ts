import { describe, expect, it } from "vitest";
import type { RosterEntry } from "@/services/registrations/roster";
import { swissManagerRows } from "../swiss-manager";

const ALICE: RosterEntry = {
  index: 1,
  registration_id: "r1",
  player_id: "p1",
  first_name: "Alice",
  last_name: "Tan",
  mct_id: "MY10000123",
  title: "WIM",
  gender: "female",
  date_of_birth: "2008-03-14",
  nationality: "MY",
  is_oku: true,
  fide_id: 5701234,
  fide_rating_verified: true,
  fide_federation: "MAS",
  fide_rating: 1750,
  national_rating_id: 1234,
  national_rating_verified: true,
  national_rating: 1690,
  tier: "standard",
  status: "confirmed",
  charged_back: false,
  dispute_lost: false,
  registered_at: "2026-11-01T02:30:00+00:00",
};

function exported(...changes: Partial<RosterEntry>[]) {
  const [header, ...rows] = swissManagerRows(
    changes.map((change) => ({ ...ALICE, ...change })),
  );
  return rows.map((row) =>
    Object.fromEntries(header.map((name, i) => [name, row[i]])),
  );
}

describe("swissManagerRows", () => {
  it("has Swiss-Manager's column names, then Group", () => {
    expect(swissManagerRows([])).toEqual([
      [
        "ID_No",
        "Name",
        "Sex",
        "Fed",
        "Clubnumber",
        "ClubName",
        "Birthday",
        "Rtg_Nat",
        "Fide_No",
        "Rtg_Int",
        "Title",
        "K",
        "Group",
      ],
    ]);
  });

  it("fills in what we know, and leaves the club and K to the organizer", () => {
    expect(exported({})).toEqual([
      {
        ID_No: 1234,
        Name: "Tan, Alice",
        Sex: "f",
        Fed: "MAS",
        Clubnumber: null,
        ClubName: null,
        Birthday: "20080314",
        Rtg_Nat: 1690,
        Fide_No: 5701234,
        Rtg_Int: 1750,
        Title: "WIM",
        K: null,
        Group: "OKU",
      },
    ]);
  });

  it("lists a player with no national or FIDE ID under their MCT ID, as unrated", () => {
    const [player] = exported({
      national_rating_id: null,
      national_rating: null,
      fide_id: null,
      fide_rating: null,
      title: null,
      gender: "male",
      is_oku: false,
    });
    expect(player).toMatchObject({
      ID_No: "MY10000123",
      Fide_No: null,
      Rtg_Nat: 0,
      Rtg_Int: 0,
      Title: null,
      Sex: null,
      Group: null,
    });
  });

  it("gives players who share an unconfirmed national rating ID their MCT IDs", () => {
    const shared = { national_rating_id: 99, national_rating_verified: false };
    expect(
      exported(
        { ...shared, mct_id: "MY10000001" },
        { ...shared, mct_id: "MY10000002" },
        { mct_id: "MY10000003" },
      ).map((row) => row.ID_No),
    ).toEqual(["MY10000001", "MY10000002", 1234]);
  });

  it("lets the player whose shared national rating ID is confirmed keep it", () => {
    expect(
      exported(
        { national_rating_verified: false, mct_id: "MY10000001" },
        { national_rating_verified: true, mct_id: "MY10000002" },
      ).map((row) => row.ID_No),
    ).toEqual(["MY10000001", 1234]);
  });

  it("keeps a national rating ID that only somebody left out of the file shares", () => {
    expect(
      exported(
        { national_rating_verified: false },
        { national_rating_verified: false, status: "pending_payment" },
      ).map((row) => row.ID_No),
    ).toEqual([1234]);
  });

  it("leaves out players who haven't paid or were charged back", () => {
    const names = exported(
      { first_name: "Paid" },
      { first_name: "Pending", status: "pending_payment" },
      { first_name: "Disputed", charged_back: true },
    ).map((row) => row.Name);
    expect(names).toEqual(["Tan, Paid"]);
  });

  it.each([
    [
      { last_name: "Muhammad Aiman", first_name: "Bin Abdul Rahman Shah" },
      "Muhammad Aiman, Bin Abdul Rahman",
    ],
    [{ last_name: "Müller", first_name: "Zoë" }, "Müller, Zoë"],
    [{ last_name: "陈", first_name: "小明" }, "陈, 小明"],
    [{ last_name: null, first_name: "Aina" }, "Aina"],
  ])("writes the name as last name, first name: %j", (name, expected) => {
    expect(exported(name)[0].Name).toBe(expected);
    expect(expected.length).toBeLessThanOrEqual(32);
  });

  it.each([
    ["FID", "BY", "FID"],
    ["RUS", "RU", "RUS"],
    ["ENG", "GB", "ENG"],
    ["SGP", "MY", "SGP"],
    [null, "BY", "BLR"],
  ])(
    "with FIDE listing %s for a player from %s, gives %s",
    (fide_federation, nationality, expected) => {
      expect(exported({ fide_federation, nationality })[0].Fed).toBe(expected);
    },
  );

  it("leaves the federation empty when the country has no single one", () => {
    expect(
      exported(
        { fide_federation: null, nationality: "GB" },
        { fide_federation: null, nationality: null },
      ),
    ).toMatchObject([{ Fed: null }, { Fed: null }]);
  });
});
