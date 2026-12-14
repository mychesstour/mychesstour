import { LOCALES } from "@/i18n/locales";

const ALLOWED_QUERY_PARAMS = new Set([
  "tab",
  "status",
  "sort",
  "order",
  "page",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
]);

const LOCALE_PREFIX = `(/(?:${LOCALES.join("|")}))?`;

const SECRET_PATH_SEGMENTS: ReadonlyArray<[RegExp, string]> = [
  ...["invitations", "helper-invitations", "claim"].map(
    (segment): [RegExp, string] => [
      new RegExp(`^${LOCALE_PREFIX}/${segment}/[^/]+`),
      `$1/${segment}/:token`,
    ],
  ),
  ...["invitations", "helper-invitations", "account-claims"].map(
    (segment): [RegExp, string] => [
      new RegExp(`^/api/v1/${segment}/[^/]+`),
      `/api/v1/${segment}/:token`,
    ],
  ),
];

const PARSE_BASE = "http://path.invalid";

function scrubPath(pathname: string): string {
  for (const [pattern, replacement] of SECRET_PATH_SEGMENTS) {
    if (pattern.test(pathname)) return pathname.replace(pattern, replacement);
  }
  return pathname;
}

export function scrubUrl(value: string): string {
  const isPath = value.startsWith("/");
  let url: URL;
  try {
    url = new URL(value, isPath ? PARSE_BASE : undefined);
  } catch {
    return value;
  }

  url.hash = "";
  url.pathname = scrubPath(url.pathname);
  for (const key of [...url.searchParams.keys()]) {
    if (!ALLOWED_QUERY_PARAMS.has(key)) url.searchParams.delete(key);
  }

  const scrubbed = url.toString();
  return isPath ? scrubbed.slice(PARSE_BASE.length) : scrubbed;
}

export function scrubReferrer(value: string, siteOrigin: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  return url.origin === siteOrigin ? scrubUrl(value) : `${url.origin}/`;
}
