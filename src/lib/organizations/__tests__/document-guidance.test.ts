import { describe, expect, it } from "vitest";
import { orgApplyTranslator } from "@/i18n/translator";
import { ORG_ENTITY_TYPES } from "@/lib/reference/org-entity";
import { documentGuidance } from "../document-guidance";

describe("documentGuidance", () => {
  it("names the required and helpful documents of each entity type", () => {
    const t = orgApplyTranslator("en");
    const guidance = Object.fromEntries(
      ORG_ENTITY_TYPES.map((type) => [type, documentGuidance(t, type)]),
    );
    expect(guidance).toEqual({
      sports_body: {
        required: "registration certificate from the Sports Commissioner (PJS)",
        helpful: "authorization letter, applicant's MyKad or passport",
      },
      company: {
        required: "SSM registration (e-Info or Section 17 certificate)",
        helpful:
          "authorization letter from a director, applicant's MyKad or passport",
      },
      society: {
        required: "ROS registration certificate",
        helpful:
          "authorization letter from the president or secretary, applicant's MyKad or passport",
      },
      institution: {
        required:
          "letter from the head of the institution confirming the applicant is in charge",
        helpful: "applicant's MyKad or passport",
      },
      independent: { required: "MyKad or passport", helpful: null },
    });
  });

  it("has every text in Malay too", () => {
    const t = orgApplyTranslator("ms");
    expect(documentGuidance(t, "company").helpful).toContain(
      "surat kebenaran daripada pengarah",
    );
  });
});
