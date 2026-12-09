export const HELPER_RELATIONSHIPS = [
  "carer",
  "parent",
  "coach",
  "other",
] as const;
export type HelperRelationship = (typeof HELPER_RELATIONSHIPS)[number];

export function isHelperRelationship(
  value: unknown,
): value is HelperRelationship {
  return (
    typeof value === "string" &&
    (HELPER_RELATIONSHIPS as readonly string[]).includes(value)
  );
}
