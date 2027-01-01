import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { LOCALES } from "@/i18n/locales";
import {
  OKU_PRIZE_CONSENT_SINCE,
  ON_BEHALF_CONSENT_HISTORY,
  ORGANIZER_AGREEMENT_HISTORY,
  ORGANIZER_AGREEMENT_VERSION,
  SENSITIVE_DATA_CONSENT_HISTORY,
  TERMS_HISTORY,
  TERMS_VERSION,
  acceptedLegalVersionPath,
  changesSince,
  coversOkuPrizes,
  currentConsent,
  currentLegalVersion,
  legalPath,
  legalVersionPeriod,
  supersededLegalVersions,
  versionPeriod,
  formatLegalVersion,
  onBehalfConsent,
  isSensitiveDataCategory,
} from "../legal";

const VERSIONS = {
  TERMS_VERSION,
  ORGANIZER_AGREEMENT_VERSION,
};

const HISTORIES = {
  TERMS_HISTORY,
  ORGANIZER_AGREEMENT_HISTORY,
};

describe("legal version constants", () => {
  it.each(Object.entries(VERSIONS))("%s is date-shaped", (_name, version) => {
    expect(version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each(Object.entries(VERSIONS))(
    "%s fits the varchar(20) column",
    (_name, version) => {
      expect(version.length).toBeGreaterThan(0);
      expect(version.length).toBeLessThanOrEqual(20);
    },
  );

  it.each(Object.entries(VERSIONS))(
    "%s is a real calendar date",
    (_name, version) => {
      const [year, month, day] = version.split("-").map(Number);
      const parsed = new Date(Date.UTC(year, month - 1, day));
      expect(parsed.getUTCFullYear()).toBe(year);
      expect(parsed.getUTCMonth()).toBe(month - 1);
      expect(parsed.getUTCDate()).toBe(day);
    },
  );
});

describe("current_organizer_agreement_version()", () => {
  it("matches ORGANIZER_AGREEMENT_VERSION", () => {
    const dir = path.join(process.cwd(), "supabase/migrations");
    const versions = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .flatMap((file) =>
        [
          ...fs
            .readFileSync(path.join(dir, file), "utf-8")
            .matchAll(
              /FUNCTION current_organizer_agreement_version\(\)[\s\S]*?SELECT '([^']+)'/g,
            ),
        ].map((match) => match[1]),
      );
    expect(versions.at(-1)).toBe(ORGANIZER_AGREEMENT_VERSION);
  });
});

describe("naming the winner of an OKU prize", () => {
  const NAMES = {
    en: /OKU prize, .+ name is shown publicly/,
    ms: /hadiah OKU, nama.+ dipaparkan kepada umum/,
  };
  const histories = {
    own: SENSITIVE_DATA_CONSENT_HISTORY.health,
    ...ON_BEHALF_CONSENT_HISTORY.health,
  };

  it("is in every health statement someone agrees to now", () => {
    for (const history of Object.values(histories)) {
      expect(history[0].version >= OKU_PRIZE_CONSENT_SINCE).toBe(true);
      for (const locale of LOCALES) {
        expect(history[0].statement[locale]).toMatch(NAMES[locale]);
      }
    }
  });

  it("is covered by exactly the versions that say so", () => {
    for (const entry of Object.values(histories).flat()) {
      expect(NAMES.en.test(entry.statement.en)).toBe(
        entry.version >= OKU_PRIZE_CONSENT_SINCE,
      );
    }
  });

  it("needs a grant that isn't withdrawn", () => {
    const grant = { version: OKU_PRIZE_CONSENT_SINCE, withdrawn_at: null };
    expect(coversOkuPrizes(grant)).toBe(true);
    expect(coversOkuPrizes({ ...grant, version: "2026-11-19" })).toBe(false);
    expect(
      coversOkuPrizes({ ...grant, withdrawn_at: "2026-12-30T00:00:00Z" }),
    ).toBe(false);
    expect(coversOkuPrizes(null)).toBe(false);
  });

  it("starts at the same version in public_tournament_winners()", () => {
    const dir = path.join(process.cwd(), "supabase/migrations");
    const versions = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .flatMap((file) =>
        [
          ...fs
            .readFileSync(path.join(dir, file), "utf-8")
            .matchAll(
              /FUNCTION public_tournament_winners\(p_[\s\S]*?s\.version >= '([^']+)'/g,
            ),
        ].map((match) => match[1]),
      );
    expect(versions.at(-1)).toBe(OKU_PRIZE_CONSENT_SINCE);
  });
});

