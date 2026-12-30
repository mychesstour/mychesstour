import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

import Footer from "../Footer";

describe("Footer", () => {
  it("renders a footer element", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("<footer");
  });

  it("hides itself on a page marked data-no-footer, such as the 404 page", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("[body:has([data-no-footer])_&amp;]:hidden");
  });

  it("renders the brand name", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("MY Chess Tour");
  });

  it("renders the SSM registration number", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("SSM No: 202603137384</p>");
  });

  it("renders the tagline instead of the old one", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("Malaysia&#x27;s finest chess tournament hub.");
    expect(html).not.toContain("premier competitive chess circuit");
  });

  it("puts the registration number below the copyright notice, in italics", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toMatch(
      /class="[^"]*italic[^"]*"><p>© [\d-]+ Abstrct Strat Ventures\. All rights reserved\.<\/p><p>SSM No: 202603137384/,
    );
  });

  it("renders the Terms and Conditions link", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain('href="/terms"');
    expect(html).toContain("Terms and Conditions");
  });

  it("renders the Privacy Policy link", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain('href="/privacy"');
    expect(html).toContain("Privacy Policy");
  });

  it("renders the Organizer Agreement link", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain('href="/organizer-agreement"');
    expect(html).toContain("Organizer Agreement");
  });

  it("renders the Full changelog link", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain('href="/changelogs"');
    expect(html).toContain("Full changelog</a>");
  });

  it("renders the Facebook social link", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("facebook.com/mychesstour");
    expect(html).toContain("Facebook");
  });

  it("renders the Instagram social link", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain(
      'href="https://www.instagram.com/mychesstour_official"',
    );
    expect(html).toContain("Instagram");
  });

  it("renders the LinkedIn social link", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("linkedin.com/company/mychesstour");
    expect(html).toContain("LinkedIn");
  });

  it("does not render old navigation links", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).not.toContain('href="/tournaments"');
    expect(html).not.toContain('href="/organizations/apply"');
    expect(html).not.toContain('href="/auth/login"');
    expect(html).not.toContain('href="/auth/signup"');
  });

  it("renders a copyright notice", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("Abstrct Strat Ventures. All rights reserved.");
  });

  it.each([
    ["2026-12-30", "© 2026 Abstrct"],
    ["2027-06-15", "© 2026-2027 Abstrct"],
    ["2030-06-15", "© 2026-2030 Abstrct"],
  ])("on %s shows the copyright years as %s", (today, expected) => {
    vi.useFakeTimers({ now: new Date(today) });
    try {
      expect(renderToStaticMarkup(<Footer />)).toContain(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the language switcher to the navbar", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).not.toContain("Bahasa Malaysia");
  });

  it("applies footer-link class to nav links", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("footer-link");
  });

  it("opens social links in a new tab", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  describe("release version", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("shows the release version", () => {
      vi.stubEnv("APP_VERSION", "v0.10.0-alpha");
      vi.stubEnv("APP_COMMIT", "");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).toContain("v0.10.0-alpha</a>");
    });

    it("appends the short commit outside production", () => {
      vi.stubEnv("APP_VERSION", "v0.10.0-alpha");
      vi.stubEnv("APP_COMMIT", "2579032");
      vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "staging");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).toContain("v0.10.0-alpha · 2579032");
    });

    it("shows the version only in production", () => {
      vi.stubEnv("APP_VERSION", "v0.10.0-alpha");
      vi.stubEnv("APP_COMMIT", "2579032");
      vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).toContain("v0.10.0-alpha</a>");
      expect(html).not.toContain("2579032");
    });

    it("links the version to its changelog entry", () => {
      vi.stubEnv("APP_VERSION", "v0.10.0-alpha");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).toContain('href="/changelogs#v0.10.0-alpha"');
    });

    it("links a non-release version to the changelog page", () => {
      vi.stubEnv("APP_VERSION", "dev");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).toMatch(/href="\/changelogs"[^>]*>dev<\/a>/);
      expect(html).not.toContain('href="/changelogs#');
    });

    it("puts the version below the registration number", () => {
      vi.stubEnv("APP_VERSION", "v0.10.0-alpha");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).toMatch(
        /202603137384<\/p><\/div><p[^>]*><a href="\/changelogs#v0\.10\.0-alpha"/,
      );
    });

    it("puts the Full changelog link next to the version, after a pipe", () => {
      vi.stubEnv("APP_VERSION", "v0.10.0-alpha");
      vi.stubEnv("APP_COMMIT", "");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).toMatch(
        /v0\.10\.0-alpha<\/a><span aria-hidden="true">\|<\/span><a href="\/changelogs"[^>]*>Full changelog<\/a>/,
      );
    });

    it("shows only the Full changelog link when no version was inlined", () => {
      vi.stubEnv("APP_VERSION", "");
      vi.stubEnv("APP_COMMIT", "2579032");
      const html = renderToStaticMarkup(<Footer />);
      expect(html).not.toContain("2579032");
      expect(html).toContain("Full changelog</a>");
      expect(html).not.toContain('<span aria-hidden="true">|</span>');
    });
  });
});
