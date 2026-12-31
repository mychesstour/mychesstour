import {
  createBrowserClient,
  parseCookieHeader,
  serializeCookieHeader,
  type CookieMethodsBrowser,
} from "@supabase/ssr";
import { isSessionOnly, stripPersistence } from "@/lib/auth/session-cookie";
import type { Database } from "./database";

function readCookies() {
  return parseCookieHeader(document.cookie).map(({ name, value }) => ({
    name,
    value: value ?? "",
  }));
}

const documentCookies: CookieMethodsBrowser = {
  getAll: readCookies,
  setAll(cookiesToSet) {
    const toSet = isSessionOnly(readCookies())
      ? stripPersistence(cookiesToSet)
      : cookiesToSet;
    toSet.forEach(({ name, value, options }) => {
      document.cookie = serializeCookieHeader(name, value, options);
    });
  },
};

export function createClient() {
  return createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY!,
    typeof document === "undefined" ? {} : { cookies: documentCookies },
  );
}
