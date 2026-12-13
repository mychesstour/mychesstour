import { describe, expect, it } from "vitest";
import { normalizeRestrictions } from "../restrictions";

describe("normalizeRestrictions", () => {
  it("treats anything but an array as no restrictions", () => {
    expect(normalizeRestrictions(undefined)).toEqual({
      ok: true,
      restrictions: null,
    });
    expect(normalizeRestrictions({ type: "nationality" })).toEqual({
      ok: true,
      restrictions: null,
    });
  });

  it("stores a nationality as its upper-case alpha-2 code", () => {
    expect(
      normalizeRestrictions([
        { type: "nationality", value: "my" },
        { type: "age", max: 20 },
      ]),
    ).toEqual({
      ok: true,
      restrictions: [
        { type: "nationality", value: "MY" },
        { type: "age", max: 20 },
      ],
    });
  });

  it.each(["Malaysia", "MYS", "XX", "", undefined])(
    "refuses a nationality of %s",
    (value) => {
      expect(normalizeRestrictions([{ type: "nationality", value }])).toEqual({
        ok: false,
      });
    },
  );
});
