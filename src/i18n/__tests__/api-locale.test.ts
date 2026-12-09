import { describe, expect, it } from "vitest";
import {
  apiLocale,
  errorText,
  lockMessage,
  withRequestLocale,
} from "../api-locale";

function request(headers: Record<string, string>) {
  return new Request("https://example.com/api/v1/feedback", { headers });
}

const handler = withRequestLocale(async (_request: Request) => ({
  locale: apiLocale(),
  message: errorText("invalidLink"),
}));

describe("withRequestLocale", () => {
  it("answers in Bahasa Malaysia when the language cookie says ms", async () => {
    const result = await handler(request({ cookie: "NEXT_LOCALE=ms" }));
    expect(result.locale).toBe("ms");
    expect(result.message).toBe("Pautan ini tidak sah.");
  });

  it("falls back to the browser's language without a cookie", async () => {
    const result = await handler(
      request({ "accept-language": "ms-MY,ms;q=0.9,en;q=0.8" }),
    );
    expect(result.locale).toBe("ms");
  });

  it("answers in English by default", async () => {
    const result = await handler(request({}));
    expect(result.locale).toBe("en");
    expect(result.message).toBe("This link isn't valid.");
  });

  it("answers in English for a handler called without a request", async () => {
    const noRequest = withRequestLocale(async () => apiLocale());
    expect(await noRequest()).toBe("en");
  });

  it("keeps each request's language apart when they overlap", async () => {
    const slow = withRequestLocale(async (_request: Request) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return apiLocale();
    });
    const [ms, en] = await Promise.all([
      slow(request({ cookie: "NEXT_LOCALE=ms" })),
      slow(request({ cookie: "NEXT_LOCALE=en" })),
    ]);
    expect([ms, en]).toEqual(["ms", "en"]);
  });
});

describe("errorText outside a request", () => {
  it("is English, as cron jobs and admin routes expect", () => {
    expect(apiLocale()).toBe("en");
    expect(lockMessage("cancelled")).toBe(
      "This tournament was cancelled and can no longer be edited.",
    );
    expect(lockMessage("draft")).toBe("");
  });
});
