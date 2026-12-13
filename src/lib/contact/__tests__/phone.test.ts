import { describe, expect, it } from "vitest";

import { composePhone, normalizePhone, splitPhone } from "../phone";

describe("normalizePhone", () => {
  it("strips separators from an international number", () => {
    expect(normalizePhone(" +60 12-345 6789 ")).toBe("+60123456789");
    expect(normalizePhone("+1 (415) 555.0123")).toBe("+14155550123");
  });

  it("refuses a number without its country code", () => {
    expect(normalizePhone("012-345 6789")).toBeNull();
    expect(normalizePhone("+0123456789")).toBeNull();
  });

  it("refuses one that is too short or too long", () => {
    expect(normalizePhone("+60123")).toBeNull();
    expect(normalizePhone("+6012345678901234")).toBeNull();
  });
});

describe("composePhone", () => {
  it("joins the country code and the number, dropping the trunk 0", () => {
    expect(composePhone("60", "012-345 6789")).toBe("+60123456789");
    expect(composePhone("+65", "9123 4567")).toBe("+6591234567");
  });

  it("keeps the leading 0 where the country dials it internationally", () => {
    expect(composePhone("39", "06 1234 5678")).toBe("+390612345678");
  });

  it("is empty when nothing was entered", () => {
    expect(composePhone("", "  ")).toBeNull();
  });

  it("takes a number typed in international form as it is", () => {
    expect(composePhone("60", "+65 9123 4567")).toBe("+65 9123 4567");
  });

  it("sends a number with no country code as typed, for the server to refuse", () => {
    expect(composePhone("", "012-345 6789")).toBe("012-345 6789");
  });
});

describe("splitPhone", () => {
  it("splits off a one, two or three digit country code", () => {
    expect(splitPhone("+14155550123")).toEqual({
      countryCode: "1",
      number: "4155550123",
    });
    expect(splitPhone("+60123456789")).toEqual({
      countryCode: "60",
      number: "123456789",
    });
    expect(splitPhone("+6738123456")).toEqual({
      countryCode: "673",
      number: "8123456",
    });
  });

  it("leaves a missing or unrecognised value in the number field", () => {
    expect(splitPhone(null)).toEqual({ countryCode: "", number: "" });
    expect(splitPhone("012-345")).toEqual({
      countryCode: "",
      number: "012-345",
    });
  });
});
