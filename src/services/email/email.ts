import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { loadTemplate } from "./template-source";
import { deliverEmail } from "./transport";
import { formatRate } from "@/lib/commission/rate";
import {
  formatCalendarDate,
  formatInstantDate,
} from "@/lib/tournaments/datetime";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function sendVerificationEmail(email: string, code: string) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const html = loadTemplate("verification.html")
    .replace("{{code}}", code)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: "Your MY Chess Tour verification code",
    html,
  });

  if (error) {
    console.log("Failed to send verification email:", error);
    throw new Error(`Failed to send verification email: ${error.message}`);
  }
}

export async function sendPasswordResetEmail(email: string, resetLink: string) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const html = loadTemplate("reset-password.html")
    .replace(/\{\{resetLink\}\}/g, resetLink)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: "Reset your MY Chess Tour password",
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const about = params.aboutPlayer ?? null;
  const html = loadTemplate("tournament-cancellation.html")
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(
        about
          ? `We're sorry to let you know that ${about}'s tournament`
          : "We're sorry to let you know that",
      ),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(
        about
          ? `You received this email because ${about} was registered for`
          : "You received this email because you were registered for",
      ),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{browseUrl\}\}/g, `${siteUrl}/`);

  const { error } = await deliverEmail({
    to: email,
    subject: about
      ? `${params.tournamentName}, which ${about} entered, has been cancelled`
      : `${params.tournamentName} has been cancelled`,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const dashboardUrl = `${siteUrl}/my/organizations`;

  const template = params.approved
    ? "tournament-cancellation-approved.html"
    : "tournament-cancellation-rejected.html";

  let html = loadTemplate(template)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{dashboardUrl\}\}/g, dashboardUrl);

  if (!params.approved) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = params.approved
    ? `Your cancellation request for ${params.tournamentName} was approved`
    : `Your cancellation request for ${params.tournamentName} was declined`;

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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const settingsUrl = `${siteUrl}/my/organizations/${encodeURIComponent(params.orgId)}/settings`;

  const template = params.verified
    ? "bank-account-verified.html"
    : "bank-account-verification-failed.html";

  const last4 = params.accountLast4.replace(/\D/g, "").slice(-4);

  let html = loadTemplate(template)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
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

  const subject = params.verified
    ? `Your payout account for ${params.orgName} is verified`
    : `Action needed: we couldn't verify the payout account for ${params.orgName}`;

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

