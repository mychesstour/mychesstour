import {
  DEFAULT_LOCALE,
  isLocale,
  LOCALE_COOKIE,
  type Locale,
} from "./locales";

function savedLocale(request: Request): Locale | null {
  const cookies = request.headers.get("cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === LOCALE_COOKIE && isLocale(value)) return value;
  }
  return null;
}

function acceptedLocale(request: Request): Locale | null {
  const header = request.headers.get("accept-language");
  if (!header) return null;
  const ranked = header
    .split(",")
    .map((entry, index) => {
      const [tag, ...params] = entry.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return {
        language: tag.trim().toLowerCase().split("-")[0],
        quality: q ? Number(q.slice(2)) : 1,
        index,
      };
    })
    .filter((entry) => entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  return (
    (ranked.find((entry) => isLocale(entry.language))?.language as
      | Locale
      | undefined) ?? null
  );
}

export function requestLocale(request: Request): Locale {
  return savedLocale(request) ?? acceptedLocale(request) ?? DEFAULT_LOCALE;
}
