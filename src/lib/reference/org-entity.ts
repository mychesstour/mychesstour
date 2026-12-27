export type OrgEntityType =
  | "sports_body"
  | "company"
  | "society"
  | "institution"
  | "independent";

export const ORG_ENTITY_TYPES: readonly OrgEntityType[] = [
  "sports_body",
  "company",
  "society",
  "institution",
  "independent",
];

export const ORG_ENTITY_LABELS: Record<OrgEntityType, string> = {
  sports_body: "Sports body (Sports Commissioner)",
  company: "Company (Sdn Bhd / Enterprise)",
  society: "Society / Association",
  institution: "School, university or other institution",
  independent: "Independent organizer",
};

export function needsRegistrationNumber(entityType: OrgEntityType): boolean {
  return entityType !== "independent" && entityType !== "institution";
}

export function companyRegistrationNumber(value: string): string | null {
  const number = value.replace(/[\s\-–—]/g, "");
  return /^[0-9]{12}$/.test(number) ? number : null;
}

export function isOrgEntityType(value: unknown): value is OrgEntityType {
  return (
    typeof value === "string" &&
    (ORG_ENTITY_TYPES as readonly string[]).includes(value)
  );
}
