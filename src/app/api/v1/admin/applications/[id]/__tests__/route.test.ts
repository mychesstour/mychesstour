import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { afterResponse } from "@/lib/http/after-response";
import { runAfterCallbacks } from "@/test/after";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockDetailBuilder, mockFrom, mockGetClaims, mockRpc, mockAdminRpc } =
  vi.hoisted(() => {
    function makeBuilder(finalResult: { data?: unknown; error?: unknown }) {
      const b: Record<string, unknown> = {};
      for (const m of [
        "select",
        "eq",
        "is",
        "update",
        "single",
        "maybeSingle",
      ]) {
        b[m] = vi.fn(() => b);
      }
      b.then = (
        onfulfilled: (v: unknown) => unknown,
        onrejected?: (r: unknown) => unknown,
      ) => Promise.resolve(finalResult).then(onfulfilled, onrejected);
      return b;
    }

    const mockDetailBuilder = makeBuilder({ data: null, error: null });

    const mockFrom = vi.fn((_table: string) => mockDetailBuilder);
    const mockGetClaims = vi.fn();
    const mockRpc = vi.fn();
    const mockAdminRpc = vi.fn();

    return {
      mockDetailBuilder,
      mockFrom,
      mockGetClaims,
      mockRpc,
      mockAdminRpc,
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockAdminRpc },
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: vi.fn().mockReturnValue([]),
    set: vi.fn(),
  }),
}));

const { mockRegisterBank } = vi.hoisted(() => ({ mockRegisterBank: vi.fn() }));

vi.mock("@/services/payouts/bank-account", () => ({
  registerActiveOrganizationBankAccount: mockRegisterBank,
}));

const { mockNotifyReviewed } = vi.hoisted(() => ({ mockNotifyReviewed: vi.fn() }));

vi.mock("@/services/organizations/notify", () => ({
  notifyApplicationReviewed: mockNotifyReviewed,
}));

import { GET, PATCH } from "../route";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ADMIN_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const APP_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const NOT_UUID = "not-a-uuid";

