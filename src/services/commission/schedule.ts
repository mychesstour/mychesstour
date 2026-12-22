import { supabaseAdmin } from "@/services/supabase/admin";
import { personName } from "@/services/organizations/invitations";
import { currentTerms, type CommissionTerms } from "@/lib/commission/terms";
import { PRICING_PLANS, type PricingPlan } from "@/lib/reference/pricing-plan";

export interface CommissionChange {
  id: number;
  plan: PricingPlan;
  rate: number;
  min_cents: number;
  effective_at: string;
  created_at: string;
  cancelled_at: string | null;
  scheduled_by: string | null;
  cancelled_by: string | null;
}

export interface PlanSchedule {
  plan: PricingPlan;
  current: CommissionChange | null;
  pending: CommissionChange | null;
}

export interface CommissionSchedule {
  plans: PlanSchedule[];
  history: CommissionChange[];
}

type CommissionChangeErrorKind =
  | "forbidden"
  | "invalid_rate"
  | "pending"
  | "unchanged"
  | "too_soon"
  | "not_found"
  | "already_cancelled"
  | "in_effect"
  | "unexpected";

export interface CommissionChangeError {
  kind: CommissionChangeErrorKind;
  message: string;
}

export type CommissionChangeResult =
  | { data: CommissionChange; error: null }
  | { data: null; error: CommissionChangeError };

interface Person {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

interface CommissionRateRow {
  id: number;
  plan: PricingPlan;
  rate: number | string;
  min_cents: number;
  effective_at: string;
  created_at: string;
  cancelled_at: string | null;
  creator?: Person | null;
  canceller?: Person | null;
}

const SELECT = `id, plan, rate, min_cents, effective_at, created_at, cancelled_at,
  creator:users!created_by(email, ...players!user_id(first_name, last_name)),
  canceller:users!cancelled_by(email, ...players!user_id(first_name, last_name))`;

const SENTINELS: [string, CommissionChangeErrorKind][] = [
  ["COMMISSION_FORBIDDEN", "forbidden"],
  ["INVALID_COMMISSION_RATE", "invalid_rate"],
  ["COMMISSION_CHANGE_PENDING", "pending"],
  ["COMMISSION_RATE_UNCHANGED", "unchanged"],
  ["COMMISSION_INCREASE_TOO_SOON", "too_soon"],
  ["COMMISSION_CHANGE_ALREADY_CANCELLED", "already_cancelled"],
  ["COMMISSION_CHANGE_IN_EFFECT", "in_effect"],
];

function displayName(person: Person | null | undefined): string | null {
  if (!person) return null;
  return personName(person) ?? person.email ?? null;
}

function toChange(row: CommissionRateRow): CommissionChange {
  return {
    id: row.id,
    plan: row.plan,
    rate: Number(row.rate),
    min_cents: row.min_cents,
    effective_at: row.effective_at,
    created_at: row.created_at,
    cancelled_at: row.cancelled_at,
    scheduled_by: displayName(row.creator),
    cancelled_by: displayName(row.canceller),
  };
}

function toError(error: {
  code?: string;
  message: string;
}): CommissionChangeError {
  if (error.code === "P0002")
    return { kind: "not_found", message: error.message };
  const match = SENTINELS.find(([sentinel]) =>
    error.message.startsWith(sentinel),
  );
  return { kind: match ? match[1] : "unexpected", message: error.message };
}

function summarizePlan(
  plan: PricingPlan,
  changes: CommissionChange[],
  at: number,
): PlanSchedule {
  const live = changes.filter((c) => c.plan === plan && !c.cancelled_at);
  const inEffect = live
    .filter((c) => Date.parse(c.effective_at) <= at)
    .sort(
      (a, b) =>
        Date.parse(b.effective_at) - Date.parse(a.effective_at) ||
        Date.parse(b.created_at) - Date.parse(a.created_at),
    );
  const pending = live
    .filter((c) => Date.parse(c.effective_at) > at)
    .sort((a, b) => Date.parse(a.effective_at) - Date.parse(b.effective_at));
  return { plan, current: inEffect[0] ?? null, pending: pending[0] ?? null };
}

export function summarizeSchedule(
  changes: CommissionChange[],
  now: Date = new Date(),
): CommissionSchedule {
  const at = now.getTime();
  return {
    plans: PRICING_PLANS.map((plan) => summarizePlan(plan, changes, at)),
    history: changes,
  };
}

export async function loadCommissionSchedule(
  now: Date = new Date(),
): Promise<{ data: CommissionSchedule | null; error: unknown }> {
  const { data, error } = await supabaseAdmin
    .from("commission_rates")
    .select(SELECT)
    .order("effective_at", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) return { data: null, error };
  const changes = (data ?? []).map(toChange);
  return { data: summarizeSchedule(changes, now), error: null };
}

export async function loadCommissionTerms(
  plan: PricingPlan,
  now: Date = new Date(),
): Promise<CommissionTerms | null> {
  const { data, error } = await supabaseAdmin
    .from("commission_rates")
    .select("id, plan, rate, min_cents, effective_at, created_at, cancelled_at")
    .eq("plan", plan)
    .is("cancelled_at", null);
  if (error) {
    console.error("Failed to load the commission rate:", error.message);
    return null;
  }
  const { current, pending } = summarizePlan(
    plan,
    (data ?? []).map(toChange),
    now.getTime(),
  );
  return currentTerms(current, pending);
}

export async function scheduleCommissionChange(params: {
  plan: PricingPlan;
  rate: number;
  minCents: number;
  effectiveAt: string;
  adminId: string;
}): Promise<CommissionChangeResult> {
  const { data, error } = await supabaseAdmin.rpc(
    "schedule_commission_change",
    {
      p_plan: params.plan,
      p_rate: params.rate,
      p_min_cents: params.minCents,
      p_effective_at: params.effectiveAt,
      p_admin_id: params.adminId,
    },
  );
  if (error) return { data: null, error: toError(error) };
  return { data: toChange(data), error: null };
}

export async function cancelCommissionChange(params: {
  changeId: number;
  adminId: string;
}): Promise<CommissionChangeResult> {
  const { data, error } = await supabaseAdmin.rpc("cancel_commission_change", {
    p_change_id: params.changeId,
    p_admin_id: params.adminId,
  });
  if (error) return { data: null, error: toError(error) };
  return { data: toChange(data), error: null };
}
