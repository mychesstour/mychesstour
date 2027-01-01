import { supabaseAdmin } from "@/services/supabase/admin";

export interface UnverifiedBankAccount {
  id: string;
  organization_id: string;
  organization_name: string;
  bank_name: string;
  account_number_last4: string;
  status: "pending" | "rejected" | "name_mismatch";
  rejection_reason: string | null;
  registered_with_gateway: boolean;
  created_at: string;
}

export async function loadUnverifiedBankAccounts(): Promise<
  { data: UnverifiedBankAccount[]; error: null } | { data: null; error: string }
> {
  const { data, error } = await supabaseAdmin
    .from("organization_bank_accounts")
    .select(
      "id, organization_id, bank_name, account_number, status, rejection_reason, gateway_bank_account_id, created_at, organization:organizations!inner(name, approved_at, deleted_at)",
    )
    .eq("is_active", true)
    .neq("status", "verified")
    .not("organization.approved_at", "is", null)
    .is("organization.deleted_at", null)
    .order("created_at", { ascending: true });
  if (error) return { data: null, error: error.message };

  return {
    data: (data ?? []).map((r) => ({
      id: r.id,
      organization_id: r.organization_id,
      organization_name: r.organization?.name ?? "Unknown organization",
      bank_name: r.bank_name,
      account_number_last4: r.account_number.slice(-4),
      status: r.status as UnverifiedBankAccount["status"],
      rejection_reason: r.rejection_reason,
      registered_with_gateway: r.gateway_bank_account_id !== null,
      created_at: r.created_at,
    })),
    error: null,
  };
}
