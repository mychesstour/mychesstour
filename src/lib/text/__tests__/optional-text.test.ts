import { describe, expect, it } from "vitest";
import { optionalText } from "../optional-text";

describe("optionalText", () => {
  it("trims a filled string", () => {
    expect(optionalText("  Dewan Besar ")).toBe("Dewan Besar");
  });

  it("is null for blank text and anything that isn't a string", () => {
    expect(optionalText("   ")).toBeNull();
    expect(optionalText("")).toBeNull();
    expect(optionalText(undefined)).toBeNull();
    expect(optionalText(42)).toBeNull();
  });
});