describe("formatLegalVersion", () => {
  it("renders a version as the date shown under a document title", () => {
    expect(formatLegalVersion("2026-08-02")).toBe("2 August 2026");
    expect(formatLegalVersion("2025-06-01")).toBe("1 June 2025");
    expect(formatLegalVersion("2026-12-25")).toBe("25 December 2026");
  });

  it("does not shift the day (calendar date, not an instant)", () => {
    expect(formatLegalVersion("2026-01-01")).toBe("1 January 2026");
    expect(formatLegalVersion("2026-12-31")).toBe("31 December 2026");
  });

  it("renders both live constants without falling back", () => {
    for (const version of Object.values(VERSIONS)) {
      expect(formatLegalVersion(version)).not.toBe(version);
    }
  });

  it("names the month in Bahasa Malaysia", () => {
    expect(formatLegalVersion("2026-08-02", "ms")).toBe("2 Ogos 2026");
    expect(formatLegalVersion("2026-12-09", "ms")).toBe("9 Disember 2026");
  });

  it("returns malformed input unchanged rather than throwing", () => {
    expect(formatLegalVersion("v1.2.3")).toBe("v1.2.3");
    expect(formatLegalVersion("")).toBe("");
    expect(formatLegalVersion("2026-13-02")).toBe("2026-13-02");
  });
});

