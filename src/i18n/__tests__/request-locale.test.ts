import { describe, expect, it } from "vitest";
import { requestLocale } from "../request-locale";

function withCookie(cookie?: string): Request {
  return new Request("https://staging.mychesstour.com/api/v1/x", {
    headers: cookie ? { cookie } : {},
  });
}

describe("requestLocale", () => {
  it("reads the saved language", () => {
    expect(requestLocale(withCookie("a=1; NEXT_LOCALE=ms; b=2"))).toBe("ms");
  });

  it("falls back to English with no saved language", () => {
    expect(requestLocale(withCookie())).toBe("en");
  });

  it("ignores an unsupported saved language", () => {
    expect(requestLocale(withCookie("NEXT_LOCALE=fr"))).toBe("en");
  });
});
