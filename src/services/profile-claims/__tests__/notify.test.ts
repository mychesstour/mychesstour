import { beforeEach, describe, expect, it, vi } from "vitest";

const { result, mockSend } = vi.hoisted(() => ({
  result: { data: null as unknown, error: null as unknown },
  mockSend: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => result }) }),
    }),
  },
}));
vi.mock("@/services/email/email", () => ({
  sendProfileClaimReviewedEmail: mockSend,
}));

import { notifyProfileClaimReviewed } from "../notify";

const claimant = {
  email: "ada@example.com",
  locale: "ms",
  deleted_at: null as string | null,
  player: { first_name: "Ada", last_name: "Tan" },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  result.error = null;
});

describe("notifyProfileClaimReviewed", () => {
  it("emails the claimant the approval in their language", async () => {
    result.data = { status: "approved", review_note: null, claimant };
    await notifyProfileClaimReviewed("claim-1");
    expect(mockSend).toHaveBeenCalledWith(
      "ada@example.com",
      { recipientName: "Ada Tan", reviewNote: null },
      "ms",
    );
  });

  it("gives the reason for a rejection", async () => {
    result.data = { status: "rejected", review_note: "No match", claimant };
    await notifyProfileClaimReviewed("claim-1");
    expect(mockSend.mock.calls[0][1]).toEqual({
      recipientName: "Ada Tan",
      reviewNote: "No match",
    });
  });

  it("emails nobody for a pending claim or a closed account", async () => {
    result.data = { status: "pending", review_note: null, claimant };
    await notifyProfileClaimReviewed("claim-1");
    result.data = {
      status: "approved",
      review_note: null,
      claimant: { ...claimant, deleted_at: "2026-12-01" },
    };
    await notifyProfileClaimReviewed("claim-1");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("logs a failure and doesn't throw", async () => {
    result.error = { message: "db down" };
    await expect(
      notifyProfileClaimReviewed("claim-1"),
    ).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});
