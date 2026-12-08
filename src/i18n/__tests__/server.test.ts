import { describe, expect, it, vi } from "vitest";

vi.unmock("@/i18n/server");

const mockGetLocale = vi.hoisted(() => vi.fn());
vi.mock("next-intl/server", () => ({ getLocale: mockGetLocale }));

import { currentLocale, localePath } from "../server";

describe("server locale helpers", () => {
  it("prefixes a path with the request's language", async () => {
    mockGetLocale.mockResolvedValue("ms");
    expect(await localePath("/auth/login")).toBe("/ms/auth/login");
  });

  it("leaves admin paths alone", async () => {
    mockGetLocale.mockResolvedValue("ms");
    expect(await localePath("/admin/dashboard")).toBe("/admin/dashboard");
  });

  it("falls back to English for an unexpected locale", async () => {
    mockGetLocale.mockResolvedValue("fr");
    expect(await currentLocale()).toBe("en");
  });
});
