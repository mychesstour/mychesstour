import fs from "fs";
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
  sendPricingPlanChangedEmail,
  sendRefundOutcomeEmail,
  sendRefundSummaryEmail,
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
  const SELF = { playerName: "Ali Hassan", isRecipient: true, refundDue: true };
  const AINA = {
    playerName: "Aina Rahman",
    isRecipient: false,
    refundDue: true,
  };

  it.each([
    ["en", "KL Open has been cancelled", "Players:", "There is no refund for"],
    ["ms", "KL Open telah dibatalkan", "Pemain:", "Tiada bayaran balik bagi"],
  ] as const)(
    "names several players once, and who gets no refund (%s)",
    async (locale, subject, players, noRefund) => {
      const file = `src/services/email/templates/${locale}/tournament-cancellation.html`;
      mockLoadTemplate.mockReturnValue(fs.readFileSync(file, "utf-8"));
      const send = (paid: boolean[]) =>
        sendTournamentCancellationEmail(
          "a@example.com",
          {
            recipientName: "Ali",
            tournamentName: "KL Open",
            entries: [SELF, AINA, { ...AINA, playerName: "Nur <R>" }].map(
              (entry, i) => ({ ...entry, refundDue: paid[i] }),
            ),
          },
          locale,
        );
      await send([true, false, false]);
      await send([true, true, true]);
      await send([false, false, false]);
      const [some, all, none] = mockSend.mock.calls.map(([mail]) => mail);
      expect(some.subject).toBe(subject);
      expect(some.html).toMatch(
        new RegExp(
          `${players}</strong> Ali Hassan, Aina Rahman.* Nur &lt;R&gt;</p>`,
        ),
      );
      expect(some.html).toMatch(
        new RegExp(`${noRefund} Aina Rahman (and|dan) Nur &lt;R&gt;,`),
      );
      expect(all.html).not.toContain(noRefund);
      expect(none.html).toContain(players);
      expect(none.html).not.toContain(noRefund);
      expect(none.html).not.toMatch(/Refunds:|Bayaran balik:/);
      for (const { html } of [some, all, none]) {
        expect(html).not.toMatch(/\{\{/);
      }
    },
  );

  it.each(["en", "ms"] as const)(
    "promises no refund when none is due (%s)",
    async (locale) => {
      const params = { recipientName: "Alice", tournamentName: "KL Open" };
      mockLoadTemplate.mockReturnValue(
        fs.readFileSync(
          `src/services/email/templates/${locale}/tournament-cancellation.html`,
          "utf-8",
        ),
      );
      await sendTournamentCancellationEmail(
        "a@example.com",
        { ...params, entries: [SELF] },
        locale,
      );
      await sendTournamentCancellationEmail(
        "a@example.com",
        { ...params, entries: [{ ...SELF, refundDue: false }] },
        locale,
      );
      const [due, notDue] = mockSend.mock.calls.map(([mail]) => mail.html);
      const heading = locale === "en" ? "Refunds:" : "Bayaran balik:";
      expect(due).toContain(heading);
      expect(notDue).not.toContain(heading);
      expect(notDue).toContain("KL Open");
    },
  );

  it("names the dependent to a guardian (#716)", async () => {
    await sendTournamentCancellationEmail("g@example.com", {
      recipientName: "Siti",
      tournamentName: "KL Open 2026",
      entries: [AINA],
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
      entries: [SELF],
    }, "en");

    expect(mockLoadTemplate).toHaveBeenCalledWith("tournament-cancellation.html", "en");
  });

  it("injects player name, tournament name, and browse URL", async () => {
    await sendTournamentCancellationEmail("player@example.com", {
      recipientName: "Ali",
      tournamentName: "KL Open 2026",
      entries: [SELF],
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
      entries: [SELF],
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
      entries: [SELF],
    }, "en");

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "player@example.com" }),
    );
  });

  it("includes the tournament name in the subject", async () => {
    await sendTournamentCancellationEmail("player@example.com", {
      recipientName: "Ali",
      tournamentName: "KL Open 2026",
      entries: [SELF],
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
        entries: [SELF],
      }, "en"),
    ).rejects.toThrow(/sending failed/i);
  });

  it("resolves without a value when send succeeds", async () => {
    await expect(
      sendTournamentCancellationEmail("player@example.com", {
        recipientName: "Ali",
        tournamentName: "KL Open 2026",
        entries: [SELF],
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

  it("links to the gateway's receipt when there is a safe one", async () => {
    await sendPayoutProcessedEmail("o@example.com", {
      ...base,
      receiptUrl: "https://gateway.test/receipt/1",
    }, "en");
    expect(sentHtml()).toContain("https://gateway.test/receipt/1|View Receipt");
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
    await sendPayoutReviewEmail("o@example.com", { ...base, outcome: "approved" }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("payout-request-approved.html", "en");
    expect(sent().subject).toMatch(/early payout request for KL Open was approved/);
    expect(sent().html).toContain("RM 2,500.00");
  });

  it("uses the rejected template with the escaped reason when declined", async () => {
    await sendPayoutReviewEmail("o@example.com", {
      ...base,
      outcome: "declined",
      rejectionReason: "Send <the> invoice",
    }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("payout-request-rejected.html", "en");
    expect(sent().subject).toMatch(/was declined/);
    expect(sent().html).toContain("Send &lt;the&gt; invoice");
  });

  it("says a request was closed, with no reason, when the tournament ended first", async () => {
    await sendPayoutReviewEmail("o@example.com", { ...base, outcome: "closed" }, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("payout-request-closed.html", "en");
    expect(sent().subject).toMatch(/early payout request for KL Open was closed/);
    expect(sent().html).toContain("RM 2,500.00");
  });

  it("escapes the tournament name", async () => {
    await sendPayoutReviewEmail("o@example.com", {
      ...base,
      tournamentName: "<b>Open</b>",
      outcome: "approved",
    }, "en");
    expect(sent().html).toContain("&lt;b&gt;Open&lt;/b&gt;");
  });

  it("throws when the send fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "nope" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      sendPayoutReviewEmail("o@example.com", { ...base, outcome: "approved" }, "en"),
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
    expect(sent().html).toContain("Payouts Awaiting Budget|");
    expect(sent().html).toContain("/admin/payouts|View Payouts");
  });

  it.each([
    ["application_submitted", "Organizer application to review"],
    ["application_resubmitted", "Organizer application sent again"],
  ] as const)("renders an %s alert", async (alert, subject) => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      alert,
      recipientName: "Hafiz",
      organizationName: "Knights & Co",
      path: "/admin/applications/abc",
    });
    expect(sent().subject).toBe(subject);
    expect(sent().html).toContain("Knights &amp; Co");
    expect(sent().html).toContain("/admin/applications/abc|Review Application");
  });

  it("renders a failed payout alert", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      ...base,
      alert: "payout_failed",
      detail: "Failure 1 of 3 to this bank account.",
      path: "/admin/payouts",
    });
    expect(sent().subject).toBe("Payout failed: KL Open");
    expect(sent().html).toContain("Payout Failed|");
    expect(sent().html).toContain("|Failure 1 of 3 to this bank account.|");
  });

  it("renders the weekly reminder of an open chargeback", async () => {
    await sendAdminPayoutAlertEmail("admin@example.com", {
      ...base,
      alert: "chargeback_still_open",
      detail: "Open since 6 Dec 2026.",
      path: "/admin/chargebacks",
    });
    expect(sent().subject).toBe("Chargeback still open: KL Open");
    expect(sent().html).toContain("Chargeback Still Open|");
    expect(sent().html).toContain("|Open since 6 Dec 2026.|");
    expect(sent().html).toContain("/admin/chargebacks|View Chargebacks");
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
      "{{recipientName}}|{{organizationName}}|{{dashboardUrl}}|{{applicationsUrl}}|{{siteUrl}}|{{rejectionReason}}|{{documentsNote}}",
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

  it.each([
    ["en", "sports_body", false, "Sports body|", "is 5%, ", ""],
    ["en", "standard", false, "Standard|", "is 7%, ", ""],
    ["en", "standard", true, "Standard|", "is 7%, ", "You applied as a sports body"],
    ["ms", "standard", true, "Standard|", "ialah 7%, ", "Anda memohon sebagai badan sukan"],
  ] as const)(
    "names the plan on approval (%s, %s, not verified: %s)",
    async (locale, plan, sportsBodyNotVerified, name, commission, note) => {
      mockLoadTemplate.mockReturnValue(
        "{{planName}}|{{commissionLine}}|{{sportsBodyNote}}",
      );
      await sendOrganizerApplicationReviewEmail(
        "a@example.com",
        {
          ...base,
          approved: true,
          pricing: {
            plan,
            terms: { rate: plan === "standard" ? 7 : 5, minCents: 200 },
            sportsBodyNotVerified,
          },
        },
        locale,
      );
      const [planName, line, sportsBody] = sent().html.split("|");
      expect(`${planName}|`).toBe(name);
      expect(line).toContain(commission);
      expect(line).toMatch(/minimum RM\s2\.00/);
      if (note) expect(sportsBody).toContain(note);
      else expect(sportsBody).toBe("");
    },
  );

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

  it.each([
    ["en", "Resubmit before 22 Jan"],
    ["ms", "Hantar semula sebelum 22 Jan"],
  ] as const)(
    "tells a declined applicant when their documents are deleted (%s)",
    async (locale, text) => {
      await sendOrganizerApplicationReviewEmail(
        "a@example.com",
        {
          ...base,
          approved: false,
          rejectionReason: "Unreadable",
          documentsDeletedAt: "2027-01-22T20:00:00.000Z",
        },
        locale,
      );
      expect(sent().html).toContain(text);
      expect(sent().html).not.toContain("{{");
    },
  );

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
    entries: [
      { playerName: "Farid Hamzah", isRecipient: true, feePaidCents: 5500 },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{recipientName}}|{{tournamentName}}|{{tournamentDates}}|{{venue}}|{{feesPaid}}|{{tournamentUrl}}|{{siteUrl}}|{{lead}}|{{footerReason}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  const sent = () => mockSend.mock.calls[0][0] as { html: string; subject: string; to: string };

  it("renders the tournament, dates, venue and fee paid", async () => {
    await sendRegistrationConfirmationEmail("p@example.com", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("registration-confirmed.html", "en");
    expect(sent().to).toBe("p@example.com");
    expect(sent().subject).toBe("You're registered for KL Open");
    expect(sent().html).toContain("Farid|KL Open|10 Aug – 12 Aug 2026 (MYT)|Dewan Besar, Selangor|<p><strong>Entry fee paid:</strong> RM 55.00</p>|");
    expect(sent().html).toContain("/tournaments/kl-open-2026|");
  });

  it("shows a free entry as Free", async () => {
    await sendRegistrationConfirmationEmail("p@example.com", { ...base, entries: [{ ...base.entries[0], feePaidCents: 0 }] }, "en");
    expect(sent().html).toContain("<strong>Entry fee paid:</strong> Free</p>|");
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
      entries: [{ playerName: "Aina <Rahman>", isRecipient: false, feePaidCents: 5500 }],
    }, "en");
    expect(sent().subject).toBe("Aina <Rahman> is registered for KL Open");
    expect(sent().html).toMatch(/^Siti\|/);
    expect(sent().html).toContain("|Aina &lt;Rahman&gt; is registered for|");
    expect(sent().html).toContain("you look after Aina &lt;Rahman&gt;&#39;s entries");
  });

  describe("for several players (#1228)", () => {
    const several = {
      ...base,
      entries: [
        { playerName: "Farid Hamzah", isRecipient: true, feePaidCents: 5000 },
        { playerName: "Aina <Rahman> $&", isRecipient: false, feePaidCents: 4000 },
        { playerName: "Kai", isRecipient: false, feePaidCents: 0 },
      ],
    };
    const rows = () =>
      [...sent().html.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) =>
        [...row.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map(([, cell]) => cell),
      );

    it("lists each player's fee and the total", async () => {
      await sendRegistrationConfirmationEmail("p@example.com", several, "en");
      expect(rows()).toEqual([
        ["Player", "Fee paid"],
        ["Farid Hamzah", "RM 50.00"],
        ["Aina &lt;Rahman&gt; $&amp;", "RM 40.00"],
        ["Kai", "Free"],
        ["Total paid", "RM 90.00"],
      ]);
    });

    it("counts the players in the subject and the opening line", async () => {
      await sendRegistrationConfirmationEmail("p@example.com", several, "en");
      expect(sent().subject).toBe("3 players are registered for KL Open");
      expect(sent().html).toContain(
        "|3 players are registered for|You received this email because you registered these players, or look after their entries,",
      );
    });

    it("shows a free checkout's fees and total as free", async () => {
      await sendRegistrationConfirmationEmail("p@example.com", {
        ...several,
        entries: several.entries.map((entry) => ({ ...entry, feePaidCents: 0 })),
      }, "en");
      expect(rows().slice(1).map(([, fee]) => fee)).toEqual(["Free", "Free", "Free", "Free"]);
    });

    it("is written in Malay for a Malay reader", async () => {
      await sendRegistrationConfirmationEmail("p@example.com", several, "ms");
      expect(sent().subject).toBe("3 pemain telah berdaftar untuk KL Open");
      expect(rows()[0]).toEqual(["Pemain", "Yuran dibayar"]);
      expect(rows().at(-1)).toEqual(["Jumlah dibayar", "RM 90.00"]);
    });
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

describe("sendRefundSummaryEmail", () => {
  const refund = (
    playerName: string,
    amountCents: number,
    outcome: "completed" | "failed" | "processing" = "completed",
    paymentMethod = "GrabPay",
    partReason: string | null = null,
  ) => ({ playerName, amountCents, outcome, paymentMethod, partReason });

  const send = async (
    refunds: ReturnType<typeof refund>[],
    locale: "en" | "ms" = "en",
  ) => {
    vi.clearAllMocks();
    mockSend.mockResolvedValue({ error: null });
    mockLoadTemplate.mockReturnValue(
      fs.readFileSync(
        `src/services/email/templates/${locale}/refund-summary.html`,
        "utf-8",
      ),
    );
    await sendRefundSummaryEmail(
      "p@example.com",
      { recipientName: "Farid", tournamentName: "KL Open", refunds },
      locale,
    );
    const mail = mockSend.mock.calls[0][0] as { html: string; subject: string };
    expect(mail.html).not.toMatch(/\{\{|undefined/);
    return mail;
  };

  it("lists each refund with where it went, and the total", async () => {
    const { subject, html } = await send([
      refund("Farid Hamzah", 5000),
      refund("Aina <R>", 4000, "completed", "online banking"),
      refund("Kai", 4000),
    ]);
    expect(subject).toBe("Your 3 refunds for KL Open are on their way");
    expect(html).toMatch(
      /Farid Hamzah<br \/><span class="outcome">Refunded to GrabPay<\/span><\/td><td class="fee">RM 50\.00/,
    );
    expect(html).toContain("Aina &lt;R&gt;");
    expect(html).toContain("Refunded to online banking");
    expect(html).toMatch(/Total refunded<\/th><td class="fee">RM 130\.00/);
    expect(html).toContain("5 to 14 working days");
    expect(html).toMatch(/\/en\/my" class="cta-btn">My Tournaments/);
    expect(html).not.toMatch(/still owed|still processing/i);
  });

  it("gives the reason for a refund of part of a fee (#1281)", async () => {
    const refunds = [
      refund("Farid Hamzah", 3000, "completed", "GrabPay", "Fee <too> high"),
      refund("Kai", 3000),
    ];
    const { html } = await send(refunds);
    expect(html).toContain(
      "Refunded to GrabPay<br />Part of the entry fee. Reason: Fee &lt;too&gt; high</span>",
    );
    expect(html.match(/Part of the entry fee/g)).toHaveLength(1);
    expect((await send(refunds, "ms")).html).toContain(
      "Sebahagian yuran penyertaan. Sebab: Fee &lt;too&gt; high",
    );
  });

  it("says in the subject that one failed, and leaves it out of the total", async () => {
    const refunds = [
      refund("Farid Hamzah", 5000),
      refund("Aina Rahman", 4000, "failed"),
      refund("Kai", 4000, "processing"),
    ];
    const { subject, html } = await send(refunds);
    expect(subject).toBe(
      "Action needed: 1 refund for KL Open was not completed",
    );
    expect(html).toContain("Not completed: the refund to GrabPay");
    expect(html).toContain("Still processing, to GrabPay");
    expect(html).toMatch(/Total refunded<\/th><td class="fee">RM 50\.00/);
    expect(html).toContain("still owed to you");
    expect(html).toContain("email you again when");
    expect(html).toContain("Contact Support");

    const ms = await send(refunds, "ms");
    expect(ms.subject).toBe(
      "Tindakan diperlukan: 1 bayaran balik untuk KL Open tidak berjaya",
    );
    expect(ms.html).toContain("Masih diproses, ke GrabPay");
  });

  it("promises nothing about arrival when none has completed", async () => {
    const { subject, html } = await send([
      refund("Farid Hamzah", 5000, "failed"),
      refund("Aina Rahman", 4000, "failed"),
    ]);
    expect(subject).toBe(
      "Action needed: 2 refunds for KL Open were not completed",
    );
    expect(html).toMatch(/Total refunded<\/th><td class="fee">RM 0\.00/);
    expect(html).not.toContain("working days");
  });

  it("says it's an update when some are still processing", async () => {
    const { subject } = await send([
      refund("Farid Hamzah", 5000),
      refund("Aina Rahman", 4000, "processing"),
    ]);
    expect(subject).toBe("An update on your refunds for KL Open");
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
      aboutPlayers: ["Aina Rahman"],
      completed: true,
    }, "en");
    expect(sent().subject).toBe(
      "The refund for Aina Rahman's entry to KL Open is on its way",
    );
    expect(sent().html).toContain("|The refund for Aina Rahman&#39;s entry to|");
    expect(sent().html).toContain("you paid for Aina Rahman&#39;s entry to");
  });

  it("gives the reason for a refund of part of the fee (#1281)", async () => {
    const part = { ...base, completed: true, partReason: "Fee set too high" };
    await sendRefundOutcomeEmail("p@example.com", part, "en");
    expect(sent().html).toContain(
      "|Part of your entry fee is being returned, and your place is kept. The reason given is “Fee set too high”. Your refund for|",
    );

    mockSend.mockClear();
    await sendRefundOutcomeEmail(
      "g@example.com",
      { ...part, aboutPlayers: ["Aina Rahman"] },
      "ms",
    );
    expect(sent().html).toContain(
      "|Sebahagian yuran penyertaan Aina Rahman dipulangkan, dan tempat itu dikekalkan. Sebab yang diberikan ialah “Fee set too high”. Bayaran balik",
    );
  });

  it("explains a refund of a second payment for the same entry (#1006)", async () => {
    await sendRefundOutcomeEmail("p@example.com", { ...base, duplicate: true, completed: true }, "en");
    expect(sent().html).toContain(
      "|Your entry was paid for twice, so the extra payment is being returned. This doesn&#39;t change your entry. Your refund for|",
    );

    mockSend.mockClear();
    await sendRefundOutcomeEmail("g@example.com", {
      ...base,
      aboutPlayers: ["Aina Rahman"],
      duplicate: true,
      completed: false,
    }, "ms");
    expect(sent().html).toContain(
      "|Penyertaan Aina Rahman telah dibayar dua kali, jadi bayaran lebihan itu dikembalikan. Penyertaan itu tidak berubah. Kami cuba membayar balik",
    );
  });

  it.each([
    [
      "en" as const,
      "The refund for 2 players' entries to KL Open is on its way",
      "|The refund for the entries of Farid Hamzah and Aina Rahman to|",
    ],
    [
      "ms" as const,
      "Bayaran balik bagi penyertaan 2 pemain ke KL Open sedang diproses",
      "|Bayaran balik bagi penyertaan Farid Hamzah dan Aina Rahman ke|",
    ],
  ])("lists everybody a refund covers in %s (#1258)", async (locale, subject, lead) => {
    await sendRefundOutcomeEmail("g@example.com", {
      ...base,
      aboutPlayers: ["Farid Hamzah", "Aina Rahman"],
      completed: true,
    }, locale);
    expect(sent().subject).toBe(subject);
    expect(sent().html).toContain(lead);
  });

  it("names the dependent when a refund fails (#716)", async () => {
    await sendRefundOutcomeEmail("g@example.com", {
      ...base,
      recipientName: "Siti",
      aboutPlayers: ["Aina Rahman"],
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
      "Farid|Aisha Rahman|KL Chess Club|an admin|create, edit and publish tournaments",
    );
    expect(sent().html).toContain("|https://example.com/invitations/abc_DEF-123|");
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

describe("sendWinnersReminderEmail", () => {
  const base = {
    recipientName: "Hafiz",
    orgName: "KL Chess",
    tournamentName: "Merdeka <Open>",
    endDate: "2026-12-06",
    finalAfter: "2027-01-05",
    winnersMissing: 9,
    stage: "first" as const,
    manageUrl: "https://mychesstour.com/my/organizations/o/tournaments/t#winners",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "{{headline}}|{{recipientName}}|{{orgName}}|{{tournamentName}}|{{endDate}}|{{intro}}|{{noticeLabel}}|{{notice}}|{{ctaUrl}}",
    );
    mockSend.mockResolvedValue({ error: null });
  });

  it("asks for the winners still missing and gives the deadline to enter them", async () => {
    await sendWinnersReminderEmail("owner@org.test", base, "en");
    expect(mockLoadTemplate).toHaveBeenCalledWith("winners-reminder.html", "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.to).toBe("owner@org.test");
    expect(sent.subject).toBe("Enter the winners of Merdeka <Open>");
    expect(sent.html).toContain("Enter Your Winners|Hafiz|KL Chess|Merdeka &lt;Open&gt;|6 Dec 2026|");
    expect(sent.html).toContain("|9 winners haven't been entered yet. Enter them from");
    expect(sent.html).toContain(
      "Deadline:|You can enter and correct winners until 5 Jan 2027. After that, the results are final and no winners can be added.",
    );
    expect(sent.html).toContain(
      "|https://mychesstour.com/my/organizations/o/tournaments/t#winners",
    );
    expect(sent.html).not.toContain("{{");
  });

  it("says in the second that it's the last day", async () => {
    await sendWinnersReminderEmail(
      "owner@org.test",
      { ...base, stage: "second", winnersMissing: 1 },
      "en",
    );
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toBe("Last day to enter the winners of Merdeka <Open>");
    expect(sent.html).toContain("Last Day to Enter Your Winners|");
    expect(sent.html).toContain("|1 winner still hasn't been entered. Enter them from");
  });

  it("writes in the recipient's language", async () => {
    await sendWinnersReminderEmail("owner@org.test", { ...base, stage: "second" }, "ms");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toBe("Hari terakhir untuk memasukkan pemenang Merdeka <Open>");
    expect(sent.html).toContain("|9 pemenang masih belum dimasukkan.");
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

  it("announces an increase with its 90 days' notice", async () => {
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
      "Aina|Platform Commission Increase|8%|10%|1 Mar 2027|1 Mar 2027, 00:00 Malaysia time|This is the 90 days' notice of an increase that the Organizer Agreement promises.|https://mychesstour.com/en/my/organizations",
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

  it("names the minimum and treats a higher minimum as an increase", async () => {
    await sendCommissionChangeEmail("owner@org.test", {
      recipientName: "Aina",
      kind: "scheduled",
      currentRate: 7,
      newRate: 7,
      currentMinCents: 200,
      newMinCents: 300,
      effectiveAt: "2027-03-01T00:00:00+08:00",
    }, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toBe(
      "The MY Chess Tour commission is changing to 7%, minimum RM 3.00 per paid entry from 1 Mar 2027",
    );
    expect(sent.html).toContain(
      "|Platform Commission Increase|7%, minimum RM 2.00 per paid entry|7%, minimum RM 3.00 per paid entry|",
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
    expect(text).toContain("90 days' notice");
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
    expect(text).not.toContain("30 days");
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
      "{{recipientName}}|{{lead}}|{{feesPaid}}|{{tournamentUrl}}|{{siteUrl}}|{{tournamentDates}}",
    );
    await sendRegistrationConfirmationEmail(
      "p@example.com",
      {
        recipientName: "Farid",
        tournamentName: "KL Open",
        tournamentSlug: "kl-open-2026",
        tournamentDates: "10 Ogo 2026",
        venue: "Dewan Besar",
        entries: [{ playerName: "Farid", isRecipient: true, feePaidCents: 0 }],
      },
      "ms",
    );
    expect(mockLoadTemplate).toHaveBeenCalledWith("registration-confirmed.html", "ms");
    expect(sent().subject).toBe("Anda telah berdaftar untuk KL Open");
    expect(sent().html).toBe(
      "Farid|Anda telah berdaftar untuk|<p><strong>Yuran penyertaan dibayar:</strong> Percuma</p>|https://mychesstour.com/ms/tournaments/kl-open-2026|https://mychesstour.com/ms|10 Ogo 2026",
    );
  });

  it("greets someone with no name on file in Malay", async () => {
    mockLoadTemplate.mockReturnValue("{{recipientName}}");
    await sendTournamentCancellationEmail(
      "p@example.com",
      {
        recipientName: "",
        tournamentName: "KL Open",
        entries: [{ playerName: "", isRecipient: true, refundDue: true }],
      },
      "ms",
    );
    expect(sent().html).toBe("tuan/puan");
  });

  it("greets someone with no name on file in English", async () => {
    mockLoadTemplate.mockReturnValue("{{recipientName}}");
    await sendTournamentCancellationEmail(
      "p@example.com",
      {
        recipientName: "  ",
        tournamentName: "KL Open",
        entries: [{ playerName: "", isRecipient: true, refundDue: true }],
      },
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

});

const RESCHEDULE_DATES = {
  oldStart: "2027-03-06",
  oldEnd: "2027-03-07",
  newStart: "2027-04-10",
  newEnd: "2027-04-11",
  timeZone: "Asia/Kuala_Lumpur",
};

describe("sendTournamentRescheduledEmail", () => {
  const PAID = {
    playerName: "Aina Tan",
    isRecipient: true,
    isPayer: true,
    refund: "available" as const,
    checkoutId: "c1",
  };
  const other = (playerName: string, over: object = {}) => ({
    ...PAID,
    playerName,
    isRecipient: false,
    ...over,
  });
  const sendAll = async (
    entries: Parameters<typeof sendTournamentRescheduledEmail>[1]["entries"],
    locale: "en" | "ms" = "en",
  ) => {
    mockLoadTemplate.mockReturnValue(
      fs.readFileSync(
        `src/services/email/templates/${locale}/tournament-rescheduled.html`,
        "utf-8",
      ),
    );
    await sendTournamentRescheduledEmail(
      "p@example.com",
      {
        recipientName: "Aina",
        tournamentName: "KL Open",
        entries,
        dates: RESCHEDULE_DATES,
        choiceDeadline: "2027-01-17T04:00:00Z",
        reason: "Hall flooded",
      },
      locale,
    );
    const mail = mockSend.mock.calls.at(-1)?.[0];
    expect(mail.html).not.toMatch(/\{\{|undefined/);
    return mail;
  };

  it("shows the payer each player's option, with the deadline and the button", async () => {
    const { subject, html } = await sendAll([
      PAID,
      other("Free Tan", { refund: "free" }),
      other("Dee Tan", { refund: "charged_back" }),
    ]);
    expect(subject).toBe("KL Open has new dates");
    expect(html).toContain("Aina Tan:</strong> keep the place, or take a refund");
    expect(html).toMatch(/Free Tan:<\/strong> the place is kept.*was free/);
    expect(html).toMatch(/Dee Tan:<\/strong> the place is kept.*returned/);
    expect(html).toMatch(/by <strong>17 Jan 2027[^<]*<\/strong>, once for all/);
    expect(html).toContain("Choose Now");
    expect(html).not.toContain("separate payments");
    expect(html).not.toContain("Whoever paid");
  });

  it("says that each of the payer's checkouts has its own choice", async () => {
    const entries = [PAID, other("Ben Tan", { checkoutId: "c2" })];
    expect((await sendAll(entries)).html).toMatch(
      /2 separate payments, and each one has its own choice/,
    );
    expect((await sendAll(entries, "ms")).html).toMatch(
      /2 bayaran berasingan/,
    );
  });

  it("tells someone who paid for none of them that the payer decides, with no button", async () => {
    const { html } = await sendAll([
      other("Ben Tan", { isPayer: false }),
      other("Cal Tan", { isPayer: false }),
    ]);
    expect(html).toContain("Ben Tan:</strong> the person who paid chooses");
    expect(html).toMatch(/Whoever paid for an entry.*<strong>17 Jan 2027/);
    expect(html).not.toMatch(/class="cta-btn"|you choose/);
  });

  it("covers both when someone paid for only one of their players", async () => {
    const { html } = await sendAll([PAID, other("Ben Tan", { isPayer: false })]);
    expect(html).toContain("For the players you paid for, you choose");
    expect(html).toContain("Whoever paid for an entry");
    expect(html).toContain("Choose Now");
  });

  it("shows no deadline when nobody has a refund to choose", async () => {
    const { html } = await sendAll([
      other("Ben Tan", { refund: "free" }),
      other("Cal Tan", { refund: "free" }),
    ]);
    expect(html).toContain("View My Tournaments");
    expect(html).not.toMatch(/17 Jan|Choose Now/);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadTemplate.mockReturnValue(
      "<html>{{recipientName}} {{lead}} {{choice}} {{footerReason}} {{tournamentName}} " +
        "{{oldDates}} → {{newDates}} {{cta}} {{reason}} " +
        '<a href="{{browseUrl}}">browse</a></html>',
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
        entries: [PAID],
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
    expect(html).toContain("take a full refund of your entry fee");
    expect(html).toMatch(/by <strong>17 Jan 2027[^<]*<\/strong>/);
    expect(html).toContain("once for all the players you paid for");
    expect(html).toContain("Your choices are final");
    expect(html).toContain("Choose Now");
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
        entries: [{ ...PAID, playerName: "Adam", isRecipient: false }],
        dates: RESCHEDULE_DATES,
        choiceDeadline: "2027-01-17T04:00:00Z",
        reason: "Hall flooded",
      },
      "en",
    );
    const { html } = mockSend.mock.calls[0][0];
    expect(html).toContain("Adam");
  });

  it.each([
    [null, "en", /paid for your entry chooses.*your place/],
    ["Adam", "en", /paid for Adam&#39;s entry chooses.*the place/],
    [null, "ms", /membayar penyertaan anda akan memilih/],
    ["Adam", "ms", /membayar penyertaan Adam akan memilih/],
  ] as const)(
    "says that the payer decides, with no button (%s, %s)",
    async (aboutPlayer, locale, says) => {
      await sendTournamentRescheduledEmail(
        "p@example.com",
        {
          recipientName: "Aina",
          tournamentName: "KL Open",
          entries: [
            {
              ...PAID,
              isPayer: false,
              playerName: aboutPlayer ?? "Aina Tan",
              isRecipient: aboutPlayer === null,
            },
          ],
          dates: RESCHEDULE_DATES,
          choiceDeadline: "2027-01-17T04:00:00Z",
          reason: "Hall flooded",
        },
        locale,
      );
      const { html } = mockSend.mock.calls[0][0];
      expect(html).toMatch(says);
      expect(html).toMatch(/<strong>17 Jan 2027[^<]*<\/strong>/);
      expect(html).not.toMatch(/cta-btn|\{\{/);
    },
  );

  it.each([
    ["free", /Your place is kept.*entry was free/],
    ["charged_back", /returned by the bank/],
  ] as const)("offers no refund on a %s entry", async (refund, says) => {
    await sendTournamentRescheduledEmail(
      "p@example.com",
      {
        recipientName: "Aina",
        tournamentName: "KL Open",
        entries: [{ ...PAID, refund }],
        dates: RESCHEDULE_DATES,
        choiceDeadline: "2027-01-17T04:00:00Z",
        reason: "Hall flooded",
      },
      "en",
    );
    const { html } = mockSend.mock.calls[0][0];
    expect(html).toMatch(says);
    expect(html).toContain("View My Tournaments");
    expect(html).not.toMatch(/full refund|Choose|17 Jan|\{\{/);
  });

  it("throws when delivery fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "down" } });
    await expect(
      sendTournamentRescheduledEmail(
        "p@example.com",
        {
          recipientName: "Aina",
          tournamentName: "KL Open",
        entries: [PAID],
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

describe("sendPricingPlanChangedEmail", () => {
  const PARAMS = {
    recipientName: "Aina",
    organizationName: "Chess & <b>Co</b>",
    orgId: "org-1",
    plan: "sports_body" as const,
    terms: { rate: 5, minCents: 200 },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SITE_URL = "https://mychesstour.com";
    const actual = await vi.importActual<typeof import("../template-source")>(
      "../template-source",
    );
    mockLoadTemplate.mockImplementation(actual.loadTemplate);
    mockSend.mockResolvedValue({ error: null });
  });

  const text = (html: string) =>
    html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("names the plan, its commission and what it applies to", async () => {
    await sendPricingPlanChangedEmail("aina@org.test", PARAMS, "en");
    const sent = mockSend.mock.calls[0][0];
    expect(sent.to).toBe("aina@org.test");
    expect(sent.subject).toBe(
      "Chess & <b>Co</b> is now on the Sports body pricing plan",
    );
    expect(sent.html).toContain("Chess &amp; &lt;b&gt;Co&lt;/b&gt;");
    expect(sent.html).toContain(
      "https://mychesstour.com/en/my/organizations/org-1",
    );
    expect(text(sent.html)).toContain(
      "Our commission on each paid entry is now 5%, minimum RM 2.00 per paid entry.",
    );
    expect(text(sent.html)).toContain(
      "This applies only to tournaments you publish from now on.",
    );
    expect(sent.html).not.toMatch(/\{\{/);
  });

  it("is in Malay for a Malay reader, and leaves out a rate it can't load", async () => {
    await sendPricingPlanChangedEmail(
      "aina@org.test",
      { ...PARAMS, terms: null },
      "ms",
    );
    const sent = mockSend.mock.calls[0][0];
    expect(sent.subject).toContain("pelan harga Badan sukan");
    expect(text(sent.html)).toContain("Ini hanya terpakai bagi kejohanan");
    expect(text(sent.html)).toContain("Anda boleh melihat komisen kami");
    expect(sent.html).not.toContain("{{");
  });

  it("throws when delivery fails", async () => {
    mockSend.mockResolvedValue({ error: { message: "quota" } });
    await expect(
      sendPricingPlanChangedEmail("aina@org.test", PARAMS, "en"),
    ).rejects.toThrow(/quota/);
  });
});
