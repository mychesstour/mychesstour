import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { apiLocale, errorText } from "@/i18n/api-locale";
import { translatorFor } from "@/i18n/translator";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  checkIdentityDocument,
  lastFour,
  type IdentityHolder,
  type IdType,
  type IdentityInput,
} from "@/lib/identity/document";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { supabaseAdmin } from "@/services/supabase/admin";

export interface IdentityColumns {
  id_type: IdType;
  id_hash: string;
  id_last4: string;
}

export type IdentityResult =
  | { ok: true; columns: IdentityColumns }
  | { ok: false; response: NextResponse };

const IDENTITY_FIELDS = ["id_type", "id_number"] as const;

export function hasIdentityFields(body: Record<string, unknown>): boolean {
  return IDENTITY_FIELDS.some((field) => body[field] != null);
}

function validationResponse(message: string): NextResponse {
  return NextResponse.json(
    { error: { code: "VALIDATION_ERROR", message } },
    { status: 400 },
  );
}

export function readIdentityDocument(
  body: IdentityInput,
  holder: IdentityHolder,
  context: string,
): IdentityResult {
  const check = checkIdentityDocument(body, holder);
  if (!check.ok) {
    return {
      ok: false,
      response: validationResponse(
        translatorFor(apiLocale())(`Identity.problems.${check.problem}`),
      ),
    };
  }

  const secret = process.env.IDENTITY_HASH_KEY;
  if (!secret) {
    return {
      ok: false,
      response: internalErrorResponse(
        `${context}: IDENTITY_HASH_KEY is not set`,
      ),
    };
  }

  const { id_type, country, number } = check.document;
  return {
    ok: true,
    columns: {
      id_type,
      id_hash: crypto
        .createHmac("sha256", secret)
        .update(`${country}:${number}`)
        .digest("hex"),
      id_last4: lastFour(number),
    },
  };
}

export function readNewIdentityDocument(
  body: IdentityInput,
  existing: IdentityHolder & { id_type: IdType | null },
  update: Partial<IdentityHolder>,
  context: string,
): IdentityResult {
  if (existing.id_type !== null) {
    return {
      ok: false,
      response: validationResponse(
        errorText("identitySetOnce", { email: SUPPORT_EMAIL }),
      ),
    };
  }
  return readIdentityDocument(
    body,
    {
      date_of_birth: update.date_of_birth ?? existing.date_of_birth,
      nationality: update.nationality ?? existing.nationality,
    },
    context,
  );
}

function inUseResponse(
  holder: "account" | "managed" | "unmanaged",
): NextResponse {
  const key = {
    account: "identityInUseAccount",
    managed: "identityInUseManaged",
    unmanaged: "identityInUseUnmanaged",
  } as const;
  return NextResponse.json(
    {
      error: {
        code: "IDENTITY_IN_USE",
        message: errorText(key[holder], { email: SUPPORT_EMAIL }),
      },
    },
    { status: 409 },
  );
}

export async function identityInUse(
  { id_type, id_hash }: IdentityColumns,
  exceptPlayerId: string | null,
  context: string,
): Promise<NextResponse | null> {
  const { data, error } = await supabaseAdmin
    .from("player_details")
    .select(
      "player_id, player:players!player_id(user_id, guardianships!dependent_player_id(status))",
    )
    .eq("id_type", id_type)
    .eq("id_hash", id_hash)
    .maybeSingle();
  if (error) {
    return internalErrorResponse(`${context}: identity check failed`, error);
  }
  if (!data || data.player_id === exceptPlayerId) return null;
  if (data.player?.user_id) return inUseResponse("account");
  return inUseResponse(
    data.player?.guardianships.some((g) => g.status === "active")
      ? "managed"
      : "unmanaged",
  );
}

const IDENTITY_CONSTRAINT = "uq_player_details_identity";

export function isIdentityConflict(
  error: { code?: string; message?: string } | null,
): boolean {
  return (
    error?.code === "23505" &&
    (error.message ?? "").includes(IDENTITY_CONSTRAINT)
  );
}

export async function identityConflictResponse(
  identity: IdentityColumns,
  exceptPlayerId: string | null,
  context: string,
): Promise<NextResponse> {
  return (
    (await identityInUse(identity, exceptPlayerId, context)) ??
    inUseResponse("account")
  );
}
