import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockLoadTemplate, mockSend } = vi.hoisted(() => ({
  mockLoadTemplate: vi.fn(),
  mockSend: vi.fn(),
}));

vi.mock("../template-source", () => ({
  loadTemplate: mockLoadTemplate,
}));

vi.mock("../transport", () => ({
  deliverEmail: mockSend,
}));

import {
  sendAdminPayoutAlertEmail,
  sendBankVerificationEmail,
  sendBeneficiaryNominationEmail,
  sendCancellationReviewEmail,
  sendCommissionChangeEmail,
  sendHelperInvitationEmail,
  sendAccountClaimEmail,
  sendGuardianshipAgeOutEmail,
  sendInvitationResponseEmail,
  sendMemberInvitationEmail,
  sendNominationResponseEmail,
  sendOkuReviewEmail,
  sendOrganizerApplicationReviewEmail,
  sendPasswordResetEmail,
  sendPayoutFailedEmail,
  sendPayoutProcessedEmail,
  sendPayoutReviewEmail,
  sendPrizeAwardedEmail,
  sendPrizePaidEmail,
  sendPrizeFundingRequestEmail,
  sendPrizeReturnedEmail,
  sendTournamentListedEmail,
  sendFundingDeadlineReminderEmail,
  sendUnfundedTournamentCancelledEmail,
  sendRefundOutcomeEmail,
  sendRegistrationConfirmationEmail,
  sendRescheduleReviewEmail,
  sendTournamentRescheduledEmail,
  sendTournamentCancellationEmail,
  sendVerificationEmail,
  sendWinnersReminderEmail,
} from "../email";

describe("sendVerificationEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue("<html>{{code}}</html>");
    mockSend.mockResolvedValue({ error: null });
  });

  it("loads the verification.html template", async () => {
    await sendVerificationEmail("player@example.com", "ABC123", "en");

    expect(mockLoadTemplate).toHaveBeenCalledOnce();
    expect(mockLoadTemplate).toHaveBeenCalledWith("verification.html", "en");
  });

  it("injects the code into the template", async () => {
    await sendVerificationEmail("player@example.com", "ABC123", "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).toBe("<html>ABC123</html>");
  });

  it("removes the {{code}} placeholder from the sent HTML", async () => {
    await sendVerificationEmail("player@example.com", "ABC123", "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).not.toContain("{{code}}");
  });

  it("links the footer to the site", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
    mockLoadTemplate.mockReturnValue('{{code}} <a href="{{siteUrl}}">site</a>');

    await sendVerificationEmail("player@example.com", "ABC123", "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).toBe('ABC123 <a href="https://mychesstour.com/en">site</a>');
  });

  it("sends to the correct email address", async () => {
    await sendVerificationEmail("player@example.com", "ABC123", "en");

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "player@example.com" }),
    );
  });

  it("includes a subject line mentioning verification code", async () => {
    await sendVerificationEmail("player@example.com", "ABC123", "en");

    const { subject } = mockSend.mock.calls[0][0];
    expect(subject).toMatch(/verification code/i);
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "Sending failed" } });

    await expect(
      sendVerificationEmail("player@example.com", "ABC123", "en"),
    ).rejects.toThrow(/sending failed/i);
  });

  it("resolves without a value when send succeeds", async () => {
    await expect(
      sendVerificationEmail("player@example.com", "ABC123", "en"),
    ).resolves.toBeUndefined();
  });
});

describe("sendPasswordResetEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      '<html><a href="{{resetLink}}">reset</a>{{resetLink}}</html>',
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("loads the reset-password.html template", async () => {
    await sendPasswordResetEmail(
      "player@example.com",
      "https://example.com/reset", "en",
    );

    expect(mockLoadTemplate).toHaveBeenCalledOnce();
    expect(mockLoadTemplate).toHaveBeenCalledWith("reset-password.html", "en");
  });

  it("replaces all {{resetLink}} placeholders with the actual link", async () => {
    const link = "https://example.com/reset?token=abc";
    await sendPasswordResetEmail("player@example.com", link, "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).not.toContain("{{resetLink}}");
    expect(html).toContain(link);
  });

  it("links the footer to the site", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
    mockLoadTemplate.mockReturnValue('<a href="{{siteUrl}}">site</a>');

    await sendPasswordResetEmail(
      "player@example.com",
      "https://example.com/reset", "en",
    );

    const { html } = mockSend.mock.calls[0][0];
    expect(html).toBe('<a href="https://mychesstour.com/en">site</a>');
  });

  it("sends to the correct email address", async () => {
    await sendPasswordResetEmail(
      "player@example.com",
      "https://example.com/reset", "en",
    );

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "player@example.com" }),
    );
  });

  it("includes a subject mentioning reset (case-insensitive)", async () => {
    await sendPasswordResetEmail(
      "player@example.com",
      "https://example.com/reset", "en",
    );

    const { subject } = mockSend.mock.calls[0][0];
    expect(subject).toMatch(/reset/i);
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "Sending failed" } });

    await expect(
      sendPasswordResetEmail("player@example.com", "https://example.com/reset", "en"),
    ).rejects.toThrow(/sending failed/i);
  });

  it("resolves without a value when send succeeds", async () => {
    await expect(
      sendPasswordResetEmail("player@example.com", "https://example.com/reset", "en"),
    ).resolves.toBeUndefined();
  });
});

describe("sendTournamentCancellationEmail", () => {
  it("names the dependent to a guardian (#716)", async () => {
    await sendTournamentCancellationEmail("g@example.com", {
      recipientName: "Siti",
      tournamentName: "KL Open 2026",
      aboutPlayer: "Aina Rahman",
    }, "en");

    const { html, subject } = mockSend.mock.calls[0][0];
    expect(subject).toBe("KL Open 2026, which Aina Rahman entered, has been cancelled");
    expect(html).toContain("Dear Siti,");
    expect(html).toContain("let you know that Aina Rahman&#39;s tournament KL Open 2026");
    expect(html).toContain("because Aina Rahman was registered for");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "<html>Dear {{recipientName}}, {{lead}} {{tournamentName}} cancelled. " +
        '<a href="{{browseUrl}}">browse</a> {{footerReason}}</html>',
    );
    mockSend.mockResolvedValue({ error: null });
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
  });

  it("loads the tournament-cancellation.html template", async () => {
    await sendTournamentCancellationEmail("player@example.com", {
      recipientName: "Ali",
      tournamentName: "KL Open 2026",
    }, "en");

    expect(mockLoadTemplate).toHaveBeenCalledWith("tournament-cancellation.html", "en");
  });

  it("injects player name, tournament name, and browse URL", async () => {
    await sendTournamentCancellationEmail("player@example.com", {
      recipientName: "Ali",
      tournamentName: "KL Open 2026",
    }, "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain("Ali");
    expect(html).toContain("KL Open 2026");
    expect(html).toContain('href="https://mychesstour.com/en"');
    expect(html).not.toContain("{{recipientName}}");
    expect(html).not.toContain("{{tournamentName}}");
    expect(html).not.toContain("{{browseUrl}}");
  });

  it("escapes HTML in user-supplied values to prevent injection", async () => {
    await sendTournamentCancellationEmail("player@example.com", {
      recipientName: "<script>x</script>",
      tournamentName: "Rook & Roll <b>2026</b>",
    }, "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Rook &amp; Roll &lt;b&gt;2026&lt;/b&gt;");
  });

  it("sends to the correct email address", async () => {
    await sendTournamentCancellationEmail("player@example.com", {
      recipientName: "Ali",
      tournamentName: "KL Open 2026",
    }, "en");

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "player@example.com" }),
    );
  });

  it("includes the tournament name in the subject", async () => {
    await sendTournamentCancellationEmail("player@example.com", {
      recipientName: "Ali",
      tournamentName: "KL Open 2026",
    }, "en");

    const { subject } = mockSend.mock.calls[0][0];
    expect(subject).toMatch(/KL Open 2026/);
    expect(subject).toMatch(/cancelled/i);
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "Sending failed" } });

    await expect(
      sendTournamentCancellationEmail("player@example.com", {
        recipientName: "Ali",
        tournamentName: "KL Open 2026",
      }, "en"),
    ).rejects.toThrow(/sending failed/i);
  });

  it("resolves without a value when send succeeds", async () => {
    await expect(
      sendTournamentCancellationEmail("player@example.com", {
        recipientName: "Ali",
        tournamentName: "KL Open 2026",
      }, "en"),
    ).resolves.toBeUndefined();
  });
});

