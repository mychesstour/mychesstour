import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { okuReviewNoteOf, okuStatusOf } from "@/lib/oku/status";
import OkuReviewClient from "./_components/OkuReviewClient";

export const metadata: Metadata = {
  title: "OKU Review",
  description: "Review an OKU verification submission.",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OkuReviewStatus = "pending" | "verified" | "rejected";

export interface OkuReview {
  player_id: string;
  name: string;
  email: string;
  oku_status: OkuReviewStatus;
  oku_review_note: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  document_path: string;
  document_url: string | null;
}

export default async function AdminOkuDetailPage({
  params,
}: {
  params: Promise<{ playerId: string }>;
}) {
  const { playerId } = await params;
  if (!UUID_RE.test(playerId)) redirect("/admin/oku");

  const claims = await getAuthClaims();
  if (!claims) redirect("/auth/login");

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_permission: "platform.oku.read" },
  );
  if (permissionError || !isAdmin) redirect("/");

  const { data: verification } = await supabaseAdmin
    .from("oku_verifications")
    .select(
      "player_id, status, document_path, review_note, submitted_at, reviewed_at, player:players!player_id(first_name, last_name, ...player_details(contact_email), account:users!user_id(email))",
    )
    .eq("player_id", playerId)
    .maybeSingle();

  if (!verification) redirect("/admin/oku");

  const { data: signed } = await supabaseAdmin.storage
    .from("oku-documents")
    .createSignedUrl(verification.document_path, 300);
  const documentUrl = signed?.signedUrl ?? null;

  const { player } = verification;
  const review: OkuReview = {
    player_id: verification.player_id,
    name: `${player.first_name} ${player.last_name}`.trim(),
    email: player.account?.email ?? player.contact_email ?? "",
    oku_status: okuStatusOf(verification) as OkuReviewStatus,
    oku_review_note: okuReviewNoteOf(verification),
    submitted_at: verification.submitted_at,
    reviewed_at: verification.reviewed_at,
    document_path: verification.document_path,
    document_url: documentUrl,
  };

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <OkuReviewClient review={review} />
    </div>
  );
}
