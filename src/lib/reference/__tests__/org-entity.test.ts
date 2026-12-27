import { describe, expect, it } from "vitest";
import {
  ORG_ENTITY_TYPES,
  isOrgEntityType,
  needsRegistrationNumber,
} from "../org-entity";

describe("org entity rules", () => {
  it("asks every type but an independent organizer or an institution for a registration number", () => {
    expect(ORG_ENTITY_TYPES.filter(needsRegistrationNumber)).toEqual([
      "sports_body",
      "company",
      "society",
    ]);
  });

  it("knows the database's entity types only", () => {
    expect(isOrgEntityType("institution")).toBe(true);
    expect(isOrgEntityType("individual")).toBe(false);
    expect(isOrgEntityType(3)).toBe(false);
  });
});
