import { createClient } from "@/services/supabase/server";
import { supabaseAdmin } from "@/services/supabase/admin";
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

export interface PlanChange {
  id: number;
  plan: PricingPlan;
  reason: string | null;
  created_at: string;
}

export async function loadPlanHistory(orgId: string): Promise<PlanChange[]> {
  const { data, error } = await supabaseAdmin
    .from("organization_pricing_plans")
    .select("id, plan, reason, created_at")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (error) {
    throw new Error(
      `Organization ${orgId}: failed to load its pricing plans: ${error.message}`,
    );
  }
  return data;
}

export type PlanChangeResult =
  | { ok: true; previousPlan: PricingPlan | null }
  | { ok: false; kind: "forbidden" | "invalid" | "not_found" | "unchanged" }
  | { ok: false; kind: "unexpected"; error: { message: string } };

const REFUSALS = {
  "42501": "forbidden",
  "22023": "invalid",
  P0002: "not_found",
} as const;

export async function changeOrganizationPlan(params: {
  adminId: string;
  organizationId: string;
  plan: PricingPlan;
  reason: string;
}): Promise<PlanChangeResult> {
  const { data, error } = await supabaseAdmin.rpc(
    "set_organization_pricing_plan",
    {
      p_admin_id: params.adminId,
      p_organization_id: params.organizationId,
      p_plan: params.plan,
      p_reason: params.reason,
    },
  );
  if (error) {
    const kind = REFUSALS[error.code as keyof typeof REFUSALS];
    return kind
      ? { ok: false, kind }
      : { ok: false, kind: "unexpected", error };
  }
  const change = data as { changed: boolean; previous_plan?: string | null };
  if (!change.changed) return { ok: false, kind: "unchanged" };
  return {
    ok: true,
    previousPlan: isPricingPlan(change.previous_plan)
      ? change.previous_plan
      : null,
  };
}
