import {
  chipSendAmountToCents,
  chipSendFeeToCents,
  listChipSendLimits,
} from "@/services/chip/send";
import type { ChipSendLimit } from "@/services/chip/interfaces/send-limit";

const MAX_PAGES = 20;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export interface PaidPayout {
  instructionId: number | null;
  amountCents: number;
  sentAt: string;
  processedAt: string;
}

const createdAt = (transfer: ChipSendLimit) => Date.parse(transfer.created_at);

export async function listTransfersSince(
  since: number,
): Promise<ChipSendLimit[]> {
  const first = await listChipSendLimits(1);
  const found = [...first.results];
  const last = first.meta.pagination.total_pages;
  const oldestFirst =
    found.length > 1 &&
    createdAt(found[0]) < createdAt(found[found.length - 1]);

  for (let read = 1; read < Math.min(last, MAX_PAGES); read++) {
    const page = await listChipSendLimits(
      oldestFirst ? last + 1 - read : 1 + read,
    );
    found.push(...page.results);
    if (page.results.every((t) => createdAt(t) < since)) break;
  }
  return found;
}

export function transferFeeCents(
  payout: PaidPayout,
  transfers: ChipSendLimit[],
): number | null {
  const sent = transfers.filter(
    (t) => t.transaction_type === "out" && t.status === "success",
  );
  const own = sent.filter(
    (t) =>
      t.send_instruction_id != null &&
      t.send_instruction_id === payout.instructionId,
  );
  const from = Date.parse(payout.sentAt) - HOUR_MS;
  const until = Date.parse(payout.processedAt) + DAY_MS;
  const matches =
    own.length > 0
      ? own
      : sent.filter(
          (t) =>
            t.send_instruction_id == null &&
            chipSendAmountToCents(t.amount) === payout.amountCents &&
            createdAt(t) >= from &&
            createdAt(t) <= until,
        );
  const fees = new Set(matches.map((t) => chipSendFeeToCents(t.fee)));
  return fees.size === 1 ? [...fees][0] : null;
}
