import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { loadCommissionSchedule } from "@/services/commission/schedule";
import { earliestIncreaseDate, todayInMalaysia } from "@/lib/commission/rate";
import CommissionClient from "./_components/CommissionClient";

export const metadata: Metadata = {
  title: "Platform commission",
  description: "See the platform commission and schedule changes to it.",
};

export default async function AdminCommissionPage() {
  const claims = await getAuthClaims();
  if (!claims) redirect("/auth/login");

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_user_id: claims.id, p_permission: "platform.manage" },
  );
  if (permissionError || !isAdmin) redirect("/");

  const now = new Date();
  const { data, error } = await loadCommissionSchedule(now);

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <CommissionClient
        schedule={data}
        loadFailed={!!error}
        now={now.toISOString()}
        today={todayInMalaysia(now)}
        earliestIncrease={earliestIncreaseDate(now)}
      />
    </div>
  );
}