function formatRinggit(cents: number): string {
  return `RM ${(cents / 100).toLocaleString("en-MY", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const dashboardUrl = `${siteUrl}/my/organizations`;
  const receiptUrl = safeHttpsUrl(params.receiptUrl);
  const last4 = params.accountLast4.replace(/\D/g, "").slice(-4);

  const html = loadTemplate("payout-processed.html")
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{accountLast4\}\}/g, last4)
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(receiptUrl ?? dashboardUrl))
    .replace(/\{\{ctaLabel\}\}/g, receiptUrl ? "View Receipt" : "View Payouts")
    .replace(/\{\{dashboardUrl\}\}/g, dashboardUrl);

  const subject = params.early
    ? `Your early payout for ${params.tournamentName} has been sent`
    : `Your payout for ${params.tournamentName} has been sent`;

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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const html = loadTemplate("payout-failed.html")
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{failureReason\}\}/g, escapeHtml(params.failureReason))
    .replace(/\{\{dashboardUrl\}\}/g, `${siteUrl}/my/organizations`);

  const { error } = await deliverEmail({
    to: email,
    subject: `Action needed: your payout for ${params.tournamentName} failed`,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const settingsUrl = `${siteUrl}/settings`;
  const last4 = params.accountLast4?.replace(/\D/g, "").slice(-4) || null;
  const about = params.aboutPlayer ?? null;
  const guardianPayee =
    !!about &&
    params.paidToRecipientAsGuardian === true &&
    params.canActInSettings !== false;
  const selfService =
    guardianPayee || (!about && params.canActInSettings !== false);

  const bankLine = guardianPayee
    ? params.accountRejected
      ? `A minor's prize is paid into their guardian's account, and yours couldn't be verified. Please check your bank details in Settings so we can send ${about}'s prize.`
      : last4
        ? `As ${about}'s guardian, it will be sent to your account ending in ${last4}.`
        : `A minor's prize is paid into their guardian's account. Please add your bank details in Settings so we can send ${about}'s prize.`
    : !selfService
    ? last4
      ? `It will be sent to the account ending in ${last4}.`
      : "We will contact you about where to send the prize."
    : params.accountRejected
      ? "Your bank account couldn't be verified. Please check your bank details in Settings so we can send your prize."
      : last4
        ? `It will be sent to your account ending in ${last4}.`
        : "Please add your bank details in Settings so we can send your prize.";
  const needsAction = selfService && (params.accountRejected || !last4);

  const html = loadTemplate("prize-awarded.html")
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(
        about
          ? `Congratulations! ${about} has been awarded`
          : "Congratulations! You have been awarded",
      ),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(
        about
          ? `You received this email because ${about} won a prize in a tournament`
          : "You received this email because you won a prize in a tournament",
      ),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{prizeName\}\}/g, escapeHtml(params.prizeName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{bankLine\}\}/g, escapeHtml(bankLine))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(settingsUrl))
    .replace(/\{\{ctaLabel\}\}/g, needsAction ? "Add Bank Details" : "View Settings")
    .replace(/\{\{settingsUrl\}\}/g, settingsUrl);

  const subject = about
    ? `${about} has been awarded a prize at ${params.tournamentName}`
    : needsAction
      ? `Action needed: add your bank details to receive your prize from ${params.tournamentName}`
      : `You've been awarded a prize at ${params.tournamentName}`;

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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const settingsUrl = `${siteUrl}/settings`;
  const receiptUrl = safeHttpsUrl(params.receiptUrl);
  const last4 = params.accountLast4.replace(/\D/g, "").slice(-4);
  const about = params.aboutPlayer ?? null;

  const html = loadTemplate("prize-paid.html")
    .replace(/\{\{lead\}\}/g, escapeHtml(about ? `${about}'s prize for` : "Your prize for"))
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(
        about
          ? `You received this email because ${about} won a prize in a tournament`
          : "You received this email because you won a prize in a tournament",
      ),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{prizeName\}\}/g, escapeHtml(params.prizeName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{accountLast4\}\}/g, last4)
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(receiptUrl ?? settingsUrl))
    .replace(/\{\{ctaLabel\}\}/g, receiptUrl ? "View Receipt" : "View Settings")
    .replace(/\{\{settingsUrl\}\}/g, settingsUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: about
      ? `${about}'s prize from ${params.tournamentName} has been sent`
      : `Your prize from ${params.tournamentName} has been sent`,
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
) {
  const checkoutUrl = safeHttpsUrl(params.checkoutUrl);
  if (!checkoutUrl) {
    throw new Error("Prize funding request email: the checkout link is not an https URL");
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const html = loadTemplate("prize-funding-request.html")
    .replace(/\{\{funderName\}\}/g, escapeHtml(params.funderName))
    .replace(/\{\{organizerName\}\}/g, escapeHtml(params.organizerName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{prizeList\}\}/g, escapeHtml(params.prizeList))
    .replace(/\{\{checkoutUrl\}\}/g, escapeHtml(checkoutUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: `Prize fund payment for ${params.tournamentName}`,
    html,
  });

  if (error) {
    console.error("Failed to send prize funding request email:", error);
    throw new Error(`Failed to send prize funding request email: ${error.message}`);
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const html = loadTemplate("tournament-listed.html")
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{orgName\}\}/g, escapeHtml(params.orgName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.fundedCents))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(params.tournamentUrl ?? `${siteUrl}/my/organizations`))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: `${params.tournamentName} is now open for registration`,
    html,
  });

  if (error) {
    console.error("Failed to send tournament listed email:", error);
    throw new Error(`Failed to send tournament listed email: ${error.message}`);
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const finalDate = formatCalendarDate(params.finalAfter);

  const html = loadTemplate("winners-reminder.html")
    .replace(
      /\{\{headline\}\}/g,
      params.stage === "first" ? "Enter Your Winners" : "Your Winners Are Still Missing",
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{orgName\}\}/g, escapeHtml(params.orgName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{endDate\}\}/g, formatCalendarDate(params.endDate))
    .replace(
      /\{\{intro\}\}/g,
      params.stage === "first"
        ? "Enter its winners from the arbiter's final results on the tournament's manage page, so they're on record."
        : "Its winners still haven't been entered. Enter them from the arbiter's final results on the tournament's manage page.",
    )
    .replace(
      /\{\{noticeLabel\}\}/g,
      params.platformPrizes ? "Prize money is waiting:" : "Results become final:",
    )
    .replace(
      /\{\{notice\}\}/g,
      params.platformPrizes
        ? `MY Chess Tour can only check and pay the winners' prize money once you enter them. You can correct the results until ${finalDate}.`
        : `You can correct the results until ${finalDate}. After that they're final.`,
    )
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(params.manageUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject =
    params.stage === "first"
      ? `Enter the winners of ${params.tournamentName}`
      : `Reminder: enter the winners of ${params.tournamentName}`;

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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const template = params.approved
    ? "payout-request-approved.html"
    : "payout-request-rejected.html";

  let html = loadTemplate(template)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{dashboardUrl\}\}/g, `${siteUrl}/my/organizations`);

  if (!params.approved) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = params.approved
    ? `Your early payout request for ${params.tournamentName} was approved`
    : `Your early payout request for ${params.tournamentName} was declined`;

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

