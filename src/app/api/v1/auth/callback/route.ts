import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/services/supabase/server";
import { localizePath } from "@/i18n/paths";
import { requestLocale } from "@/i18n/request-locale";
import { withRequestLocale } from "@/i18n/api-locale";

async function handleGet(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const code = searchParams.get("code");
  const next = searchParams.get("next") ?? "/";

  const supabase = await createClient();

  // Preferred flow: a server-generated link carries `token_hash` + `type`,
  // verified with `verifyOtp`. The `code` branch remains as a fallback for any
  // PKCE-style links still in flight.
  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({
      type,
      token_hash: tokenHash,
    });
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  const forgotPassword = localizePath(
    "/auth/forgot-password",
    requestLocale(request),
  );
  return NextResponse.redirect(`${origin}${forgotPassword}?error=invalid_link`);
}

export const GET = withRequestLocale(handleGet);
