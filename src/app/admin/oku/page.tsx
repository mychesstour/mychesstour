import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import OkuListClient from "./_components/OkuListClient";

export const metadata: Metadata = {
  title: "OKU Verification",
  description: "Review OKU verification submissions.",
};

export type OkuReviewStatus = "pending" | "verified" | "rejected";

export interface OkuSubmission {
  player_id: string;
  first_name: string;
  last_name: string;
  email: string;
  oku_status: OkuReviewStatus;
  submitted_at: string;
  reviewed_at: string | null;
}

export interface OkuCounts {
  pending: number;
  verified: number;
  rejected: number;
  total: number;
}

export default async function AdminOkuPage() {
  const claims = await getAuthClaims();
  if (!claims) redirect("/auth/login");

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_permission: "platform.oku.read" },
  );
  if (permissionError || !isAdmin) redirect("/");

  const { data: profiles, error } = await supabaseAdmin
    .from("players")
    .select(
      "id, first_name, last_name, ...player_details(contact_email), oku_status, oku_reviewed_at, updated_at, account:users!user_id(email)",
    )
    .neq("oku_status", "none")
    .order("updated_at", { ascending: false });

  if (error) redirect("/");

  const submissions: OkuSubmission[] = (profiles ?? []).map((r) => ({
    player_id: r.id,
    first_name: r.first_name,
    last_name: r.last_name,
    email: r.account?.email ?? r.contact_email ?? "",
    oku_status: r.oku_status as OkuReviewStatus,
    submitted_at: r.updated_at,
    reviewed_at: r.oku_reviewed_at,
  }));

  const counts: OkuCounts = {
    pending: submissions.filter((s) => s.oku_status === "pending").length,
    verified: submissions.filter((s) => s.oku_status === "verified").length,
    rejected: submissions.filter((s) => s.oku_status === "rejected").length,
    total: submissions.length,
  };

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <OkuListClient data={{ counts, submissions }} />
    </div>
  );
}
