import { joinNames } from "@/lib/text/join-names";
import { createTranslator } from "next-intl";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { loadTemplate } from "./template-source";
import { deliverEmail } from "./transport";
import { formatRate } from "@/lib/commission/rate";
import type { PricingPlan } from "@/lib/reference/pricing-plan";
import {
  formatCalendarDate,
  formatCalendarDateRange,
  formatInstantDate,
  formatInstantDateTime,
} from "@/lib/tournaments/datetime";
import { formatRinggit } from "@/services/payouts/format";
import { pageUrl } from "@/i18n/urls";
import { intlLocale, type Locale } from "@/i18n/locales";
import { MESSAGES } from "@/i18n/messages";
import type { RefundOption } from "@/services/reschedules/refund-option";
import type { Enums } from "@/services/supabase/database";

function emailCopy(locale: Locale) {
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: "Emails",
  });
}

function whom(about: string | null) {
  return about
    ? { subject: "other", player: about }
    : { subject: "self", player: "" };
}

export interface EmailedEntry {
  playerName: string;
  isRecipient: boolean;
}

function whomAll(entries: EmailedEntry[]) {
  const [first] = entries;
  return {
    ...(entries.length > 1
      ? { subject: "several", player: "" }
      : whom(first.isRecipient ? null : first.playerName)),
    count: entries.length,
  };
}

function namesOf(entries: EmailedEntry[], locale: Locale): string {
  return joinNames(
    entries.map((entry) => entry.playerName),
    locale,
  );
}

function greeting(name: string, t: ReturnType<typeof emailCopy>): string {
  return name.trim() || t("greetingFallback");
}

function yesNo(value: boolean): "yes" | "no" {
  return value ? "yes" : "no";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function sendVerificationEmail(email: string, code: string, locale: Locale) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const html = loadTemplate("verification.html", locale)
    .replace("{{code}}", code)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("verification.subject"),
    html,
  });

  if (error) {
    console.log("Failed to send verification email:", error);
    throw new Error(`Failed to send verification email: ${error.message}`);
  }
}

export async function sendPasswordResetEmail(email: string, resetLink: string, locale: Locale) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const html = loadTemplate("reset-password.html", locale)
    .replace(/\{\{resetLink\}\}/g, resetLink)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("resetPassword.subject"),
    html,
  });

  if (error) {
    console.error("Failed to send password reset email:", error);
    throw new Error(`Failed to send password reset email: ${error.message}`);
  }
}

export async function sendPasswordChangedEmail(
  email: string,
  recipientName: string,
  locale: Locale,
) {
  const t = emailCopy(locale);
  const html = loadTemplate("password-changed.html", locale)
    .replace(/\{\{recipientName\}\}/g, () =>
      escapeHtml(greeting(recipientName, t)),
    )
    .replace(/\{\{resetUrl\}\}/g, pageUrl("/auth/forgot-password", locale))
    .replace(/\{\{siteUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("passwordChanged.subject"),
    html,
  });

  if (error) {
    throw new Error(`Failed to send password changed email: ${error.message}`);
  }
}

export async function sendTournamentCancellationEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    entries: (EmailedEntry & { refundDue: boolean })[];
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const { entries } = params;
  const who = whomAll(entries);
  const notRefunded = entries.filter((entry) => !entry.refundDue);
  const template = loadTemplate("tournament-cancellation.html", locale);
  const html = (
    notRefunded.length === entries.length
      ? template.replace(/<div class="notice">[\s\S]*?<\/div>/, "")
      : template
  )
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(t("tournamentCancellation.lead", who)),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("tournamentCancellation.footerReason", who)),
    )
    .replace(/\{\{players\}\}/g, () =>
      entries.length > 1
        ? `<div class="notice"><p><strong>${escapeHtml(t("tournamentCancellation.players"))}</strong> ${escapeHtml(namesOf(entries, locale))}</p></div>`
        : "",
    )
    .replace(/\{\{noRefund\}\}/g, () =>
      notRefunded.length > 0
        ? `<p>${escapeHtml(
            t("tournamentCancellation.noRefund", {
              players: namesOf(notRefunded, locale),
            }),
          )}</p>`
        : "",
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{browseUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("tournamentCancellation.subject", {
      ...who,
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send tournament cancellation email:", error);
    throw new Error(
      `Failed to send tournament cancellation email: ${error.message}`,
    );
  }
}

export async function sendCancellationReviewEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    approved: boolean;
    rejectionReason?: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const dashboardUrl = pageUrl("/my/organizations", locale);

  const template = params.approved
    ? "tournament-cancellation-approved.html"
    : "tournament-cancellation-rejected.html";

  let html = loadTemplate(template, locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{dashboardUrl\}\}/g, dashboardUrl);

  if (!params.approved) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = t("cancellationReview.subject", {
    approved: yesNo(params.approved),
    tournament: params.tournamentName,
  });

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send cancellation review email:", error);
    throw new Error(
      `Failed to send cancellation review email: ${error.message}`,
    );
  }
}

export interface RescheduleDates {
  oldStart: string;
  oldEnd: string;
  newStart: string;
  newEnd: string;
  timeZone: string;
}

export interface RescheduledEntry extends EmailedEntry {
  refund: RefundOption;
  isPayer: boolean;
  checkoutId: string | null;
}

function rescheduleChoice(
  t: ReturnType<typeof emailCopy>,
  entries: RescheduledEntry[],
  deadline: string,
): string {
  const [first] = entries;
  const several = entries.length > 1;
  const who = whomAll(entries);
  const withDeadline = (
    key: "chooseBy" | "chooseByCheckout" | "payerDecides",
    values: Record<string, string | number> = {},
  ) =>
    escapeHtml(
      t(`tournamentRescheduled.${key}`, { ...values, deadline: "{{deadline}}" }),
    ).replace("{{deadline}}", `<strong>${escapeHtml(deadline)}</strong>`);

  if (!several && first.refund !== "available") {
    return `<p>${escapeHtml(
      t(
        first.refund === "free"
          ? "tournamentRescheduled.freeEntry"
          : first.refund === "refunded"
            ? "tournamentRescheduled.alreadyRefunded"
            : "tournamentRescheduled.chargedBack",
        who,
      ),
    )}</p>`;
  }

  const open = entries.filter((entry) => entry.refund === "available");
  const mine = open.filter((entry) => entry.isPayer);
  const checkouts = new Set(mine.map((entry) => entry.checkoutId)).size;
  const paragraphs: string[] = [];
  if (several) {
    for (const entry of entries) {
      const option =
        entry.refund === "available"
          ? entry.isPayer
            ? "yours"
            : "payers"
          : entry.refund;
      paragraphs.push(
        `<strong>${escapeHtml(entry.playerName)}:</strong> ${escapeHtml(t("tournamentRescheduled.option", { option }))}`,
      );
    }
  }
  if (mine.length > 0) {
    paragraphs.push(
      `<strong>${escapeHtml(t("tournamentRescheduled.choiceLabel"))}</strong> ${escapeHtml(t("tournamentRescheduled.choice", who))} ${
        checkouts > 1
          ? withDeadline("chooseByCheckout", { count: checkouts })
          : withDeadline("chooseBy")
      }`,
    );
  }
  if (open.length > mine.length) {
    paragraphs.push(withDeadline("payerDecides", who));
  }
  return paragraphs.map((text) => `<p>${text}</p>`).join("");
}

