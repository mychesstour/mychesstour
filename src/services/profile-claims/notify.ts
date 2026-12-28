import { sendProfileClaimReviewedEmail } from "@/services/email/email";
import { recipientLocale } from "@/services/email/recipients";
import { supabaseAdmin } from "@/services/supabase/admin";

export async function notifyProfileClaimReviewed(
  requestId: string,
): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("profile_claim_requests")
      .select(
        "status, review_note, claimant:users!user_id(email, locale, deleted_at, player:players!user_id(first_name, last_name))",
      )
      .eq("id", requestId)
      .single();
    if (error) throw new Error(error.message);
    if (data.status === "pending" || data.claimant.deleted_at) return;

    const { player } = data.claimant;
    await sendProfileClaimReviewedEmail(
      data.claimant.email,
      {
        recipientName: player ? `${player.first_name} ${player.last_name}` : "",
        reviewNote:
          data.status === "rejected" ? (data.review_note ?? "") : null,
      },
      recipientLocale(data.claimant.locale),
    );
  } catch (err) {
    console.error(
      `Profile claim ${requestId}: review email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
