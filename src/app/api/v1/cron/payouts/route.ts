import { NextRequest, NextResponse } from "next/server";
import {
  INTERNAL_ERROR_MESSAGE,
  logInternalError,
} from "@/lib/http/internal-error";
import {
  type PassStats,
  type SweepStats,
  reconcileStuckPayouts,
  retryPendingPayouts,
  sweepPayableTournaments,
} from "@/services/payouts/sweep";
import {
  type BalanceCheckStats,
  checkPayoutBalance,
} from "@/services/payouts/balance";
import {
  type TopUpResult,
  topUpSendBudget,
} from "@/services/payouts/send-budget";
import {
  type UnreviewedRequestStats,
  closeUnreviewedEarlyRequests,
} from "@/services/payouts/unreviewed";
import {
  type BankRegistrationStats,
  registerPendingBankAccounts,
} from "@/services/payouts/bank-account";
import {
  type WinnerReminderStats,
  sendWinnerReminders,
} from "@/services/prizes/winner-reminders";
import { withAuditContext } from "@/services/supabase/audit-context";

// Session-less background job (mirrors the gateway webhook and the FIDE cron): uses
// supabaseAdmin only, and needs the Node runtime for the gateway's HMAC signing and
// the email templates read from disk.
export const runtime = "nodejs";
// Each payout is a handful of database calls and one or two gateway requests,
// PAYOUT_CONCURRENCY at a time. Keep the window generous.
export const maxDuration = 300;

interface RunStats {
  balance: BalanceCheckStats | null;
  bankAccounts: BankRegistrationStats | null;
  stuck: PassStats | null;
  retried: PassStats | null;
  unreviewed: UnreviewedRequestStats | null;
  sweep: SweepStats | null;
  topUp: TopUpResult | null;
  winnerReminders: WinnerReminderStats | null;
}

/**
 * Runs one pass. A pass that can't load its work list is logged and reported as
 * null, and the run carries on: the other passes don't depend on it.
 */
async function runPass<T>(
  name: string,
  pass: () => Promise<T>,
): Promise<T | null> {
  try {
    return await pass();
  } catch (err) {
    logInternalError(`Payout cron: the ${name} pass failed`, err);
    return null;
  }
}

/**
 * The daily organizer payout run. Triggered by a GitHub Actions schedule (see
 * .github/workflows/organizer-payouts.yml) that POSTs here with the shared
 * CRON_SECRET. Re-registers bank accounts still waiting on a gateway verdict
 * (src/services/payouts/bank-account.ts), reconciles stuck payouts, retries
 * pending ones, closes early payout requests nobody reviewed before the end
 * (src/services/payouts/unreviewed.ts), then pays every tournament whose automatic payout has fallen due
 * (src/services/payouts/sweep.ts), and asks the gateway for one top-up covering every
 * payout the balance was too low for (src/services/payouts/send-budget.ts).
 *
 * Per-payout failures are counted and skipped, never failing the whole run. A pass
 * that couldn't run at all makes this a 500, so the scheduled job shows as failed,
 * but the counts for the passes that did run are still returned.
 */
async function handlePost(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      {
        error: {
          code: "MISCONFIGURED",
          message: "CRON_SECRET is not configured",
        },
      },
      { status: 500 },
    );
  }

  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Invalid or missing cron secret" } },
      { status: 401 },
    );
  }

  // In this order: an account the gateway verifies on the spot can be paid by this
  // run's sweep, and a payout the sweep parks on budget shouldn't be retried a
  // moment later by the pending pass.
  const short: string[] = [];
  const stats: RunStats = {
    balance: await runPass("payout balance", checkPayoutBalance),
    bankAccounts: await runPass("pending bank account", () =>
      registerPendingBankAccounts(),
    ),
    stuck: await runPass("stuck payout", () => reconcileStuckPayouts(short)),
    retried: await runPass("pending payout", () => retryPendingPayouts(short)),
    unreviewed: await runPass(
      "unreviewed early payout request",
      closeUnreviewedEarlyRequests,
    ),
    sweep: await runPass("payable tournament", () =>
      sweepPayableTournaments(short),
    ),
    topUp: await runPass("payout balance top-up", () => topUpSendBudget(short)),
    winnerReminders: await runPass("winner reminder", sendWinnerReminders),
  };

  console.info(`Payout cron: ${JSON.stringify(stats)}`);

  if (
    !stats.balance ||
    !stats.bankAccounts ||
    !stats.stuck ||
    !stats.retried ||
    !stats.unreviewed ||
    !stats.sweep ||
    !stats.topUp ||
    !stats.winnerReminders
  ) {
    return NextResponse.json(
      {
        error: { code: "INTERNAL_ERROR", message: INTERNAL_ERROR_MESSAGE },
        data: stats,
      },
      { status: 500 },
    );
  }

  return NextResponse.json({ data: stats }, { status: 200 });
}

export const POST = withAuditContext("cron.payouts", handlePost);
