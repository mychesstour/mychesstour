import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database";

export function createAnonClient() {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}