export type AdminPayoutAlert = "early_request" | "awaiting_budget" | "prize_review";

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
};

export async function sendAdminPayoutAlertEmail(
  email: string,
  params: {
    alert: AdminPayoutAlert;
    recipientName: string;
    tournamentName: string;
    organizationName: string;
    amountCents: number;
    detail?: string;
    path: string;
  },
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const copy = ADMIN_ALERTS[params.alert];

  const html = loadTemplate("admin-payout-alert.html")
    .replace(/\{\{headline\}\}/g, copy.headline)
    .replace(/\{\{intro\}\}/g, copy.intro)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{organizationName\}\}/g, escapeHtml(params.organizationName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{detail\}\}/g, escapeHtml(params.detail ?? ""))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(`${siteUrl}${params.path}`))
    .replace(/\{\{ctaLabel\}\}/g, copy.ctaLabel)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: `${copy.subject}: ${params.tournamentName}`,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const dashboardUrl = `${siteUrl}/my/organizations/${encodeURIComponent(params.nomineeOrgId)}`;

  const html = loadTemplate("beneficiary-nomination.html")
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{nomineeName\}\}/g, escapeHtml(params.nomineeName))
    .replace(/\{\{organizerName\}\}/g, escapeHtml(params.organizerName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{dashboardUrl\}\}/g, dashboardUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: `${params.organizerName} nominated ${params.nomineeName} to receive a tournament payout`,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const template = params.approved
    ? "organizer-application-approved.html"
    : "organizer-application-rejected.html";

  let html = loadTemplate(template)
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{organizationName\}\}/g, escapeHtml(params.organizationName))
    .replace(
      /\{\{dashboardUrl\}\}/g,
      `${siteUrl}/my/organizations/${encodeURIComponent(params.orgId)}`,
    )
    .replace(/\{\{applicationsUrl\}\}/g, `${siteUrl}/my/organizations/applications`)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  if (!params.approved) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = params.approved
    ? `${params.organizationName} is approved on MY Chess Tour`
    : `Your application for ${params.organizationName} was declined`;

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

const MEMBER_ROLE_COPY: Record<
  MemberInvitationRole,
  { label: string; summary: string }
> = {
  admin: {
    label: "an admin",
    summary:
      "create and edit tournaments, view registrations and payments, handle refunds and invite new members",
  },
  member: {
    label: "a member",
    summary: "view the organization's tournaments and registrations",
  },
};