export async function sendTournamentRescheduledEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    entries: RescheduledEntry[];
    dates: RescheduleDates;
    choiceDeadline: string;
    reason: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const { entries } = params;
  const who = whomAll(entries);
  const { dates } = params;
  const open = entries.filter((entry) => entry.refund === "available");
  const canChoose = open.some((entry) => entry.isPayer);
  const cta =
    open.length > 0 && !canChoose
      ? ""
      : `<a href="${pageUrl("/my", locale)}" class="cta-btn">${escapeHtml(
          t(
            canChoose
              ? "tournamentRescheduled.choose"
              : "tournamentRescheduled.view",
          ),
        )}</a>`;
  const html = loadTemplate("tournament-rescheduled.html", locale)
    .replace(/\{\{lead\}\}/g, escapeHtml(t("tournamentRescheduled.lead", who)))
    .replace(/\{\{choice\}\}/g, () =>
      rescheduleChoice(
        t,
        entries,
        formatInstantDateTime(params.choiceDeadline, dates.timeZone, locale),
      ),
    )
    .replace(/\{\{cta\}\}/g, cta)
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("tournamentRescheduled.footerReason", who)),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(
      /\{\{oldDates\}\}/g,
      escapeHtml(formatCalendarDateRange(dates.oldStart, dates.oldEnd, dates.timeZone, locale)),
    )
    .replace(
      /\{\{newDates\}\}/g,
      escapeHtml(formatCalendarDateRange(dates.newStart, dates.newEnd, dates.timeZone, locale)),
    )
    .replace(/\{\{reason\}\}/g, escapeHtml(params.reason))
    .replace(/\{\{browseUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("tournamentRescheduled.subject", {
      ...who,
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send tournament rescheduled email:", error);
    throw new Error(`Failed to send tournament rescheduled email: ${error.message}`);
  }
}

export async function sendRescheduleReviewEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    approved: boolean;
    dates: RescheduleDates;
    choiceDeadline?: string | null;
    rejectionReason?: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const { dates } = params;
  const template = params.approved
    ? "tournament-reschedule-approved.html"
    : "tournament-reschedule-rejected.html";

  let html = loadTemplate(template, locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(
      /\{\{newDates\}\}/g,
      escapeHtml(formatCalendarDateRange(dates.newStart, dates.newEnd, dates.timeZone, locale)),
    )
    .replace(/\{\{dashboardUrl\}\}/g, pageUrl("/my/organizations", locale));

  html = params.approved
    ? html.replace(
        /\{\{choiceDeadline\}\}/g,
        escapeHtml(
          params.choiceDeadline
            ? formatInstantDateTime(params.choiceDeadline, dates.timeZone, locale)
            : "",
        ),
      )
    : html.replace(/\{\{rejectionReason\}\}/g, escapeHtml(params.rejectionReason ?? ""));

  const { error } = await deliverEmail({
    to: email,
    subject: t("rescheduleReview.subject", {
      approved: yesNo(params.approved),
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send reschedule review email:", error);
    throw new Error(`Failed to send reschedule review email: ${error.message}`);
  }
}

export async function sendBankVerificationEmail(
  email: string,
  params: {
    recipientName: string;
    orgName: string;
    orgId: string;
    bankName: string;
    accountLast4: string;
    verified: boolean;
    rejectionReason?: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const settingsUrl = pageUrl(`/my/organizations/${encodeURIComponent(params.orgId)}/settings`, locale);

  const template = params.verified
    ? "bank-account-verified.html"
    : "bank-account-verification-failed.html";

  const last4 = params.accountLast4.replace(/\D/g, "").slice(-4);

  let html = loadTemplate(template, locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{orgName\}\}/g, escapeHtml(params.orgName))
    .replace(/\{\{bankName\}\}/g, escapeHtml(params.bankName))
    .replace(/\{\{accountLast4\}\}/g, last4)
    .replace(/\{\{settingsUrl\}\}/g, settingsUrl);

  if (!params.verified) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = t("bankVerification.subject", {
    verified: yesNo(params.verified),
    org: params.orgName,
  });

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send bank verification email:", error);
    throw new Error(`Failed to send bank verification email: ${error.message}`);
  }
}

function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

export async function sendPayoutProcessedEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    amountCents: number;
    accountLast4: string;
    receiptUrl?: string | null;
    early?: boolean;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const dashboardUrl = pageUrl("/my/organizations", locale);
  const receiptUrl = safeHttpsUrl(params.receiptUrl);
  const last4 = params.accountLast4.replace(/\D/g, "").slice(-4);

  const html = loadTemplate("payout-processed.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{accountLast4\}\}/g, last4)
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(receiptUrl ?? dashboardUrl))
    .replace(
      /\{\{ctaLabel\}\}/g,
      t(receiptUrl ? "cta.viewReceipt" : "cta.viewPayouts"),
    )
    .replace(/\{\{dashboardUrl\}\}/g, dashboardUrl);

  const subject = t("payoutProcessed.subject", {
    early: yesNo(params.early === true),
    tournament: params.tournamentName,
  });

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send payout processed email:", error);
    throw new Error(`Failed to send payout processed email: ${error.message}`);
  }
}

export async function sendPayoutFailedEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    amountCents: number;
    failureReason: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);

  const html = loadTemplate("payout-failed.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{failureReason\}\}/g, escapeHtml(params.failureReason))
    .replace(/\{\{dashboardUrl\}\}/g, pageUrl("/my/organizations", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("payoutFailed.subject", { tournament: params.tournamentName }),
    html,
  });

  if (error) {
    console.error("Failed to send payout failed email:", error);
    throw new Error(`Failed to send payout failed email: ${error.message}`);
  }
}

export async function sendWinnersReminderEmail(
  email: string,
  params: {
    recipientName: string;
    orgName: string;
    tournamentName: string;
    endDate: string;
    finalAfter: string;
    winnersMissing: number;
    stage: "first" | "second";
    manageUrl: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const finalDate = formatCalendarDate(params.finalAfter, undefined, locale);

  const html = loadTemplate("winners-reminder.html", locale)
    .replace(
      /\{\{headline\}\}/g,
      t(
        params.stage === "first"
          ? "winnersReminder.headlineFirst"
          : "winnersReminder.headlineSecond",
      ),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{orgName\}\}/g, escapeHtml(params.orgName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(
      /\{\{endDate\}\}/g,
      formatCalendarDate(params.endDate, undefined, locale),
    )
    .replace(
      /\{\{intro\}\}/g,
      t(
        params.stage === "first"
          ? "winnersReminder.introFirst"
          : "winnersReminder.introSecond",
        { count: params.winnersMissing },
      ),
    )
    .replace(
      /\{\{noticeLabel\}\}/g,
      t("winnersReminder.noticeLabelFinal"),
    )
    .replace(
      /\{\{notice\}\}/g,
      t("winnersReminder.noticeFinal", { date: finalDate }),
    )
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(params.manageUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject = t("winnersReminder.subject", {
    stage: params.stage,
    tournament: params.tournamentName,
  });

  const { error } = await deliverEmail({ to: email, subject, html });

  if (error) {
    console.error("Failed to send winners reminder email:", error);
    throw new Error(`Failed to send winners reminder email: ${error.message}`);
  }
}

export type PayoutReviewOutcome = "approved" | "declined" | "closed";

const PAYOUT_REVIEW_TEMPLATES: Record<PayoutReviewOutcome, string> = {
  approved: "payout-request-approved.html",
  declined: "payout-request-rejected.html",
  closed: "payout-request-closed.html",
};

export async function sendPayoutReviewEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    amountCents: number;
    outcome: PayoutReviewOutcome;
    rejectionReason?: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);

  let html = loadTemplate(PAYOUT_REVIEW_TEMPLATES[params.outcome], locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{dashboardUrl\}\}/g, pageUrl("/my/organizations", locale));

  if (params.outcome === "declined") {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = t("payoutReview.subject", {
    outcome: params.outcome,
    tournament: params.tournamentName,
  });

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send payout review email:", error);
    throw new Error(`Failed to send payout review email: ${error.message}`);
  }
}

export type AdminPayoutAlert =
  | "early_request"
  | "awaiting_budget"
  | "out_of_band_refund"
  | "out_of_band_refund_unmatched"
  | "chargeback_opened"
  | "chargeback_unmatched"
  | "chargeback_reversed"
  | "chargeback_still_open"
  | "duplicate_payment"
  | "payout_failed"
  | "payout_paid_after_failed"
  | "send_balance_low"
  | "send_balance_empty"
  | "cancellation_requested"
  | "cancellation_waiting"
  | "reschedule_requested"
  | "reschedule_waiting"
  | "profile_claim_requested"
  | "application_submitted"
  | "application_resubmitted";

const ADMIN_ALERTS: Record<
  AdminPayoutAlert,
  { headline: string; intro: string; subject: string; ctaLabel: string }
> = {
  early_request: {
    headline: "Early Payout Request",
    intro: "An organizer has asked for an early payout. It is waiting for your review.",
    subject: "Early payout request to review",
    ctaLabel: "Review Request",
  },
  awaiting_budget: {
    headline: "Payouts Awaiting Budget",
    intro:
      "The CHIP Send balance is too low to send every payout. A budget increase has been requested for all of the payouts waiting; they go out on the next run once it is approved.",
    subject: "Payouts waiting on CHIP Send budget",
    ctaLabel: "View Payouts",
  },
  out_of_band_refund: {
    headline: "Refund Made in the CHIP Dashboard",
    intro:
      "A refund was issued from the CHIP dashboard, not through MY Chess Tour. It has been booked against the registrations below, so the organizer's payout no longer counts that money. The players are still registered: withdraw them by hand if the refund meant they are out.",
    subject: "Refund made in the CHIP dashboard",
    ctaLabel: "View Tournament",
  },
  out_of_band_refund_unmatched: {
    headline: "Unrecorded CHIP Dashboard Refund",
    intro:
      "A refund was issued from the CHIP dashboard, not through MY Chess Tour, and it doesn't match a whole registration in its purchase, so nothing was booked. The money has left the CHIP account but the organizer's payout still counts it. Correct the ledger by hand before the tournament is paid out.",
    subject: "Unrecorded CHIP dashboard refund",
    ctaLabel: "View Tournament",
  },
  chargeback_opened: {
    headline: "Payment Charged Back",
    intro:
      "A payer disputed a payment with their card issuer or e-wallet, and CHIP has taken the money back out of the account. It has been booked against the purchase below. It comes off the organizer's payout, and payouts for the tournament are held until it is resolved. Send CHIP your evidence before its deadline, then close the chargeback as lost if the dispute fails.",
    subject: "Payment charged back",
    ctaLabel: "View Chargebacks",
  },
  chargeback_unmatched: {
    headline: "Unbooked Chargeback",
    intro:
      "A payer disputed a payment and CHIP has taken the money back, but the amount doesn't match whole registrations in the purchase, so nothing was booked. Payouts for the tournament are held until it is resolved. Correct the ledger by hand, send CHIP your evidence, then close the chargeback.",
    subject: "Unbooked chargeback",
    ctaLabel: "View Chargebacks",
  },
  chargeback_reversed: {
    headline: "Chargeback Reversed",
    intro:
      "CHIP has reversed a chargeback: the dispute was decided for MY Chess Tour and the money is back in the account. The booking has been undone, and the tournament's figures count the money again. The player is eligible to play again.",
    subject: "Chargeback reversed",
    ctaLabel: "View Chargebacks",
  },
  chargeback_still_open: {
    headline: "Chargeback Still Open",
    intro:
      "This chargeback hasn't been closed. While it is open, payouts for the tournament are held and the player's seat stays taken. CHIP doesn't say when a dispute is lost, so check it in the CHIP dashboard: close it as lost if the dispute has failed. If CHIP reverses it, it closes on its own. You'll get this reminder every week until it is closed.",
    subject: "Chargeback still open",
    ctaLabel: "View Chargebacks",
  },
  duplicate_payment: {
    headline: "Registration Paid Twice",
    intro:
      "A payer completed a second checkout for a registration that was already confirmed, so the money came in twice. The registration stays confirmed on the first payment, and the second one is refunded in full automatically. There is nothing to do unless that refund fails: it then shows on the Stuck refunds page.",
    subject: "Registration paid twice",
    ctaLabel: "View Tournament",
  },
  payout_failed: {
    headline: "Payout Failed",
    intro:
      "A payout to an organizer didn't go through. No money has left, and the organization has been emailed.",
    subject: "Payout failed",
    ctaLabel: "View Payouts",
  },
  payout_paid_after_failed: {
    headline: "Failed Payout Paid After All",
    intro:
      "CHIP reported a payout that had been marked failed as completed after all. It is now booked as paid. A retry of it that hadn't gone out has been stopped; one already being sent can't be, so if the details below say so, check it in CHIP and recover the second transfer if it completes.",
    subject: "Failed payout paid after all",
    ctaLabel: "View Payouts",
  },
  send_balance_low: {
    headline: "CHIP Send Balance Low",
    intro:
      "The CHIP Send balance is below what the next bank account verifications and the payouts waiting to go out need. Every new or changed bank account costs a verification fee from this balance, and with too little each one stays pending. To top it up, request a Send limit increase in CHIP and have an approver click Approve in CHIP's email.",
    subject: "CHIP Send balance low",
    ctaLabel: "View Payouts",
  },
  send_balance_empty: {
    headline: "Bank Account Verification Refused",
    intro:
      "CHIP refused to verify a bank account because the CHIP Send balance can't cover the verification fee. The account stays pending, and so will every other new or changed account, until the balance is topped up. Request a Send limit increase in CHIP and have an approver click Approve in CHIP's email; the daily run registers the account again once there is money.",
    subject: "CHIP Send balance too low to verify bank accounts",
    ctaLabel: "View Payouts",
  },
  cancellation_requested: {
    headline: "Cancellation Request",
    intro:
      "An organizer has asked to cancel a published tournament. Registration is paused until you review the request.",
    subject: "Cancellation request to review",
    ctaLabel: "Review Request",
  },
  cancellation_waiting: {
    headline: "Cancellation Request Still Waiting",
    intro:
      "This cancellation request hasn't been reviewed, and registration is still paused. If nobody reviews it before the tournament starts, it is closed automatically and the tournament goes ahead.",
    subject: "Cancellation request still waiting",
    ctaLabel: "Review Request",
  },
  reschedule_requested: {
    headline: "New Dates Requested",
    intro:
      "An organizer has asked to move a tournament that players have paid for. It is waiting for your review.",
    subject: "New dates to review",
    ctaLabel: "Review Request",
  },
  reschedule_waiting: {
    headline: "New Dates Still Waiting",
    intro:
      "This request for new dates hasn't been reviewed. If nobody reviews it before the tournament starts, it is closed automatically and the tournament keeps its dates.",
    subject: "New dates still waiting for review",
    ctaLabel: "Review Request",
  },
  profile_claim_requested: {
    headline: "Profile Claim to Review",
    intro:
      "A player has asked to take over an old profile that has no account, and their details match it. Check that it is theirs, then approve or reject the claim.",
    subject: "Profile claim to review",
    ctaLabel: "Review Claim",
  },
  application_submitted: {
    headline: "Organizer Application to Review",
    intro:
      "Someone has applied to become an organizer. Check the details and documents, then approve or reject the application.",
    subject: "Organizer application to review",
    ctaLabel: "Review Application",
  },
  application_resubmitted: {
    headline: "Organizer Application Sent Again",
    intro:
      "An applicant has corrected a rejected application and sent it again. Check the changes, then approve or reject the application.",
    subject: "Organizer application sent again",
    ctaLabel: "Review Application",
  },
};

export async function sendAdminPayoutAlertEmail(
  email: string,
  params: {
    alert: AdminPayoutAlert;
    recipientName: string;
    tournamentName?: string;
    organizationName?: string;
    amountCents?: number;
    detail?: string;
    path: string;
  },
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const copy = ADMIN_ALERTS[params.alert];
  const facts = [
    params.tournamentName !== undefined &&
      `<p><strong>Tournament:</strong> ${escapeHtml(params.tournamentName)}</p>`,
    params.organizationName !== undefined &&
      `<p><strong>Organization:</strong> ${escapeHtml(params.organizationName)}</p>`,
    params.amountCents !== undefined &&
      `<p><strong>Amount:</strong> ${formatRinggit(params.amountCents)}</p>`,
  ]
    .filter(Boolean)
    .join("");

  const html = loadTemplate("admin-payout-alert.html", "en")
    .replace(/\{\{headline\}\}/g, copy.headline)
    .replace(/\{\{intro\}\}/g, copy.intro)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{facts\}\}/g, facts)
    .replace(/\{\{detail\}\}/g, escapeHtml(params.detail ?? ""))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(pageUrl(params.path)))
    .replace(/\{\{ctaLabel\}\}/g, copy.ctaLabel)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject:
      params.tournamentName === undefined
        ? copy.subject
        : `${copy.subject}: ${params.tournamentName}`,
    html,
  });

  if (error) {
    console.error("Failed to send admin payout alert email:", error);
    throw new Error(`Failed to send admin payout alert email: ${error.message}`);
  }
}