describe("sendCancellationReviewEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "<html>Hi {{recipientName}}, {{tournamentName}} — {{rejectionReason}} " +
        '<a href="{{dashboardUrl}}">dashboard</a></html>',
    );
    mockSend.mockResolvedValue({ error: null });
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
  });

  it("loads the approved template and subject when approved", async () => {
    await sendCancellationReviewEmail("owner@example.com", {
      recipientName: "Olivia",
      tournamentName: "KL Open 2026",
      approved: true,
    }, "en");

    expect(mockLoadTemplate).toHaveBeenCalledWith("tournament-cancellation-approved.html", "en");
    const { subject } = mockSend.mock.calls[0][0];
    expect(subject).toMatch(/approved/i);
    expect(subject).toMatch(/KL Open 2026/);
  });

  it("loads the rejected template and subject when not approved", async () => {
    await sendCancellationReviewEmail("owner@example.com", {
      recipientName: "Olivia",
      tournamentName: "KL Open 2026",
      approved: false,
      rejectionReason: "Event is proceeding",
    }, "en");

    expect(mockLoadTemplate).toHaveBeenCalledWith("tournament-cancellation-rejected.html", "en");
    const { subject } = mockSend.mock.calls[0][0];
    expect(subject).toMatch(/declined/i);
  });

  it("injects recipient, tournament, dashboard URL, and rejection reason", async () => {
    await sendCancellationReviewEmail("owner@example.com", {
      recipientName: "Olivia",
      tournamentName: "KL Open 2026",
      approved: false,
      rejectionReason: "Event is proceeding",
    }, "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain("Olivia");
    expect(html).toContain("KL Open 2026");
    expect(html).toContain("Event is proceeding");
    expect(html).toContain("https://mychesstour.com/en/my/organizations");
    expect(html).not.toContain("{{recipientName}}");
    expect(html).not.toContain("{{rejectionReason}}");
    expect(html).not.toContain("{{dashboardUrl}}");
  });

  it("escapes HTML in user-supplied values", async () => {
    await sendCancellationReviewEmail("owner@example.com", {
      recipientName: "<b>O</b>",
      tournamentName: "Rook & Roll",
      approved: false,
      rejectionReason: "<script>x</script>",
    }, "en");

    const { html } = mockSend.mock.calls[0][0];
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Rook &amp; Roll");
  });

  it("sends to the correct email address", async () => {
    await sendCancellationReviewEmail("owner@example.com", {
      recipientName: "Olivia",
      tournamentName: "KL Open 2026",
      approved: true,
    }, "en");

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "owner@example.com" }),
    );
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "Sending failed" } });

    await expect(
      sendCancellationReviewEmail("owner@example.com", {
        recipientName: "Olivia",
        tournamentName: "KL Open 2026",
        approved: true,
      }, "en"),
    ).rejects.toThrow(/sending failed/i);
  });

  it("resolves without a value when send succeeds", async () => {
    await expect(
      sendCancellationReviewEmail("owner@example.com", {
        recipientName: "Olivia",
        tournamentName: "KL Open 2026",
        approved: true,
      }, "en"),
    ).resolves.toBeUndefined();
  });
});

describe("sendBankVerificationEmail", () => {
  const base = {
    recipientName: "Olivia",
    orgName: "KL Chess Club",
    orgId: "11111111-1111-4111-8111-111111111111",
    bankName: "Maybank",
    accountLast4: "2229",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "<html>Hi {{recipientName}}, {{orgName}} {{bankName}} *{{accountLast4}} " +
        '— {{rejectionReason}} <a href="{{settingsUrl}}">settings</a></html>',
    );
    mockSend.mockResolvedValue({ error: null });
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
  });

  it("uses the verified template and subject when verified", async () => {
    await sendBankVerificationEmail("owner@example.com", {
      ...base,
      verified: true,
    }, "en");

    expect(mockLoadTemplate).toHaveBeenCalledWith("bank-account-verified.html", "en");
    const { subject, to } = mockSend.mock.calls[0][0];
    expect(to).toBe("owner@example.com");
    expect(subject).toMatch(/verified/i);
    expect(subject).toMatch(/KL Chess Club/);
  });

  it("uses the failed template with the reason when not verified", async () => {
    await sendBankVerificationEmail("owner@example.com", {
      ...base,
      verified: false,
      rejectionReason: "Name does not match",
    }, "en");

    expect(mockLoadTemplate).toHaveBeenCalledWith("bank-account-verification-failed.html", "en");
    const { html, subject } = mockSend.mock.calls[0][0];
    expect(subject).toMatch(/couldn't verify/i);
    expect(html).toContain("Name does not match");
  });

  it("links to the organization's settings page", async () => {
    await sendBankVerificationEmail("owner@example.com", {
      ...base,
      verified: false,
    }, "en");
    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain(
      `https://mychesstour.com/en/my/organizations/${base.orgId}/settings`,
    );
  });

  it("renders at most the last 4 digits even if given a full number", async () => {
    await sendBankVerificationEmail("owner@example.com", {
      ...base,
      accountLast4: "157380112229",
      verified: true,
    }, "en");
    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain("*2229");
    expect(html).not.toContain("157380112229");
  });

  it("escapes user-supplied values", async () => {
    await sendBankVerificationEmail("owner@example.com", {
      ...base,
      orgName: "<script>x</script>",
      verified: false,
      rejectionReason: "<b>bad</b>",
    }, "en");
    const { html } = mockSend.mock.calls[0][0];
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;bad&lt;/b&gt;");
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "boom" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendBankVerificationEmail("owner@example.com", { ...base, verified: true }, "en"),
    ).rejects.toThrow(/boom/);
  });
});

describe("sendPayoutProcessedEmail", () => {
  const base = {
    recipientName: "Aisha",
    tournamentName: "KL Open",
    amountCents: 123450,
    accountLast4: "1234",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{amount}}|{{accountLast4}}|{{ctaUrl}}|{{ctaLabel}}|{{dashboardUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sentHtml = () => mockSend.mock.calls[0][0].html as string;

  it("loads the template and renders the amount in ringgit", async () => {
    await sendPayoutProcessedEmail("o@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("payout-processed.html", "en");
    expect(sentHtml()).toContain("RM 1,234.50");
  });

  it("links to CHIP's receipt when there is a safe one", async () => {
    await sendPayoutProcessedEmail("o@example.com", {
      ...base,
      receiptUrl: "https://chip.test/receipt/1",
    }, "en");
    expect(sentHtml()).toContain("https://chip.test/receipt/1|View Receipt");
  });

  it.each([
    ["missing", null],
    ["not a URL", "nope"],
    ["not https", "javascript:alert(1)"],
  ])("falls back to the dashboard when the receipt is %s", async (_l, receiptUrl) => {
    await sendPayoutProcessedEmail("o@example.com", { ...base, receiptUrl }, "en");
    expect(sentHtml()).toContain("/my/organizations|View Payouts");
    expect(sentHtml()).not.toContain("javascript:");
  });

  it("never renders more than the last 4 digits", async () => {
    await sendPayoutProcessedEmail("o@example.com", {
      ...base,
      accountLast4: "514000001234",
    }, "en");
    expect(sentHtml()).toContain("|1234|");
    expect(sentHtml()).not.toContain("514000001234");
  });

  it("escapes the tournament name", async () => {
    await sendPayoutProcessedEmail("o@example.com", {
      ...base,
      tournamentName: "<b>Open</b>",
    }, "en");
    expect(sentHtml()).toContain("&lt;b&gt;Open&lt;/b&gt;");
  });

  it("uses a different subject for an early payout", async () => {
    await sendPayoutProcessedEmail("o@example.com", { ...base, early: true }, "en");
    expect(mockSend.mock.calls[0][0].subject).toMatch(/early payout/i);
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(sendPayoutProcessedEmail("o@example.com", base, "en")).rejects.toThrow(
      /nope/,
    );
  });
});

describe("sendPayoutFailedEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{amount}}|{{failureReason}}|{{dashboardUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("renders the amount and the escaped reason", async () => {
    await sendPayoutFailedEmail("o@example.com", {
      recipientName: "Aisha",
      tournamentName: "KL Open",
      amountCents: 5000,
      failureReason: "Bank <said> no",
    }, "en");
    const html = mockSend.mock.calls[0][0].html as string;
    expect(mockLoadTemplate).toHaveBeenCalledWith("payout-failed.html", "en");
    expect(html).toContain("RM 50.00");
    expect(html).toContain("Bank &lt;said&gt; no");
  });
});