export async function sendMemberInvitationEmail(
  email: string,
  params: {
    recipientName: string;
    inviterName: string;
    organizationName: string;
    role: MemberInvitationRole;
    invitationUrl: string;
  },
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const role = MEMBER_ROLE_COPY[params.role];

  const html = loadTemplate("member-invitation.html")
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{inviterName\}\}/g, escapeHtml(params.inviterName))
    .replace(/\{\{organizationName\}\}/g, escapeHtml(params.organizationName))
    .replace(/\{\{roleLabel\}\}/g, role.label)
    .replace(/\{\{roleSummary\}\}/g, escapeHtml(role.summary))
    .replace(/\{\{invitationUrl\}\}/g, escapeHtml(params.invitationUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: `${params.inviterName} invited you to join ${params.organizationName} on MY Chess Tour`,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const html = loadTemplate(
    params.accepted ? "invitation-accepted.html" : "invitation-declined.html",
  )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{inviteeName\}\}/g, escapeHtml(params.inviteeName))
    .replace(/\{\{inviteeEmail\}\}/g, escapeHtml(params.inviteeEmail))
    .replace(/\{\{organizationName\}\}/g, escapeHtml(params.organizationName))
    .replace(/\{\{roleLabel\}\}/g, MEMBER_ROLE_COPY[params.role].label)
    .replace(
      /\{\{membersUrl\}\}/g,
      `${siteUrl}/my/organizations/${encodeURIComponent(params.orgId)}/members`,
    )
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject = params.accepted
    ? `${params.inviteeName} joined ${params.organizationName}`
    : `${params.inviteeName} declined your invitation to ${params.organizationName}`;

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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const html = loadTemplate("helper-invitation.html")
    .replace(/\{\{playerName\}\}/g, escapeHtml(params.playerName))
    .replace(/\{\{relationshipLabel\}\}/g, escapeHtml(params.relationshipLabel))
    .replace(/\{\{invitationUrl\}\}/g, escapeHtml(params.invitationUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: `${params.playerName} asked you to help them on MY Chess Tour`,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  const html = loadTemplate("account-claim.html")
    .replace(/\{\{playerName\}\}/g, escapeHtml(params.playerName))
    .replace(/\{\{guardianName\}\}/g, escapeHtml(params.guardianName))
    .replace(/\{\{claimUrl\}\}/g, escapeHtml(params.claimUrl))
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: `${params.guardianName} is handing your MY Chess Tour record over to you`,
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

function guardianAgeOutCopy(
  stage: GuardianshipAgeOutStage,
  player: string,
  turns18On: string,
  accessEndsOn: string,
): GuardianshipAgeOutCopy {
  const waysForward = `Hand ${player}'s record over to them so they sign in to it themselves. If ${player} would like you to keep helping, they can invite you back as a helper from their own account once they have it.`;
  const footerReason = `You received this email because you look after ${player}'s player record`;
  if (stage === "upcoming") {
    return {
      subject: `${player} turns 18 on ${turns18On}: hand over their MY Chess Tour record`,
      headline: `${player} Turns 18 Soon`,
      message: `${player} turns 18 on ${turns18On}. A parent's or guardian's authority over a player's record ends at 18, so it's time to decide what happens to it.`,
      noticeMain: waysForward,
      noticeReason: `From ${turns18On} you can only view ${player}'s record and hand it over: no new registrations or payments. Your access ends on ${accessEndsOn} unless a handover is under way.`,
      ctaLabel: "Hand Over the Record",
      ctaPath: "/settings/dependents",
      footerReason,
    };
  }
  if (stage === "turned_18") {
    return {
      subject: `${player} has turned 18: hand over their MY Chess Tour record`,
      headline: `${player} Has Turned 18`,
      message: `${player} turned 18 on ${turns18On}. You can now only view their record and hand it over: new registrations and payments for them are closed.`,
      noticeMain: waysForward,
      noticeReason: `Your access to ${player}'s record ends on ${accessEndsOn} unless a handover is under way.`,
      ctaLabel: "Hand Over the Record",
      ctaPath: "/settings/dependents",
      footerReason,
    };
  }
  return {
    subject: `Your access to ${player}'s MY Chess Tour record has ended`,
    headline: "Your Access Has Ended",
    message: `${player} turned 18 on ${turns18On} and the grace period to hand their record over has passed, so you no longer manage it. Their registrations and history stay on the record.`,
    noticeMain: `If ${player} wants to take the record over, or would like your help with it, they can contact support@mychesstour.com.`,
    noticeReason: "Payments you made stay with you.",
    ctaLabel: "View Settings",
    ctaPath: "/settings",
    footerReason: `You received this email because you looked after ${player}'s player record`,
  };
}

function playerAgeOutCopy(
  stage: GuardianshipAgeOutStage,
  guardian: string,
  turns18On: string,
): GuardianshipAgeOutCopy {
  const footerReason =
    "You received this email because this address is the contact for your player record";
  if (stage === "ended") {
    return {
      subject: `${guardian} no longer manages your MY Chess Tour record`,
      headline: "Your Record Is Yours to Take Over",
      message: `You turned 18 on ${turns18On}, so ${guardian} no longer manages your MY Chess Tour player record.`,
      noticeMain:
        "To take it over and sign in to it yourself, contact support@mychesstour.com. Your registrations, results and profile are all still there.",
      noticeReason: `If you'd like ${guardian} to keep helping, you can invite them as a helper once you have the record.`,
      ctaLabel: "Visit MY Chess Tour",
      ctaPath: "/",
      footerReason,
    };
  }
  return {
    subject:
      stage === "upcoming"
        ? `You turn 18 on ${turns18On}: take over your MY Chess Tour record`
        : "You've turned 18: take over your MY Chess Tour record",
    headline: "Take Over Your Player Record",
    message: `${guardian} has been looking after your MY Chess Tour player record. ${stage === "upcoming" ? `You turn 18 on ${turns18On}` : `You turned 18 on ${turns18On}`}, so it's time for you to take it over.`,
    noticeMain: `Ask ${guardian} to hand the record over to you. You'll get a link to set a password, and you keep your registrations, results and profile.`,
    noticeReason: `If you'd like ${guardian} to keep helping, you can invite them as a helper once the record is yours.`,
    ctaLabel: "Visit MY Chess Tour",
    ctaPath: "/",
    footerReason,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const copy =
    params.audience === "guardian"
      ? guardianAgeOutCopy(params.stage, params.playerName, params.turns18On, params.accessEndsOn)
      : playerAgeOutCopy(params.stage, params.guardianName, params.turns18On);

  const html = loadTemplate("guardianship-age-out.html")
    .replace(/\{\{headline\}\}/g, escapeHtml(copy.headline))
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{message\}\}/g, escapeHtml(copy.message))
    .replace(/\{\{noticeMain\}\}/g, escapeHtml(copy.noticeMain))
    .replace(/\{\{noticeReason\}\}/g, escapeHtml(copy.noticeReason))
    .replace(/\{\{ctaUrl\}\}/g, escapeHtml(`${siteUrl}${copy.ctaPath}`))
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const about = params.aboutPlayer ?? null;
  const selfService = !about && params.canActInSettings !== false;

  const template = params.verified ? "oku-verified.html" : "oku-rejected.html";

  const lead = params.verified
    ? about
      ? `We have checked ${about}'s OKU card, and their OKU status is now verified.`
      : "We have checked the OKU card you uploaded, and your OKU status is now verified."
    : about
      ? `We were unable to verify ${about}'s OKU card.`
      : "We were unable to verify the OKU card you uploaded.";

  let html = loadTemplate(template)
    .replace(/\{\{lead\}\}/g, escapeHtml(lead))
    .replace(
      /\{\{retryLine\}\}/g,
      escapeHtml(
        selfService
          ? "You can upload a new copy of your card from your settings and we will review it again."
          : `To send a new copy of ${about ? `${about}'s` : "your"} card, email ${SUPPORT_EMAIL} and we will review it again.`,
      ),
    )
    .replace(
      /\{\{ctaUrl\}\}/g,
      selfService ? `${siteUrl}/settings` : `mailto:${SUPPORT_EMAIL}`,
    )
    .replace(
      /\{\{ctaLabel\}\}/g,
      selfService ? "Upload Again" : "Contact Support",
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(
        about
          ? `You received this email because an OKU card for ${about} was submitted for verification`
          : "You received this email because you submitted an OKU card for verification",
      ),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{settingsUrl\}\}/g, `${siteUrl}/settings`)
    .replace(/\{\{browseUrl\}\}/g, `${siteUrl}/`);

  if (!params.verified) {
    html = html.replace(
      /\{\{rejectionReason\}\}/g,
      escapeHtml(params.rejectionReason ?? ""),
    );
  }

  const subject = params.verified
    ? about
      ? `${about}'s OKU status is verified`
      : "Your OKU status is verified"
    : about
      ? `We couldn't verify ${about}'s OKU card`
      : "We couldn't verify your OKU card";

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
) {
  const about = params.aboutPlayer ?? null;
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const tournamentUrl = params.tournamentSlug
    ? `${siteUrl}/tournaments/${encodeURIComponent(params.tournamentSlug)}`
    : `${siteUrl}/`;

  const html = loadTemplate("registration-confirmed.html")
    .replace(
      /\{\{lead\}\}/g,
      escapeHtml(about ? `${about} is registered for` : "You are registered for"),
    )
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(
        about
          ? `You received this email because you look after ${about}'s entries`
          : "You received this email because you registered for a tournament",
      ),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{tournamentDates\}\}/g, escapeHtml(params.tournamentDates))
    .replace(/\{\{venue\}\}/g, escapeHtml(params.venue))
    .replace(
      /\{\{feePaid\}\}/g,
      params.feePaidCents > 0 ? formatRinggit(params.feePaidCents) : "Free",
    )
    .replace(/\{\{tournamentUrl\}\}/g, tournamentUrl)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const { error } = await deliverEmail({
    to: email,
    subject: about
      ? `${about} is registered for ${params.tournamentName}`
      : `You're registered for ${params.tournamentName}`,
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const about = params.aboutPlayer ?? null;
  const amount = formatRinggit(params.amountCents);

  const lead = params.completed
    ? about
      ? `The refund for ${about}'s entry to`
      : "Your refund for"
    : about
      ? `We tried to refund ${amount} for ${about}'s entry to`
      : `We tried to refund ${amount} for`;

  const html = loadTemplate(
    params.completed ? "refund-completed.html" : "refund-failed.html",
  )
    .replace(/\{\{lead\}\}/g, escapeHtml(lead))
    .replace(
      /\{\{footerReason\}\}/g,
      escapeHtml(
        about
          ? `You received this email because you paid for ${about}'s entry to`
          : "You received this email because you were registered for",
      ),
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{amount\}\}/g, formatRinggit(params.amountCents))
    .replace(/\{\{paymentMethod\}\}/g, escapeHtml(params.paymentMethod))
    .replace(/\{\{dashboardUrl\}\}/g, `${siteUrl}/my`)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject = params.completed
    ? about
      ? `The refund for ${about}'s entry to ${params.tournamentName} is on its way`
      : `Your refund for ${params.tournamentName} is on its way`
    : about
      ? `Action needed: the refund for ${about}'s entry to ${params.tournamentName} was not completed`
      : `Action needed: your refund for ${params.tournamentName} was not completed`;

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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const tournamentUrl = `${siteUrl}/my/organizations/${encodeURIComponent(params.organizerOrgId)}/tournaments/${encodeURIComponent(params.tournamentId)}`;

  const html = loadTemplate(
    params.accepted ? "nomination-accepted.html" : "nomination-declined.html",
  )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{nomineeName\}\}/g, escapeHtml(params.nomineeName))
    .replace(/\{\{tournamentName\}\}/g, escapeHtml(params.tournamentName))
    .replace(/\{\{tournamentUrl\}\}/g, tournamentUrl);

  const subject = params.accepted
    ? `${params.nomineeName} accepted the payout nomination for ${params.tournamentName}`
    : `${params.nomineeName} declined the payout nomination for ${params.tournamentName}`;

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

