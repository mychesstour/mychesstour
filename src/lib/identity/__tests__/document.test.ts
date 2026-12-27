import { describe, expect, it } from "vitest";
import {
  checkIdentityDocument,
  lastFour,
  normalizeIdNumber,
} from "../document";

const DOB = "2008-02-29";
const check = (
  id_type: unknown,
  id_country: unknown,
  id_number: unknown,
  dob: string | null = DOB,
) => checkIdentityDocument({ id_type, id_country, id_number }, dob);

describe("normalizeIdNumber", () => {
  it.each([
    ["080229-14-5678", "080229145678"],
    [" 080229 14 5678 ", "080229145678"],
    ["a 1234\u20115678", "A12345678"],
    ["\uff21\uff11\uff12", "A12"],
  ])("reads %s as %s", (typed, expected) => {
    expect(normalizeIdNumber(typed)).toBe(expected);
  });
});

describe("lastFour", () => {
  it("keeps the last 4 characters", () => {
    expect(lastFour("A12345678")).toBe("5678");
  });
});

describe("checkIdentityDocument", () => {
  it("accepts a MyKad number that matches the date of birth", () => {
    expect(check("nric", "my", "080229-14-5678")).toEqual({
      ok: true,
      document: { id_type: "nric", id_country: "MY", number: "080229145678" },
    });
  });

  it("accepts a passport from any country, with no check on its format", () => {
    expect(check("passport", "SG", "k1234567e")).toEqual({
      ok: true,
      document: { id_type: "passport", id_country: "SG", number: "K1234567E" },
    });
  });

  it.each([
    ["type", check("mykad", "MY", "1")],
    ["country", check("passport", "Malaysia", "A12345678")],
    ["country", check("passport", undefined, "A12345678")],
    ["number", check("passport", "MY", "--")],
    ["number", check("passport", "MY", 12345678)],
    ["nationalIdCountry", check("nric", "SG", "S1234567D")],
    ["myKadDigits", check("nric", "MY", "080229-14-567")],
    ["myKadDigits", check("nric", "MY", "A80229145678")],
    ["myKadBirthDate", check("nric", "MY", "080228-14-5678")],
    ["myKadBirthDate", check("nric", "MY", "080229-14-5678", null)],
    ["passportLength", check("passport", "MY", "A123")],
    ["passportLength", check("passport", "MY", "A".repeat(21))],
  ])("refuses with %s", (problem, result) => {
    expect(result).toEqual({ ok: false, problem });
  });
});
