import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { loadChargebacks } from "@/services/chargebacks/chargebacks";
import ChargebacksClient from "./_components/ChargebacksClient";

export const metadata: Metadata = {
  title: "Chargebacks",
  description: "Payments that payers disputed and CHIP took back.",
};

export default async function AdminChargebacksPage() {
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

  const { data, error } = await loadChargebacks();
  if (error || !data) {
    redirect("/");
  }

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <ChargebacksClient chargebacks={data} />
    </div>
  );
}
