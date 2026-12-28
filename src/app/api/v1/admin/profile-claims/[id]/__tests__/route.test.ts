import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthorize, mockApprove, mockReject, mockNotify } = vi.hoisted(
  () => ({
    mockAuthorize: vi.fn(),
    mockApprove: vi.fn(),
    mockReject: vi.fn(),
    mockNotify: vi.fn(),
  }),
);

vi.mock("@/app/api/v1/admin/_lib/authorize", async (original) => ({
  ...(await original<object>()),
  authorizePlatformAdmin: mockAuthorize,
}));
vi.mock("@/services/profile-claims/claims", () => ({
  approveProfileClaim: mockApprove,
  rejectProfileClaim: mockReject,
}));
vi.mock("@/services/profile-claims/notify", () => ({
  notifyProfileClaimReviewed: mockNotify,
}));
vi.mock("@/lib/http/after-response", () => ({
  afterResponse: (task: () => unknown) => task(),
}));

import { PATCH } from "../route";

const ID = "11111111-1111-4111-8111-111111111111";

const patch = (body: unknown, id = ID) =>
  PATCH(
    new NextRequest(`http://localhost/api/v1/admin/profile-claims/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockAuthorize.mockResolvedValue({ ok: true, userId: "admin-1" });
  mockApprove.mockResolvedValue({ ok: true });
  mockReject.mockResolvedValue({ ok: true });
});

describe("PATCH /api/v1/admin/profile-claims/[id]", () => {
  it("approves and emails the claimant", async () => {
    const res = await patch({ action: "approve" });
    expect(res.status).toBe(200);
    expect(mockAuthorize).toHaveBeenCalledWith(
      expect.any(String),
      "platform.profile_claim.review",
    );
    expect(mockApprove).toHaveBeenCalledWith({
      requestId: ID,
      adminId: "admin-1",
    });
    expect(mockNotify).toHaveBeenCalledWith(ID);
  });

  it("rejects with the reason", async () => {
    const res = await patch({ action: "reject", review_note: " No match " });
    expect(res.status).toBe(200);
    expect(mockReject).toHaveBeenCalledWith({
      requestId: ID,
      adminId: "admin-1",
      reviewNote: "No match",
    });
  });

  it.each([
    ["not_found", 404],
    ["reviewed", 409],
    ["not_allowed", 409],
    ["same_tournament", 409],
    ["files_changed", 409],
    ["reason_required", 400],
    ["forbidden", 403],
  ])("answers %s with %d and sends no email", async (kind, status) => {
    mockApprove.mockResolvedValue({ ok: false, kind });
    expect((await patch({ action: "approve" })).status).toBe(status);
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("500s on an unexpected failure", async () => {
    mockApprove.mockResolvedValue({
      ok: false,
      kind: "unexpected",
      error: { message: "db down" },
    });
    expect((await patch({ action: "approve" })).status).toBe(500);
  });

  it("refuses a bad id, action, reason or caller", async () => {
    expect((await patch({ action: "approve" }, "nope")).status).toBe(400);
    expect((await patch({ action: "delete" })).status).toBe(400);
    expect((await patch(null)).status).toBe(400);
    expect(
      (await patch({ action: "reject", review_note: "x".repeat(1001) })).status,
    ).toBe(400);
    mockAuthorize.mockResolvedValue({
      ok: false,
      response: NextResponse.json({}, { status: 403 }),
    });
    expect((await patch({ action: "approve" })).status).toBe(403);
    expect(mockApprove).not.toHaveBeenCalled();
    expect(mockReject).not.toHaveBeenCalled();
  });
});
