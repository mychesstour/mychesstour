import { beforeEach, describe, expect, it, vi } from "vitest";

const { result, mockSend, mockAlert, mockAdmins } = vi.hoisted(() => ({
  mockAlert: vi.fn(),
  mockAdmins: vi.fn(),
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
  sendAdminPayoutAlertEmail: mockAlert,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadPlatformAdminRecipients: mockAdmins,
}));

import {
  notifyAdminsOfProfileClaim,
  notifyProfileClaimReviewed,
} from "../notify";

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

describe("notifyAdminsOfProfileClaim", () => {
  it("emails everyone who can review it, without the player's details", async () => {
    const admins = ["a@x.my", "b@x.my"].map((email) => ({
      email,
      name: "Al",
      locale: "en",
    }));
    mockAdmins.mockResolvedValue(new Map(admins.map((a) => [a.email, a])));
    await notifyAdminsOfProfileClaim("claim-1");
    expect(mockAdmins).toHaveBeenCalledWith("platform.profile_claim.review");
    expect(mockAlert.mock.calls.map(([email]) => email)).toEqual([
      "a@x.my",
      "b@x.my",
    ]);
    expect(mockAlert.mock.calls[0][1]).toEqual({
      alert: "profile_claim_requested",
      recipientName: "Al",
      detail: "Players are told to contact support after 7 days.",
      path: "/admin/profile-claims",
    });
  });

  it("reports a claim nobody can review", async () => {
    mockAdmins.mockResolvedValue(new Map());
    await notifyAdminsOfProfileClaim("claim-1");
    expect(console.error).toHaveBeenCalledWith(
      "Admins weren't emailed about profile claim claim-1:",
      "no platform admin can review it",
    );
  });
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
