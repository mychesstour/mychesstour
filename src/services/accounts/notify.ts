import {
  sendAccountDeletedEmail,
  sendAccountDeletionCancelledEmail,
  sendAccountDeletionRequestedEmail,
  sendPasswordChangedEmail,
} from "@/services/email/email";
import {
  recipientLocale,
  type EmailRecipient,
} from "@/services/email/recipients";
import { supabaseAdmin } from "@/services/supabase/admin";

export const ACCOUNT_EMAIL_BATCH = 20;

export interface AccountEmailResult {
  sent: number;
  failed: number;
  more: boolean;
}

export async function sendAccountDeletionEmails(
  userId?: string,
): Promise<AccountEmailResult> {
  const { data, error } = await supabaseAdmin.rpc(
    "claim_account_deletion_emails",
    { p_limit: ACCOUNT_EMAIL_BATCH, p_user_id: userId },
  );
  if (error) {
    throw new Error(`claim_account_deletion_emails failed: ${error.message}`);
  }

  const results = await Promise.allSettled(
    data.map((row) =>
      row.step === "requested"
        ? sendAccountDeletionRequestedEmail(
            row.email,
            {
              recipientName: row.name,
              keptUntil: row.kept_until,
              helperAccessEnded: row.helper_access_ended,
            },
            row.locale,
          )
        : sendAccountDeletionCancelledEmail(row.email, row.name, row.locale),
    ),
  );
  let failed = 0;
  results.forEach((result, i) => {
    if (result.status === "fulfilled") return;
    failed++;
    console.error(
      `Account ${data[i].user_id}: the deletion ${data[i].step} email failed`,
      result.reason instanceof Error ? result.reason.message : result.reason,
    );
  });

  return {
    sent: data.length - failed,
    failed,
    more: data.length === ACCOUNT_EMAIL_BATCH,
  };
}

export async function loadAccountHolder(
  userId: string,
): Promise<EmailRecipient | null> {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select(
      "email, locale, closed_at, player:players!user_id(first_name, last_name)",
    )
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.closed_at) return null;
  const { player } = data;
  return {
    email: data.email,
    name: player ? `${player.first_name} ${player.last_name}` : "",
    locale: recipientLocale(data.locale),
  };
}

export async function notifyAccountDeleted(
  userId: string,
  holder: EmailRecipient,
): Promise<void> {
  try {
    await sendAccountDeletedEmail(holder.email, holder.name, holder.locale);
  } catch (err) {
    console.error(
      `Account ${userId}: the "account deleted" email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function notifyPasswordChanged(userId: string): Promise<void> {
  try {
    const holder = await loadAccountHolder(userId);
    if (!holder) return;
    await sendPasswordChangedEmail(holder.email, holder.name, holder.locale);
  } catch (err) {
    console.error(
      `Account ${userId}: the "password changed" email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
