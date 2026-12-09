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

function withHeaders(headers: Record<string, string>): Request {
  return new Request("https://staging.mychesstour.com/api/v1/x", { headers });
}

describe("requestLocale with Accept-Language", () => {
  it("uses the browser's language when nothing is saved", () => {
    expect(
      requestLocale(withHeaders({ "accept-language": "ms-MY,ms;q=0.9" })),
    ).toBe("ms");
  });

  it("takes the highest-ranked supported language", () => {
    expect(
      requestLocale(
        withHeaders({ "accept-language": "fr;q=1, en;q=0.5, ms;q=0.8" }),
      ),
    ).toBe("ms");
  });

  it("ignores a language the browser refuses", () => {
    expect(
      requestLocale(withHeaders({ "accept-language": "ms;q=0, de" })),
    ).toBe("en");
  });

  it("prefers the saved language over the browser's", () => {
    expect(
      requestLocale(
        withHeaders({ cookie: "NEXT_LOCALE=en", "accept-language": "ms" }),
      ),
    ).toBe("en");
  });
});
