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

const BRANCHED = new Set(["plural", "select", "selectordinal"]);

function placeholders(message: string): string[] {
  const names = new Set<string>();
  let i = 0;
  const read = (pattern: RegExp) => {
    const match = pattern.exec(message.slice(i));
    if (!match) throw new Error(`Unparseable message: ${message}`);
    i += match[0].length;
    return match[1];
  };
  const text = (nested: boolean) => {
    while (i < message.length) {
      const char = message[i++];
      if (char === "{") argument();
      else if (char === "}" && nested) return;
    }
  };
  const argument = () => {
    names.add(read(/^\s*(\w+)\s*/));
    if (message[i++] === "}") return;
    const type = read(/^\s*(\w+)\s*/);
    if (!BRANCHED.has(type)) {
      read(/^([^}]*)\}/);
      return;
    }
    i++;
    while (message[i] !== "}") {
      read(/^\s*([^\s{}]+)\s*/);
      i++;
      text(true);
      read(/^(\s*)/);
    }
    i++;
  };
  text(false);
  return [...names].sort();
}

const english = leaves(en);
const malay = leaves(ms);

describe("placeholders", () => {
  it("finds plain, plural and select arguments but not branch text", () => {
    expect(
      placeholders(
        "{name} has {count, plural, one {# game} other {# games}} as {role, select, admin {an admin} other {a {label}}}",
      ),
    ).toEqual(["count", "label", "name", "role"]);
  });
});

describe("message catalogues", () => {
  it("say national federation, never MCF", () => {
    const naming = [...english, ...malay].filter(([key, text]) =>
      /mcf/i.test(key + text),
    );
    expect(naming).toEqual([]);
  });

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