export async function sendBeneficiaryNominationEmail(
  email: string,
  params: {
    recipientName: string;
    nomineeOrgId: string;
    nomineeName: string;
    organizerName: string;
    tournamentName: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const dashboardUrl = pageUrl(`/my/organizations/${encodeURIComponent(params.nomineeOrgId)}`, locale);

  const html = loadTemplate("beneficiary-nomination.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{nomineeName\}\}/g, escapeHtml(params.nomineeName))
    .replace(/\{\{organizerName\}\}/g, escapeHtml(params.organizerName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{dashboardUrl\}\}/g, dashboardUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("beneficiaryNomination.subject", {
      organizer: params.organizerName,
      nominee: params.nomineeName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send beneficiary nomination email:", error);
    throw new Error(`Failed to send beneficiary nomination email: ${error.message}`);
  }
}

export async function sendOrganizerApplicationReviewEmail(
  email: string,
  params: {
    recipientName: string;
    organizationName: string;
    orgId: string;
    approved: boolean;
    rejectionReason?: string;
    documentsDeletedAt?: string;
    pricing?: {
      plan: PricingPlan;
      terms: { rate: number; minCents: number } | null;
      sportsBodyNotVerified: boolean;
    };
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);

  const template = params.approved
    ? "organizer-application-approved.html"
    : "organizer-application-rejected.html";

  let html = loadTemplate(template, locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{organizationName\}\}/g, escapeHtml(params.organizationName))
    .replace(
      /\{\{dashboardUrl\}\}/g,
      pageUrl(`/my/organizations/${encodeURIComponent(params.orgId)}`, locale),
    )
    .replace(/\{\{applicationsUrl\}\}/g, pageUrl("/my/organizations/applications", locale))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  if (params.pricing) {
    const { plan, terms, sportsBodyNotVerified } = params.pricing;
    html = html
      .replace(/\{\{planName\}\}/g, t(`pricingPlan.${plan}`))
      .replace(
        /\{\{commissionLine\}\}/g,
        terms
          ? t("applicationReview.commissionLine", {
              terms: formatCommissionTerms(terms, locale),
            })
          : t("pricingPlan.commissionUnknown"),
      )
      .replace(
        /\{\{sportsBodyNote\}\}/g,
        sportsBodyNotVerified
          ? t("applicationReview.sportsBodyNote", { email: SUPPORT_EMAIL })
          : "",
      );
  }

  if (!params.approved) {
    html = html
      .replace(
        /\{\{rejectionReason\}\}/g,
        escapeHtml(params.rejectionReason ?? ""),
      )
      .replace(
        /\{\{documentsNote\}\}/g,
        params.documentsDeletedAt
          ? escapeHtml(
              t("applicationReview.documentsNote", {
                date: formatInstantDate(params.documentsDeletedAt, "UTC", {
                  withZone: false,
                  locale,
                }),
              }),
            )
          : "",
      );
  }

  const subject = t("applicationReview.subject", {
    approved: yesNo(params.approved),
    org: params.organizationName,
  });

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send organizer application review email:", error);
    throw new Error(
      `Failed to send organizer application review email: ${error.message}`,
    );
  }
}

export type MemberInvitationRole = "admin";

const MEMBER_ROLE_COPY = {
  admin: { label: "memberRole.adminLabel", summary: "memberRole.adminSummary" },
} as const satisfies Record<
  MemberInvitationRole,
  { label: string; summary: string }
>;

export async function sendMemberInvitationEmail(
  email: string,
  params: {
    recipientName: string;
    inviterName: string;
    organizationName: string;
    role: MemberInvitationRole;
    invitationUrl: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const role = MEMBER_ROLE_COPY[params.role];

  const html = loadTemplate("member-invitation.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{inviterName\}\}/g, escapeHtml(params.inviterName))
    .replace(/\{\{organizationName\}\}/g, escapeHtml(params.organizationName))
    .replace(/\{\{roleLabel\}\}/g, escapeHtml(t(role.label)))
    .replace(/\{\{roleSummary\}\}/g, escapeHtml(t(role.summary)))
    .replace(/\{\{invitationUrl\}\}/g, escapeHtml(params.invitationUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("memberInvitation.subject", {
      inviter: params.inviterName,
      org: params.organizationName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send member invitation email:", error);
    throw new Error(`Failed to send member invitation email: ${error.message}`);
  }
}

export async function sendInvitationResponseEmail(
  email: string,
  params: {
    recipientName: string;
    inviteeName: string;
    inviteeEmail: string;
    organizationName: string;
    orgId: string;
    role: MemberInvitationRole;
    accepted: boolean;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);

  const html = loadTemplate(
    params.accepted ? "invitation-accepted.html" : "invitation-declined.html", locale
  )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{inviteeName\}\}/g, escapeHtml(params.inviteeName))
    .replace(/\{\{inviteeEmail\}\}/g, escapeHtml(params.inviteeEmail))
    .replace(/\{\{organizationName\}\}/g, escapeHtml(params.organizationName))
    .replace(
      /\{\{roleLabel\}\}/g,
      escapeHtml(t(MEMBER_ROLE_COPY[params.role].label)),
    )
    .replace(
      /\{\{membersUrl\}\}/g,
      pageUrl(`/my/organizations/${encodeURIComponent(params.orgId)}/members`, locale),
    )
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject = t("invitationResponse.subject", {
    accepted: yesNo(params.accepted),
    invitee: params.inviteeName,
    org: params.organizationName,
  });

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send invitation response email:", error);
    throw new Error(`Failed to send invitation response email: ${error.message}`);
  }
}

export async function sendHelperInvitationEmail(
  email: string,
  params: {
    playerName: string;
    relationshipLabel: string;
    invitationUrl: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);

  const html = loadTemplate("helper-invitation.html", locale)
    .replace(/\{\{playerName\}\}/g, escapeHtml(params.playerName))
    .replace(/\{\{relationshipLabel\}\}/g, escapeHtml(params.relationshipLabel))
    .replace(/\{\{invitationUrl\}\}/g, escapeHtml(params.invitationUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("helperInvitation.subject", { player: params.playerName }),
    html,
  });

  if (error) {
    console.error("Failed to send helper invitation email:", error);
    throw new Error(`Failed to send helper invitation email: ${error.message}`);
  }
}

export async function sendAccountClaimEmail(
  email: string,
  params: {
    playerName: string;
    guardianName: string;
    claimUrl: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);

  const html = loadTemplate("account-claim.html", locale)
    .replace(/\{\{playerName\}\}/g, escapeHtml(params.playerName))
    .replace(/\{\{guardianName\}\}/g, escapeHtml(params.guardianName))
    .replace(/\{\{claimUrl\}\}/g, escapeHtml(params.claimUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("accountClaim.subject", { guardian: params.guardianName }),
    html,
  });

  if (error) {
    console.error("Failed to send account claim email:", error);
    throw new Error(`Failed to send account claim email: ${error.message}`);
  }
}

type GuardianshipAgeOutStage = "upcoming" | "turned_18" | "ended";

interface GuardianshipAgeOutCopy {
  subject: string;
  headline: string;
  message: string;
  noticeMain: string;
  noticeReason: string;
  ctaLabel: string;
  ctaPath: string;
  footerReason: string;
}

type EmailCopy = ReturnType<typeof emailCopy>;

function guardianAgeOutCopy(
  t: EmailCopy,
  stage: GuardianshipAgeOutStage,
  player: string,
  turns18On: string,
  accessEndsOn: string,
): GuardianshipAgeOutCopy {
  const values = { player, turns18On, accessEndsOn, email: SUPPORT_EMAIL };
  if (stage === "ended") {
    return {
      subject: t("ageOut.guardian.ended.subject", values),
      headline: t("ageOut.guardian.ended.headline"),
      message: t("ageOut.guardian.ended.message", values),
      noticeMain: t("ageOut.guardian.ended.noticeMain", values),
      noticeReason: t("ageOut.guardian.ended.noticeReason"),
      ctaLabel: t("cta.viewSettings"),
      ctaPath: "/settings",
      footerReason: t("ageOut.guardian.ended.footerReason", values),
    };
  }
  const key = stage === "upcoming" ? "upcoming" : "turned18";
  return {
    subject: t(`ageOut.guardian.${key}.subject`, values),
    headline: t(`ageOut.guardian.${key}.headline`, values),
    message: t(`ageOut.guardian.${key}.message`, values),
    noticeMain: t("ageOut.guardian.waysForward", values),
    noticeReason: t(`ageOut.guardian.${key}.noticeReason`, values),
    ctaLabel: t("cta.handOver"),
    ctaPath: "/settings/dependents",
    footerReason: t("ageOut.guardian.footerReason", values),
  };
}

function playerAgeOutCopy(
  t: EmailCopy,
  stage: GuardianshipAgeOutStage,
  guardian: string,
  turns18On: string,
): GuardianshipAgeOutCopy {
  const values = { guardian, turns18On, stage, email: SUPPORT_EMAIL };
  if (stage === "ended") {
    return {
      subject: t("ageOut.player.ended.subject", values),
      headline: t("ageOut.player.ended.headline"),
      message: t("ageOut.player.ended.message", values),
      noticeMain: t("ageOut.player.ended.noticeMain", values),
      noticeReason: t("ageOut.player.noticeReasonEnded", values),
      ctaLabel: t("cta.visitSite"),
      ctaPath: "/",
      footerReason: t("ageOut.player.footerReason"),
    };
  }
  return {
    subject: t("ageOut.player.handover.subject", values),
    headline: t("ageOut.player.handover.headline"),
    message: t("ageOut.player.handover.message", values),
    noticeMain: t("ageOut.player.handover.noticeMain", values),
    noticeReason: t("ageOut.player.handover.noticeReason", values),
    ctaLabel: t("cta.visitSite"),
    ctaPath: "/",
    footerReason: t("ageOut.player.footerReason"),
  };
}

export async function sendGuardianshipAgeOutEmail(
  email: string,
  params: {
    audience: "guardian" | "player";
    stage: GuardianshipAgeOutStage;
    recipientName: string;
    playerName: string;
    guardianName: string;
    turns18On: string;
    accessEndsOn: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const copy =
    params.audience === "guardian"
      ? guardianAgeOutCopy(
          t,
          params.stage,
          params.playerName,
          params.turns18On,
          params.accessEndsOn,
        )
      : playerAgeOutCopy(t, params.stage, params.guardianName, params.turns18On);

  const html = loadTemplate("guardianship-age-out.html", locale)
    .replace(/\{\{headline\}\}/g, escapeHtml(copy.headline))
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{message\}\}/g, escapeHtml(copy.message))
    .replace(/\{\{noticeMain\}\}/g, escapeHtml(copy.noticeMain))
    .replace(/\{\{noticeReason\}\}/g, escapeHtml(copy.noticeReason))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(pageUrl(copy.ctaPath, locale)))
    .replace(/\{\{ctaLabel\}\}/g, escapeHtml(copy.ctaLabel))
    .replace(/\{\{footerReason\}\}/g, escapeHtml(copy.footerReason))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: copy.subject,
    html,
  });

  if (error) {
    console.error("Failed to send guardianship age-out email:", error);
    throw new Error(`Failed to send guardianship age-out email: ${error.message}`);
  }
}