const FULL_APPLICATION = {
  id: APP_ID,
  name: "Penang Chess Club",
  description: "Community club in Georgetown",
  links: { website: "https://penangchess.org", facebook: "fb.com/penang" },
  email: "penang@chess.my",
  phone: "+60123456789",
  created_at: "2026-02-22T10:00:00Z",
  applications: [
    {
      id: 1,
      status: "rejected",
      review_note: "Missing SSM",
      reviewed_at: "2026-02-20T10:00:00Z",
      past_tournament_refs: null,
    },
    {
      id: 2,
      status: "pending",
      review_note: null,
      reviewed_at: null,
      past_tournament_refs: "Penang Open 2025 — 80 participants",
    },
  ],
  applicant: {
    id: "cccccccc-0000-0000-0000-000000000001",
    first_name: "Lee",
    last_name: "Wei Hao",
    email: "weihao@gmail.com",
    created_at: "2026-01-15T00:00:00Z",
    players: {
      fide_id: 5834567,
      fide_rating: { standard: 1923, rapid: 1900 },
      title: "FM",
    },
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeGetRequest(id = APP_ID): NextRequest {
  return new NextRequest(`http://localhost/api/v1/admin/applications/${id}`);
}

function makePatchRequest(
  id = APP_ID,
  body: object = { action: "approve" },
): NextRequest {
  return new NextRequest(`http://localhost/api/v1/admin/applications/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function setUser(id = ADMIN_USER_ID) {
  mockGetClaims.mockResolvedValue({ data: { claims: { sub: id } }, error: null });
}

function setNoUser() {
  mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
}

function setAdminPermission(isAdmin: boolean) {
  mockRpc.mockResolvedValue({ data: isAdmin, error: null });
}

function setBuilderResult(
  builder: Record<string, unknown>,
  result: { data?: unknown; error?: unknown },
) {
  builder.then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve(result).then(onfulfilled, onrejected);
}

// ---------------------------------------------------------------------------
// Tests: GET
// ---------------------------------------------------------------------------

describe("GET /api/v1/admin/applications/:id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setUser();
    setAdminPermission(true);
    setBuilderResult(mockDetailBuilder, {
      data: FULL_APPLICATION,
      error: null,
    });
    mockFrom.mockReturnValue(mockDetailBuilder);
    mockAdminRpc.mockResolvedValue({ data: [], error: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Validation ────────────────────────────────────────────────────────────

  describe("validation", () => {
    it("returns 400 for non-UUID id", async () => {
      const res = await GET(makeGetRequest(NOT_UUID), {
        params: Promise.resolve({ id: NOT_UUID }),
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });
  });

  it("answers with the latest application's status and references", async () => {
    const res = await GET(makeGetRequest(), {
      params: Promise.resolve({ id: APP_ID }),
    });
    const { data } = await res.json();
    expect(data).toMatchObject({
      status: "pending",
      review_note: null,
      reviewed_at: null,
      past_tournament_refs: "Penang Open 2025 — 80 participants",
    });
    expect(data).not.toHaveProperty("applications");
  });

  it("returns the other organizations with the same registration number", async () => {
    const matches = [
      { id: "org-2", name: "Georgetown Chess Club", status: "approved" },
    ];
    mockAdminRpc.mockResolvedValue({ data: matches, error: null });
    const res = await GET(makeGetRequest(), {
      params: Promise.resolve({ id: APP_ID }),
    });
    expect((await res.json()).data.registration_number_matches).toEqual(
      matches,
    );
    expect(mockAdminRpc).toHaveBeenCalledWith(
      "organizations_sharing_registration_number",
      { p_org_id: APP_ID },
    );
  });

  it("returns 500 when the matches can't be read", async () => {
    mockAdminRpc.mockResolvedValue({ data: null, error: { message: "down" } });
    const res = await GET(makeGetRequest(), {
      params: Promise.resolve({ id: APP_ID }),
    });
    expect(res.status).toBe(500);
  });

  // ── Authentication ────────────────────────────────────────────────────────

  describe("authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      setNoUser();
      const res = await GET(makeGetRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error.code).toBe("UNAUTHORIZED");
    });
  });

  // ── Authorization ─────────────────────────────────────────────────────────

  describe("authorization", () => {
    it("returns 403 when user is not admin", async () => {
      setAdminPermission(false);
      const res = await GET(makeGetRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe("FORBIDDEN");
    });

    it("returns 500 when permission check fails", async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: { message: "RPC error" },
      });
      const res = await GET(makeGetRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(500);
    });
  });

  // ── Response ──────────────────────────────────────────────────────────────

  describe("response", () => {
    it("returns 200 with full application data", async () => {
      const res = await GET(makeGetRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json).toHaveProperty("data");
      expect(json.data.id).toBe(APP_ID);
      expect(json.data.name).toBe("Penang Chess Club");
      expect(json.data.links).toEqual({
        website: "https://penangchess.org",
        facebook: "fb.com/penang",
      });
      expect(json.data.applicant).toBeDefined();
      expect(json.data.applicant.first_name).toBe("Lee");
    });

    it("returns 404 when application does not exist", async () => {
      setBuilderResult(mockDetailBuilder, {
        data: null,
        error: { code: "PGRST116", message: "No rows found" },
      });
      const res = await GET(makeGetRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.code).toBe("NOT_FOUND");
    });

    it("returns 500 on database error", async () => {
      setBuilderResult(mockDetailBuilder, {
        data: null,
        error: { code: "500", message: "DB error" },
      });
      const res = await GET(makeGetRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(500);
    });
  });
});

// ---------------------------------------------------------------------------
// Tests: PATCH
// ---------------------------------------------------------------------------

describe("PATCH /api/v1/admin/applications/:id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setUser();
    setAdminPermission(true);
    mockAdminRpc.mockResolvedValue({
      data: {
        id: APP_ID,
        name: "Penang Chess Club",
        status: "approved",
        reviewed_at: "2026-05-01T00:00:00Z",
      },
      error: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Validation ────────────────────────────────────────────────────────────

  describe("validation", () => {
    it("returns 400 for non-UUID id", async () => {
      const res = await PATCH(makePatchRequest(NOT_UUID), {
        params: Promise.resolve({ id: NOT_UUID }),
      });
      expect(res.status).toBe(400);
    });

    it("returns 400 for invalid action", async () => {
      const res = await PATCH(makePatchRequest(APP_ID, { action: "suspend" }), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when rejecting without a reason", async () => {
      const res = await PATCH(makePatchRequest(APP_ID, { action: "reject" }), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when review_note is blank on a rejection", async () => {
      const res = await PATCH(
        makePatchRequest(APP_ID, { action: "reject", review_note: "   " }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      expect(res.status).toBe(400);
    });

    it("returns 400 when review_note is a non-string type", async () => {
      const res = await PATCH(
        makePatchRequest(APP_ID, {
          action: "reject",
          review_note: {} as unknown as string,
        }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when sports_body_verified isn't a boolean", async () => {
      const res = await PATCH(
        makePatchRequest(APP_ID, {
          action: "approve",
          sports_body_verified: "yes",
        }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockAdminRpc).not.toHaveBeenCalled();
    });

    it("passes the review note and the sports-body answer on approval", async () => {
      await PATCH(
        makePatchRequest(APP_ID, {
          action: "approve",
          review_note: " Checked the MSN letter ",
          sports_body_verified: true,
        }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      expect(mockAdminRpc).toHaveBeenCalledWith(
        "review_organization_application",
        expect.objectContaining({
          p_action: "approve",
          p_review_note: "Checked the MSN letter",
          p_sports_body_verified: true,
        }),
      );
    });

    it("never marks a rejection as a verified sports body", async () => {
      await PATCH(
        makePatchRequest(APP_ID, {
          action: "reject",
          review_note: "Not a sports body",
          sports_body_verified: true,
        }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      expect(mockAdminRpc).toHaveBeenCalledWith(
        "review_organization_application",
        expect.objectContaining({
          p_review_note: "Not a sports body",
          p_sports_body_verified: false,
        }),
      );
    });
  });

  // ── Authentication ────────────────────────────────────────────────────────

  describe("authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      setNoUser();
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(401);
    });
  });

  // ── Authorization ─────────────────────────────────────────────────────────

  describe("authorization", () => {
    it("returns 403 when user is not admin", async () => {
      setAdminPermission(false);
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(403);
    });
  });

  // ── Approve ───────────────────────────────────────────────────────────────

  describe("approve", () => {
    it("returns 200 with updated application on approve", async () => {
      const res = await PATCH(makePatchRequest(APP_ID, { action: "approve" }), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.status).toBe("approved");
    });

    it("registers the payout bank account with the gateway after the response", async () => {
      const res = await PATCH(makePatchRequest(APP_ID, { action: "approve" }), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(200);
      // The response didn't wait on the gateway.
      expect(mockRegisterBank).not.toHaveBeenCalled();
      await runAfterCallbacks();
      expect(mockRegisterBank).toHaveBeenCalledOnce();
      expect(mockRegisterBank).toHaveBeenCalledWith(APP_ID);
      // Only after the review RPC has committed.
      expect(mockAdminRpc.mock.invocationCallOrder[0]).toBeLessThan(
        mockRegisterBank.mock.invocationCallOrder[0],
      );
    });

    it("emails the applicant after approving, once the response has gone out", async () => {
      await PATCH(makePatchRequest(APP_ID, { action: "approve" }), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(mockNotifyReviewed).not.toHaveBeenCalled();
      await runAfterCallbacks();
      expect(mockNotifyReviewed).toHaveBeenCalledOnce();
      expect(mockNotifyReviewed).toHaveBeenCalledWith(APP_ID);
      expect(mockAdminRpc.mock.invocationCallOrder[0]).toBeLessThan(
        mockNotifyReviewed.mock.invocationCallOrder[0],
      );
    });

    it("sends the approval email before a bank verification email from a synchronous gateway answer", async () => {
      const sent: string[] = [];
      mockNotifyReviewed.mockImplementationOnce(async () => {
        sent.push("application reviewed");
      });
      mockRegisterBank.mockImplementationOnce(async () => {
        afterResponse(async () => {
          sent.push("bank verified");
        });
      });

      await PATCH(makePatchRequest(APP_ID, { action: "approve" }), {
        params: Promise.resolve({ id: APP_ID }),
      });
      await runAfterCallbacks();

      expect(sent).toEqual(["application reviewed", "bank verified"]);
    });

    it("registers the bank account only once the approval email has gone", async () => {
      let releaseEmail!: () => void;
      mockNotifyReviewed.mockImplementationOnce(
        () => new Promise<void>((resolve) => (releaseEmail = resolve)),
      );

      await PATCH(makePatchRequest(APP_ID, { action: "approve" }), {
        params: Promise.resolve({ id: APP_ID }),
      });
      const after = runAfterCallbacks();
      await vi.waitFor(() => expect(mockNotifyReviewed).toHaveBeenCalled());
      expect(mockRegisterBank).not.toHaveBeenCalled();

      releaseEmail();
      await after;
      expect(mockRegisterBank).toHaveBeenCalledOnce();
    });
  });

  // ── Reject ────────────────────────────────────────────────────────────────

  describe("reject", () => {
    it("returns 200 with updated application on reject", async () => {
      mockAdminRpc.mockResolvedValue({
        data: {
          id: APP_ID,
          name: "Penang Chess Club",
          status: "rejected",
          reviewed_at: "2026-05-01T00:00:00Z",
        },
        error: null,
      });
      const res = await PATCH(
        makePatchRequest(APP_ID, {
          action: "reject",
          review_note: "Insufficient information",
        }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.status).toBe("rejected");
    });

    it("does not register a bank account for a rejected application", async () => {
      await PATCH(
        makePatchRequest(APP_ID, {
          action: "reject",
          review_note: "Insufficient information",
        }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      await runAfterCallbacks();
      expect(mockRegisterBank).not.toHaveBeenCalled();
    });

    it("emails the applicant after rejecting", async () => {
      await PATCH(
        makePatchRequest(APP_ID, {
          action: "reject",
          review_note: "Insufficient information",
        }),
        { params: Promise.resolve({ id: APP_ID }) },
      );
      await runAfterCallbacks();
      expect(mockNotifyReviewed).toHaveBeenCalledWith(APP_ID);
    });
  });

  // ── Error handling ────────────────────────────────────────────────────────

  describe("error handling", () => {
    it("returns 404 when application does not exist", async () => {
      mockAdminRpc.mockResolvedValue({
        data: null,
        error: { code: "P0002", message: "organization not found" },
      });
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(404);
    });

    it("returns 409 when the applicant's account is gone", async () => {
      // There is no one to make owner, so the admin rejects it instead of
      // approving an organization without staff.
      mockAdminRpc.mockResolvedValue({
        data: null,
        error: {
          code: "P0001",
          message:
            "APPLICANT_GONE: the applicant's account no longer exists",
        },
      });
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error.code).toBe("APPLICANT_GONE");
      await runAfterCallbacks();
      expect(mockRegisterBank).not.toHaveBeenCalled();
      expect(mockNotifyReviewed).not.toHaveBeenCalled();
    });

    it("returns 409 when the application is no longer pending", async () => {
      mockAdminRpc.mockResolvedValue({
        data: null,
        error: {
          code: "P0001",
          message:
            "APPLICATION_NOT_PENDING: only a pending application can be reviewed",
        },
      });
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error.code).toBe("APPLICATION_NOT_PENDING");
      await runAfterCallbacks();
      expect(mockRegisterBank).not.toHaveBeenCalled();
      expect(mockNotifyReviewed).not.toHaveBeenCalled();
    });

    it("sends nothing again when an approved application is approved twice", async () => {
      mockAdminRpc.mockResolvedValue({
        data: { id: APP_ID, status: "approved", already_reviewed: true },
        error: null,
      });
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(200);
      await runAfterCallbacks();
      expect(mockRegisterBank).not.toHaveBeenCalled();
      expect(mockNotifyReviewed).not.toHaveBeenCalled();
    });

    it("returns 409 NAME_TAKEN when another organization with the name was approved first", async () => {
      // Only an approved organization holds its name (#582), so two pending
      // applications can share one until the first is approved.
      mockAdminRpc.mockResolvedValue({
        data: null,
        error: {
          code: "P0001",
          message:
            "NAME_TAKEN: an approved organization already uses this name",
        },
      });
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error.code).toBe("NAME_TAKEN");
      expect(json.error.message).toMatch(/reject this application/i);
      await runAfterCallbacks();
      expect(mockRegisterBank).not.toHaveBeenCalled();
      expect(mockNotifyReviewed).not.toHaveBeenCalled();
    });

    it("returns 409 naming the organization that has the registration number", async () => {
      mockAdminRpc.mockResolvedValue({
        data: null,
        error: {
          code: "P0001",
          message:
            "REGISTRATION_NUMBER_TAKEN: an approved organization already has this registration number",
          details: "Georgetown Chess Club",
        },
      });
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error.code).toBe("REGISTRATION_NUMBER_TAKEN");
      expect(json.error.message).toContain('"Georgetown Chess Club"');
      await runAfterCallbacks();
      expect(mockRegisterBank).not.toHaveBeenCalled();
      expect(mockNotifyReviewed).not.toHaveBeenCalled();
    });

    it("returns 500 on database error", async () => {
      mockAdminRpc.mockResolvedValue({
        data: null,
        error: { code: "500", message: "DB error" },
      });
      const res = await PATCH(makePatchRequest(), {
        params: Promise.resolve({ id: APP_ID }),
      });
      expect(res.status).toBe(500);
      await runAfterCallbacks();
      expect(mockRegisterBank).not.toHaveBeenCalled();
      expect(mockNotifyReviewed).not.toHaveBeenCalled();
    });
  });
});
