import { NextResponse } from "next/server";
import {
  BANK_SWIFT_CODES,
  accountNumberLengthMismatch,
} from "@/lib/reference/malaysian-banks";
import { errorText } from "@/i18n/api-locale";

export interface BankAccountRequest {
  bank_code: string;
  account_holder: string;
  /** Digits only — spaces and dashes are stripped here. */
  account_number: string;
}

// No bank_name field, deliberately: the server derives the display name from
// the SWIFT code (src/lib/reference/malaysian-banks.ts). A client-supplied name could
// disagree with the code it arrived with, and the row would then read "Maybank"
// while the money went to CIMB.
export function validateBankAccountRequest(
  body: unknown,
): { data: BankAccountRequest } | { error: NextResponse } {
  const fail = (message: string) => ({
    error: NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message } },
      { status: 400 },
    ),
  });

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return fail(errorText("invalidRequestBody"));
  }

  const b = body as Record<string, unknown>;

  // An unknown SWIFT code is one the gateway will not recognise either, so it is
  // rejected here rather than becoming a failed payout later.
  if (typeof b.bank_code !== "string" || !BANK_SWIFT_CODES.has(b.bank_code)) {
    return fail(errorText("chooseBank"));
  }

  if (typeof b.account_holder !== "string" || b.account_holder.trim() === "") {
    return fail(errorText("holderNameRequired"));
  }

  if (b.account_holder.trim().length > 255) {
    return fail(errorText("holderNameTooLong"));
  }

  // Same normalization as PATCH /api/v1/profile/banking.
  if (typeof b.account_number !== "string") {
    return fail(errorText("accountNumberRequired"));
  }
  const accountNumber = b.account_number.replace(/[\s-]/g, "");
  if (!/^\d{5,20}$/.test(accountNumber)) {
    return fail(errorText("accountNumberDigits"));
  }
  const mismatch = accountNumberLengthMismatch(b.bank_code, accountNumber);
  if (mismatch) {
    return fail(
      errorText("accountNumberLength", {
        bank: mismatch.bank,
        min: mismatch.min,
        max: mismatch.max,
        exact: mismatch.min === mismatch.max ? "yes" : "no",
      }),
    );
  }

  return {
    data: {
      bank_code: b.bank_code,
      account_holder: b.account_holder.trim(),
      account_number: accountNumber,
    },
  };
}