export async function sendOkuReviewEmail(
  email: string,
  params: {
    recipientName: string;
    verified: boolean;
    rejectionReason?: string;
    aboutPlayer?: string | null;
    canActInSettings?: boolean;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const about = params.aboutPlayer ?? null;
  const selfService = !about && params.canActInSettings !== false;

  const template = params.verified ? "oku-verified.html" : "oku-rejected.html";

  const okuValues = {
    ...whom(about),
    verified: yesNo(params.verified),
    email: SUPPORT_EMAIL,
  };
  const lead = t("oku.lead", okuValues);

  let html = loadTemplate(template, locale)
    .replace(/\{\{lead\}\}/g, escapeHtml(lead))
    .replace(
      /\{\{retryLine\}\}/g,
      escapeHtml(
        selfService
          ? t("oku.retrySelf")
          : t("oku.retryEmail", okuValues),
      ),
    )
    .replace(
      /\{\{ctaUrl\}\}/g,
      selfService ? pageUrl("/settings", locale) : `mailto:${SUPPORT_EMAIL}`,
    )
    .replace(
      /\{\{ctaLabel\}\}/g,
      t(selfService ? "cta.uploadAgain" : "cta.contactSupport"),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("oku.footerReason", okuValues)),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{settingsUrl\}\}/g, pageUrl("/settings", locale))
    .replace(/\{\{browseUrl\}\}/g, pageUrl("/", locale));

  if (!params.verified) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = t("oku.subject", okuValues);

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send OKU review email:", error);
    throw new Error(`Failed to send OKU review email: ${error.message}`);
  }
}

