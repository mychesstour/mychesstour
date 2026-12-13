import { describe, expect, it } from "vitest";
import {
  formatColumnsFromInput,
  formatOf,
  pairingSystemLabel,
  timeControlColumnsFromInput,
} from "../format";

describe("formatColumnsFromInput", () => {
  it("reads the wizard's labels as enum values", () => {
    expect(
      formatColumnsFromInput({
        type: "Rapid",
        system: "Round Robin",
        rounds: 7,
      }),
    ).toEqual({
      format_type: "rapid",
      rounds: 7,
      pairing_system: "round_robin",
    });
  });

  it("leaves an unset draft format NULL", () => {
    expect(formatColumnsFromInput({ type: "", system: "", rounds: 0 })).toEqual(
      {
        format_type: null,
        rounds: null,
        pairing_system: null,
      },
    );
  });

  it.each([
    { type: "bullet" },
    { system: "monrad" },
    { rounds: -1 },
    { rounds: 2.5 },
    { rounds: "9" },
  ])("refuses %o", (input) => {
    expect(formatColumnsFromInput(input)).toBeNull();
  });
});

describe("timeControlColumnsFromInput", () => {
  it("fills a missing part with 0", () => {
    expect(timeControlColumnsFromInput({ base_minutes: 90 })).toEqual({
      base_minutes: 90,
      increment_seconds: 0,
      delay_seconds: 0,
    });
  });

  it.each([
    { base_minutes: -1 },
    { increment_seconds: 1.5 },
    { delay_seconds: 40000 },
  ])("refuses %o", (input) => {
    expect(timeControlColumnsFromInput(input)).toBeNull();
  });
});

describe("formatOf", () => {
  it("rebuilds the API's format object, with blanks for an unset draft", () => {
    expect(
      formatOf({ format_type: "blitz", rounds: 11, pairing_system: "swiss" }),
    ).toEqual({
      type: "blitz",
      system: "swiss",
      rounds: 11,
    });
    expect(
      formatOf({ format_type: null, rounds: null, pairing_system: null }),
    ).toEqual({
      type: "",
      system: "",
      rounds: 0,
    });
  });
});

describe("pairingSystemLabel", () => {
  it("labels each system", () => {
    expect(pairingSystemLabel("round_robin")).toBe("Round Robin");
    expect(pairingSystemLabel("swiss")).toBe("Swiss");
    expect(pairingSystemLabel(null)).toBe("");
  });
});