describe("version histories", () => {
  it.each(Object.entries(HISTORIES))("%s is newest first", (_name, history) => {
    const versions = history.map((entry) => entry.version);
    const sorted = [...versions].sort().reverse();
    expect(versions).toEqual(sorted);
  });

  it.each(Object.entries(HISTORIES))(
    "%s has no duplicate versions",
    (_name, history) => {
      const versions = history.map((entry) => entry.version);
      expect(new Set(versions).size).toBe(versions.length);
    },
  );

  it.each(Object.entries(HISTORIES))(
    "%s describes every version",
    (_name, history) => {
      for (const entry of history) {
        expect(entry.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        for (const locale of LOCALES) {
          expect(entry.changes[locale].length).toBeGreaterThan(0);
          for (const change of entry.changes[locale]) {
            expect(change.trim().length).toBeGreaterThan(0);
          }
        }
      }
    },
  );

  it.each(Object.entries(HISTORIES))(
    "%s summarises each version in the same number of points in every language",
    (_name, history) => {
      for (const entry of history) {
        expect(entry.changes.ms).toHaveLength(entry.changes.en.length);
      }
    },
  );

  it.each(Object.entries(HISTORIES))(
    "%s says both language versions are equal",
    (_name, history) => {
      expect(history[0].changes.en.join(" ")).toMatch(
        /Both versions have equal legal effect/,
      );
      expect(history[0].changes.ms.join(" ")).toMatch(
        /Kedua-dua versi mempunyai kesan undang-undang yang sama/,
      );
    },
  );

  it("derives the current version from the newest entry", () => {
    expect(TERMS_VERSION).toBe(TERMS_HISTORY[0].version);
    expect(ORGANIZER_AGREEMENT_VERSION).toBe(
      ORGANIZER_AGREEMENT_HISTORY[0].version,
    );
  });
});

describe("changesSince", () => {
  const both = (...changes: string[]) => ({
    en: changes,
    ms: changes.map((change) => `${change}-ms`),
  });
  const HISTORY = [
    { version: "2026-08-02", changes: both("c3a", "c3b") },
    { version: "2026-03-01", changes: both("c2") },
    { version: "2025-06-01", changes: both("c1") },
  ];

  it("returns nothing for a reader already on the current version", () => {
    expect(changesSince(HISTORY, "2026-08-02", "en")).toEqual([]);
  });

  it("covers every version a reader skipped, not just the latest", () => {
    expect(changesSince(HISTORY, "2025-06-01", "en")).toEqual([
      "c3a",
      "c3b",
      "c2",
    ]);
  });

  it("returns the whole history when no version was ever accepted", () => {
    expect(changesSince(HISTORY, null, "en")).toEqual([
      "c3a",
      "c3b",
      "c2",
      "c1",
    ]);
  });

  it("treats an unknown older version as behind everything after it", () => {
    expect(changesSince(HISTORY, "2020-01-01", "en")).toEqual([
      "c3a",
      "c3b",
      "c2",
      "c1",
    ]);
  });

  it("returns the changes in the reader's language", () => {
    expect(changesSince(HISTORY, "2025-06-01", "ms")).toEqual([
      "c3a-ms",
      "c3b-ms",
      "c2-ms",
    ]);
  });

  it("orders changes newest first", () => {
    const [first] = changesSince(HISTORY, "2025-06-01", "en");
    expect(first).toBe("c3a");
  });

  it("works on the real histories without throwing", () => {
    expect(changesSince(TERMS_HISTORY, TERMS_VERSION, "en")).toEqual([]);
    expect(changesSince(TERMS_HISTORY, null, "en").length).toBeGreaterThan(0);
    expect(
      changesSince(
        ORGANIZER_AGREEMENT_HISTORY,
        ORGANIZER_AGREEMENT_VERSION,
        "en",
      ),
    ).toEqual([]);
  });
});

describe("legal document versions", () => {
  const history = [
    { version: "2027-03-01", changes: { en: [], ms: [] } },
    { version: "2027-01-15", changes: { en: [], ms: [] } },
    { version: "2026-12-09", changes: { en: [], ms: [] } },
  ];

  it("gives each version the dates it was in force", () => {
    expect(versionPeriod(history, "2027-03-01")).toEqual({
      version: "2027-03-01",
      from: "2027-03-01",
      until: null,
    });
    expect(versionPeriod(history, "2026-12-09")).toEqual({
      version: "2026-12-09",
      from: "2026-12-09",
      until: "2027-01-15",
    });
    expect(versionPeriod(history, "2026-11-18")).toBeNull();
  });

  it("versions the Privacy Policy with the Terms", () => {
    expect(currentLegalVersion("terms")).toBe(TERMS_VERSION);
    expect(currentLegalVersion("privacy")).toBe(TERMS_VERSION);
    expect(currentLegalVersion("organizerAgreement")).toBe(
      ORGANIZER_AGREEMENT_VERSION,
    );
  });

  it("knows the current version is still in force", () => {
    expect(
      legalVersionPeriod("organizerAgreement", ORGANIZER_AGREEMENT_VERSION),
    ).toEqual({
      version: ORGANIZER_AGREEMENT_VERSION,
      from: ORGANIZER_AGREEMENT_VERSION,
      until: null,
    });
    expect(legalVersionPeriod("terms", "2026-11-18")).toBeNull();
  });

  it("lists every version but the current one as superseded", () => {
    expect(supersededLegalVersions("terms")).toHaveLength(
      TERMS_HISTORY.length - 1,
    );
    expect(
      supersededLegalVersions("organizerAgreement").map((p) => p.version),
    ).not.toContain(ORGANIZER_AGREEMENT_VERSION);
  });

  it("links the current version to the document's own page", () => {
    expect(legalPath("terms")).toBe("/terms");
    expect(legalPath("privacy", TERMS_VERSION)).toBe("/privacy");
    expect(legalPath("organizerAgreement", ORGANIZER_AGREEMENT_VERSION)).toBe(
      "/organizer-agreement",
    );
    expect(legalPath("organizerAgreement", "2026-01-01")).toBe(
      "/organizer-agreement/2026-01-01",
    );
  });

  it("links an accepted version only when its wording is archived", () => {
    expect(
      acceptedLegalVersionPath(
        "organizerAgreement",
        ORGANIZER_AGREEMENT_VERSION,
      ),
    ).toBe("/organizer-agreement");
    expect(
      acceptedLegalVersionPath("organizerAgreement", "2026-11-18"),
    ).toBeNull();
    expect(acceptedLegalVersionPath("organizerAgreement", null)).toBeNull();
  });
});

describe("sensitive data consent statements", () => {
  it.each(Object.entries(SENSITIVE_DATA_CONSENT_HISTORY))(
    "%s is newest first, with date-shaped unique versions",
    (_category, history) => {
      const versions = history.map((entry) => entry.version);
      expect(versions.length).toBeGreaterThan(0);
      expect(versions).toEqual([...versions].sort().reverse());
      expect(new Set(versions).size).toBe(versions.length);
      for (const entry of history) {
        expect(entry.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(formatLegalVersion(entry.version)).not.toBe(entry.version);
        for (const locale of LOCALES) {
          expect(entry.statement[locale].trim().length).toBeGreaterThan(0);
        }
      }
    },
  );

  it("currentConsent returns the newest statement", () => {
    expect(currentConsent("health")).toBe(
      SENSITIVE_DATA_CONSENT_HISTORY.health[0],
    );
  });

  it("each statement says how to withdraw", () => {
    expect(currentConsent("health").statement.en).toMatch(/withdraw/i);
    expect(currentConsent("health").statement.ms).toMatch(/menarik balik/);
  });

  it("isSensitiveDataCategory accepts exactly the database enum values", () => {
    expect(isSensitiveDataCategory("health")).toBe(true);
    expect(isSensitiveDataCategory("financial")).toBe(false);
    expect(isSensitiveDataCategory("terms")).toBe(false);
    expect(isSensitiveDataCategory(undefined)).toBe(false);
  });

  it("categories match the sensitive_data_category enum", () => {
    const sql = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/0053_sensitive_data_consents_table.sql",
      ),
      "utf-8",
    );
    const match = sql.match(
      /CREATE TYPE sensitive_data_category AS ENUM \(([^)]*)\)/,
    );
    const values = match?.[1].match(/'([^']+)'/g)?.map((v) => v.slice(1, -1));
    expect(values?.sort()).toEqual(
      Object.keys(SENSITIVE_DATA_CONSENT_HISTORY).sort(),
    );
  });
});

