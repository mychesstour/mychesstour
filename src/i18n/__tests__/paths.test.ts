import { describe, expect, it } from "vitest";
import { isUnlocalizedPath, localizePath, splitLocale } from "../paths";

describe("localizePath", () => {
  it.each([
    ["/", "en", "/en"],
    ["/", "ms", "/ms"],
    ["/privacy", "ms", "/ms/privacy"],
    ["/tournaments/kl-open/register", "en", "/en/tournaments/kl-open/register"],
    ["/?status=open", "ms", "/ms?status=open"],
    ["/#top", "en", "/en#top"],
    ["/auth/login?redirectTo=/my", "ms", "/ms/auth/login?redirectTo=/my"],
  ] as const)("puts %s under the %s prefix", (path, locale, expected) => {
    expect(localizePath(path, locale)).toBe(expected);
  });

  it.each(["/admin", "/admin/payouts", "/api/v1/auth/callback?next=/en"])(
    "leaves %s unprefixed",
    (path) => {
      expect(localizePath(path, "ms")).toBe(path);
    },
  );

  it("doesn't prefix a path twice", () => {
    expect(localizePath("/ms/privacy", "en")).toBe("/ms/privacy");
  });

  it.each(["https://chip-in.asia/pay", "//evil.example", "mailto:hi@x.my"])(
    "leaves %s alone",
    (href) => {
      expect(localizePath(href, "en")).toBe(href);
    },
  );

  it("treats a word that only starts like admin as a page", () => {
    expect(localizePath("/administration", "en")).toBe("/en/administration");
  });
});

describe("splitLocale", () => {
  it.each([
    ["/ms", "ms", "/"],
    ["/en/", "en", "/"],
    ["/ms/my/organizations", "ms", "/my/organizations"],
  ] as const)("reads %s as %s + %s", (pathname, locale, path) => {
    expect(splitLocale(pathname)).toEqual({ locale, path });
  });

  it.each(["/", "/privacy", "/fr/privacy", "/english"])(
    "finds no locale in %s",
    (pathname) => {
      expect(splitLocale(pathname)).toEqual({ locale: null, path: pathname });
    },
  );
});

describe("isUnlocalizedPath", () => {
  it.each([
    ["/admin", true],
    ["/admin/oku/123", true],
    ["/api/v1/profile", true],
    ["/admin?tab=1", true],
    ["/administration", false],
    ["/apis", false],
    ["/en/admin", false],
    ["/", false],
  ])("%s → %s", (path, expected) => {
    expect(isUnlocalizedPath(path)).toBe(expected);
  });
});
