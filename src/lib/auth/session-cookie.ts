export const SESSION_ONLY_COOKIE = "mct_session_only";

type CookieToSet = {
  name: string;
  value: string;
  options?: Record<string, unknown>;
};

export function isSessionOnly(
  cookies: ReadonlyArray<{ name: string; value: string }>,
): boolean {
  return cookies.some(
    ({ name, value }) => name === SESSION_ONLY_COOKIE && value === "1",
  );
}

export function stripPersistence<T extends CookieToSet>(
  cookiesToSet: T[],
): T[] {
  return cookiesToSet.map((cookie) => {
    if (!cookie.name.startsWith("sb-")) return cookie;
    if (cookie.options?.maxAge === 0) return cookie;
    const options = { ...(cookie.options ?? {}) };
    delete options.maxAge;
    delete options.expires;
    return { ...cookie, options };
  });
}
