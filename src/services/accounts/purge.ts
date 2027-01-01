import { afterResponse } from "@/lib/http/after-response";
import {
  loadAccountHolder,
  notifyAccountDeleted,
} from "@/services/accounts/notify";
import type { EmailRecipient } from "@/services/email/recipients";
import { removeAllUnder } from "@/services/supabase/storage";
import { supabaseAdmin } from "@/services/supabase/admin";

export const ACCOUNT_PURGE_BATCH = 20;

const PLAYER_FILE_BUCKETS = ["avatars", "oku-documents"];

export interface AccountPurgeResult {
  deleted: number;
  closed: number;
  blocked: number;
  failed: number;
  more: boolean;
}

async function removePlayerFiles(playerId: string): Promise<string | null> {
  for (const bucket of PLAYER_FILE_BUCKETS) {
    const error = await removeAllUnder(bucket, `players/${playerId}`);
    if (error) return `couldn't empty ${bucket}: ${error.message}`;
  }
  return null;
}

async function purgeAccount(
  userId: string,
  playerId: string | null,
): Promise<"deleted" | "closed" | "failed"> {
  const fail = (reason: string) => {
    console.error(`Account ${userId}: ${reason}; the next run tries again`);
    return "failed" as const;
  };

  let holder: EmailRecipient | null;
  try {
    holder = await loadAccountHolder(userId);
  } catch (err) {
    return fail(`couldn't be read: ${(err as Error).message}`);
  }

  if (playerId) {
    const fileError = await removePlayerFiles(playerId);
    if (fileError) return fail(fileError);
  }

  const { data, error } = await supabaseAdmin.rpc("purge_account", {
    p_user_id: userId,
  });
  if (error) return fail(`couldn't be purged: ${error.message}`);
  if (holder) {
    const recipient = holder;
    afterResponse(() => notifyAccountDeleted(userId, recipient));
  }
  if (data !== "closed") return "deleted";

  const { error: loginError } = await supabaseAdmin.auth.admin.deleteUser(
    userId,
    true,
  );
  if (loginError) {
    return fail(`closed, but its login remains: ${loginError.message}`);
  }
  return "closed";
}

export async function purgeDueAccounts(): Promise<AccountPurgeResult> {
  const { data, error } = await supabaseAdmin.rpc("accounts_due_for_purge", {
    p_limit: ACCOUNT_PURGE_BATCH,
  });
  if (error) {
    throw new Error(`accounts_due_for_purge failed: ${error.message}`);
  }

  const result = { deleted: 0, closed: 0, blocked: 0, failed: 0 };
  for (const account of data) {
    if (account.blocked_by) {
      console.error(
        `Account ${account.user_id}: due for deletion but held back by ${account.blocked_by}; the next run tries again`,
      );
      result.blocked++;
      continue;
    }
    result[await purgeAccount(account.user_id, account.player_id)]++;
  }

  return {
    ...result,
    more:
      data.length === ACCOUNT_PURGE_BATCH &&
      result.blocked === 0 &&
      result.failed === 0,
  };
}