interface ConfirmedEntry extends EmailedEntry {
  feePaidCents: number;
}

function feesPaidHtml(
  entries: ConfirmedEntry[],
  t: ReturnType<typeof emailCopy>,
  locale: Locale,
): string {
  const fee = (cents: number) =>
    cents > 0 ? formatRinggit(cents, locale) : t("free");
  if (entries.length === 1) {
    return `<p><strong>${escapeHtml(t("registration.feePaid"))}</strong> ${fee(entries[0].feePaidCents)}</p>`;
  }
  const rows = entries.map(
    (entry) =>
      `<tr><td>${escapeHtml(entry.playerName)}</td><td class="fee">${fee(entry.feePaidCents)}</td></tr>`,
  );
  const total = entries.reduce((sum, entry) => sum + entry.feePaidCents, 0);
  return [
    '<table class="fees" width="100%" cellpadding="0" cellspacing="0">',
    `<thead><tr><th scope="col">${escapeHtml(t("registration.player"))}</th><th scope="col" class="fee">${escapeHtml(t("registration.fee"))}</th></tr></thead>`,
    `<tbody>${rows.join("")}</tbody>`,
    `<tfoot><tr><th scope="row">${escapeHtml(t("registration.totalPaid"))}</th><td class="fee">${fee(total)}</td></tr></tfoot>`,
    "</table>",
  ].join("");
}

export async function sendRegistrationConfirmationEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    tournamentSlug: string | null;
    tournamentDates: string;
    venue: string;
    entries: ConfirmedEntry[];
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const who = whomAll(params.entries);
  const siteUrl = pageUrl("/", locale);
  const tournamentUrl = params.tournamentSlug
    ? pageUrl(`/tournaments/${encodeURIComponent(params.tournamentSlug)}`, locale)
    : pageUrl("/", locale);

  const html = loadTemplate("registration-confirmed.html", locale)
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(t("registration.lead", who)),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("registration.footerReason", who)),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{tournamentDates\}\}/g, escapeHtml(params.tournamentDates))
    .replace(/\{\{venue\}\}/g, escapeHtml(params.venue))
    .replace(/\{\{tournamentUrl\}\}/g, tournamentUrl)
    .replace(/\{\{siteUrl\}\}/g, siteUrl)
    .replace(/\{\{feesPaid\}\}/g, () =>
      feesPaidHtml(params.entries, t, locale),
    );

  const { error } = await deliverEmail({
    to: email,
    subject: t("registration.subject", {
      ...who,
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send registration confirmation email:", error);
    throw new Error(
      `Failed to send registration confirmation email: ${error.message}`,
    );
  }
}

export async function sendRefundOutcomeEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    amountCents: number;
    paymentMethod: string;
    completed: boolean;
    duplicate?: boolean;
    partReason?: string | null;
    aboutPlayers?: string[];
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const players = params.aboutPlayers ?? [];
  const amount = formatRinggit(params.amountCents, locale);

  const refundValues = {
    ...(players.length > 1
      ? {
          subject: "several",
          player: joinNames(players, locale),
          count: players.length,
        }
      : { ...whom(players[0] ?? null), count: players.length }),
    completed: yesNo(params.completed),
    amount,
    tournament: params.tournamentName,
  };
  const why = params.duplicate
    ? t("refund.duplicate", refundValues)
    : params.partReason
      ? t("refund.partOfFee", { ...refundValues, reason: params.partReason })
      : null;
  const lead = [why, t("refund.lead", refundValues)].filter(Boolean).join(" ");

  const html = loadTemplate(
    params.completed ? "refund-completed.html" : "refund-failed.html", locale
  )
    .replace(/\{\{lead\}\}/g, escapeHtml(lead))
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("refund.footerReason", refundValues)),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{paymentMethod\}\}/g, escapeHtml(params.paymentMethod))
    .replace(/\{\{dashboardUrl\}\}/g, pageUrl("/my", locale))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject = t("refund.subject", refundValues);

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send refund outcome email:", error);
    throw new Error(`Failed to send refund outcome email: ${error.message}`);
  }
}

