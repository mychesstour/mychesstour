import type { Metadata } from "next";
import { redirect } from "next/navigation";
import NavBar from "@/components/NavBar";
import { loadProfileClaims } from "@/services/profile-claims/queue";
import { getAuthClaims } from "@/services/supabase/permission";
import { createClient } from "@/services/supabase/server";
import ProfileClaimsClient from "./_components/ProfileClaimsClient";

export const metadata: Metadata = {
  title: "Profile Claims",
  description: "Review requests to take over an old player profile.",
};

export const dynamic = "force-dynamic";

export default async function AdminProfileClaimsPage() {
  const claims = await getAuthClaims();
  if (!claims) redirect("/auth/login");

  const supabase = await createClient();
  const { data: allowed, error } = await supabase.rpc("has_global_permission", {
    p_permission: "platform.profile_claim.read",
  });
  if (error || !allowed) redirect("/");

  const requests = await loadProfileClaims();

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <ProfileClaimsClient claims={requests} />
    </div>
  );
}
