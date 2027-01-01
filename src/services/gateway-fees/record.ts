import { supabaseAdmin } from "@/services/supabase/admin";
import { chipSendFeeToCents, getChipSendAccounts } from "@/services/chip/send";

export type GatewayFeeSource =
  | { checkoutAttemptId: string }
  | { checkoutRefundId: number }
  | { payoutId: string }
  | { bankAccountId: string; gatewayBankAccountId: number };

export type GatewayFeeResult =
  | "booked"
  | "already_booked"
  | "no_fee"
  | "pending"
  | "error";

function sourceParams(source: GatewayFeeSource) {
  if ("checkoutAttemptId" in source) {
    return { p_checkout_attempt_id: source.checkoutAttemptId };
  }
  if ("checkoutRefundId" in source) {
    return { p_checkout_refund_id: source.checkoutRefundId };
  }
  if ("payoutId" in source) return { p_payout_id: source.payoutId };
  return {
    p_organization_bank_account_id: source.bankAccountId,
    p_gateway_bank_account_id: source.gatewayBankAccountId,
  };
}

export async function recordGatewayFee(
  source: GatewayFeeSource,
  feeCents: number | null,
  { final = false }: { final?: boolean } = {},
): Promise<GatewayFeeResult> {
  const { data, error } = await supabaseAdmin.rpc("record_gateway_fee", {
    ...sourceParams(source),
    p_fee_cents: feeCents as number,
    p_final: final,
  });
  if (error) {
    console.error(
      `Gateway fee of ${JSON.stringify(source)}: couldn't be recorded`,
      error.message,
    );
    return "error";
  }
  return data as GatewayFeeResult;
}

export async function verificationPriceCents(): Promise<number | null> {
  const accounts = await getChipSendAccounts();
  const account = accounts.results.find((a) => a.currency === "MYR");
  if (account?.account_verification_fee_type !== "flat") return null;
  return chipSendFeeToCents(account.account_verification_fee);
}

export async function recordVerificationFee(
  bankAccountId: string,
  gatewayBankAccountId: number,
): Promise<void> {
  try {
    await recordGatewayFee(
      { bankAccountId, gatewayBankAccountId },
      await verificationPriceCents(),
      { final: true },
    );
  } catch (err) {
    console.error(
      `Bank account ${bankAccountId}: couldn't read the verification price; the daily job books it`,
      err instanceof Error ? err.message : err,
    );
  }
}
