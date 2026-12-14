import { describe, expect, it } from "vitest";
import { scrubReferrer, scrubUrl } from "../scrub-url";

const SITE = "https://www.mychesstour.com";

describe("scrubUrl", () => {
  it("leaves an ordinary page URL alone", () => {
    expect(scrubUrl(`${SITE}/tournaments/kl-open-2026?tab=prizes`)).toBe(
      `${SITE}/tournaments/kl-open-2026?tab=prizes`,
    );
  });

  it("drops query parameters that are not allowlisted", () => {
    expect(
      scrubUrl(
        `${SITE}/auth/login?redirectTo=%2Fmy&message=bad+password&utm_source=ig`,
      ),
    ).toBe(`${SITE}/auth/login?utm_source=ig`);
  });

  it("drops auth codes and token hashes", () => {
    expect(
      scrubUrl(`${SITE}/auth/update-password?code=abc&token_hash=def`),
    ).toBe(`${SITE}/auth/update-password`);
  });

  it("drops the fragment, where Supabase puts session tokens", () => {
    expect(
      scrubUrl(`${SITE}/auth/update-password#access_token=eyJ&type=recovery`),
    ).toBe(`${SITE}/auth/update-password`);
  });

  it("masks invitation tokens in the path", () => {
    expect(scrubUrl(`${SITE}/invitations/9f8e7d6c5b4a`)).toBe(
      `${SITE}/invitations/:token`,
    );
  });

  it("masks account claim tokens in the path (#720)", () => {
    expect(scrubUrl(`${SITE}/claim/9f8e7d6c5b4a`)).toBe(`${SITE}/claim/:token`);
  });

  it("masks helper invitation tokens in the path", () => {
    expect(scrubUrl(`${SITE}/helper-invitations/9f8e7d6c5b4a`)).toBe(
      `${SITE}/helper-invitations/:token`,
    );
  });

  it.each(["en", "ms"])(
    "masks tokens behind the /%s language prefix (#892)",
    (locale) => {
      expect(scrubUrl(`${SITE}/${locale}/invitations/9f8e7d6c5b4a`)).toBe(
        `${SITE}/${locale}/invitations/:token`,
      );
      expect(scrubUrl(`${SITE}/${locale}/claim/9f8e7d6c5b4a`)).toBe(
        `${SITE}/${locale}/claim/:token`,
      );
      expect(
        scrubUrl(`/${locale}/helper-invitations/9f8e7d6c5b4a?next=%2Fmy`),
      ).toBe(`/${locale}/helper-invitations/:token`);
    },
  );

  it("leaves a path that only looks like a token page alone", () => {
    expect(scrubUrl("/fr/invitations/abc")).toBe("/fr/invitations/abc");
    expect(scrubUrl("/en/my/invitations/abc")).toBe("/en/my/invitations/abc");
  });

  it.each(["invitations", "helper-invitations", "account-claims"])(
    "masks the token in /api/v1/%s routes",
    (segment) => {
      expect(scrubUrl(`/api/v1/${segment}/9f8e7d6c5b4a/accept`)).toBe(
        `/api/v1/${segment}/:token/accept`,
      );
      expect(scrubUrl(`${SITE}/api/v1/${segment}/9f8e7d6c5b4a`)).toBe(
        `${SITE}/api/v1/${segment}/:token`,
      );
    },
  );

  it("drops the query string of another site's URL", () => {
    expect(
      scrubUrl(
        "https://abc.supabase.co/rest/v1/users?select=id&email=eq.a%40b.my",
      ),
    ).toBe("https://abc.supabase.co/rest/v1/users");
  });

  it("scrubs bare paths too", () => {
    expect(scrubUrl("/invitations/9f8e7d6c5b4a")).toBe("/invitations/:token");
    expect(scrubUrl("/?status=open&q=ahmad")).toBe("/?status=open");
    expect(scrubUrl("/my")).toBe("/my");
  });

  it("returns values that are not URLs unchanged", () => {
    expect(scrubUrl("$direct")).toBe("$direct");
    expect(scrubUrl("")).toBe("");
  });
});

describe("scrubReferrer", () => {
  it("scrubs a referrer from this site like any other URL", () => {
    expect(scrubReferrer(`${SITE}/invitations/abc?next=%2Fmy`, SITE)).toBe(
      `${SITE}/invitations/:token`,
    );
  });

  it("cuts a referrer from another site down to its origin", () => {
    expect(
      scrubReferrer("https://gate.chip-in.asia/p/0d1e2f3a/?lang=en", SITE),
    ).toBe("https://gate.chip-in.asia/");
  });

  it("leaves $direct alone", () => {
    expect(scrubReferrer("$direct", SITE)).toBe("$direct");
  });
});
