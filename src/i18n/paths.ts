import { isLocale, type Locale } from "./locales";

const UNLOCALIZED_PREFIXES = ["/admin", "/api"];

function pathnameOf(path: string): string {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
}

export function isUnlocalizedPath(path: string): boolean {
  const pathname = pathnameOf(path);
  return UNLOCALIZED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function splitLocale(pathname: string): {
  locale: Locale | null;
  path: string;
} {
  const segment = pathnameOf(pathname).split("/")[1];
  if (!isLocale(segment)) return { locale: null, path: pathname };
  const rest = pathname.slice(segment.length + 1);
  return { locale: segment, path: rest.startsWith("/") ? rest : `/${rest}` };
}

export function localizePath(path: string, locale: Locale): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  if (isUnlocalizedPath(path) || splitLocale(path).locale) return path;
  return path === "/" || path[1] === "?" || path[1] === "#"
    ? `/${locale}${path.slice(1)}`
    : `/${locale}${path}`;
}
