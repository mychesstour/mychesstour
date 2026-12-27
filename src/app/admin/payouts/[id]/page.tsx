import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { loadPayoutReview } from "@/services/payouts/review";
import PayoutReviewClient from "./_components/PayoutReviewClient";

export const metadata: Metadata = {
  title: "Payout Review",
  description: "Review an early payout request.",
};

const ID_RE = /^[1-9]\d{0,9}$/;
const MAX_ID = 2_147_483_647;

export default async function AdminPayoutReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  if (!ID_RE.test(id) || Number(id) > MAX_ID) {
    redirect("/admin/payouts");
  }

  const claims = await getAuthClaims();
  if (!claims) {
    redirect("/auth/login");
  }

  // Repeated inline on every admin page: there is no src/app/admin/layout.tsx.
  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_permission: "platform.payout.read" },
  );

  if (permissionError || !isAdmin) {
    redirect("/");
  }

  const { data, error } = await loadPayoutReview(Number(id));
  if (error) {
    console.error(
      `Admin payout review: failed to load early payout request ${id}`,
      error,
    );
  }
  if (!data) {
    redirect("/admin/payouts");
  }

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <PayoutReviewClient review={data} />
    </div>
  );
}
