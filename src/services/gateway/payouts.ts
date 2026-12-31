import {
  chipBankAccountOutcome,
  chipSendAmountToCents,
  chipSendFailureReason,
  chipSendFeeToCents,
  chipSendOutcome,
  createChipSendInstruction,
  getChipBankAccount,
  getChipSendAccounts,
  getChipSendInstruction,
  getChipSendLimit,
  increaseChipSendLimit,
  listChipSendLimits,
  registerChipBankAccount,
  toChipSendDescription,
} from "@/services/chip/send";
import type { ChipBankAccount } from "@/services/chip/interfaces/send-bank-account";
import type { ChipSendInstruction } from "@/services/chip/interfaces/send-instruction";
import type { ChipSendLimit } from "@/services/chip/interfaces/send-limit";
import { GatewayError, withGatewayErrors } from "./errors";

const MAX_TRANSFER_PAGES = 20;

export interface PayoutAccount {
  balanceCents: number;
  movableCents: number;
  verificationFeeCents: number | null;
}

export interface NewBankAccount {
  reference: string;
  accountNumber: string;
  bankCode: string;
  holderName: string;
}

export interface GatewayBankAccount {
  id: number;
  reference: string | null;
  outcome: "verified" | "rejected" | "pending";
  rawStatus: string;
  holderName: string;
  rejectionReason: string | null;
}

export interface NewPayout {
  reference: string;
  bankAccountId: number;
  amountCents: number;
  email: string;
  description: string;
}

export interface GatewayPayout {
  id: number;
  outcome: "completed" | "failed" | "pending";
  rawStatus: string;
  amountCents: number | null;
  receiptUrl: string | null;
  failureReason: string;
}

export interface BudgetRequest {
  status: "pending" | "approved" | "expired";
  expiryReason: string | null;
}

export interface GatewayTransfer {
  gatewayPayoutId: number | null;
  amountCents: number | null;
  feeCents: number | null;
  createdAt: number;
}

export async function getPayoutAccount(): Promise<PayoutAccount | null> {
  const { results } = await withGatewayErrors(getChipSendAccounts());
  const account = results.find((a) => a.currency === "MYR");
  if (!account) return null;
  return {
    balanceCents: Math.round(account.current_balance * 100),
    movableCents: Math.round(account.convertible_balance_from_statement * 100),
    verificationFeeCents:
      account.account_verification_fee_type === "flat"
        ? chipSendFeeToCents(account.account_verification_fee)
        : null,
  };
}

const toBankAccount = (account: ChipBankAccount): GatewayBankAccount => ({
  id: account.id,
  reference: account.reference,
  outcome: chipBankAccountOutcome(account.status),
  rawStatus: account.status,
  holderName: account.name,
  rejectionReason: account.rejection_reason,
});

export async function registerBankAccount(
  account: NewBankAccount,
): Promise<GatewayBankAccount> {
  return toBankAccount(
    await withGatewayErrors(
      registerChipBankAccount({
        account_number: account.accountNumber,
        bank_code: account.bankCode,
        name: account.holderName,
        reference: account.reference,
      }),
    ),
  );
}

export async function getBankAccount(
  id: number,
): Promise<GatewayBankAccount | null> {
  try {
    return toBankAccount(await withGatewayErrors(getChipBankAccount(id)));
  } catch (err) {
    if (err instanceof GatewayError && err.status === 404) return null;
    throw err;
  }
}

const toPayout = (instruction: ChipSendInstruction): GatewayPayout => ({
  id: instruction.id,
  outcome: chipSendOutcome(instruction.state),
  rawStatus: instruction.state,
  amountCents: chipSendAmountToCents(instruction.amount),
  receiptUrl: instruction.receipt_url,
  failureReason: chipSendFailureReason(instruction.state),
});

export async function sendPayout(payout: NewPayout): Promise<GatewayPayout> {
  return toPayout(
    await withGatewayErrors(
      createChipSendInstruction({
        bank_account_id: payout.bankAccountId,
        amountCents: payout.amountCents,
        description: toChipSendDescription(payout.description),
        email: payout.email,
        reference: payout.reference,
        send_recipient_receipt: true,
      }),
    ),
  );
}

export async function getPayout(id: number): Promise<GatewayPayout> {
  return toPayout(await withGatewayErrors(getChipSendInstruction(id)));
}

export async function requestBudget(amountCents: number): Promise<number> {
  return (await withGatewayErrors(increaseChipSendLimit(amountCents))).id;
}

export async function getBudgetRequest(id: number): Promise<BudgetRequest> {
  const limit = await withGatewayErrors(getChipSendLimit(id));
  return {
    status:
      limit.status === "pending" || limit.status === "expired"
        ? limit.status
        : "approved",
    expiryReason: limit.expiry_reason,
  };
}

const createdAt = (transfer: ChipSendLimit) => Date.parse(transfer.created_at);

export async function listTransfersSince(
  since: number,
): Promise<GatewayTransfer[]> {
  const first = await withGatewayErrors(listChipSendLimits(1));
  const found = [...first.results];
  const last = first.meta.pagination.total_pages;
  const oldestFirst =
    found.length > 1 &&
    createdAt(found[0]) < createdAt(found[found.length - 1]);

  for (let read = 1; read < Math.min(last, MAX_TRANSFER_PAGES); read++) {
    const page = await withGatewayErrors(
      listChipSendLimits(oldestFirst ? last + 1 - read : 1 + read),
    );
    found.push(...page.results);
    if (page.results.every((t) => createdAt(t) < since)) break;
  }
  return found
    .filter((t) => t.transaction_type === "out" && t.status === "success")
    .map((t) => ({
      gatewayPayoutId: t.send_instruction_id ?? null,
      amountCents: chipSendAmountToCents(t.amount),
      feeCents: chipSendFeeToCents(t.fee),
      createdAt: createdAt(t),
    }));
}
