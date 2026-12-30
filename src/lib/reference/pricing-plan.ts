export type PricingPlan = "standard" | "sports_body";

export const PRICING_PLANS: readonly PricingPlan[] = [
  "standard",
  "sports_body",
];

export const PRICING_PLAN_LABELS: Record<PricingPlan, string> = {
  standard: "Standard",
  sports_body: "Sports body",
};

export function latestPlan(
  plans: { id: number; plan: PricingPlan; created_at: string }[],
): PricingPlan {
  const latest = [...plans].sort(
    (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id,
  )[0];
  return latest?.plan ?? "standard";
}

export function isPricingPlan(value: unknown): value is PricingPlan {
  return (
    typeof value === "string" &&
    (PRICING_PLANS as readonly string[]).includes(value)
  );
}
