export type LegalVariant = "page" | "modal";

export interface LegalContentProps {
  variant: LegalVariant;
}

export function linkTarget(variant: LegalVariant) {
  return variant === "modal"
    ? { target: "_blank", rel: "noopener noreferrer" }
    : {};
}
