import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { loadTemplate } from "../template-source";
import { LOCALES } from "@/i18n/locales";

const TEMPLATES_DIR = path.join(process.cwd(), "src/services/email/templates");

const cases = LOCALES.flatMap((locale) =>
  fs
    .readdirSync(path.join(TEMPLATES_DIR, locale))
    .filter((name) => name.endsWith(".html"))
    .sort()
    .map((name) => [locale, name] as const),
);

describe("loadTemplate", () => {
  it.each(cases)(
    "bundles %s/%s with the same contents as the file",
    (locale, name) => {
      expect(loadTemplate(name, locale)).toBe(
        fs.readFileSync(path.join(TEMPLATES_DIR, locale, name), "utf-8"),
      );
    },
  );

  it("throws for a template that does not exist", () => {
    expect(() => loadTemplate("does-not-exist.html", "en")).toThrow(
      "Unknown email template: en/does-not-exist.html",
    );
  });

  it("throws for a template with no Malay version", () => {
    expect(() => loadTemplate("admin-payout-alert.html", "ms")).toThrow(
      "Unknown email template: ms/admin-payout-alert.html",
    );
  });
});
