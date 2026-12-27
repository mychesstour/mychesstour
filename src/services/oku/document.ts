import { createClient } from "@/services/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  assertUploadedObject,
  removeAllUnder,
} from "@/services/supabase/storage";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import {
  hasSensitiveDataConsent,
  withdrawSensitiveDataConsent,
} from "@/services/consent/sensitive-data";
import { errorText } from "@/i18n/api-locale";

const OKU_BUCKET = "oku-documents";

const OKU_MAX_BYTES = 5 * 1024 * 1024;
const OKU_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
] as const;

export interface OkuActor {
  actorId: string;
  subjectId: string;
  self: boolean;
  route: string;
}

export async function submitOkuDocument(
  request: NextRequest,
  { actorId, subjectId, self, route }: OkuActor,
): Promise<NextResponse> {
  const limited = await enforceRateLimit("okuDocument", request, actorId);
  if (limited) return limited;

  let body: { document_path?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") },
      },
      { status: 400 },
    );
  }

  const documentPath = body.document_path;
  const allowedPrefix = `players/${subjectId}/oku/`;
  if (
    typeof documentPath !== "string" ||
    !documentPath.startsWith(allowedPrefix) ||
    documentPath.length === allowedPrefix.length ||
    documentPath.slice(allowedPrefix.length).includes("/") ||
    documentPath.includes("..")
  ) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: self
            ? "document_path must point to your own uploaded OKU document"
            : "document_path must point to an OKU document uploaded for this player",
        },
      },
      { status: 400 },
    );
  }

  const consent = await hasSensitiveDataConsent(subjectId, "health");
  if (!consent.ok) {
    return internalErrorResponse(
      `${route}: has_sensitive_data_consent failed`,
      consent.error,
    );
  }
  if (!consent.granted) {
    return NextResponse.json(
      {
        error: {
          code: "CONSENT_REQUIRED",
          message: self
            ? errorText("okuConsentSelf")
            : errorText("okuConsentPlayer"),
        },
      },
      { status: 409 },
    );
  }

  const check = await assertUploadedObject(OKU_BUCKET, documentPath, {
    maxBytes: OKU_MAX_BYTES,
    mimeTypes: OKU_MIME_TYPES,
  });
  if (!check.ok) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: check.reason } },
      { status: 400 },
    );
  }

  const supabase = await createClient();
  const { data: previous, error: previousError } = await supabase
    .from("oku_verifications")
    .select("document_path")
    .eq("player_id", subjectId)
    .maybeSingle();
  if (previousError) {
    return internalErrorResponse(`${route}: error`, previousError);
  }

  const { error } = await supabaseAdmin.from("oku_verifications").upsert(
    {
      player_id: subjectId,
      status: "pending",
      document_path: documentPath,
      submitted_by: actorId,
      submitted_at: new Date().toISOString(),
      reviewed_by: null,
      reviewed_at: null,
      review_note: null,
    },
    { onConflict: "player_id" },
  );
  if (error) {
    return internalErrorResponse(`${route}: error`, error);
  }

  if (previous && previous.document_path !== documentPath) {
    const { error: removeError } = await supabaseAdmin.storage
      .from(OKU_BUCKET)
      .remove([previous.document_path]);
    if (removeError) {
      console.error(
        `${route}: removing the replaced OKU document failed`,
        removeError,
      );
    }
  }

  return NextResponse.json(
    { message: errorText("okuSubmitted") },
    { status: 200 },
  );
}

export async function removeOkuDocument({
  actorId,
  subjectId,
  self,
  route,
}: OkuActor): Promise<NextResponse> {
  const removeError = await removeAllUnder(OKU_BUCKET, `players/${subjectId}`);
  if (removeError) {
    return internalErrorResponse(
      `${route}: removing OKU documents failed`,
      removeError,
    );
  }

  const { error: profileError } = await supabaseAdmin
    .from("oku_verifications")
    .delete()
    .eq("player_id", subjectId);
  if (profileError) {
    return internalErrorResponse(
      `${route}: resetting OKU status failed`,
      profileError,
    );
  }

  const withdrawn = await withdrawSensitiveDataConsent(
    subjectId,
    "health",
    self ? undefined : actorId,
  );
  if (!withdrawn.ok) {
    return internalErrorResponse(
      `${route}: record_sensitive_data_consent failed`,
      withdrawn.error,
    );
  }

  return NextResponse.json(
    { message: errorText("okuWithdrawn") },
    { status: 200 },
  );
}
