import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));

import NameGuidePage, { generateMetadata } from "../page";
import { malayTranslator } from "@/test/intl";
import { NAME_GROUPS } from "@/lib/reference/name-examples";

describe("NameGuidePage", async () => {
  const html = renderToStaticMarkup(await NameGuidePage());

  it("has a title", async () => {
    expect((await generateMetadata()).title).toBe("How to Enter Your Name");
  });

  it("renders every group and example", () => {
    for (const group of NAME_GROUPS) {
      expect(html).toContain(
        {
          malay: "Malay names",
          chinese: "Chinese names",
          indian: "Indian names",
          other: "Other names",
        }[group.id],
      );
      for (const example of group.examples) {
        expect(html).toContain(
          `<td>${example.onId.replace(/'/g, "&#x27;")}${example.passport ? " (passport)" : ""}</td>`,
        );
      }
    }
  });

  it("explains what goes in each field", () => {
    expect(html).toContain(
      "Last name</strong> is the part that comes from your family",
    );
    expect(html).toContain("Leave out bin, binti, a/l, a/p, s/o, d/o and anak");
  });

  it("has a Bahasa Malaysia heading and note for every group", () => {
    const t = malayTranslator("NameGuide");
    for (const group of NAME_GROUPS) {
      expect(t(`groups.${group.id}.heading` as never)).toMatch(/^Nama /);
      expect(t(`groups.${group.id}.note` as never).length).toBeGreaterThan(0);
    }
  });
});
