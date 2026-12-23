import { describe, expect, it } from "vitest";
import {
  formatColumnsFromInput,
  formatOf,
  pairingSystemLabel,
  roundsFromInput,
  timeControlColumnsFromInput,
} from "../format";

describe("formatColumnsFromInput", () => {
  it("reads the wizard's labels as enum values", () => {
    expect(
      formatColumnsFromInput({
        type: "Rapid",
        system: "Round Robin",
      }),
    ).toEqual({
      time_control_category: "rapid",
      format: "round_robin",
    });
  });

  it("leaves an unset draft format NULL", () => {
    expect(formatColumnsFromInput({ type: "", system: "" })).toEqual({
      time_control_category: null,
      format: null,
    });
  });

  it.each([{ type: "bullet" }, { system: "monrad" }])("refuses %o", (input) => {
    expect(formatColumnsFromInput(input)).toBeNull();
  });
});

describe("roundsFromInput", () => {
  it("reads a count, and 0 or nothing as unset", () => {
    expect(roundsFromInput(7)).toBe(7);
    expect(roundsFromInput(0)).toBeNull();
    expect(roundsFromInput(undefined)).toBeNull();
  });

  it.each([-1, 2.5, "9"])("refuses %o", (raw) => {
    expect(roundsFromInput(raw)).toBeUndefined();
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
      formatOf({ time_control_category: "blitz", rounds: 11, format: "swiss" }),
    ).toEqual({
      type: "blitz",
      system: "swiss",
      rounds: 11,
    });
    expect(
      formatOf({ time_control_category: null, rounds: null, format: null }),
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
