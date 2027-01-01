import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockLimit, mockSendSummary } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockLimit: vi.fn(),
  mockSendSummary: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));

vi.mock("@/services/refunds/notify", () => ({
  REFUND_SUMMARY_MAX_WAIT: "24 hours",
  sendRefundSummary: mockSendSummary,
}));

import { sendDueRefundSummaries } from "../summaries";

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockReturnValue({ limit: mockLimit });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("sendDueRefundSummaries", () => {
  it("sends every summary that is due, a few at a time", async () => {
    const due = Array.from({ length: 7 }, (_, i) => ({
      payer_user_id: `u-${i}`,
      tournament_id: "t-1",
    }));
    mockLimit.mockResolvedValue({ data: due, error: null });

    await expect(sendDueRefundSummaries()).resolves.toBe(7);

    expect(mockRpc).toHaveBeenCalledWith("list_due_refund_summaries", {
      p_max_wait: "24 hours",
    });
    expect(mockSendSummary.mock.calls).toEqual(
      due.map((d) => [d.payer_user_id, "t-1"]),
    );
  });

  it("doesn't fail the refund sweep when the list can't be loaded", async () => {
    mockLimit.mockResolvedValue({ data: null, error: { message: "db down" } });

    await expect(sendDueRefundSummaries()).resolves.toBe(0);
    expect(mockSendSummary).not.toHaveBeenCalled();
  });
});
