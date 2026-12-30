import { missingRequiredDetails } from "@/lib/profile/required-details";
import { getAuthClaims } from "@/services/supabase/permission";
import { createClient } from "@/services/supabase/server";
import ClaimNudge from "./ClaimNudge";
import ProfileNudge from "./ProfileNudge";

export default async function NudgeSlot() {
  const claims = await getAuthClaims();
  if (!claims) return null;

  const supabase = await createClient();
  const { data: profile } = await supabase
    .from("players")
    .select("gender, nationality, ...player_details(date_of_birth, id_last4)")
    .eq("user_id", claims.id)
    .maybeSingle();

  const missing = missingRequiredDetails(profile);
  if (missing.length === 0) return null;

  return (
    <>
      {missing.includes("identity_document") && <ClaimNudge />}
      <ProfileNudge />
    </>
  );
}
