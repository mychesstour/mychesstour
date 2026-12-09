import type { PaymentMethod } from "./interfaces/common";
import { translatorFor } from "@/i18n/translator";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/locales";

type Label =
  | { brand: string }
  | { card: "visa" | "mastercard" | "maestro" }
  | { key: "fpx" | "fpxBusiness" | "crypto" };

const LABELS: Record<PaymentMethod, Label> = {
  fpx: { key: "fpx" },
  fpx_b2b1: { key: "fpxBusiness" },
  crypto_coin: { key: "crypto" },
  dnqr: { brand: "DuitNow QR" },
  duitnow_qr: { brand: "DuitNow QR" },
  maestro: { card: "maestro" },
  mastercard: { card: "mastercard" },
  mpgs_apple_pay: { brand: "Apple Pay" },
  mpgs_google_pay: { brand: "Google Pay" },
  razer_atome: { brand: "Atome" },
  razer_grabpay: { brand: "GrabPay" },
  razer_maybankqr: { brand: "Maybank QR" },
  razer_shopeepay: { brand: "ShopeePay" },
  razer_tng: { brand: "Touch 'n Go eWallet" },
  shopee_pay: { brand: "ShopeePay" },
  visa: { card: "visa" },
};

export function describePaymentMethod(
  raw: string | null | undefined,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const t = translatorFor(locale);
  if (!raw || !Object.hasOwn(LABELS, raw)) {
    return t("Emails.paymentMethod.fallback");
  }
  const label = LABELS[raw as PaymentMethod];
  if ("brand" in label) return label.brand;
  if ("card" in label)
    return t("Emails.paymentMethod.card", { card: label.card });
  return t(`Emails.paymentMethod.${label.key}`);
}