describe("sendPayoutReviewEmail", () => {
  const base = {
    recipientName: "Aisha",
    tournamentName: "KL Open",
    amountCents: 250000,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{amount}}|{{dashboardUrl}}|{{rejectionReason}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string };

  it("uses the approved template and subject when approved", async () => {
    await sendPayoutReviewEmail("o@example.com", { ...base, approved: true }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("payout-request-approved.html", "en");
    expect(sent().subject).toMatch(/early payout request for KL Open was approved/);
    expect(sent().html).toContain("RM 2,500.00");
  });

  it("uses the rejected template with the escaped reason when declined", async () => {
    await sendPayoutReviewEmail("o@example.com", {
      ...base,
      approved: false,
      rejectionReason: "Send <the> invoice",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("payout-request-rejected.html", "en");
    expect(sent().subject).toMatch(/was declined/);
    expect(sent().html).toContain("Send &lt;the&gt; invoice");
  });

  it("escapes the tournament name", async () => {
    await sendPayoutReviewEmail("o@example.com", {
      ...base,
      tournamentName: "<b>Open</b>",
      approved: true,
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Open&lt;/b&gt;");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendPayoutReviewEmail("o@example.com", { ...base, approved: true }, "en"),
    ).rejects.toThrow(/nope/);
  });
});

describe("sendAdminPayoutAlertEmail", () => {
  const base = {
    recipientName: "Hafiz",
    tournamentName: "KL Open",
    organizationName: "KL Chess Club",
    amountCents: 400000,
    path: "/admin/payouts/abc",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{headline}}|{{intro}}|{{recipientName}}|{{facts}}|{{detail}}|{{ctaUrl}}|{{ctaLabel}}|{{siteUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string };

  it("renders an early request alert linking to the review page", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      ...base,
      alert: "early_request",
      detail: "Venue deposit",
    });
    expect(mockLoadTemplate).toHaveBeenCalledWith("admin-payout-alert.html", "en");
    expect(sent().subject).toBe("Early payout request to review: KL Open");
    expect(sent().html).toContain("Early Payout Request|");
    expect(sent().html).toContain("RM 4,000.00");
    expect(sent().html).toContain("|Venue deposit|");
    expect(sent().html).toContain("/admin/payouts/abc|Review Request");
  });

  it("renders an awaiting-budget alert", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      ...base,
      alert: "awaiting_budget",
      path: "/admin/payouts",
    });
    expect(sent().subject).toMatch(/CHIP Send budget/);
    expect(sent().html).toContain("Payout Awaiting Budget|");
    expect(sent().html).toContain("/admin/payouts|View Payouts");
  });

  it("renders a forfeited-prizes alert (#668)", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      ...base,
      alert: "prizes_forfeited",
      path: "/admin/prizes",
    });
    expect(sent().subject).toBe("Unclaimed prizes forfeited: KL Open");
    expect(sent().html).toContain("Unclaimed Prizes Forfeited|");
    expect(sent().html).toContain("returns it to the funders, pro rata");
    expect(sent().html).toContain("/admin/prizes|View Prizes");
  });

  it("lists the tournament, organization and amount it was given", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      ...base,
      alert: "early_request",
    });
    expect(sent().html).toContain(
      "<p><strong>Tournament:</strong> KL Open</p><p><strong>Organization:</strong> KL Chess Club</p><p><strong>Amount:</strong> RM 4,000.00</p>",
    );
  });

  it("renders a balance alert with no tournament (#552)", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      alert: "send_balance_low",
      recipientName: "Hafiz",
      amountCents: 500,
      detail: "RM needed: RM 20.00",
      path: "/admin/payouts",
    });
    expect(sent().subject).toBe("CHIP Send balance low");
    expect(sent().html).toContain(
      "|<p><strong>Amount:</strong> RM 5.00</p>|RM needed: RM 20.00|",
    );
    expect(sent().html).not.toContain("Tournament:");
  });

  it("escapes organizer-supplied values", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      ...base,
      alert: "early_request",
      organizationName: "<i>Club</i>",
      detail: "<script>x</script>",
    });
    expect(sent().html).toContain("&lt;i&gt;Club&lt;/i&gt;");
    expect(sent().html).not.toContain("<script>");
  });
});

