import { createTranslator } from "next-intl";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { loadTemplate } from "./template-source";
import { deliverEmail } from "./transport";
import { formatRate } from "@/lib/commission/rate";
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

export async function sendTournamentCancellationEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    aboutPlayer?: string | null;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const about = params.aboutPlayer ?? null;
  const html = loadTemplate("tournament-cancellation.html", locale)
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(t("tournamentCancellation.lead", whom(about))),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("tournamentCancellation.footerReason", whom(about))),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{browseUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("tournamentCancellation.subject", {
      ...whom(about),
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

export async function sendTournamentRescheduledEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    aboutPlayer?: string | null;
    dates: RescheduleDates;
    choiceDeadline: string;
    reason: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const about = params.aboutPlayer ?? null;
  const { dates } = params;
  const html = loadTemplate("tournament-rescheduled.html", locale)
    .replace(/\{\{lead\}\}/g, escapeHtml(t("tournamentRescheduled.lead", whom(about))))
    .replace(/\{\{choice\}\}/g, escapeHtml(t("tournamentRescheduled.choice", whom(about))))
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("tournamentRescheduled.footerReason", whom(about))),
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
    .replace(
      /\{\{choiceDeadline\}\}/g,
      escapeHtml(formatInstantDateTime(params.choiceDeadline, dates.timeZone, locale)),
    )
    .replace(/\{\{reason\}\}/g, escapeHtml(params.reason))
    .replace(/\{\{myTournamentsUrl\}\}/g, pageUrl("/my", locale))
    .replace(/\{\{browseUrl\}\}/g, pageUrl("/", locale));

  const { error } = await deliverEmail({
    to: email,
    subject: t("tournamentRescheduled.subject", {
      ...whom(about),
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

export async function sendPrizeAwardedEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    prizeName: string;
    amountCents: number;
    accountLast4: string | null;
    accountRejected?: boolean;
    aboutPlayer?: string | null;
    canActInSettings?: boolean;
    paidToRecipientAsGuardian?: boolean;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const settingsUrl = pageUrl("/settings", locale);
  const last4 = params.accountLast4?.replace(/\D/g, "").slice(-4) || null;
  const about = params.aboutPlayer ?? null;
  const guardianPayee =
    !!about &&
    params.paidToRecipientAsGuardian === true &&
    params.canActInSettings !== false;
  const selfService =
    guardianPayee || (!about && params.canActInSettings !== false);

  const bankValues = { player: about ?? "", last4: last4 ?? "" };
  const bankLine = t(
    guardianPayee
      ? params.accountRejected
        ? "prizeAwarded.bankGuardianRejected"
        : last4
          ? "prizeAwarded.bankGuardianAccount"
          : "prizeAwarded.bankGuardianMissing"
      : !selfService
        ? last4
          ? "prizeAwarded.bankOtherAccount"
          : "prizeAwarded.bankOtherMissing"
        : params.accountRejected
          ? "prizeAwarded.bankSelfRejected"
          : last4
            ? "prizeAwarded.bankSelfAccount"
            : "prizeAwarded.bankSelfMissing",
    bankValues,
  );
  const needsAction = selfService && (params.accountRejected || !last4);

  const html = loadTemplate("prize-awarded.html", locale)
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(t("prizeAwarded.lead", whom(about))),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("prize.footerReason", whom(about))),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{prizeName\}\}/g, escapeHtml(params.prizeName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{bankLine\}\}/g, escapeHtml(bankLine))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(settingsUrl))
    .replace(
      /\{\{ctaLabel\}\}/g,
      t(needsAction ? "cta.addBankDetails" : "cta.viewSettings"),
    )
    .replace(/\{\{settingsUrl\}\}/g, settingsUrl);

  const subject = t(
    about
      ? "prizeAwarded.subjectPlayer"
      : needsAction
        ? "prizeAwarded.subjectNeedsBank"
        : "prizeAwarded.subjectSelf",
    { player: about ?? "", tournament: params.tournamentName },
  );

  const { error } = await deliverEmail({
    to: email,
    subject,
    html,
  });

  if (error) {
    console.error("Failed to send prize awarded email:", error);
    throw new Error(`Failed to send prize awarded email: ${error.message}`);
  }
}

export async function sendPrizePaidEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    prizeName: string;
    amountCents: number;
    accountLast4: string;
    receiptUrl?: string | null;
    aboutPlayer?: string | null;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const settingsUrl = pageUrl("/settings", locale);
  const receiptUrl = safeHttpsUrl(params.receiptUrl);
  const last4 = params.accountLast4.replace(/\D/g, "").slice(-4);
  const about = params.aboutPlayer ?? null;

  const html = loadTemplate("prize-paid.html", locale)
    .replace(/\{\{lead\}\}/g, escapeHtml(t("prizePaid.lead", whom(about))))
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("prize.footerReason", whom(about))),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{prizeName\}\}/g, escapeHtml(params.prizeName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{accountLast4\}\}/g, last4)
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(receiptUrl ?? settingsUrl))
    .replace(
      /\{\{ctaLabel\}\}/g,
      t(receiptUrl ? "cta.viewReceipt" : "cta.viewSettings"),
    )
    .replace(/\{\{settingsUrl\}\}/g, settingsUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("prizePaid.subject", {
      ...whom(about),
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send prize paid email:", error);
    throw new Error(`Failed to send prize paid email: ${error.message}`);
  }
}

export async function sendPrizeFundingRequestEmail(
  email: string,
  params: {
    funderName: string;
    organizerName: string;
    tournamentName: string;
    amountCents: number;
    prizeList: string;
    checkoutUrl: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const checkoutUrl = safeHttpsUrl(params.checkoutUrl);
  if (!checkoutUrl) {
    throw new Error("Prize funding request email: the checkout link is not an https URL");
  }
  const siteUrl = pageUrl("/", locale);

  const html = loadTemplate("prize-funding-request.html", locale)
    .replace(/\{\{funderName\}\}/g, escapeHtml(params.funderName))
    .replace(/\{\{organizerName\}\}/g, escapeHtml(params.organizerName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{prizeList\}\}/g, escapeHtml(params.prizeList))
    .replace(/\{\{checkoutUrl\}\}/g, escapeHtml(checkoutUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("prizeFundingRequest.subject", {
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send prize funding request email:", error);
    throw new Error(`Failed to send prize funding request email: ${error.message}`);
  }
}

export async function sendPrizeReturnedEmail(
  email: string,
  params: {
    funderName: string;
    organizerName: string;
    tournamentName: string;
    amountCents: number;
    reason: "tournament_cancelled" | "not_awarded";
    paymentMethod: string | null;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const reasonText = t("prizeReturned.reason", {
    reason: params.reason,
    tournament: params.tournamentName,
  });
  const methodText = params.paymentMethod
    ? t("prizeReturned.method", { method: params.paymentMethod })
    : t("prizeReturned.manual");

  const html = loadTemplate("prize-pool-returned.html", locale)
    .replace(/\{\{funderName\}\}/g, escapeHtml(params.funderName))
    .replace(/\{\{reasonText\}\}/g, escapeHtml(reasonText))
    .replace(/\{\{organizerName\}\}/g, escapeHtml(params.organizerName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{methodText\}\}/g, escapeHtml(methodText))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("prizeReturned.subject", { tournament: params.tournamentName }),
    html,
  });

  if (error) {
    console.error("Failed to send prize returned email:", error);
    throw new Error(`Failed to send prize returned email: ${error.message}`);
  }
}

export async function sendTournamentListedEmail(
  email: string,
  params: {
    recipientName: string;
    orgName: string;
    tournamentName: string;
    tournamentUrl: string | null;
    fundedCents: number;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);

  const html = loadTemplate("tournament-listed.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{orgName\}\}/g, escapeHtml(params.orgName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.fundedCents, locale))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(params.tournamentUrl ?? pageUrl("/my/organizations", locale)))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("tournamentListed.subject", {
      tournament: params.tournamentName,
    }),
    html,
  });

  if (error) {
    console.error("Failed to send tournament listed email:", error);
    throw new Error(`Failed to send tournament listed email: ${error.message}`);
  }
}

export async function sendFundingDeadlineReminderEmail(
  email: string,
  params: {
    recipientName: string;
    orgName: string;
    tournamentName: string;
    stage: "deadline_near" | "deadline_passed";
    unfundedCents: number;
    registrationDeadline: string;
    startDate: string;
    timeZone: string;
    manageUrl: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);

  const html = loadTemplate("funding-deadline-reminder.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{orgName\}\}/g, escapeHtml(params.orgName))
    .replace(
      /\{\{intro\}\}/g,
      escapeHtml(
        t("fundingReminder.intro", { stage: params.stage, tournament: params.tournamentName }),
      ),
    )
    .replace(/\{\{amount\}\}/g, formatRinggit(params.unfundedCents, locale))
    .replace(
      /\{\{deadline\}\}/g,
      escapeHtml(formatInstantDate(params.registrationDeadline, params.timeZone, { locale })),
    )
    .replace(/\{\{startDate\}\}/g, escapeHtml(formatCalendarDate(params.startDate, undefined, locale)))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(params.manageUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("fundingReminder.subject", { tournament: params.tournamentName }),
    html,
  });

  if (error) {
    console.error("Failed to send funding deadline reminder email:", error);
    throw new Error(`Failed to send funding deadline reminder email: ${error.message}`);
  }
}

export async function sendUnfundedTournamentCancelledEmail(
  email: string,
  params: {
    recipientName: string;
    orgName: string;
    tournamentName: string;
    startDate: string;
    fundedCents: number;
    tournamentsUrl: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const moneyText =
    params.fundedCents > 0
      ? t("unfundedCancelled.returned", { amount: formatRinggit(params.fundedCents, locale) })
      : t("unfundedCancelled.nothingPaid");

  const html = loadTemplate("unfunded-tournament-cancelled.html", locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{orgName\}\}/g, escapeHtml(params.orgName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{startDate\}\}/g, escapeHtml(formatCalendarDate(params.startDate, undefined, locale)))
    .replace(/\{\{moneyText\}\}/g, escapeHtml(moneyText))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(params.tournamentsUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("unfundedCancelled.subject", { tournament: params.tournamentName }),
    html,
  });

  if (error) {
    console.error("Failed to send unfunded tournament cancelled email:", error);
    throw new Error(`Failed to send unfunded tournament cancelled email: ${error.message}`);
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
    stage: "first" | "second";
    platformPrizes: boolean;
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
      ),
    )
    .replace(
      /\{\{noticeLabel\}\}/g,
      t(
        params.platformPrizes
          ? "winnersReminder.noticeLabelPrize"
          : "winnersReminder.noticeLabelFinal",
      ),
    )
    .replace(
      /\{\{notice\}\}/g,
      t(
        params.platformPrizes
          ? "winnersReminder.noticePrize"
          : "winnersReminder.noticeFinal",
        { date: finalDate },
      ),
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

export async function sendPayoutReviewEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    amountCents: number;
    approved: boolean;
    rejectionReason?: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);

  const template = params.approved
    ? "payout-request-approved.html"
    : "payout-request-rejected.html";

  let html = loadTemplate(template, locale)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents, locale))
    .replace(/\{\{dashboardUrl\}\}/g, pageUrl("/my/organizations", locale));

  if (!params.approved) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = t("payoutReview.subject", {
    approved: yesNo(params.approved),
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
  | "prize_review"
  | "prizes_forfeited"
  | "prize_return_failed"
  | "unfunded_cancelled"
  | "out_of_band_refund"
  | "out_of_band_refund_unmatched"
  | "chargeback_opened"
  | "chargeback_unmatched"
  | "chargeback_reversed"
  | "duplicate_payment"
  | "payout_paid_after_failed"
  | "prize_paid_after_failed"
  | "send_balance_low"
  | "send_balance_empty";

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
    headline: "Payout Awaiting Budget",
    intro:
      "A payout could not be sent because the CHIP Send balance is too low. A budget increase has been requested; the payout goes out on the next run once it is approved.",
    subject: "Payout waiting on CHIP Send budget",
    ctaLabel: "View Payouts",
  },
  prize_review: {
    headline: "Prize Winners to Review",
    intro:
      "An organizer has entered prize winners for a tournament whose prizes MY Chess Tour distributes. No money moves until you approve each award.",
    subject: "Prize winners to review",
    ctaLabel: "Review Prizes",
  },
  prizes_forfeited: {
    headline: "Unclaimed Prizes Forfeited",
    intro:
      "Prize money MY Chess Tour was holding for winners went unclaimed for three months after the tournament ended, so it has been forfeited. The daily run returns it to the funders, pro rata to what each paid in. Returns that CHIP can't make are listed on the Prize returns page.",
    subject: "Unclaimed prizes forfeited",
    ctaLabel: "View Prizes",
  },
  prize_return_failed: {
    headline: "Prize Fund Return Failed",
    intro:
      "CHIP couldn't refund a funder's share of a prize pool. The money is still owed to them. Retry the return, or return it another way and record it.",
    subject: "Prize fund return failed",
    ctaLabel: "View Prize Returns",
  },
  unfunded_cancelled: {
    headline: "Unfunded Tournament Cancelled",
    intro:
      "A tournament reached its first day before its prize pool was paid in full, so the daily run cancelled it and withdrew the sponsors' payment links. Anything already paid in is being returned to the sponsors.",
    subject: "Unfunded tournament cancelled",
    ctaLabel: "View Prize Returns",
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
      "A payer disputed a payment with their card issuer or e-wallet, and CHIP has taken the money back out of the account. It has been booked against the purchase below. A chargeback on a registration comes off the organizer's payout, and payouts for the tournament are held until it is resolved; one on a sponsor's prize funding comes off the prize pool. Send CHIP your evidence before its deadline, then close the chargeback as lost if the dispute fails.",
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
      "CHIP has reversed a chargeback: the dispute was decided for MY Chess Tour and the money is back in the account. The booking has been undone, and the tournament's figures count the money again.",
    subject: "Chargeback reversed",
    ctaLabel: "View Chargebacks",
  },
  duplicate_payment: {
    headline: "Registration Paid Twice",
    intro:
      "A payer completed a second checkout for a registration that was already confirmed, so the money came in twice. The registration stays confirmed on the first payment. The second payment needs refunding, which MY Chess Tour can't do on its own yet: check the purchase below and handle it by hand.",
    subject: "Registration paid twice",
    ctaLabel: "View Tournament",
  },
  payout_paid_after_failed: {
    headline: "Failed Payout Paid After All",
    intro:
      "CHIP reported a payout that had been marked failed as completed after all. It is now booked as paid. A retry of it that hadn't gone out has been stopped; one already being sent can't be, so if the details below say so, check it in CHIP and recover the second transfer if it completes.",
    subject: "Failed payout paid after all",
    ctaLabel: "View Payouts",
  },
  prize_paid_after_failed: {
    headline: "Failed Prize Paid After All",
    intro:
      "CHIP reported a prize transfer that had been marked failed as completed after all. Normally it is now booked as paid, and the winner's award entered again since, if it hadn't gone out, has been stopped. If the details below say it wasn't booked, the winner's new award was already being sent or paid: reconcile the two transfers by hand.",
    subject: "Failed prize paid after all",
    ctaLabel: "View Prizes",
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

  if (!params.approved) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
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

export type MemberInvitationRole = "admin" | "member";

const MEMBER_ROLE_COPY = {
  admin: { label: "memberRole.adminLabel", summary: "memberRole.adminSummary" },
  member: {
    label: "memberRole.memberLabel",
    summary: "memberRole.memberSummary",
  },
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

export async function sendRegistrationConfirmationEmail(
  email: string,
  params: {
    recipientName: string;
    tournamentName: string;
    tournamentSlug: string | null;
    tournamentDates: string;
    venue: string;
    feePaidCents: number;
    aboutPlayer?: string | null;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const about = params.aboutPlayer ?? null;
  const siteUrl = pageUrl("/", locale);
  const tournamentUrl = params.tournamentSlug
    ? pageUrl(`/tournaments/${encodeURIComponent(params.tournamentSlug)}`, locale)
    : pageUrl("/", locale);

  const html = loadTemplate("registration-confirmed.html", locale)
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(t("registration.lead", whom(about))),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(t("registration.footerReason", whom(about))),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(greeting(params.recipientName, t)))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{tournamentDates\}\}/g, escapeHtml(params.tournamentDates))
    .replace(/\{\{venue\}\}/g, escapeHtml(params.venue))
    .replace(
      /\{\{feePaid\}\}/g,
      params.feePaidCents > 0
        ? formatRinggit(params.feePaidCents, locale)
        : t("free"),
    )
    .replace(/\{\{tournamentUrl\}\}/g, tournamentUrl)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: t("registration.subject", {
      ...whom(about),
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
    aboutPlayer?: string | null;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const about = params.aboutPlayer ?? null;
  const amount = formatRinggit(params.amountCents, locale);

  const refundValues = {
    ...whom(about),
    completed: yesNo(params.completed),
    amount,
    tournament: params.tournamentName,
  };
  const lead = t("refund.lead", refundValues);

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

export async function sendCommissionChangeEmail(
  email: string,
  params: {
    recipientName: string;
    kind: CommissionChangeEmailKind;
    currentRate: number;
    newRate: number;
    effectiveAt: string;
  },
  locale: Locale,
) {
  const t = emailCopy(locale);
  const siteUrl = pageUrl("/", locale);
  const currentRate = formatRate(params.currentRate);
  const newRate = formatRate(params.newRate);
  const effectiveDate = formatInstantDate(params.effectiveAt, "Asia/Kuala_Lumpur", {
    withZone: false,
    locale,
  });
  const increase = params.newRate > params.currentRate;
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
