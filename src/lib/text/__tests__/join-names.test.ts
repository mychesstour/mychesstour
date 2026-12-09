import { describe, expect, it } from "vitest";
import { joinNames } from "../join-names";

describe("joinNames", () => {
  it("returns a single name as it is", () => {
    expect(joinNames(["Aina"])).toBe("Aina");
  });

  it("joins names with commas and 'and' in English", () => {
    expect(joinNames(["Aina", "Wei Ming", "Ravi"])).toBe(
      "Aina, Wei Ming and Ravi",
    );
  });

  it("joins names with 'dan' in Bahasa Malaysia", () => {
    expect(joinNames(["Aina", "Wei Ming"], "ms")).toBe("Aina dan Wei Ming");
  });
});
