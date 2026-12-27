import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { okuStatusOf } from "@/lib/oku/status";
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

  const { data: rows, error } = await supabaseAdmin
    .from("oku_verifications")
    .select(
      "player_id, status, submitted_at, reviewed_at, player:players!player_id(first_name, last_name, ...player_details(contact_email), account:users!user_id(email))",
    )
    .order("submitted_at", { ascending: false });

  if (error) redirect("/");

  const submissions: OkuSubmission[] = (rows ?? []).map((r) => ({
    player_id: r.player_id,
    first_name: r.player.first_name,
    last_name: r.player.last_name,
    email: r.player.account?.email ?? r.player.contact_email ?? "",
    oku_status: okuStatusOf(r) as OkuReviewStatus,
    submitted_at: r.submitted_at,
    reviewed_at: r.reviewed_at,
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
