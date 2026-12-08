import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import ms from "../messages/ms.json";

type Tree = { [key: string]: string | Tree };

function leaves(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else leaves(value, path).forEach((v, k) => out.set(k, v));
  }
  return out;
}

function placeholders(message: string): string[] {
  return [...message.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();
}

const english = leaves(en);
const malay = leaves(ms);

describe("message catalogues", () => {
  it("have the same keys in English and Bahasa Malaysia", () => {
    expect([...malay.keys()].sort()).toEqual([...english.keys()].sort());
  });

  it("have no empty messages", () => {
    for (const [key, value] of [...english, ...malay]) {
      expect(value.trim(), key).not.toBe("");
    }
  });

  it("use the same placeholders in both languages", () => {
    for (const [key, value] of english) {
      expect(placeholders(malay.get(key) ?? ""), key).toEqual(
        placeholders(value),
      );
    }
  });
});
