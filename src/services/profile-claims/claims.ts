import type { IdentityColumns } from "@/services/profile/identity-document";
import { supabaseAdmin } from "@/services/supabase/admin";
import { removeAllUnder } from "@/services/supabase/storage";

const AVATARS = "avatars";
const OKU_DOCUMENTS = "oku-documents";

type Failure = { message: string; code?: string };

export async function requestProfileClaim(params: {
  userId: string;
  firstName: string;
  lastName: string;
  identity: IdentityColumns;
}): Promise<{ requestId: string | null; error: Failure | null }> {
  const { data, error } = await supabaseAdmin.rpc("request_profile_claim", {
    p_user_id: params.userId,
    p_first_name: params.firstName,
    p_last_name: params.lastName,
    p_id_type: params.identity.id_type,
    p_id_hash: params.identity.id_hash,
  });
  return { requestId: data, error };
}

const REFUSALS = {
  CLAIM_NOT_FOUND: "not_found",
  CLAIM_REVIEWED: "reviewed",
  CLAIM_NOT_ALLOWED: "not_allowed",
  CLAIM_SAME_TOURNAMENT: "same_tournament",
  CLAIM_FILES_CHANGED: "files_changed",
  REASON_REQUIRED: "reason_required",
  FORBIDDEN: "forbidden",
} as const;

export type ClaimRefusal = (typeof REFUSALS)[keyof typeof REFUSALS];

export type ClaimReviewResult =
  | { ok: true }
  | { ok: false; kind: ClaimRefusal }
  | { ok: false; kind: "unexpected"; error: Failure };

function refusalOf(error: Failure): ClaimReviewResult {
  const code = error.message.split(":")[0] as keyof typeof REFUSALS;
  const kind = REFUSALS[code];
  return kind ? { ok: false, kind } : { ok: false, kind: "unexpected", error };
}

export async function rejectProfileClaim(params: {
  requestId: string;
  adminId: string;
  reviewNote: string;
}): Promise<ClaimReviewResult> {
  const { error } = await supabaseAdmin.rpc("reject_profile_claim", {
    p_request_id: params.requestId,
    p_admin_id: params.adminId,
    p_review_note: params.reviewNote,
  });
  return error ? refusalOf(error) : { ok: true };
}

interface PlayerFile {
  bucket: string;
  path: string;
}

interface PlayerFiles {
  id: string;
  avatar_path: string | null;
  oku: { document_path: string } | null;
}

const PLAYER_FILES = "id, avatar_path, oku:oku_verifications(document_path)";

function filesOf(player: PlayerFiles): PlayerFile[] {
  return [
    ...(player.avatar_path
      ? [{ bucket: AVATARS, path: player.avatar_path }]
      : []),
    ...(player.oku
      ? [{ bucket: OKU_DOCUMENTS, path: player.oku.document_path }]
      : []),
  ];
}

async function removeFiles(files: PlayerFile[], context: string) {
  for (const { bucket, path } of files) {
    const { error } = await supabaseAdmin.storage.from(bucket).remove([path]);
    if (error) {
      console.error(`${context}: failed to delete ${path}`, error.message);
    }
  }
}

export async function approveProfileClaim(params: {
  requestId: string;
  adminId: string;
}): Promise<ClaimReviewResult> {
  const { requestId, adminId } = params;
  const context = `Profile claim ${requestId}`;

  const { data: request, error: requestError } = await supabaseAdmin
    .from("profile_claim_requests")
    .select(`status, user_id, old:players!player_id(${PLAYER_FILES})`)
    .eq("id", requestId)
    .maybeSingle();
  if (requestError) {
    return { ok: false, kind: "unexpected", error: requestError };
  }
  if (!request) return { ok: false, kind: "not_found" };
  if (request.status !== "pending") return { ok: false, kind: "reviewed" };

  const { data: current, error: currentError } = await supabaseAdmin
    .from("players")
    .select(PLAYER_FILES)
    .eq("user_id", request.user_id)
    .single();
  if (currentError) {
    return { ok: false, kind: "unexpected", error: currentError };
  }

  const { old } = request;
  const copies: PlayerFile[] = [];
  for (const { bucket, path } of filesOf(current)) {
    const copy = { bucket, path: path.replace(current.id, old.id) };
    const storage = supabaseAdmin.storage.from(bucket);
    await storage.remove([copy.path]);
    const { error } = await storage.copy(path, copy.path);
    if (error) {
      await removeFiles(copies, context);
      return { ok: false, kind: "unexpected", error };
    }
    copies.push(copy);
  }

  const { error } = await supabaseAdmin.rpc("approve_profile_claim", {
    p_request_id: requestId,
    p_admin_id: adminId,
    p_oku_document_path: current.oku?.document_path,
    p_avatar_path: current.avatar_path ?? undefined,
  });
  if (error) {
    const refusal = refusalOf(error);
    if (!refusal.ok && refusal.kind !== "unexpected") {
      await removeFiles(copies, context);
    }
    return refusal;
  }

  const replaced = filesOf(old).filter(({ bucket }) =>
    copies.some((copy) => copy.bucket === bucket),
  );
  await removeFiles(replaced, context);
  for (const bucket of [AVATARS, OKU_DOCUMENTS]) {
    const failure = await removeAllUnder(bucket, `players/${current.id}`);
    if (failure) {
      console.error(
        `${context}: failed to delete ${bucket}/players/${current.id}`,
        failure.message,
      );
    }
  }
  return { ok: true };
}
