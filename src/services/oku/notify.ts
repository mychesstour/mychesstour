import { supabaseAdmin } from "@/services/supabase/admin";
import { sendOkuReviewEmail } from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import {
  canActInSettings,
  loadParticipantRecipients,
  nameForRecipient,
} from "@/services/email/participant-recipients";

export async function notifyOkuReviewed(playerId: string): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("player_profiles")
      .select("oku_status, oku_rejection_reason")
      .eq("id", playerId)
      .single();
    if (error || !data) {
      console.error(
        `Player ${playerId}: failed to load OKU review email data`,
        error?.message,
      );
      return;
    }
    const profile = data;
    if (profile.oku_status !== "verified" && profile.oku_status !== "rejected") {
      console.error(
        `Player ${playerId}: OKU review email requested for status ${profile.oku_status}`,
      );
      return;
    }
    const contacts = await loadParticipantRecipients(playerId);
    if (!contacts) return;
    if (contacts.recipients.size === 0) {
      console.error(`Player ${playerId}: no address to send the OKU review email to`);
      return;
    }

    await sendToAll(
      contacts.recipients,
      (r) =>
        sendOkuReviewEmail(r.email, {
          recipientName: r.name,
          verified: profile.oku_status === "verified",
          rejectionReason: profile.oku_rejection_reason ?? undefined,
          aboutPlayer: nameForRecipient(contacts, r),
          canActInSettings: canActInSettings(contacts, r),
        }, r.locale),
      `OKU review email(s) for player ${playerId}`,
    );
  } catch (err) {
    console.error(
      `Player ${playerId}: OKU review email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
