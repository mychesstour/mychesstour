export type PricingPlan = "standard" | "sports_body";

export const PRICING_PLANS: readonly PricingPlan[] = [
  "standard",
  "sports_body",
];

export const PRICING_PLAN_LABELS: Record<PricingPlan, string> = {
  standard: "Standard",
  sports_body: "Sports body",
};

export function isPricingPlan(value: unknown): value is PricingPlan {
  return (
    typeof value === "string" &&
    (PRICING_PLANS as readonly string[]).includes(value)
  );
}
