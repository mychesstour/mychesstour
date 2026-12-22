import { describe, expect, it } from "vitest";
import { commissionCents, organizerReceivesCents } from "../amounts";

describe("commissionCents", () => {
  it.each([
    [2200, 8, 176],
    [2501, 8, 200],
    [10000, 8, 800],
    [2501, 7.5, 187],
    [6000, 4.35, 261],
    [3000, 2.3, 69],
    [10000, 7.25, 725],
    [0, 8, 0],
    [999, 0, 0],
  ])(
    "takes floor(%i sen × %s%%) as MCT's commission",
    (amount, rate, expected) => {
      expect(commissionCents(amount, rate, 0)).toBe(expected);
    },
  );

  it.each([
    [1000, 7, 200, 200],
    [2857, 7, 200, 200],
    [5000, 7, 200, 350],
    [1000, 0, 200, 200],
    [0, 7, 200, 0],
  ])(
    "charges at least the minimum on a paid entry (%i sen × %s%%, min %i)",
    (amount, rate, minCents, expected) => {
      expect(commissionCents(amount, rate, minCents)).toBe(expected);
    },
  );

  it("matches the database's exact numeric rounding where floating point would not", () => {
    expect(Math.floor((6000 * 4.35) / 100)).toBe(260);
    expect(commissionCents(6000, 4.35, 0)).toBe(261);
  });
});

describe("organizerReceivesCents", () => {
  it("is the entry fee less the commission", () => {
    expect(organizerReceivesCents(2200, 8, 0)).toBe(2024);
    expect(organizerReceivesCents(2501, 8, 0)).toBe(2301);
    expect(organizerReceivesCents(2501, 7.5, 0)).toBe(2314);
    expect(organizerReceivesCents(1000, 7, 200)).toBe(800);
  });
});
