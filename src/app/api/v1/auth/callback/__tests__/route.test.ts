import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

const mocks = vi.hoisted(() => ({
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  redirect: vi.fn(),
  sendDeletionEmails: vi.fn(),
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(() =>
    Promise.resolve({
      auth: {
        exchangeCodeForSession: mocks.exchangeCodeForSession,
        verifyOtp: mocks.verifyOtp,
      },
    }),
  ),
}));

vi.mock("@/services/accounts/notify", () => ({
  sendAccountDeletionEmails: mocks.sendDeletionEmails,
}));

vi.mock("next/server", async () => ({
  after: (await import("@/test/after")).after,
  NextResponse: { redirect: mocks.redirect },
}));

import { GET } from "../route";

function makeRequest(
  path: string,
  headers: Record<string, string> = {},
): Request {
  return new Request(`https://mychessstour.com${path}`, { headers });
}

const SIGNED_IN = { data: { user: { id: "u-1" } }, error: null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redirect.mockReturnValue(new Response());
  mocks.exchangeCodeForSession.mockResolvedValue(SIGNED_IN);
  mocks.verifyOtp.mockResolvedValue(SIGNED_IN);
});

describe("GET /api/v1/auth/callback", () => {
  it.each(["token_hash=abc&type=recovery", "code=abc"])(
    "sends a waiting deletion email after signing in with %s",
    async (query) => {
      await GET(makeRequest(`/api/v1/auth/callback?${query}`));
      await runAfterCallbacks();
      expect(mocks.sendDeletionEmails).toHaveBeenCalledWith("u-1");
    },
  );

  it("redirects to error page when no code is present", async () => {
    await GET(makeRequest("/api/v1/auth/callback"));

    expect(mocks.redirect).toHaveBeenCalledWith(
      expect.stringContaining("/en/auth/forgot-password?error=invalid_link"),
    );
  });

  it("sends an invalid link back to the reset page in the saved language (#892)", async () => {
    await GET(
      makeRequest("/api/v1/auth/callback", { cookie: "NEXT_LOCALE=ms" }),
    );

    expect(mocks.redirect).toHaveBeenCalledWith(
      "https://mychessstour.com/ms/auth/forgot-password?error=invalid_link",
    );
  });

  it("calls exchangeCodeForSession with the code", async () => {
    await GET(makeRequest("/api/v1/auth/callback?code=abc123"));

    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith("abc123");
  });

  it("redirects to next param on successful session exchange", async () => {
    await GET(
      makeRequest(
        "/api/v1/auth/callback?code=abc123&next=/auth/update-password",
      ),
    );

    expect(mocks.redirect).toHaveBeenCalledWith(
      expect.stringContaining("/auth/update-password"),
    );
  });

  it("redirects to / when next param is absent (default)", async () => {
    await GET(makeRequest("/api/v1/auth/callback?code=abc123"));

    expect(mocks.redirect).toHaveBeenCalledWith("https://mychessstour.com/");
  });

  it("redirects to error page when exchange fails", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({
      error: { message: "Invalid code" },
    });

    await GET(makeRequest("/api/v1/auth/callback?code=badcode"));

    expect(mocks.redirect).toHaveBeenCalledWith(
      expect.stringContaining("/en/auth/forgot-password?error=invalid_link"),
    );
  });

  it("calls verifyOtp when token_hash and type are present", async () => {
    await GET(
      makeRequest("/api/v1/auth/callback?token_hash=hash123&type=email"),
    );

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: "hash123",
      type: "email",
    });
  });

  it("redirects to next param after successful verifyOtp", async () => {
    await GET(
      makeRequest(
        "/api/v1/auth/callback?token_hash=hash123&type=email&next=/auth/update-password",
      ),
    );

    expect(mocks.redirect).toHaveBeenCalledWith(
      expect.stringContaining("/auth/update-password"),
    );
  });

  it("redirects to error page when verifyOtp fails", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: { message: "Invalid token" } });

    await GET(
      makeRequest("/api/v1/auth/callback?token_hash=badhash&type=email"),
    );

    expect(mocks.redirect).toHaveBeenCalledWith(
      expect.stringContaining("/en/auth/forgot-password?error=invalid_link"),
    );
  });
});
