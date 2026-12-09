import { supabaseAdmin } from "@/services/supabase/admin";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/i18n/locales";

export interface EmailRecipient {
  email: string;
  name: string;
  locale: Locale;
}

export function recipientLocale(value: string | null | undefined): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

export async function localeForAddress(
  email: string,
  fallback: Locale,
): Promise<Locale> {
  const { data } = await supabaseAdmin
    .from("users")
    .select("locale")
    .eq("email", email.toLowerCase())
    .is("deleted_at", null)
    .maybeSingle();
  return isLocale(data?.locale) ? data.locale : fallback;
}

export function addRecipient(
  recipients: Map<string, EmailRecipient>,
  email: string | null | undefined,
  name: string | null | undefined,
  locale: string | null | undefined,
): void {
  if (!email) return;
  const key = email.toLowerCase();
  if (recipients.has(key)) return;
  recipients.set(key, {
    email,
    name: name ?? "",
    locale: recipientLocale(locale),
  });
}

export async function sendToAll(
  recipients: Map<string, EmailRecipient>,
  send: (recipient: EmailRecipient) => Promise<unknown>,
  context: string,
): Promise<void> {
  const results = await Promise.allSettled([...recipients.values()].map(send));
  const failures = results.flatMap((r) =>
    r.status === "rejected"
      ? [r.reason instanceof Error ? r.reason.message : String(r.reason)]
      : [],
  );
  if (failures.length > 0) {
    console.error(
      `Failed to send ${failures.length}/${recipients.size} ${context}`,
      failures,
    );
  }
}
