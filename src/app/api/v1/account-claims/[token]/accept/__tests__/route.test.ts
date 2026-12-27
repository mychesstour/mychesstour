import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AccountClaimView } from "@/services/guardianship/account-claims";

const { mockRpc, mockComplete, mockGetClaim } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockComplete: vi.fn(),
  mockGetClaim: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));
vi.mock("@/services/guardianship/account-claims", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/guardianship/account-claims")
  >()),
  getAccountClaimByToken: mockGetClaim,
  completeAccountHandover: mockComplete,
}));

import { POST } from "../route";
import { hitWindow } from "@/services/rate-limit/window";

const TOKEN = "t".repeat(43);
const GOOD_PASSWORD = "Password1!";

function claim(overrides: Partial<AccountClaimView> = {}): AccountClaimView {
  return {
    id: 7,
    dependentPlayerId: "d-1",
    tokenHash: "h".repeat(64),
    state: "pending",
    targetEmail: "ada@example.com",
    expiresAt: "2026-11-27T12:00:00Z",
    playerFirstName: "Ada",
    playerLastName: "Adult",
    guardianName: "Gwen Guardian",
    ...overrides,
  };
}

const accept = (body: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/v1/account-claims/${TOKEN}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ token: TOKEN }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaim.mockResolvedValue(claim());
  mockRpc.mockResolvedValue({ data: false, error: null });
  mockComplete.mockResolvedValue({ data: { userId: "auth-1" }, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/account-claims/[token]/accept", () => {
  it("hands the record over on the claim's own address", async () => {
    const res = await accept({ password: GOOD_PASSWORD, accept_terms: true });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { email: "ada@example.com" } });
    expect(mockGetClaim).toHaveBeenCalledWith(TOKEN);
    expect(mockRpc).toHaveBeenCalledWith("email_registered", {
      p_email: "ada@example.com",
    });
    expect(mockComplete).toHaveBeenCalledWith({
      claim: claim(),
      password: GOOD_PASSWORD,
      locale: "en",
    });
  });

  it("ignores any address in the request", async () => {
    await accept({
      password: GOOD_PASSWORD,
      accept_terms: true,
      email: "attacker@example.com",
    });
    expect(mockComplete.mock.calls[0][0].claim.targetEmail).toBe(
      "ada@example.com",
    );
  });

  it.each([
    ["expired", 410],
    ["accepted", 410],
    ["closed", 410],
  ] as const)("refuses a %s claim", async (state, status) => {
    mockGetClaim.mockResolvedValue(claim({ state }));
    const res = await accept({ password: GOOD_PASSWORD, accept_terms: true });
    expect(res.status).toBe(status);
    expect((await res.json()).error.code).toBe("CLAIM_CLOSED");
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it("404s for an unknown link", async () => {
    mockGetClaim.mockResolvedValue(null);
    expect(
      (await accept({ password: GOOD_PASSWORD, accept_terms: true })).status,
    ).toBe(404);
  });

  it("needs the Terms accepted and a strong password", async () => {
    expect((await accept({ password: GOOD_PASSWORD })).status).toBe(400);
    expect(
      (await accept({ password: "weak", accept_terms: true })).status,
    ).toBe(400);
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it("refuses, and sends to support, when the address already has an account", async () => {
    mockRpc.mockResolvedValue({ data: true, error: null });
    const res = await accept({ password: GOOD_PASSWORD, accept_terms: true });

    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(
      /contact support@mychesstour\.com/,
    );
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it("maps Auth's own duplicate-address refusal the same way", async () => {
    mockComplete.mockResolvedValue({
      data: null,
      error: { code: "email_exists", message: "already registered" },
    });
    const res = await accept({ password: GOOD_PASSWORD, accept_terms: true });
    expect(res.status).toBe(409);
  });

  it("reports a link step refusal as a closed link", async () => {
    mockComplete.mockResolvedValue({
      data: null,
      error: {
        message: "CLAIM_INVALID: no longer valid",
      },
    });
    const res = await accept({ password: GOOD_PASSWORD, accept_terms: true });
    expect(res.status).toBe(410);
  });

  it("500s on an unexpected error without leaking it", async () => {
    mockComplete.mockResolvedValue({
      data: null,
      error: { message: "Database error saving new user" },
    });
    const res = await accept({ password: GOOD_PASSWORD, accept_terms: true });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("Database error");
  });

  it("is rate limited per IP", async () => {
    vi.mocked(hitWindow).mockResolvedValueOnce(60);
    const res = await accept({ password: GOOD_PASSWORD, accept_terms: true });
    expect(res.status).toBe(429);
    expect(mockGetClaim).not.toHaveBeenCalled();
  });
});
