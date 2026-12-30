import type { useTranslations } from "next-intl";
import type { OrgEntityType } from "@/lib/reference/org-entity";

export interface DocumentGuidance {
  required: string;
  helpful: string | null;
}

export function documentGuidance(
  t: ReturnType<typeof useTranslations<"OrgApply">>,
  entityType: OrgEntityType,
): DocumentGuidance {
  return {
    required: t(`entity.${entityType}.docLabel`),
    helpful:
      entityType === "independent"
        ? null
        : t(`entity.${entityType}.helpfulDocs`),
  };
}
