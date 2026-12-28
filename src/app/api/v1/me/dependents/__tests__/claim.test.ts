import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DependentView } from "@/services/guardianship/dependents";

const {
  mockStart,
  mockCancel,
  mockFrom,
  mockGetClaims,
  mockGetDependent,
  mockSendClaim,
} = vi.hoisted(() => {
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq"]) builder[m] = vi.fn(() => builder);
  builder.maybeSingle = vi.fn().mockResolvedValue({
    data: { first_name: "Gwen", last_name: "Guardian" },
    error: null,
  });
  return {
    mockStart: vi.fn(),
    mockCancel: vi.fn(),
    mockFrom: vi.fn(() => builder),
    mockGetClaims: vi.fn(),
    mockGetDependent: vi.fn(),
    mockSendClaim: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/guardianship/account-claims", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/guardianship/account-claims")
  >()),
  startAccountHandover: mockStart,
  cancelAccountHandover: mockCancel,
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: mockFrom,
    auth: { getClaims: mockGetClaims },
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ getAll: () => [], set: vi.fn() }),
}));
vi.mock("@/services/guardianship/dependents", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/guardianship/dependents")
  >()),
  getDependent: mockGetDependent,
}));
vi.mock("@/services/email/email", () => ({
  sendAccountClaimEmail: mockSendClaim,
}));

import { DELETE, POST } from "../[id]/claim/route";
import { appIdFor } from "@/test/identity";
import { hitWindow } from "@/services/rate-limit/window";
import { hashInvitationToken } from "@/services/organizations/invitations";

const AUTH_SUB = "bbbbbbbb-0000-0000-0000-000000000001";
const GUARDIAN = appIdFor(AUTH_SUB);
const ADULT_ID = "cccccccc-0000-0000-0000-000000000002";
const URL = `http://localhost/api/v1/me/dependents/${ADULT_ID}/claim`;

function view(overrides: Partial<DependentView> = {}): DependentView {
  return {
    id: ADULT_ID,
    guardianship_id: "dddddddd-0000-0000-0000-000000000001",
    first_name: "Ada",
    last_name: "Adult",
    has_account: false,
    contact_email: null,
    relationship: "carer",
    basis: "authorised",
    authorisation_method: "guardian_attestation",
    created_at: "2026-11-24T00:00:00Z",
    date_of_birth: "1990-01-01",
    gender: null,
    nationality: null,
    id_type: null,
    id_last4: null,
    fide_id: null,
    fide_rating_verified: false,
    national_rating_id: null,
    national_rating_verified: false,
    title: null,
    national_rating: null,
    oku_status: "none",
    oku_review_note: null,
    oku_prize_consent: false,
    ...overrides,
  };
}

const params = { params: Promise.resolve({ id: ADULT_ID }) };
const start = (body: unknown) =>
  POST(
    new NextRequest(URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    params,
  );
const cancel = () => DELETE(new NextRequest(URL, { method: "DELETE" }), params);

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: AUTH_SUB, email: "g@example.com" } },
    error: null,
  });
  mockGetDependent.mockResolvedValue({ ok: true, data: view() });
  mockStart.mockResolvedValue({
    data: {
      target_email: "ada@example.com",
      expires_at: "2026-11-27T12:00:00Z",
    },
    error: null,
  });
  mockCancel.mockResolvedValue({ data: true, error: null });
  mockSendClaim.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/me/dependents/[id]/claim", () => {
  it("starts a handover and emails the player a link whose token isn't stored", async () => {
    const res = await start({ target_email: " Ada@Example.com " });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      data: {
        target_email: "ada@example.com",
        expires_at: "2026-11-27T12:00:00Z",
        email_sent: true,
      },
    });
    const args = mockStart.mock.calls[0][0];
    expect(args).toMatchObject({
      guardianId: GUARDIAN,
      targetEmail: "ada@example.com",
    });
    expect(args.dependentId).toBe(ADULT_ID);
    const sent = mockSendClaim.mock.calls[0];
    expect(sent[0]).toBe("ada@example.com");
    expect(sent[1]).toMatchObject({
      playerName: "Ada",
      guardianName: "Gwen Guardian",
    });
    const token = (sent[1].claimUrl as string).split("/claim/")[1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(args.tokenHash).toBe(hashInvitationToken(token));
  });

  it("still reports the claim when the email doesn't go out", async () => {
    mockSendClaim.mockRejectedValue(new Error("resend down"));
    const res = await start({ target_email: "ada@example.com" });
    expect(res.status).toBe(201);
    expect((await res.json()).data.email_sent).toBe(false);
  });

  it("sends a taken address to support instead of merging", async () => {
    mockStart.mockResolvedValue({
      data: null,
      error: { message: "EMAIL_TAKEN: an account already uses this email" },
    });
    const res = await start({ target_email: "ada@example.com" });

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error.code).toBe("EMAIL_TAKEN");
    expect(json.error.message).toMatch(/contact support@mychesstour\.com/);
    expect(mockSendClaim).not.toHaveBeenCalled();
  });

  it("refuses a minor", async () => {
    mockStart.mockResolvedValue({
      data: null,
      error: { message: "UNDER_18: a player must be 18 or over" },
    });
    expect((await start({ target_email: "kid@example.com" })).status).toBe(422);
  });

  it("refuses an invalid address before calling the database", async () => {
    const res = await start({ target_email: "not-an-email" });
    expect(res.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it("404s for anyone who isn't the active guardian", async () => {
    mockGetDependent.mockResolvedValue({ ok: true, data: null });
    const res = await start({ target_email: "ada@example.com" });
    expect(res.status).toBe(404);
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockSendClaim).not.toHaveBeenCalled();
  });

  it("is rate limited", async () => {
    vi.mocked(hitWindow).mockResolvedValueOnce(60);
    const res = await start({ target_email: "ada@example.com" });
    expect(res.status).toBe(429);
    expect(mockStart).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/v1/me/dependents/[id]/claim", () => {
  it("cancels the pending handover", async () => {
    const res = await cancel();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { cancelled: true } });
    expect(mockCancel).toHaveBeenCalledWith(ADULT_ID);
  });

  it("404s for anyone who isn't the active guardian", async () => {
    mockGetDependent.mockResolvedValue({ ok: true, data: null });
    expect((await cancel()).status).toBe(404);
    expect(mockCancel).not.toHaveBeenCalled();
  });
});
