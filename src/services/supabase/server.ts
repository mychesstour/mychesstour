import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { isSessionOnly, stripPersistence } from "@/lib/auth/session-cookie";
import type { Database } from "./database";

export async function createClient(opts?: { sessionOnly?: boolean }) {
  const cookieStore = await cookies();

  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          const sessionOnly =
            opts?.sessionOnly ?? isSessionOnly(cookieStore.getAll());
          const toSet = sessionOnly
            ? stripPersistence(cookiesToSet)
            : cookiesToSet;
          try {
            toSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            );
          } catch {}
        },
      },
    },
  );
}
