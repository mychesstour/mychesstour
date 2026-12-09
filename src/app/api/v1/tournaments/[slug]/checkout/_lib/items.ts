import { UUID_RE } from "@/app/api/v1/organizations/_lib/authorize-org";
import { errorText } from "@/i18n/api-locale";

export const MAX_CHECKOUT_ITEMS = 10;

export interface RequestedItem {
  participantId: string | null;
  feeTier: string;
}

export type ItemsParse =
  | { ok: true; items: RequestedItem[] }
  | { ok: false; message: string };

function parseItem(entry: unknown): RequestedItem | string {
  if (!entry || typeof entry !== "object") return "fee_tier is required";
  const { fee_tier: feeTier, participant_id: participantId } = entry as {
    fee_tier?: unknown;
    participant_id?: unknown;
  };
  if (!feeTier || typeof feeTier !== "string") return "fee_tier is required";
  if (participantId === undefined || participantId === null) {
    return { participantId: null, feeTier };
  }
  if (typeof participantId !== "string" || !UUID_RE.test(participantId)) {
    return "participant_id must be a player id";
  }
  return { participantId, feeTier };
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
  return { ok: true, items };
}