function formatMalaysiaDateTime(iso: string): string {
  return `${new Date(iso).toLocaleString("en-MY", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Kuala_Lumpur",
  })} Malaysia time`;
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
) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const currentRate = formatRate(params.currentRate);
  const newRate = formatRate(params.newRate);
  const effectiveDate = formatInstantDate(params.effectiveAt, "Asia/Kuala_Lumpur", {
    withZone: false,
  });
  const increase = params.newRate > params.currentRate;
  const cancelled = params.kind === "cancelled";

  const html = loadTemplate(
    cancelled ? "commission-change-cancelled.html" : "commission-change.html",
  )
    .replace(
      /\{\{headline\}\}/g,
      increase ? "Platform Commission Increase" : "Platform Commission Reduction",
    )
    .replace(
      /\{\{noticeLine\}\}/g,
      increase
        ? "This is the 4 weeks' notice of an increase that the Organizer Agreement promises."
        : "A reduction can take effect straight away, so it needs no notice.",
    )
    .replace(/\{\{recipientName\}\}/g, escapeHtml(params.recipientName))
    .replace(/\{\{currentRate\}\}/g, currentRate)
    .replace(/\{\{newRate\}\}/g, newRate)
    .replace(/\{\{effectiveDate\}\}/g, effectiveDate)
    .replace(/\{\{effectiveWhen\}\}/g, formatMalaysiaDateTime(params.effectiveAt))
    .replace(/\{\{ctaUrl\}\}/g, `${siteUrl}/my/organizations`)
    .replace(/\{\{siteUrl\}\}/g, siteUrl);

  const subject = cancelled
    ? `The commission change to ${newRate} has been cancelled`
    : `The MY Chess Tour commission is changing to ${newRate} from ${effectiveDate}`;

  const { error } = await deliverEmail({ to: email, subject, html });

  if (error) {
    console.error("Failed to send commission change email:", error);
    throw new Error(`Failed to send commission change email: ${error.message}`);
  }
}
