export type RefundOption = "available" | "free" | "charged_back";

interface Entry {
  id: string;
  payment: { gross_amount_cents: number } | null;
}

export function refundOption(
  registration: Entry,
  chargedBackIds: Set<string>,
): RefundOption {
  if (chargedBackIds.has(registration.id)) return "charged_back";
  return (registration.payment?.gross_amount_cents ?? 0) > 0
    ? "available"
    : "free";
}

export function openToChoice<
  T extends { choice: "keep" | "refund" | null; registration: Entry },
>(responses: T[], chargedBackIds: Set<string>): T[] {
  return responses.filter(
    (r) =>
      r.choice !== null ||
      refundOption(r.registration, chargedBackIds) === "available",
  );
}
