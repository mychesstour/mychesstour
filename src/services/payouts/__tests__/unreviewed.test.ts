import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockNotify } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockNotify: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));
vi.mock("../notify", () => ({ notifyEarlyPayoutReviewed: mockNotify }));

import { closeUnreviewedEarlyRequests } from "../unreviewed";

beforeEach(() => {
  vi.clearAllMocks();
  mockNotify.mockResolvedValue(undefined);
});

describe("closeUnreviewedEarlyRequests", () => {
  it("emails the organizer of every request it closed", async () => {
    mockRpc.mockResolvedValue({ data: [4, 9], error: null });
    await expect(closeUnreviewedEarlyRequests()).resolves.toEqual({ closed: 2 });
    expect(mockRpc).toHaveBeenCalledWith("close_unreviewed_early_payout_requests");
    expect(mockNotify.mock.calls).toEqual([[4], [9]]);
  });

  it("emails nobody when there is nothing to close", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    await expect(closeUnreviewedEarlyRequests()).resolves.toEqual({ closed: 0 });
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("throws when the requests can't be closed", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    await expect(closeUnreviewedEarlyRequests()).rejects.toThrow("db down");
    expect(mockNotify).not.toHaveBeenCalled();
  });
});
