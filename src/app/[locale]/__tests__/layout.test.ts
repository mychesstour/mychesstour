import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGet = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  headers: vi.fn().mockResolvedValue({ get: mockGet }),
}));

// next/font/google is a Next.js build-time feature that cannot run in vitest's
// Node environment — stub it so layout.tsx can be imported.
vi.mock("next/font/google", () => ({
  Cinzel: () => ({ variable: "--font-cinzel" }),
  Lato: () => ({ variable: "--font-lato" }),
}));

// Avoid pulling the server-only auth/admin chain into this metadata-only test.
vi.mock("@/services/supabase/permission", () => ({
  getNavUser: vi.fn().mockResolvedValue(null),
}));

import { generateMetadata } from "../layout";

const EN = { params: Promise.resolve({ locale: "en" }) };

describe("generateMetadata", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it("returns noindex on any deploy that isn't production (#653)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "staging");
    mockGet.mockReturnValue(
      "deploy-preview-12--staging-mychesstour.netlify.app",
    );
    const meta = await generateMetadata(EN);
    expect(meta.robots).toEqual({ index: false, follow: false });
  });

  it.each([["admin.mychessour.com"], ["staging.mychessour.com"]])(
    "returns noindex for %s",
    async (host) => {
      mockGet.mockReturnValue(host);
      const meta = await generateMetadata(EN);
      expect(meta.robots).toEqual({ index: false, follow: false });
    },
  );

  it.each([["mychessour.com"], ["www.mychessour.com"]])(
    "returns index:true for %s",
    async (host) => {
      vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
      mockGet.mockReturnValue(host);
      const meta = await generateMetadata(EN);
      expect(meta.robots).toEqual({ index: true, follow: true });
    },
  );

  it("returns index:true when host header is absent", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
    mockGet.mockReturnValue(null);
    const meta = await generateMetadata(EN);
    expect(meta.robots).toEqual({ index: true, follow: true });
  });

  it("returns the exact title", async () => {
    mockGet.mockReturnValue("example.com");
    const meta = await generateMetadata(EN);
    expect(meta.title).toEqual({
      default: "MY Chess Tour",
      template: "%s | MY Chess Tour",
    });
  });

  it("returns the exact description", async () => {
    mockGet.mockReturnValue("example.com");
    const meta = await generateMetadata(EN);
    expect(meta.description).toBe(
      "Find and register for chess tournaments across Malaysia. Pay online with FPX or DuitNow QR.",
    );
  });

  it("has no Coming Soon or waitlist copy", async () => {
    mockGet.mockReturnValue("example.com");
    const meta = JSON.stringify(await generateMetadata(EN));
    expect(meta).not.toMatch(/coming soon|waitlist/i);
  });

  it("includes the svg icon path", async () => {
    mockGet.mockReturnValue("example.com");
    const meta = await generateMetadata(EN);
    expect((meta.icons as { icon: string }).icon).toBe(
      "/mct-logo-square-light.svg",
    );
  });

  it("tells link previews which language the page is in", async () => {
    mockGet.mockReturnValue("example.com");
    const meta = await generateMetadata({
      params: Promise.resolve({ locale: "ms" }),
    });
    expect(meta.openGraph).toMatchObject({ locale: "ms_MY" });
  });

  describe("in pre-launch mode (#822)", () => {
    beforeEach(() => vi.stubEnv("PRE_LAUNCH", "true"));
    afterEach(() => vi.unstubAllEnvs());

    it("titles and describes the coming-soon page", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
      mockGet.mockReturnValue("www.mychesstour.com");
      const meta = await generateMetadata(EN);
      expect(meta.title).toEqual({
        default: "MY Chess Tour — Coming Soon",
        template: "%s | MY Chess Tour",
      });
      expect(meta.description).toBe(
        "Malaysia's finest chess tournament hub. Join the waitlist.",
      );
      expect(meta.openGraph).toMatchObject({
        title: "MY Chess Tour — Coming Soon",
      });
      expect(meta.twitter).toMatchObject({
        title: "MY Chess Tour — Coming Soon",
      });
      expect(meta.robots).toEqual({ index: true, follow: true });
    });
  });
});
