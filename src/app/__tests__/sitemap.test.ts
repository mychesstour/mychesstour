import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    order: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  return {
    query,
    from: vi.fn(() => query),
    cacheOptions: [] as unknown[],
  };
});

vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => unknown, _keys: string[], options: unknown) => {
    mocks.cacheOptions.push(options);
    return fn;
  },
}));

vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({ from: mocks.from }),
}));

import sitemap from "../sitemap";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.mychesstour.com");
  mocks.query.order.mockResolvedValue({
    data: [
      {
        slug: "far-future-open",
        status: "published",
        timezone: "Asia/Kuala_Lumpur",
        end_date: "2999-01-01",
        updated_at: "2026-12-01T10:00:00+00:00",
      },
    ],
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sitemap", () => {
  it("reads only published tournaments through the anonymous client", async () => {
    const entries = await sitemap();

    expect(mocks.from).toHaveBeenCalledWith("tournaments");
    expect(mocks.query.eq).toHaveBeenCalledWith("status", "published");
    expect(entries.map((entry) => entry.url)).toContain(
      "https://www.mychesstour.com/en/tournaments/far-future-open",
    );
  });

  it("is cached under the tournaments list tag", () => {
    expect(mocks.cacheOptions).toContainEqual(
      expect.objectContaining({ tags: ["tournaments"] }),
    );
  });

  it("fails rather than serve a sitemap missing every tournament", async () => {
    mocks.query.order.mockResolvedValue({
      data: null,
      error: { message: "boom" },
    });
    await expect(sitemap()).rejects.toThrow("boom");
  });
});