describe("consent recorded on a player's behalf (#717)", () => {
  const cases = (["health"] as const).flatMap((category) =>
    (["minor", "authorised"] as const).map(
      (basis) => [category, basis] as const,
    ),
  );

  it.each(cases)(
    "%s / %s has a dated, newest-first history",
    (category, basis) => {
      const history = ON_BEHALF_CONSENT_HISTORY[category][basis];
      expect(history.length).toBeGreaterThan(0);
      for (const entry of history) {
        expect(entry.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        for (const locale of LOCALES) {
          expect(entry.statement[locale].trim().length).toBeGreaterThan(0);
        }
      }
      const versions = history.map((entry) => entry.version);
      expect(versions).toEqual([...versions].sort().reverse());
      expect(onBehalfConsent(category, basis)).toBe(history[0]);
    },
  );

  it.each(["health"] as const)(
    "a guardian of a minor consents on the child's behalf, a helper records the player's agreement (%s)",
    (category) => {
      expect(onBehalfConsent(category, "minor").statement.en).toMatch(
        /^As this player's parent or legal guardian, I consent on their behalf/,
      );
      expect(onBehalfConsent(category, "authorised").statement.en).toMatch(
        /^This player has agreed to/,
      );
      expect(onBehalfConsent(category, "authorised").statement.en).toMatch(
        /asked me to record that for them/,
      );
    },
  );
});
