import { UUID_RE } from "@/app/api/v1/organizations/_lib/authorize-org";
import { errorText } from "@/i18n/api-locale";

export const MAX_CHECKOUT_ITEMS = 10;

export interface RequestedItem {
  participantId: string | null;
  entryFeeId: number;
}

const MAX_ENTRY_FEE_ID = 32767;
const MAX_TOTAL_CENTS = 2_147_483_647;

export type ItemsParse =
  | { ok: true; items: RequestedItem[]; shownTotalCents: number }
  | { ok: false; message: string };

function parseItem(entry: unknown): RequestedItem | string {
  if (!entry || typeof entry !== "object") return "entry_fee_id is required";
  const { entry_fee_id: entryFeeId, participant_id: participantId } = entry as {
    entry_fee_id?: unknown;
    participant_id?: unknown;
  };
  if (
    typeof entryFeeId !== "number" ||
    !Number.isInteger(entryFeeId) ||
    entryFeeId < 1 ||
    entryFeeId > MAX_ENTRY_FEE_ID
  ) {
    return "entry_fee_id is required";
  }
  if (participantId === undefined || participantId === null) {
    return { participantId: null, entryFeeId };
  }
  if (typeof participantId !== "string" || !UUID_RE.test(participantId)) {
    return "participant_id must be a player id";
  }
  return { participantId, entryFeeId };
}

export function parseCheckoutItems(body: unknown): ItemsParse {
  if (!body || typeof body !== "object") {
    return { ok: false, message: errorText("invalidRequestBody") };
  }
  const listed = (body as { items?: unknown }).items;
  const entries = listed === undefined ? [body] : listed;
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: false, message: "items must list at least one player" };
  }
  if (entries.length > MAX_CHECKOUT_ITEMS) {
    return {
      ok: false,
      message: `A checkout can cover at most ${MAX_CHECKOUT_ITEMS} players`,
    };
  }

  const items: RequestedItem[] = [];
  for (const entry of entries) {
    const parsed = parseItem(entry);
    if (typeof parsed === "string") return { ok: false, message: parsed };
    items.push(parsed);
  }

  const { total_cents: total } = body as { total_cents?: unknown };
  if (
    typeof total !== "number" ||
    !Number.isInteger(total) ||
    total < 0 ||
    total > MAX_TOTAL_CENTS
  ) {
    return { ok: false, message: "total_cents is required" };
  }
  return { ok: true, items, shownTotalCents: total };
}
