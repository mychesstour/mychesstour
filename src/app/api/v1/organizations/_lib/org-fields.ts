import { errorText } from "@/i18n/api-locale";
// Field rules shared by the two surfaces that write an organization's public
// profile: the application POST (which creates the row) and the settings PATCH
// (which edits it). They must agree — an organizer who cannot re-save what they
// originally submitted is a bug, and the only way to guarantee that is one copy
// of each rule.

export type OrgLink = {
  url: string;
  label: string;
};

/**
 * Returns an error message, or null when `value` is an acceptable links array.
 * `null`/absent is acceptable — links are optional.
 */
export function validateOrgLinks(value: unknown): string | null {
  if (value == null) return null;

  if (!Array.isArray(value)) return errorText("linksNotArray");

  for (const link of value) {
    if (!link || typeof link !== "object" || Array.isArray(link)) {
      return errorText("linkNotObject");
    }

    const l = link as Record<string, unknown>;

    if (typeof l.label !== "string" || l.label.trim() === "") {
      return errorText("linkLabelRequired");
    }

    if (typeof l.url !== "string" || l.url.trim() === "") {
      return errorText("linkUrlRequired");
    }
  }

  return null;
}
