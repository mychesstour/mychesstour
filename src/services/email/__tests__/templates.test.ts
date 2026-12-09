import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { LOCALES } from "@/i18n/locales";

const TEMPLATES_DIR = path.join(process.cwd(), "src/services/email/templates");

const ENGLISH_ONLY = [
  "admin-payout-alert.html",
  "change-email-address.html",
  "invite-user.html",
  "magic-link.html",
  "reauthentication.html",
];

function list(locale: string): string[] {
  return fs
    .readdirSync(path.join(TEMPLATES_DIR, locale))
    .filter((name) => name.endsWith(".html"))
    .sort();
}

const templates = LOCALES.flatMap((locale) =>
  list(locale).map((name) => `${locale}/${name}`),
);

function read(name: string): string {
  return fs.readFileSync(path.join(TEMPLATES_DIR, name), "utf-8");
}

function placeholders(html: string): string[] {
  return [...new Set(html.match(/\{\{\w+\}\}/g) ?? [])].sort();
}

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("email templates", () => {
  it("finds the templates", () => {
    expect(templates.length).toBeGreaterThan(0);
  });

  it("has a Malay version of every template the app sends", () => {
    expect(list("ms")).toEqual(
      list("en").filter((name) => !ENGLISH_ONLY.includes(name)),
    );
  });

  describe.each(list("ms"))("ms/%s", (name) => {
    it("fills the same placeholders as the English version", () => {
      expect(placeholders(read(`ms/${name}`))).toEqual(
        placeholders(read(`en/${name}`)),
      );
    });

    it("is marked as Malay", () => {
      expect(read(`ms/${name}`)).toContain('<html lang="ms">');
    });
  });

  describe.each(templates)("%s", (name) => {
    const html = read(name);

    it("is a complete document", () => {
      expect(html.trimEnd()).toMatch(/<\/html>$/);
      expect(html).toContain("</body>");
    });

    it("has a footer", () => {
      expect(html).toContain("<!-- Footer -->");
    });

    it("closes every div it opens", () => {
      expect(count(html, "</div>")).toBe(count(html, "<div"));
    });

    it("has no dead or misspelled site links", () => {
      expect(html).not.toContain('href="#"');
      expect(html).not.toContain("mychessstour");
    });

    it("gives the support address in the footer", () => {
      const footer = html.slice(html.indexOf("<!-- Footer -->"));
      expect(footer).toContain(`href="mailto:${SUPPORT_EMAIL}"`);
    });

    it("names only the shared support address", () => {
      const addresses = html.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [];
      for (const address of addresses) {
        expect(address).toBe(SUPPORT_EMAIL);
      }
    });
  });

  it.each([
    ["payout-request-rejected.html", "{{rejectionReason}}"],
    ["tournament-cancellation-rejected.html", "{{rejectionReason}}"],
    ["bank-account-verification-failed.html", "{{rejectionReason}}"],
    ["beneficiary-nomination.html", "{{dashboardUrl}}"],
    ["organizer-application-rejected.html", "{{rejectionReason}}"],
    ["oku-rejected.html", "{{rejectionReason}}"],
    ["registration-confirmed.html", "{{feePaid}}"],
    ["nomination-accepted.html", "{{nomineeName}}"],
    ["nomination-declined.html", "{{nomineeName}}"],
    ["prize-funding-request.html", "{{checkoutUrl}}"],
    ["prize-funding-request.html", "{{amount}}"],
    ["tournament-listed.html", "{{ctaUrl}}"],
    ["commission-change.html", "{{headline}}"],
    ["commission-change.html", "{{currentRate}}"],
    ["commission-change.html", "{{newRate}}"],
    ["commission-change.html", "{{effectiveDate}}"],
    ["commission-change.html", "{{effectiveWhen}}"],
    ["commission-change.html", "{{noticeLine}}"],
    ["commission-change-cancelled.html", "{{currentRate}}"],
    ["commission-change-cancelled.html", "{{newRate}}"],
    ["commission-change-cancelled.html", "{{effectiveDate}}"],
    ["refund-completed.html", "{{amount}}"],
    ["refund-completed.html", "{{paymentMethod}}"],
    ["refund-failed.html", "{{lead}}"],
    ["tournament-cancellation.html", "{{lead}}"],
    ["tournament-cancellation.html", "{{footerReason}}"],
    ["tournament-cancellation.html", "{{recipientName}}"],
    ["refund-failed.html", "{{footerReason}}"],
    ["refund-completed.html", "{{lead}}"],
    ["refund-completed.html", "{{footerReason}}"],
    ["registration-confirmed.html", "{{lead}}"],
    ["registration-confirmed.html", "{{footerReason}}"],
    ["registration-confirmed.html", "{{recipientName}}"],
    ["prize-awarded.html", "{{lead}}"],
    ["prize-awarded.html", "{{footerReason}}"],
    ["prize-paid.html", "{{lead}}"],
    ["prize-paid.html", "{{footerReason}}"],
    ["oku-verified.html", "{{lead}}"],
    ["oku-verified.html", "{{footerReason}}"],
    ["oku-rejected.html", "{{lead}}"],
    ["oku-rejected.html", "{{retryLine}}"],
    ["oku-rejected.html", "{{ctaUrl}}"],
    ["oku-rejected.html", "{{ctaLabel}}"],
    ["oku-rejected.html", "{{footerReason}}"],
    ["refund-failed.html", "{{paymentMethod}}"],
    ["member-invitation.html", "{{invitationUrl}}"],
    ["member-invitation.html", "{{organizationName}}"],
    ["member-invitation.html", "{{recipientName}}"],
    ["invitation-accepted.html", "{{inviteeName}}"],
    ["invitation-accepted.html", "{{membersUrl}}"],
    ["invitation-declined.html", "{{inviteeName}}"],
    ["invitation-declined.html", "{{membersUrl}}"],
    ["helper-invitation.html", "{{invitationUrl}}"],
    ["account-claim.html", "{{claimUrl}}"],
    ["account-claim.html", "{{guardianName}}"],
    ["account-claim.html", "{{playerName}}"],
    ["helper-invitation.html", "{{playerName}}"],
    ["helper-invitation.html", "{{relationshipLabel}}"],
    ["reset-password.html", "{{siteUrl}}"],
    ["verification.html", "{{siteUrl}}"],
    ["verification.html", "{{code}}"],
  ])("%s renders %s", (name, placeholder) => {
    expect(read(`en/${name}`)).toContain(placeholder);
  });
});
