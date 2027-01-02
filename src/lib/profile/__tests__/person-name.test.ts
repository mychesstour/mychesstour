import { describe, expect, it } from "vitest";
import { normalizePersonName } from "@/lib/profile/person-name";
import { NAME_GROUPS } from "@/lib/reference/name-examples";

describe("normalizePersonName", () => {
  it.each([
    ["magnus", "Magnus"],
    ["CARLSEN", "Carlsen"],
    ["mAGNUS", "Magnus"],
    ["MAgnus", "Magnus"],
    ["WEI MING", "Wei Ming"],
    ["  nur   aisyah ", "Nur Aisyah"],
    ["ABDUL-RAHMAN", "Abdul-Rahman"],
    ["j.r.", "J.R."],
    ["ÉLODIE", "Élodie"],
    ["e\u0301LODIE", "Élodie"],
  ])("saves %j as %j", (typed, saved) => {
    expect(normalizePersonName(typed)).toBe(saved);
  });

  it.each([
    ["D'CRUZ", "D'Cruz"],
    ["o'brien", "O'Brien"],
    ["o’brien", "O’Brien"],
    ["MAS'UD", "Mas'ud"],
    ["ma'arof", "Ma'arof"],
    ["A'ISYAH", "A'isyah"],
    ["DATO' ONN", "Dato' Onn"],
  ])("handles the apostrophe in %j", (typed, saved) => {
    expect(normalizePersonName(typed)).toBe(saved);
  });

  it.each(["McDonald", "DeSouza", "Dell'Acqua", "N'Golo"])(
    "keeps the capitals typed in %s",
    (name) => {
      expect(normalizePersonName(name)).toBe(name);
    },
  );

  it("turns every name guide example into the guide's own spelling", () => {
    const names = NAME_GROUPS.flatMap((group) =>
      group.examples.flatMap((e) => [e.firstName, e.lastName]),
    );
    for (const name of names) {
      expect(normalizePersonName(name)).toBe(name);
      expect(normalizePersonName(name.toUpperCase())).toBe(name);
      expect(normalizePersonName(name.toLowerCase())).toBe(name);
    }
  });
});