interface SummarisedRefund {
  playerName: string;
  amountCents: number;
  paymentMethod: string;
  outcome: Enums<"refund_outcome">;
  partReason: string | null;
}

function refundsTableHtml(
  refunds: SummarisedRefund[],
  t: ReturnType<typeof emailCopy>,
  locale: Locale,
): string {
  const rows = refunds
    .map(
      ({ playerName, amountCents, paymentMethod, outcome, partReason }) =>
        `<tr><td>${escapeHtml(playerName)}<br /><span class="outcome">${escapeHtml(
          t("refundSummary.outcome", { outcome, method: paymentMethod }),
        )}${
          partReason
            ? `<br />${escapeHtml(t("refundSummary.partOfFee", { reason: partReason }))}`
            : ""
        }</span></td><td class="fee">${formatRinggit(amountCents, locale)}</td></tr>`,
    )
    .join("");
  const total = refunds
    .filter(({ outcome }) => outcome === "completed")
    .reduce((sum, { amountCents }) => sum + amountCents, 0);
  return (
    `<table class="fees"><thead><tr><th scope="col">${escapeHtml(t("refundSummary.player"))}</th>` +
    `<th scope="col" class="fee">${escapeHtml(t("refundSummary.refund"))}</th></tr></thead>` +
    `<tbody>${rows}</tbody><tfoot><tr><th scope="row">${escapeHtml(t("refundSummary.total"))}</th>` +
    `<td class="fee">${formatRinggit(total, locale)}</td></tr></tfoot></table>`
  );
}

