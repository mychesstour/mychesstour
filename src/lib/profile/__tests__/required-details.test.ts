import { describe, expect, it } from "vitest";
import { missingRequiredDetails } from "../required-details";

const COMPLETE = {
  date_of_birth: "1990-01-01",
  gender: "male",
  nationality: "MY",
  id_last4: "5678",
};

describe("missingRequiredDetails", () => {
  it("is empty for a player with all four", () => {
    expect(missingRequiredDetails(COMPLETE)).toEqual([]);
  });

  it.each([
    ["date_of_birth", "date_of_birth"],
    ["gender", "gender"],
    ["nationality", "nationality"],
    ["id_last4", "identity_document"],
  ])("without %s, asks for %s", (column, detail) => {
    expect(missingRequiredDetails({ ...COMPLETE, [column]: null })).toEqual([
      detail,
    ]);
  });

  it("asks for everything without a profile", () => {
    expect(missingRequiredDetails(null)).toHaveLength(4);
  });
});
