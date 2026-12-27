import type { createClient } from "@/services/supabase/server";

type SessionClient = Awaited<ReturnType<typeof createClient>>;

interface Person {
  first_name: string;
  last_name: string;
}

export async function loadPeople(
  supabase: SessionClient,
  userIds: string[],
): Promise<
  { ok: true; byUserId: Map<string, Person> } | { ok: false; error: unknown }
> {
  if (userIds.length === 0) return { ok: true, byUserId: new Map() };

  const { data, error } = await supabase
    .from("players")
    .select("user_id, first_name, last_name")
    .in("user_id", userIds);
  if (error) return { ok: false, error };

  return {
    ok: true,
    byUserId: new Map(
      data.flatMap(({ user_id, ...person }) =>
        user_id ? [[user_id, person] as const] : [],
      ),
    ),
  };
}