export async function sendRefundSummaryEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    refunds: SummarisedRefund[];
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const { refunds } = params;
  const count = (outcome: SummarisedRefund["outcome"]) =>
    refunds.filter((refund) => refund.outcome === outcome).length;
  const failed = count("failed");
  const processing = count("processing");

  const notes = [
    count("completed") > 0 ? t("refundSummary.postingTime") : null,
    failed > 0 ? t("refundSummary.whatToDo", { email: SUPPORT_EMAIL }) : null,
    processing > 0 ? t("refundSummary.stillProcessing") : null,
  ]
    .filter((note) => note !== null)
    .map((note) => `<p class="message">${escapeHtml(note)}</p>`)
    .join("");
  const cta =
    failed > 0
      ? `<a href="mailto:${SUPPORT_EMAIL}" class="cta-btn">${escapeHtml(t("refundSummary.contact"))}</a>`
      : `<a href="${pageUrl("/my", locale)}" class="cta-btn">${escapeHtml(t("refundSummary.view"))}</a>`;

  const html = loadTemplate("refund-summary.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{refunds\}\}/g, () => refundsTableHtml(refunds, t, locale))
    .replace(/\{\{notes\}\}/g, notes)
    .replace(/\{\{cta\}\}/g, cta)
    .replace(/\{\{siteUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("refundSummary.subject", {
      result: failed > 0 ? "failed" : processing > 0 ? "processing" : "completed",
      failed,
      count: refunds.length,
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send refund summary email:", error);
    throw new Error(`Failed to send refund summary email: ${error.message}`);
  }
}

export async function sendNominationResponseEmail(
  email: string,
  params: {
    recipientName: string;
    organizerOrgId: string;
    tournamentId: string;
    nomineeName: string;
    tournamentName: string;
    accepted: boolean;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const tournamentUrl = pageUrl(`/my/organizations/${encodeURIComponent(params.organizerOrgId)}/tournaments/${encodeURIComponent(params.tournamentId)}`, locale);

  const html = loadTemplate(
    params.accepted ? "nomination-accepted.html" : "nomination-declined.html", locale
  )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{nomineeName\}\}/g, escapeHtml(params.nomineeName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{tournamentUrl\}\}/g, tournamentUrl);

  const subject = t("nominationResponse.subject", {
    accepted: yesNo(params.accepted),
    nominee: params.nomineeName,
    tournament: params.tournamentName,
  });

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send nomination response email:", error);
    throw new Error(`Failed to send nomination response email: ${error.message}`);
  }
}

export type CommissionChangeEmailKind = "scheduled" | "cancelled";

function formatMalaysiaDateTime(iso: string, locale: Locale): string {
  return emailCopy(locale)("commission.malaysiaTime", {
    when: new Date(iso).toLocaleString(intlLocale(locale), {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Asia/Kuala_Lumpur",
    }),
  });
}

function formatCommissionTerms(
  terms: { rate: number; minCents: number },
  locale: Locale,
): string {
  return terms.minCents > 0
    ? emailCopy(locale)("commission.rateWithMinimum", {
        rate: formatRate(terms.rate),
        min: formatRinggit(terms.minCents, locale),
      })
    : formatRate(terms.rate);
}

export async function sendCommissionChangeEmail(
  email: string,
  params: {
    recipientName: string;
    kind: CommissionChangeEmailKind;
    currentRate: number;
    newRate: number;
    currentMinCents?: number;
    newMinCents?: number;
    effectiveAt: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const currentMinCents = params.currentMinCents ?? 0;
  const newMinCents = params.newMinCents ?? 0;
  const terms = (rate: number, minCents: number) =>
    formatCommissionTerms({ rate, minCents }, locale);
  const currentRate = terms(params.currentRate, currentMinCents);
  const newRate = terms(params.newRate, newMinCents);
  const effectiveDate = formatInstantDate(params.effectiveAt, "Asia/Kuala_Lumpur", {
    withZone: false,
    locale,
  });
  const increase =
    params.newRate > params.currentRate || newMinCents > currentMinCents;
  const cancelled = params.kind === "cancelled";

  const html = loadTemplate(
    cancelled ? "commission-change-cancelled.html" : "commission-change.html", locale
  )
    .replace(
      /\{\{headline\}\}/g,
      t(increase ? "commission.headlineIncrease" : "commission.headlineReduction"),
    )
    .replace(
      /\{\{noticeLine\}\}/g,
      t(increase ? "commission.noticeIncrease" : "commission.noticeReduction"),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{currentRate\}\}/g, currentRate)
    .replace(/\{\{newRate\}\}/g, newRate)
    .replace(/\{\{effectiveDate\}\}/g, effectiveDate)
    .replace(
      /\{\{effectiveWhen\}\}/g,
      formatMalaysiaDateTime(params.effectiveAt, locale),
    )
    .replace(/\{\{ctaUrl\}\}/g, pageUrl("/my/organizations", locale))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject = cancelled
    ? t("commission.subjectCancelled", { rate: newRate })
    : t("commission.subjectScheduled", { rate: newRate, date: effectiveDate });

  const { error } = await deliverEmail({ to: email, subject, html });

  if (error) {
    console.error("Failed to send commission change email:", error);
    throw new Error(`Failed to send commission change email: ${error.message}`);
  }
}

export async function sendPricingPlanChangedEmail(
  email: string,
  params: {
    recipientName: string;
    organizationName: string;
    orgId: string;
    plan: PricingPlan;
    terms: { rate: number; minCents: number } | null;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const planName = t(`pricingPlan.${params.plan}`);
  const html = loadTemplate("pricing-plan-changed.html", locale)
    .replace(/\{\{recipientName\}\}/g, () =>
      escapeHtml(greeting(params.recipientName, t)),
    )
    .replace(/\{\{organizationName\}\}/g, () =>
      escapeHtml(params.organizationName),
    )
    .replace(/\{\{planName\}\}/g, planName)
    .replace(
      /\{\{commissionLine\}\}/g,
      params.terms
        ? t("pricingPlan.commissionLine", {
            terms: formatCommissionTerms(params.terms, locale),
          })
        : t("pricingPlan.commissionUnknown"),
    )
    .replace(
      /\{\{ctaUrl\}\}/g,
      pageUrl(`/my/organizations/${params.orgId}`, locale),
    )
    .replace(/\{\{siteUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("pricingPlan.subject", {
      organization: params.organizationName,
      plan: planName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send pricing plan email:", error);
    throw new Error(`Failed to send pricing plan email: ${error.message}`);
  }
}

export async function sendProfileClaimReviewedEmail(
  email: string,
  params: { recipientName: string; reviewNote: string | null },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const decision = params.reviewNote === null ? "approved" : "rejected";
  const html = loadTemplate(`profile-claim-${decision}.html`, locale)
    .replace(/\{\{recipientName\}\}/g, () =>
      escapeHtml(greeting(params.recipientName, t)),
    )
    .replace(/\{\{rejectionReason\}\}/g, () =>
      escapeHtml(params.reviewNote ?? ""),
    )
    .replace(/\{\{profileUrl\}\}/g, pageUrl("/profile", locale))
    .replace(/\{\{siteUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t(`profileClaim.${decision}`),
    html,
  });

  if (error) {
    throw new Error(`Failed to send profile claim email: ${error.message}`);
  }
}

async function sendAccountDeletionEmail(
  email: string,
  step: "requested" | "cancelled" | "deleted",
  template: string,
  recipientName: string,
  locale: Locale,
) {
  const t = emailCopy(locale);
  const html = template
    .replace(/\{\{recipientName\}\}/g, () =>
      escapeHtml(greeting(recipientName, t)),
    )
    .replace(/\{\{siteUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t(`accountDeletion.${step}`),
    html,
  });

  if (error) {
    throw new Error(
      `Failed to send account deletion email (${step}): ${error.message}`,
    );
  }
}

export async function sendAccountDeletionRequestedEmail(
  email: string,
  params: {
    recipientName: string;
    keptUntil: string;
    helperAccessEnded: boolean;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const template = loadTemplate("account-deletion-requested.html", locale)
    .replace(
      /\{\{helperLine\}\}/g,
      params.helperAccessEnded
        ? ` ${escapeHtml(t("accountDeletion.helperEnded"))}`
        : "",
    )
    .replace(
      /\{\{keptUntil\}\}/g,
      escapeHtml(
        formatInstantDate(params.keptUntil, undefined, {
          withZone: false,
          locale,
        }),
      ),
    )
    .replace(/\{\{loginUrl\}\}/g, pageUrl("/auth/login", locale));
  await sendAccountDeletionEmail(
    email,
    "requested",
    template,
    params.recipientName,
    locale,
  );
}

export async function sendAccountDeletionCancelledEmail(
  email: string,
  recipientName: string,
  locale: Locale,
) {
  const template = loadTemplate(
    "account-deletion-cancelled.html",
    locale,
  ).replace(/\{\{resetUrl\}\}/g, pageUrl("/auth/forgot-password", locale));
  await sendAccountDeletionEmail(
    email,
    "cancelled",
    template,
    recipientName,
    locale,
  );
}

export async function sendAccountDeletedEmail(
  email: string,
  recipientName: string,
  locale: Locale,
) {
  await sendAccountDeletionEmail(
    email,
    "deleted",
    loadTemplate("account-deleted.html", locale),
    recipientName,
    locale,
  );
}
