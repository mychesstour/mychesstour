import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockClaims, mockLimit, mockRequestClaim, mockAlertAdmins, player } =
  vi.hoisted(() => ({
    mockAlertAdmins: vi.fn(),
    mockClaims: vi.fn(),
    mockLimit: vi.fn(),
    mockRequestClaim: vi.fn(),
    player: { data: null as unknown, error: null as unknown },
  }));

vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockClaims,
}));
vi.mock("@/services/rate-limit/limiter", () => ({
  enforceRateLimit: mockLimit,
}));
vi.mock("@/services/profile-claims/claims", () => ({
  requestProfileClaim: mockRequestClaim,
}));
vi.mock("@/services/profile-claims/notify", () => ({
  notifyAdminsOfProfileClaim: mockAlertAdmins,
}));
vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => player }) }),
    }),
  }),
}));

import { runAfterCallbacks } from "@/test/after";
import { POST } from "../route";

const BODY = {
  first_name: " Ada ",
  last_name: "Tan",
  id_type: "nric",
  id_number: "900101-14-5678",
};

const post = (body: unknown) =>
  POST(
    new NextRequest("http://localhost/api/v1/me/profile-claims", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("IDENTITY_HASH_KEY", "test-key");
  mockClaims.mockResolvedValue({ id: "user-1" });
  mockLimit.mockResolvedValue(null);
  mockRequestClaim.mockResolvedValue({ requestId: null, error: null });
  player.data = { player_details: { date_of_birth: "1990-01-01" } };
  player.error = null;
});

describe("POST /api/v1/me/profile-claims", () => {
  it("sends the hashed document and answers only that it was received", async () => {
    const res = await post(BODY);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ data: { received: true } });
    expect(mockRequestClaim).toHaveBeenCalledWith({
      userId: "user-1",
      firstName: "Ada",
      lastName: "Tan",
      identity: {
        id_type: "nric",
        id_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        id_last4: "5678",
      },
    });
  });

  it("emails the admins after answering, and answers the same when nothing matched", async () => {
    const unmatched = await post(BODY);
    await runAfterCallbacks();
    expect(mockAlertAdmins).not.toHaveBeenCalled();

    mockRequestClaim.mockResolvedValue({ requestId: "claim-1", error: null });
    const matched = await post(BODY);
    expect(mockAlertAdmins).not.toHaveBeenCalled();
    expect(matched.status).toBe(unmatched.status);
    expect(await matched.text()).toBe(await unmatched.text());
    await runAfterCallbacks();
    expect(mockAlertAdmins.mock.calls).toEqual([["claim-1"]]);
  });

  it("hashes a passport with the country in the form", async () => {
    const passport = { ...BODY, id_type: "passport", id_number: "A1234567" };
    await post({ ...passport, nationality: "SG" });
    await post({ ...passport, nationality: "ID" });
    const [first, second] = mockRequestClaim.mock.calls.map(
      ([params]) => params.identity.id_hash,
    );
    expect(first).not.toBe(second);
    expect((await post(passport)).status).toBe(400);
  });

  it.each([
    ["no first name", { ...BODY, first_name: " " }],
    ["no last name", { ...BODY, last_name: undefined }],
    ["no document", { ...BODY, id_type: undefined }],
    ["a MyKad for another birth date", { ...BODY, id_number: "910101145678" }],
    ["a body that isn't JSON", "{"],
    ["an empty body", null],
  ])("400s on %s", async (_what, body) => {
    expect((await post(body)).status).toBe(400);
    expect(mockRequestClaim).not.toHaveBeenCalled();
  });

  it("401s when signed out and stops at the rate limit", async () => {
    mockClaims.mockResolvedValueOnce(null);
    expect((await post(BODY)).status).toBe(401);
    mockLimit.mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect((await post(BODY)).status).toBe(429);
    expect(mockLimit).toHaveBeenCalledWith(
      "profileClaim",
      expect.anything(),
      "user-1",
    );
    expect(mockRequestClaim).not.toHaveBeenCalled();
  });

  it("500s when the request can't be saved", async () => {
    mockRequestClaim.mockResolvedValue({
      requestId: null,
      error: { message: "db down" },
    });
    expect((await post(BODY)).status).toBe(500);
  });
});