describe("sendBeneficiaryNominationEmail", () => {
  const base = {
    recipientName: "Siti",
    nomineeOrgId: "org/1",
    nomineeName: "Selangor Chess",
    organizerName: "KL Chess Club",
    tournamentName: "KL Open",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{nomineeName}}|{{organizerName}}|{{tournamentName}}|{{dashboardUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string };

  it("links the nominee to its own dashboard", async () => {
    await sendBeneficiaryNominationEmail("n@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("beneficiary-nomination.html", "en");
    expect(sent().html).toContain("/my/organizations/org%2F1");
    expect(sent().subject).toBe(
      "KL Chess Club nominated Selangor Chess to receive a tournament payout",
    );
  });

  it("escapes organization and tournament names", async () => {
    await sendBeneficiaryNominationEmail("n@example.com", {
      ...base,
      organizerName: "<b>Org</b>",
      tournamentName: "A & B",
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Org&lt;/b&gt;");
    expect(sent().html).toContain("A &amp; B");
  });
});

describe("sendOrganizerApplicationReviewEmail", () => {
  const base = {
    recipientName: "Aisha",
    organizationName: "KL Chess Club",
    orgId: "22222222-2222-2222-2222-222222222222",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{organizationName}}|{{dashboardUrl}}|{{applicationsUrl}}|{{siteUrl}}|{{rejectionReason}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("uses the approved template, linking to the new organization's dashboard", async () => {
    await sendOrganizerApplicationReviewEmail("a@example.com", { ...base, approved: true }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("organizer-application-approved.html", "en");
    expect(sent().to).toBe("a@example.com");
    expect(sent().subject).toBe("KL Chess Club is approved on MY Chess Tour");
    expect(sent().html).toContain(
      "/my/organizations/22222222-2222-2222-2222-222222222222|",
    );
  });

  it("uses the rejected template with the escaped reason and a link to reapply", async () => {
    await sendOrganizerApplicationReviewEmail("a@example.com", {
      ...base,
      approved: false,
      rejectionReason: "Attach the <SSM> certificate",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("organizer-application-rejected.html", "en");
    expect(sent().subject).toBe("Your application for KL Chess Club was declined");
    expect(sent().html).toContain("Attach the &lt;SSM&gt; certificate");
    expect(sent().html).toContain("/my/organizations/applications|");
  });

  it("escapes the applicant-supplied organization name", async () => {
    await sendOrganizerApplicationReviewEmail("a@example.com", {
      ...base,
      organizationName: "<b>Club</b>",
      approved: true,
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Club&lt;/b&gt;");
    expect(sent().html).not.toContain("<b>");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendOrganizerApplicationReviewEmail("a@example.com", { ...base, approved: true }, "en"),
    ).rejects.toThrow(/nope/);
  });
});

describe("sendOkuReviewEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{settingsUrl}}|{{browseUrl}}|{{rejectionReason}}|{{lead}}|{{retryLine}}|{{footerReason}}|{{ctaUrl}}|{{ctaLabel}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("uses the verified template", async () => {
    await sendOkuReviewEmail("p@example.com", { recipientName: "Farid", verified: true }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("oku-verified.html", "en");
    expect(sent().to).toBe("p@example.com");
    expect(sent().subject).toBe("Your OKU status is verified");
    expect(sent().html).toContain("Farid|");
    expect(sent().html).toMatch(/\/settings\|https?:\/\/[^|/]+\/en\|/);
  });

  it("uses the rejected template with the escaped reason and a link to settings", async () => {
    await sendOkuReviewEmail("p@example.com", {
      recipientName: "Farid",
      verified: false,
      rejectionReason: "Card <expired>",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("oku-rejected.html", "en");
    expect(sent().subject).toBe("We couldn't verify your OKU card");
    expect(sent().html).toContain("Card &lt;expired&gt;");
    expect(sent().html).toContain("/settings|");
  });

  it("escapes the player's name", async () => {
    await sendOkuReviewEmail("p@example.com", { recipientName: "<i>F</i>", verified: true }, "en");
    expect(sent().html).toContain("&lt;i&gt;F&lt;/i&gt;");
  });

  it("names the dependent to a guardian when verified (#716)", async () => {
    await sendOkuReviewEmail("g@example.com", {
      recipientName: "Siti",
      verified: true,
      aboutPlayer: "Aina Rahman",
    }, "en");
    expect(sent().subject).toBe("Aina Rahman's OKU status is verified");
    expect(sent().html).toContain(
      "We have checked Aina Rahman&#39;s OKU card, and their OKU status is now verified.",
    );
    expect(sent().html).toContain("an OKU card for Aina Rahman was submitted");
  });

  it("names the dependent to a guardian when rejected (#716)", async () => {
    await sendOkuReviewEmail("g@example.com", {
      recipientName: "Siti",
      verified: false,
      rejectionReason: "Blurry",
      aboutPlayer: "Aina Rahman",
    }, "en");
    expect(sent().subject).toBe("We couldn't verify Aina Rahman's OKU card");
    expect(sent().html).toContain("We were unable to verify Aina Rahman&#39;s OKU card.");
    expect(sent().html).toContain(
      "To send a new copy of Aina Rahman&#39;s card, email support@mychesstour.com",
    );
    expect(sent().html).toContain("|mailto:support@mychesstour.com|Contact Support");
  });

  it("sends the player to Settings to upload again", async () => {
    await sendOkuReviewEmail("p@example.com", {
      recipientName: "Farid",
      verified: false,
      rejectionReason: "Blurry",
    }, "en");
    expect(sent().html).toContain("from your settings");
    expect(sent().html).toMatch(/\|https?:\/\/[^|]+\/settings\|Upload Again$/);
  });

  it("sends a player who can't sign in to support instead (#716)", async () => {
    await sendOkuReviewEmail("b@example.com", {
      recipientName: "Badrul",
      verified: false,
      rejectionReason: "Blurry",
      canActInSettings: false,
    }, "en");
    expect(sent().subject).toBe("We couldn't verify your OKU card");
    expect(sent().html).toContain("To send a new copy of your card, email support@mychesstour.com");
    expect(sent().html).not.toContain("from your settings");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendOkuReviewEmail("p@example.com", { recipientName: "Farid", verified: true }, "en"),
    ).rejects.toThrow(/nope/);
  });
});

describe("sendRegistrationConfirmationEmail", () => {
  const base = {
    recipientName: "Farid",
    tournamentName: "KL Open",
    tournamentSlug: "kl-open-2026",
    tournamentDates: "10 Aug – 12 Aug 2026 (MYT)",
    venue: "Dewan Besar, Selangor",
    feePaidCents: 5500,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{tournamentDates}}|{{venue}}|{{feePaid}}|{{tournamentUrl}}|{{siteUrl}}|{{lead}}|{{footerReason}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("renders the tournament, dates, venue and fee paid", async () => {
    await sendRegistrationConfirmationEmail("p@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("registration-confirmed.html", "en");
    expect(sent().to).toBe("p@example.com");
    expect(sent().subject).toBe("You're registered for KL Open");
    expect(sent().html).toContain("Farid|KL Open|10 Aug – 12 Aug 2026 (MYT)|Dewan Besar, Selangor|RM 55.00|");
    expect(sent().html).toContain("/tournaments/kl-open-2026|");
  });

  it("shows a free entry as Free", async () => {
    await sendRegistrationConfirmationEmail("p@example.com", { ...base, feePaidCents: 0 }, "en");
    expect(sent().html).toContain("|Free|");
  });

  it("falls back to the tournament list at /en without a slug", async () => {
    await sendRegistrationConfirmationEmail("p@example.com", { ...base, tournamentSlug: null }, "en");
    expect(sent().html).toMatch(/\|https?:\/\/[^|/]+\/en\|/);
    expect(sent().html).not.toContain("/tournaments");
  });

  it("escapes organizer- and player-supplied values", async () => {
    await sendRegistrationConfirmationEmail("p@example.com", {
      ...base,
      tournamentName: "<b>Open</b>",
      venue: "<script>x</script>",
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Open&lt;/b&gt;");
    expect(sent().html).not.toContain("<script>");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(sendRegistrationConfirmationEmail("p@example.com", base, "en")).rejects.toThrow(/nope/);
  });

  it("speaks to the player when they are the recipient", async () => {
    await sendRegistrationConfirmationEmail("p@example.com", base, "en");
    expect(sent().html).toContain(
      "|You are registered for|You received this email because you registered for a tournament",
    );
  });

  it("names the dependent to a guardian (#716)", async () => {
    await sendRegistrationConfirmationEmail("g@example.com", {
      ...base,
      recipientName: "Siti",
      aboutPlayer: "Aina <Rahman>",
    }, "en");
    expect(sent().subject).toBe("Aina <Rahman> is registered for KL Open");
    expect(sent().html).toMatch(/^Siti\|/);
    expect(sent().html).toContain("|Aina &lt;Rahman&gt; is registered for|");
    expect(sent().html).toContain("you look after Aina &lt;Rahman&gt;&#39;s entries");
  });
});

describe("sendNominationResponseEmail", () => {
  const base = {
    recipientName: "Aisha",
    organizerOrgId: "org-1",
    tournamentId: "t-1",
    nomineeName: "Selangor Chess Association",
    tournamentName: "KL Open",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{nomineeName}}|{{tournamentName}}|{{tournamentUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("uses the accepted template, linking to the organizer's tournament", async () => {
    await sendNominationResponseEmail("o@example.com", { ...base, accepted: true }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("nomination-accepted.html", "en");
    expect(sent().to).toBe("o@example.com");
    expect(sent().subject).toBe(
      "Selangor Chess Association accepted the payout nomination for KL Open",
    );
    expect(sent().html).toContain("/my/organizations/org-1/tournaments/t-1");
  });

  it("uses the declined template", async () => {
    await sendNominationResponseEmail("o@example.com", { ...base, accepted: false }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("nomination-declined.html", "en");
    expect(sent().subject).toMatch(/declined the payout nomination for KL Open/);
  });

  it("escapes organization-supplied names", async () => {
    await sendNominationResponseEmail("o@example.com", {
      ...base,
      nomineeName: "<b>Club</b>",
      accepted: true,
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Club&lt;/b&gt;");
    expect(sent().html).not.toContain("<b>");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendNominationResponseEmail("o@example.com", { ...base, accepted: true }, "en"),
    ).rejects.toThrow(/nope/);
  });
});

describe("sendRefundOutcomeEmail", () => {
  const base = {
    recipientName: "Farid",
    tournamentName: "KL Open",
    amountCents: 11000,
    paymentMethod: "GrabPay",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{amount}}|{{paymentMethod}}|{{dashboardUrl}}|{{siteUrl}}|{{lead}}|{{footerReason}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("renders a completed refund from refund-completed.html", async () => {
    await sendRefundOutcomeEmail("p@example.com", { ...base, completed: true }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("refund-completed.html", "en");
    expect(sent().to).toBe("p@example.com");
    expect(sent().subject).toBe("Your refund for KL Open is on its way");
    expect(sent().html).toMatch(/^Farid\|KL Open\|RM 110\.00\|GrabPay\|.*\/my\|/);
  });

  it("renders a failed refund from refund-failed.html", async () => {
    await sendRefundOutcomeEmail("p@example.com", { ...base, completed: false }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("refund-failed.html", "en");
    expect(sent().subject).toMatch(/^Action needed: your refund for KL Open/);
    expect(sent().html).toContain("|We tried to refund RM 110.00 for|");
  });

  it("names the dependent whose entry the payer is refunded for (#716)", async () => {
    await sendRefundOutcomeEmail("g@example.com", {
      ...base,
      recipientName: "Siti",
      aboutPlayer: "Aina Rahman",
      completed: true,
    }, "en");
    expect(sent().subject).toBe(
      "The refund for Aina Rahman's entry to KL Open is on its way",
    );
    expect(sent().html).toContain("|The refund for Aina Rahman&#39;s entry to|");
    expect(sent().html).toContain("you paid for Aina Rahman&#39;s entry to");
  });

  it("names the dependent when a refund fails (#716)", async () => {
    await sendRefundOutcomeEmail("g@example.com", {
      ...base,
      recipientName: "Siti",
      aboutPlayer: "Aina Rahman",
      completed: false,
    }, "en");
    expect(sent().subject).toBe(
      "Action needed: the refund for Aina Rahman's entry to KL Open was not completed",
    );
    expect(sent().html).toContain(
      "|We tried to refund RM 110.00 for Aina Rahman&#39;s entry to|",
    );
  });

  it("escapes organizer- and player-supplied values", async () => {
    await sendRefundOutcomeEmail("p@example.com", {
      ...base,
      recipientName: "<i>Farid</i>",
      tournamentName: "<b>Open</b>",
      completed: true,
    }, "en");
    expect(sent().html).toContain("&lt;i&gt;Farid&lt;/i&gt;");
    expect(sent().html).toContain("&lt;b&gt;Open&lt;/b&gt;");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendRefundOutcomeEmail("p@example.com", { ...base, completed: true }, "en"),
    ).rejects.toThrow(/nope/);
  });
});

describe("sendMemberInvitationEmail", () => {
  const base = {
    recipientName: "Farid",
    inviterName: "Aisha Rahman",
    organizationName: "KL Chess Club",
    role: "admin" as const,
    invitationUrl: "https://example.com/invitations/abc_DEF-123",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{inviterName}}|{{organizationName}}|{{roleLabel}}|{{roleSummary}}|{{invitationUrl}}|{{siteUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () =>
    mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("links to the invitation, naming the inviter, organization and role", async () => {
    await sendMemberInvitationEmail("f@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("member-invitation.html", "en");
    expect(sent().to).toBe("f@example.com");
    expect(sent().subject).toBe(
      "Aisha Rahman invited you to join KL Chess Club on MY Chess Tour",
    );
    expect(sent().html).toContain(
      "Farid|Aisha Rahman|KL Chess Club|an admin|create and edit tournaments",
    );
    expect(sent().html).toContain("|https://example.com/invitations/abc_DEF-123|");
  });

  it("describes what a member can do", async () => {
    await sendMemberInvitationEmail("f@example.com", { ...base, role: "member" }, "en");
    expect(sent().html).toContain(
      "|a member|view the organization&#39;s tournaments and registrations|",
    );
  });

  it("escapes organizer-supplied values", async () => {
    await sendMemberInvitationEmail("f@example.com", {
      ...base,
      inviterName: "<i>Aisha</i>",
      organizationName: "A & B <Club>",
    }, "en");
    expect(sent().html).toContain("&lt;i&gt;Aisha&lt;/i&gt;");
    expect(sent().html).toContain("A &amp; B &lt;Club&gt;");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(sendMemberInvitationEmail("f@example.com", base, "en")).rejects.toThrow(
      /nope/,
    );
  });
});

describe("sendInvitationResponseEmail", () => {
  const ORG_ID = "22222222-2222-2222-2222-222222222222";
  const base = {
    recipientName: "Aisha",
    inviteeName: "Farid Ali",
    inviteeEmail: "farid@example.com",
    organizationName: "KL Chess Club",
    orgId: ORG_ID,
    role: "admin" as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{inviteeName}}|{{inviteeEmail}}|{{organizationName}}|{{roleLabel}}|{{membersUrl}}|{{siteUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () =>
    mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("tells the inviter the invitation was accepted", async () => {
    await sendInvitationResponseEmail("aisha@example.com", { ...base, accepted: true }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("invitation-accepted.html", "en");
    expect(sent().to).toBe("aisha@example.com");
    expect(sent().subject).toBe("Farid Ali joined KL Chess Club");
    expect(sent().html).toContain(
      `Aisha|Farid Ali|farid@example.com|KL Chess Club|an admin|`,
    );
    expect(sent().html).toContain(`/my/organizations/${ORG_ID}/members|`);
  });

  it("tells the inviter the invitation was declined", async () => {
    await sendInvitationResponseEmail("aisha@example.com", {
      ...base,
      inviteeName: "farid@example.com",
      accepted: false,
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("invitation-declined.html", "en");
    expect(sent().subject).toBe(
      "farid@example.com declined your invitation to KL Chess Club",
    );
  });

  it("escapes user-supplied values", async () => {
    await sendInvitationResponseEmail("aisha@example.com", {
      ...base,
      inviteeName: "<b>Farid</b>",
      organizationName: "A & B",
      accepted: true,
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Farid&lt;/b&gt;");
    expect(sent().html).toContain("A &amp; B");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendInvitationResponseEmail("aisha@example.com", { ...base, accepted: true }, "en"),
    ).rejects.toThrow(/nope/);
  });
});

describe("sendPrizeAwardedEmail", () => {
  const base = {
    recipientName: "Aisyah",
    tournamentName: "Merdeka Open",
    prizeName: "Open — 1st",
    amountCents: 30000,
    accountLast4: "0101",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{prizeName}}|{{amount}}|{{bankLine}}|{{ctaUrl}}|{{ctaLabel}}|{{settingsUrl}}|{{lead}}|{{footerReason}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { subject: string; html: string };

  it("loads the template and says where the prize will go", async () => {
    await sendPrizeAwardedEmail("w@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("prize-awarded.html", "en");
    expect(sent().html).toContain("RM 300.00");
    expect(sent().html).toContain("account ending in 0101");
    expect(sent().subject).toBe("You've been awarded a prize at Merdeka Open");
  });

  it("tells the guardian a minor's prize goes to their own account (#718)", async () => {
    await sendPrizeAwardedEmail("mum@example.com", {
      ...base,
      aboutPlayer: "Cara",
      canActInSettings: true,
      paidToRecipientAsGuardian: true,
    }, "en");
    expect(sent().html).toContain("As Cara&#39;s guardian, it will be sent to your account ending in 0101.");
    expect(sent().html).toContain("View Settings");
  });

  it("asks the paid guardian for their bank details when they have none (#718)", async () => {
    await sendPrizeAwardedEmail("mum@example.com", {
      ...base,
      accountLast4: null,
      aboutPlayer: "Cara",
      canActInSettings: true,
      paidToRecipientAsGuardian: true,
    }, "en");
    expect(sent().html).toContain("paid into their guardian&#39;s account");
    expect(sent().html).toContain("Add Bank Details");
  });

  it("asks for bank details when there is no verified account", async () => {
    await sendPrizeAwardedEmail("w@example.com", { ...base, accountLast4: null }, "en");
    expect(sent().html).toContain("Please add your bank details");
    expect(sent().html).toContain("/settings|Add Bank Details");
    expect(sent().subject).toMatch(/^Action needed/);
  });

  it("asks them to fix a rejected account", async () => {
    await sendPrizeAwardedEmail("w@example.com", {
      ...base,
      accountLast4: null,
      accountRejected: true,
    }, "en");
    expect(sent().html).toContain("couldn&#39;t be verified");
  });

  it("never renders more than the last 4 digits", async () => {
    await sendPrizeAwardedEmail("w@example.com", { ...base, accountLast4: "514100000101" }, "en");
    expect(sent().html).not.toContain("514100000101");
    expect(sent().html).toContain("ending in 0101");
  });

  it("escapes the prize and tournament names", async () => {
    await sendPrizeAwardedEmail("w@example.com", {
      ...base,
      prizeName: "<i>Best</i>",
      tournamentName: "<b>Open</b>",
    }, "en");
    expect(sent().html).toContain("&lt;i&gt;Best&lt;/i&gt;");
    expect(sent().html).toContain("&lt;b&gt;Open&lt;/b&gt;");
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "rate limited" } });
    await expect(sendPrizeAwardedEmail("w@example.com", base, "en")).rejects.toThrow(
      "rate limited",
    );
  });

  it("names the dependent to a guardian, without asking for the guardian's bank details (#716)", async () => {
    await sendPrizeAwardedEmail("g@example.com", {
      ...base,
      recipientName: "Siti",
      accountLast4: null,
      aboutPlayer: "Aina Rahman",
    }, "en");
    expect(sent().subject).toBe("Aina Rahman has been awarded a prize at Merdeka Open");
    expect(sent().html).toContain("|Congratulations! Aina Rahman has been awarded|");
    expect(sent().html).toContain("We will contact you about where to send the prize.");
    expect(sent().html).toContain("|View Settings|");
    expect(sent().html).toContain("because Aina Rahman won a prize");
  });

  it("doesn't send a winner who can't sign in to Settings (#716)", async () => {
    await sendPrizeAwardedEmail("b@example.com", {
      ...base,
      recipientName: "Badrul",
      accountLast4: null,
      canActInSettings: false,
    }, "en");
    expect(sent().subject).toBe("You've been awarded a prize at Merdeka Open");
    expect(sent().html).toContain("We will contact you about where to send the prize.");
    expect(sent().html).not.toContain("Add Bank Details");
  });
});

describe("sendPrizePaidEmail", () => {
  const base = {
    recipientName: "Aisyah",
    tournamentName: "Merdeka Open",
    prizeName: "Open — 1st",
    amountCents: 30000,
    accountLast4: "0101",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{prizeName}}|{{amount}}|{{accountLast4}}|{{ctaUrl}}|{{ctaLabel}}|{{settingsUrl}}|{{lead}}|{{footerReason}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sentHtml = () => mockSend.mock.calls[0][0].html as string;

  it("links to CHIP's receipt when there is a safe one", async () => {
    await sendPrizePaidEmail("w@example.com", {
      ...base,
      receiptUrl: "https://chip.test/receipt/7001",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("prize-paid.html", "en");
    expect(sentHtml()).toContain("https://chip.test/receipt/7001|View Receipt");
    expect(sentHtml()).toContain("RM 300.00");
  });

  it("falls back to settings when the receipt isn't a safe https URL", async () => {
    await sendPrizePaidEmail("w@example.com", { ...base, receiptUrl: "javascript:alert(1)" }, "en");
    expect(sentHtml()).toContain("/settings|View Settings");
    expect(sentHtml()).not.toContain("javascript:");
  });

  it("never renders more than the last 4 digits", async () => {
    await sendPrizePaidEmail("w@example.com", { ...base, accountLast4: "514100000101" }, "en");
    expect(sentHtml()).toContain("|0101|");
    expect(sentHtml()).not.toContain("514100000101");
  });

  it("names the dependent to a guardian (#716)", async () => {
    await sendPrizePaidEmail("g@example.com", {
      ...base,
      recipientName: "Siti",
      aboutPlayer: "Aina Rahman",
    }, "en");
    expect(mockSend.mock.calls[0][0].subject).toBe(
      "Aina Rahman's prize from Merdeka Open has been sent",
    );
    expect(sentHtml()).toContain("|Aina Rahman&#39;s prize for|");
  });

  it("speaks to the winner when they are the recipient", async () => {
    await sendPrizePaidEmail("w@example.com", base, "en");
    expect(sentHtml()).toContain("|Your prize for|");
  });
});

describe("sendPrizeFundingRequestEmail", () => {
  const base = {
    funderName: "ACME <Sdn Bhd>",
    organizerName: "KL Chess",
    tournamentName: "Merdeka Open",
    amountCents: 45000,
    prizeList: "Open — 1st, Open — 2nd",
    checkoutUrl: "https://gate.chip-in.asia/p/abc",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{funderName}}|{{organizerName}}|{{tournamentName}}|{{amount}}|{{prizeList}}|{{checkoutUrl}}|{{siteUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("sends the sponsor their share and the CHIP link", async () => {
    await sendPrizeFundingRequestEmail("pay@acme.test", base, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(mockLoadTemplate).toHaveBeenCalledWith("prize-funding-request.html", "en");
    expect(sent.to).toBe("pay@acme.test");
    expect(sent.subject).toBe("Prize fund payment for Merdeka Open");
    expect(sent.html).toContain("RM 450.00");
    expect(sent.html).toContain("https://gate.chip-in.asia/p/abc");
    expect(sent.html).toContain("ACME &lt;Sdn Bhd&gt;");
  });

  it("refuses a link that isn't https", async () => {
    await expect(
      sendPrizeFundingRequestEmail("pay@acme.test", { ...base, checkoutUrl: "javascript:alert(1)" }, "en"),
    ).rejects.toThrow(/https/);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "rate limited" } });
    await expect(sendPrizeFundingRequestEmail("pay@acme.test", base, "en")).rejects.toThrow(
      /rate limited/,
    );
  });
});

describe("sendPrizeReturnedEmail", () => {
  const base = {
    funderName: "Acme <Sdn Bhd>",
    organizerName: "KL Chess",
    tournamentName: "Merdeka Open",
    amountCents: 12000,
    reason: "tournament_cancelled" as const,
    paymentMethod: "FPX online banking",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{funderName}}|{{reasonText}}|{{organizerName}}|{{tournamentName}}|{{amount}}|{{methodText}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("says why the money came back, how much and where it went", async () => {
    await sendPrizeReturnedEmail("pay@acme.test", base, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(mockLoadTemplate).toHaveBeenCalledWith("prize-pool-returned.html", "en");
    expect(sent.to).toBe("pay@acme.test");
    expect(sent.subject).toBe("Prize fund returned: Merdeka Open");
    const [funder, reason, organizer, tournament, amount, method] = sent.html.split("|");
    expect(funder).toBe("Acme &lt;Sdn Bhd&gt;");
    expect(reason).toContain("Merdeka Open has been cancelled");
    expect(organizer).toBe("KL Chess");
    expect(tournament).toBe("Merdeka Open");
    expect(amount).toBe("RM 120.00");
    expect(method).toContain("FPX online banking");
  });

  it("explains a share of unawarded money in Malay too", async () => {
    await sendPrizeReturnedEmail("pay@acme.test", { ...base, reason: "not_awarded" }, "ms");
    expect(mockLoadTemplate).toHaveBeenCalledWith("prize-pool-returned.html", "ms");
    expect(mockSend.mock.calls[0][0].html).not.toContain("not_awarded");
  });

  it("names no payment method for a return recorded by hand", async () => {
    await sendPrizeReturnedEmail("pay@acme.test", { ...base, paymentMethod: null }, "en");
    expect(mockSend.mock.calls[0][0].html).not.toContain("FPX");
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "rate limited" } });
    await expect(sendPrizeReturnedEmail("pay@acme.test", base, "en")).rejects.toThrow(/rate limited/);
  });
});

describe("sendTournamentListedEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{orgName}}|{{tournamentName}}|{{amount}}|{{ctaUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("links to the public page and states the pool", async () => {
    await sendTournamentListedEmail("owner@org.test", {
      recipientName: "Hafiz",
      orgName: "KL Chess",
      tournamentName: "Merdeka Open",
      tournamentUrl: "https://mychesstour.com/tournaments/merdeka-open",
      fundedCents: 50000,
    }, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toBe("Merdeka Open is now open for registration");
    expect(sent.html).toBe(
      "Hafiz|KL Chess|Merdeka Open|RM 500.00|https://mychesstour.com/tournaments/merdeka-open",
    );
  });

  it("falls back to the dashboard without a public page", async () => {
    await sendTournamentListedEmail("owner@org.test", {
      recipientName: "Hafiz",
      orgName: "KL Chess",
      tournamentName: "Merdeka Open",
      tournamentUrl: null,
      fundedCents: 50000,
    }, "en");
    expect(mockSend.mock.calls[0][0].html).toContain("/my/organizations");
  });
});

describe("sendFundingDeadlineReminderEmail", () => {
  const base = {
    recipientName: "Hafiz",
    orgName: "KL Chess",
    tournamentName: "Merdeka <Open>",
    stage: "deadline_near" as const,
    unfundedCents: 20000,
    registrationDeadline: "2026-12-20T15:59:00Z",
    startDate: "2026-12-22",
    timeZone: "Asia/Kuala_Lumpur",
    manageUrl: "https://mychesstour.com/my/organizations/o/tournaments/t",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{intro}}|{{amount}}|{{deadline}}|{{startDate}}|{{ctaUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("says what is still owed, when registration closes and when the tournament starts", async () => {
    await sendFundingDeadlineReminderEmail("owner@org.test", base, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(mockLoadTemplate).toHaveBeenCalledWith("funding-deadline-reminder.html", "en");
    expect(sent.subject).toBe("Merdeka <Open> is still waiting for its prize fund");
    const [, intro, amount, deadline, start, cta] = sent.html.split("|");
    expect(intro).toContain("Merdeka &lt;Open&gt; is still waiting for its prize fund");
    expect(amount).toBe("RM 200.00");
    expect(deadline).toMatch(/20 Dec(ember)? 2026/);
    expect(start).toMatch(/22 Dec(ember)? 2026/);
    expect(cta).toBe(base.manageUrl);
  });

  it("says registration has closed when the deadline has passed", async () => {
    await sendFundingDeadlineReminderEmail("owner@org.test", { ...base, stage: "deadline_passed" }, "ms");
    expect(mockLoadTemplate).toHaveBeenCalledWith("funding-deadline-reminder.html", "ms");
    expect(mockSend.mock.calls[0][0].html).toContain("Pendaftaran untuk Merdeka &lt;Open&gt; telah ditutup");
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "rate limited" } });
    await expect(sendFundingDeadlineReminderEmail("owner@org.test", base, "en")).rejects.toThrow(
      /rate limited/,
    );
  });
});

describe("sendUnfundedTournamentCancelledEmail", () => {
  const base = {
    recipientName: "Hafiz",
    orgName: "KL Chess",
    tournamentName: "Merdeka Open",
    startDate: "2026-12-22",
    fundedCents: 10000,
    tournamentsUrl: "https://mychesstour.com/my/organizations/o",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue("{{tournamentName}}|{{startDate}}|{{moneyText}}|{{ctaUrl}}");
    mockSend.mockResolvedValue({ error: null });
  });

  it("says the money paid in goes back to the sponsors", async () => {
    await sendUnfundedTournamentCancelledEmail("owner@org.test", base, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(mockLoadTemplate).toHaveBeenCalledWith("unfunded-tournament-cancelled.html", "en");
    expect(sent.subject).toBe("Merdeka Open has been cancelled");
    expect(sent.html).toContain("The RM 100.00 your sponsors paid in is going back to them.");
    expect(sent.html).toContain(base.tournamentsUrl);
  });

  it("says nothing was paid in when nothing was", async () => {
    await sendUnfundedTournamentCancelledEmail("owner@org.test", { ...base, fundedCents: 0 }, "en");
    expect(mockSend.mock.calls[0][0].html).toContain("Nothing had been paid in");
  });
});

describe("sendWinnersReminderEmail", () => {
  const base = {
    recipientName: "Hafiz",
    orgName: "KL Chess",
    tournamentName: "Merdeka <Open>",
    endDate: "2026-12-06",
    finalAfter: "2027-01-05",
    stage: "first" as const,
    platformPrizes: false,
    manageUrl: "https://mychesstour.com/my/organizations/o/tournaments/t#winners",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{headline}}|{{recipientName}}|{{orgName}}|{{tournamentName}}|{{endDate}}|{{intro}}|{{noticeLabel}}|{{notice}}|{{ctaUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("asks for the winners and says when the results become final", async () => {
    await sendWinnersReminderEmail("owner@org.test", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("winners-reminder.html", "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.to).toBe("owner@org.test");
    expect(sent.subject).toBe("Enter the winners of Merdeka <Open>");
    expect(sent.html).toContain("Enter Your Winners|Hafiz|KL Chess|Merdeka &lt;Open&gt;|6 Dec 2026|");
    expect(sent.html).toContain("Results become final:|You can correct the results until 5 Jan 2027.");
    expect(sent.html).toContain(
      "|https://mychesstour.com/my/organizations/o/tournaments/t#winners",
    );
    expect(sent.html).not.toContain("{{");
  });

  it("says the prize money is waiting on a platform-distributed tournament", async () => {
    await sendWinnersReminderEmail("owner@org.test", {
      ...base,
      stage: "second",
      platformPrizes: true,
    }, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toBe("Reminder: enter the winners of Merdeka <Open>");
    expect(sent.html).toContain("Your Winners Are Still Missing");
    expect(sent.html).toContain("still haven't been entered");
    expect(sent.html).toContain("Prize money is waiting:|MY Chess Tour can only check and pay");
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "rate limited" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(sendWinnersReminderEmail("owner@org.test", base, "en")).rejects.toThrow(
      "Failed to send winners reminder email: rate limited",
    );
  });
});

describe("sendHelperInvitationEmail", () => {
  const base = {
    playerName: "Bea Player",
    relationshipLabel: "carer",
    invitationUrl: "https://example.com/helper-invitations/abc_DEF-123",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{playerName}}|{{relationshipLabel}}|{{invitationUrl}}|{{siteUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () =>
    mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("links to the invitation, naming the player and relationship", async () => {
    await sendHelperInvitationEmail("h@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("helper-invitation.html", "en");
    expect(sent().to).toBe("h@example.com");
    expect(sent().subject).toBe(
      "Bea Player asked you to help them on MY Chess Tour",
    );
    expect(sent().html).toContain(
      "Bea Player|carer|https://example.com/helper-invitations/abc_DEF-123|",
    );
  });

  it("escapes the player's name", async () => {
    await sendHelperInvitationEmail("h@example.com", {
      ...base,
      playerName: "<b>Bea</b> & co",
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Bea&lt;/b&gt; &amp; co");
  });

  it("throws when the email can't be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockSend.mockResolvedValue({ error: { message: "down" } });
    await expect(sendHelperInvitationEmail("h@example.com", base, "en")).rejects.toThrow(
      "Failed to send helper invitation email: down",
    );
  });
});

describe("sendGuardianshipAgeOutEmail (#721)", () => {
  const base = {
    recipientName: "Gwen",
    playerName: "Sara Child",
    guardianName: "Gwen Guardian",
    turns18On: "5 Dec 2026",
    accessEndsOn: "4 Jan 2027",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{headline}}|{{recipientName}}|{{message}}|{{noticeMain}}|{{noticeReason}}|{{ctaUrl}}|{{ctaLabel}}|{{footerReason}}|{{siteUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () =>
    mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("tells the guardian the birthday is coming and what they can still do", async () => {
    await sendGuardianshipAgeOutEmail("gwen@example.com", {
      ...base,
      audience: "guardian",
      stage: "upcoming",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("guardianship-age-out.html", "en");
    expect(sent().to).toBe("gwen@example.com");
    expect(sent().subject).toBe(
      "Sara Child turns 18 on 5 Dec 2026: hand over their MY Chess Tour record",
    );
    expect(sent().html).toContain("no new registrations or payments");
    expect(sent().html).toContain("Your access ends on 4 Jan 2027");
    expect(sent().html).toContain("/settings/dependents");
  });

  it("tells the guardian their access has ended", async () => {
    await sendGuardianshipAgeOutEmail("gwen@example.com", {
      ...base,
      audience: "guardian",
      stage: "ended",
    }, "en");
    expect(sent().subject).toBe(
      "Your access to Sara Child's MY Chess Tour record has ended",
    );
    expect(sent().html).toContain("you no longer manage it");
  });

  it("asks the player to have the record handed over", async () => {
    await sendGuardianshipAgeOutEmail("sara@example.com", {
      ...base,
      recipientName: "Sara",
      audience: "player",
      stage: "turned_18",
    }, "en");
    expect(sent().subject).toBe(
      "You've turned 18: take over your MY Chess Tour record",
    );
    expect(sent().html).toContain("Ask Gwen Guardian to hand the record over to you");
  });

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "rate limited" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendGuardianshipAgeOutEmail("gwen@example.com", {
        ...base,
        audience: "guardian",
        stage: "turned_18",
      }, "en"),
    ).rejects.toThrow("rate limited");
  });
});

describe("sendAccountClaimEmail (#720)", () => {
  const base = {
    playerName: "Ada",
    guardianName: "Gwen Guardian",
    claimUrl: "https://example.com/claim/abc_DEF-123",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{playerName}}|{{guardianName}}|{{claimUrl}}|{{siteUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () =>
    mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("sends the player the link, naming who is handing the record over", async () => {
    await sendAccountClaimEmail("ada@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("account-claim.html", "en");
    expect(sent().to).toBe("ada@example.com");
    expect(sent().subject).toBe(
      "Gwen Guardian is handing your MY Chess Tour record over to you",
    );
    expect(sent().html).toContain(
      "Ada|Gwen Guardian|https://example.com/claim/abc_DEF-123|",
    );
  });

  it("escapes the names", async () => {
    await sendAccountClaimEmail("ada@example.com", {
      ...base,
      guardianName: "<b>Gwen</b>",
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Gwen&lt;/b&gt;");
  });

  it("throws when the email can't be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockSend.mockResolvedValue({ error: { message: "down" } });
    await expect(sendAccountClaimEmail("ada@example.com", base, "en")).rejects.toThrow(
      "Failed to send account claim email: down",
    );
  });
});

describe("sendCommissionChangeEmail", () => {
  const TEMPLATE =
    "{{recipientName}}|{{headline}}|{{currentRate}}|{{newRate}}|{{effectiveDate}}|{{effectiveWhen}}|{{noticeLine}}|{{ctaUrl}}";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
    mockLoadTemplate.mockReturnValue(TEMPLATE);
    mockSend.mockResolvedValue({ error: null });
  });

  it("announces an increase with its 4 weeks' notice", async () => {
    await sendCommissionChangeEmail("owner@org.test", {
      recipientName: "Aina",
      kind: "scheduled",
      currentRate: 8,
      newRate: 10,
      effectiveAt: "2027-03-01T00:00:00+08:00",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("commission-change.html", "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.to).toBe("owner@org.test");
    expect(sent.subject).toBe(
      "The MY Chess Tour commission is changing to 10% from 1 Mar 2027",
    );
    expect(sent.html).toBe(
      "Aina|Platform Commission Increase|8%|10%|1 Mar 2027|1 Mar 2027, 00:00 Malaysia time|This is the 4 weeks' notice of an increase that the Organizer Agreement promises.|https://mychesstour.com/en/my/organizations",
    );
  });

  it("announces a reduction effective now, with decimal rates as entered", async () => {
    await sendCommissionChangeEmail("owner@org.test", {
      recipientName: "Aina",
      kind: "scheduled",
      currentRate: 8,
      newRate: 7.25,
      effectiveAt: "2026-12-07T07:12:00Z",
    }, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toBe(
      "The MY Chess Tour commission is changing to 7.25% from 7 Dec 2026",
    );
    expect(sent.html).toBe(
      "Aina|Platform Commission Reduction|8%|7.25%|7 Dec 2026|7 Dec 2026, 15:12 Malaysia time|A reduction can take effect straight away, so it needs no notice.|https://mychesstour.com/en/my/organizations",
    );
  });

  it("uses the cancellation template for a cancelled change", async () => {
    mockLoadTemplate.mockReturnValue("{{currentRate}}|{{newRate}}|{{effectiveDate}}");
    await sendCommissionChangeEmail("owner@org.test", {
      recipientName: "Aina",
      kind: "cancelled",
      currentRate: 8,
      newRate: 10,
      effectiveAt: "2027-03-01T00:00:00+08:00",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("commission-change-cancelled.html", "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toBe("The commission change to 10% has been cancelled");
    expect(sent.html).toBe("8%|10%|1 Mar 2027");
  });

  it("escapes the recipient's name", async () => {
    await sendCommissionChangeEmail("owner@org.test", {
      recipientName: "<b>Aina</b>",
      kind: "scheduled",
      currentRate: 8,
      newRate: 7,
      effectiveAt: "2026-12-07T07:12:00Z",
    }, "en");
    expect(mockSend.mock.calls[0][0].html).toContain("&lt;b&gt;Aina&lt;/b&gt;");
  });

  it("throws when delivery fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "daily quota reached" } });
    await expect(
      sendCommissionChangeEmail("owner@org.test", {
        recipientName: "Aina",
        kind: "scheduled",
        currentRate: 8,
        newRate: 7,
        effectiveAt: "2026-12-07T07:12:00Z",
      }, "en"),
    ).rejects.toThrow(/daily quota reached/);
  });
});

describe("commission change templates", () => {
  async function render(params: {
    kind: "scheduled" | "cancelled";
    currentRate: number;
    newRate: number;
    effectiveAt: string;
  }): Promise<string> {
    const actual = await vi.importActual<typeof import("../template-source")>(
      "../template-source",
    );
    mockLoadTemplate.mockImplementation(actual.loadTemplate);
    mockSend.mockResolvedValue({ error: null });
    await sendCommissionChangeEmail("owner@org.test", {
      recipientName: "Aina",
      ...params,
    }, "en");
    const html: string = mockSend.mock.calls.at(-1)?.[0].html;
    return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders an increase in full", async () => {
    const text = await render({
      kind: "scheduled",
      currentRate: 8,
      newRate: 10,
      effectiveAt: "2027-03-01T00:00:00+08:00",
    });
    expect(text).toContain("Platform Commission Increase");
    expect(text).toContain("changing from 8% to 10% for tournaments published from 1 Mar 2027");
    expect(text).toContain("Takes effect: 1 Mar 2027, 00:00 Malaysia time");
    expect(text).toContain(
      "Tournaments you've already published keep the rate they were published at, whether or not anyone has registered.",
    );
    expect(text).toContain(
      "Tournaments published from 1 Mar 2027 pay 10%, so you may want to review your entry fees before you publish.",
    );
    expect(text).toContain("4 weeks' notice");
    expect(text).not.toContain("{{");
  });

  it("renders a reduction in full", async () => {
    const text = await render({
      kind: "scheduled",
      currentRate: 8,
      newRate: 7.5,
      effectiveAt: "2026-12-07T07:12:00Z",
    });
    expect(text).toContain("Platform Commission Reduction");
    expect(text).toContain("changing from 8% to 7.5% for tournaments published from 7 Dec 2026");
    expect(text).toContain("Takes effect: 7 Dec 2026, 15:12 Malaysia time");
    expect(text).not.toContain("4 weeks");
    expect(text).not.toContain("{{");
  });

  it("renders a cancellation in full", async () => {
    const text = await render({
      kind: "cancelled",
      currentRate: 8,
      newRate: 10,
      effectiveAt: "2027-03-01T00:00:00+08:00",
    });
    expect(text).toContain("Commission Change Cancelled");
    expect(text).toContain("Cancelled: 10% from 1 Mar 2027");
    expect(text).toContain("The commission stays at: 8%");
    expect(text).not.toContain("{{");
  });
});

describe("emails in Bahasa Malaysia", () => {
  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
    mockSend.mockResolvedValue({ error: null });
  });

  it("loads the Malay template and writes the subject, lead and links in Malay", async () => {
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{lead}}|{{feePaid}}|{{tournamentUrl}}|{{siteUrl}}|{{tournamentDates}}",
    );
    await sendRegistrationConfirmationEmail(
      "p@example.com",
      {
        recipientName: "Farid",
        tournamentName: "KL Open",
        tournamentSlug: "kl-open-2026",
        tournamentDates: "10 Ogo 2026",
        venue: "Dewan Besar",
        feePaidCents: 0,
      },
      "ms",
    );
    expect(mockLoadTemplate).toHaveBeenCalledWith("registration-confirmed.html", "ms");
    expect(sent().subject).toBe("Anda telah berdaftar untuk KL Open");
    expect(sent().html).toBe(
      "Farid|Anda telah berdaftar untuk|Percuma|https://mychesstour.com/ms/tournaments/kl-open-2026|https://mychesstour.com/ms|10 Ogo 2026",
    );
  });

  it("greets someone with no name on file in Malay", async () => {
    mockLoadTemplate.mockReturnValue("{{recipientName}}");
    await sendTournamentCancellationEmail(
      "p@example.com",
      { recipientName: "", tournamentName: "KL Open" },
      "ms",
    );
    expect(sent().html).toBe("tuan/puan");
  });

  it("greets someone with no name on file in English", async () => {
    mockLoadTemplate.mockReturnValue("{{recipientName}}");
    await sendTournamentCancellationEmail(
      "p@example.com",
      { recipientName: "  ", tournamentName: "KL Open" },
      "en",
    );
    expect(sent().html).toBe("there");
  });

  it("sends the verification code with a Malay subject", async () => {
    mockLoadTemplate.mockReturnValue("{{code}}");
    await sendVerificationEmail("p@example.com", "ABC123", "ms");
    expect(mockLoadTemplate).toHaveBeenCalledWith("verification.html", "ms");
    expect(sent().subject).toBe("Kod pengesahan MY Chess Tour anda");
  });

  it("writes a prize amount the Malaysian way", async () => {
    mockLoadTemplate.mockReturnValue("{{amount}}");
    await sendPrizeAwardedEmail(
      "w@example.com",
      {
        recipientName: "Farid",
        tournamentName: "KL Open",
        prizeName: "Open — 1st",
        amountCents: 123456,
        accountLast4: "1234",
        aboutPlayer: null,
      },
      "ms",
    );
    expect(sent().subject).toBe("Anda telah dianugerahkan hadiah di KL Open");
    expect(sent().html).toBe("RM 1,234.56");
  });
});

const RESCHEDULE_DATES = {
  oldStart: "2027-03-06",
  oldEnd: "2027-03-07",
  newStart: "2027-04-10",
  newEnd: "2027-04-11",
  timeZone: "Asia/Kuala_Lumpur",
};

describe("sendTournamentRescheduledEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "<html>{{recipientName}} {{lead}} {{choice}} {{footerReason}} {{tournamentName}} " +
        "{{oldDates}} → {{newDates}} by {{choiceDeadline}}: {{reason}} " +
        '<a href="{{myTournamentsUrl}}">mine</a> <a href="{{browseUrl}}">browse</a></html>',
    );
    mockSend.mockResolvedValue({ error: null });
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
  });

  it("tells the player both date ranges, the deadline and the reason", async () => {
    await sendTournamentRescheduledEmail(
      "p@example.com",
      {
        recipientName: "Aina",
        tournamentName: "KL Open",
        dates: RESCHEDULE_DATES,
        choiceDeadline: "2027-01-17T04:00:00Z",
        reason: "Hall <flooded>",
      },
      "en",
    );
    expect(mockLoadTemplate).toHaveBeenCalledWith("tournament-rescheduled.html", "en");
    const { to, subject, html } = mockSend.mock.calls[0][0];
    expect(to).toBe("p@example.com");
    expect(subject).toMatch(/KL Open/);
    expect(html).toContain("Aina");
    expect(html).toMatch(/6 Mar – 7 Mar 2027/);
    expect(html).toMatch(/10 Apr – 11 Apr 2027/);
    expect(html).toMatch(/17 Jan 2027/);
    expect(html).toContain("Hall &lt;flooded&gt;");
    expect(html).toContain("https://mychesstour.com/en/my");
    expect(html).not.toMatch(/\{\{/);
  });

  it("speaks about the dependent when written to their guardian", async () => {
    await sendTournamentRescheduledEmail(
      "g@example.com",
      {
        recipientName: "Hafiz",
        tournamentName: "KL Open",
        aboutPlayer: "Adam",
        dates: RESCHEDULE_DATES,
        choiceDeadline: "2027-01-17T04:00:00Z",
        reason: "Hall flooded",
      },
      "en",
    );
    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain("Adam");
  });

  it("throws when delivery fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "down" } });
    await expect(
      sendTournamentRescheduledEmail(
        "p@example.com",
        {
          recipientName: "Aina",
          tournamentName: "KL Open",
          dates: RESCHEDULE_DATES,
          choiceDeadline: "2027-01-17T04:00:00Z",
          reason: "x",
        },
        "en",
      ),
    ).rejects.toThrow();
  });
});

describe("sendRescheduleReviewEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "<html>{{recipientName}} {{tournamentName}} {{newDates}} {{choiceDeadline}} " +
        '{{rejectionReason}} <a href="{{dashboardUrl}}">dashboard</a></html>',
    );
    mockSend.mockResolvedValue({ error: null });
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
  });

  it("sends the approved template with the choice deadline", async () => {
    await sendRescheduleReviewEmail(
      "o@example.com",
      {
        recipientName: "Olivia",
        tournamentName: "KL Open",
        approved: true,
        dates: RESCHEDULE_DATES,
        choiceDeadline: "2027-01-17T04:00:00Z",
      },
      "en",
    );
    expect(mockLoadTemplate).toHaveBeenCalledWith("tournament-reschedule-approved.html", "en");
    const { subject, html } = mockSend.mock.calls[0][0];
    expect(subject).toMatch(/approved/i);
    expect(html).toMatch(/17 Jan 2027/);
    expect(html).toContain("https://mychesstour.com/en/my/organizations");
  });

  it("sends the rejected template with the reason", async () => {
    await sendRescheduleReviewEmail(
      "o@example.com",
      {
        recipientName: "Olivia",
        tournamentName: "KL Open",
        approved: false,
        dates: RESCHEDULE_DATES,
        rejectionReason: "Too far out",
      },
      "ms",
    );
    expect(mockLoadTemplate).toHaveBeenCalledWith("tournament-reschedule-rejected.html", "ms");
    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain("Too far out");
  });

  it("leaves the deadline blank when none was given", async () => {
    await sendRescheduleReviewEmail(
      "o@example.com",
      { recipientName: "Olivia", tournamentName: "KL Open", approved: true, dates: RESCHEDULE_DATES },
      "en",
    );
    expect(mockSend.mock.calls[0][0].html).not.toMatch(/\{\{choiceDeadline/);
  });
});
