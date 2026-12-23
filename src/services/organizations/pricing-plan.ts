import { createClient } from "@/services/supabase/server";
import { isPricingPlan, type PricingPlan } from "@/lib/reference/pricing-plan";

export async function loadOrganizationPlan(
  orgId: string,
): Promise<PricingPlan> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organization_pricing_plans")
    .select("plan")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error(
      `Organization ${orgId}: failed to load its pricing plan`,
      error.message,
    );
  }
  return isPricingPlan(data?.plan) ? data.plan : "standard";
}
