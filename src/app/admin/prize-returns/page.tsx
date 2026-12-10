import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { loadPrizeReturns } from "@/services/prizes/returns";
import PrizeReturnsClient from "./_components/PrizeReturnsClient";

export const metadata: Metadata = {
  title: "Prize returns",
  description: "Prize pool money going back to the funders.",
};

export default async function AdminPrizeReturnsPage() {
  const claims = await getAuthClaims();
  if (!claims) {
    redirect("/auth/login");
  }

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_user_id: claims.id, p_permission: "platform.manage" },
  );
  if (permissionError || !isAdmin) {
    redirect("/");
  }

  const { data, error } = await loadPrizeReturns();
  if (error || !data) {
    redirect("/");
  }

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <PrizeReturnsClient returns={data} />
    </div>
  );
}
