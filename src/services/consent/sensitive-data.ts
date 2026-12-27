import { createClient } from "@/services/supabase/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  currentConsent,
  onBehalfConsent,
  type ConsentBasis,
  type SensitiveDataCategory,
} from "@/lib/reference/legal";

export interface RecordedBy {
  actorId: string;
  basis: ConsentBasis;
}

export function consentWording(
  category: SensitiveDataCategory,
  recordedBy?: RecordedBy,
) {
  return recordedBy
    ? onBehalfConsent(category, recordedBy.basis)
    : currentConsent(category);
}

export type ConsentResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: unknown };

export async function grantSensitiveDataConsent(
  playerId: string,
  category: SensitiveDataCategory,
  recordedBy?: RecordedBy,
): Promise<ConsentResult> {
  const { data, error } = await supabaseAdmin.rpc(
    "record_sensitive_data_consent",
    {
      p_player_id: playerId,
      p_category: category,
      p_granted: true,
      p_version: consentWording(category, recordedBy).version,
      ...(recordedBy ? { p_recorded_by: recordedBy.actorId } : {}),
    },
  );
  if (error) return { ok: false, error };
  return { ok: true, changed: data === true };
}

export async function withdrawSensitiveDataConsent(
  playerId: string,
  category: SensitiveDataCategory,
  recordedById?: string,
): Promise<ConsentResult> {
  const { data, error } = await supabaseAdmin.rpc(
    "record_sensitive_data_consent",
    {
      p_player_id: playerId,
      p_category: category,
      p_granted: false,
      ...(recordedById ? { p_recorded_by: recordedById } : {}),
    },
  );
  if (error) return { ok: false, error };
  return { ok: true, changed: data === true };
}

export async function hasSensitiveDataConsent(
  playerId: string,
  category: SensitiveDataCategory,
): Promise<{ ok: true; granted: boolean } | { ok: false; error: unknown }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("has_sensitive_data_consent", {
    p_player_id: playerId,
    p_category: category,
  });
  if (error) return { ok: false, error };
  return { ok: true, granted: data === true };
}
