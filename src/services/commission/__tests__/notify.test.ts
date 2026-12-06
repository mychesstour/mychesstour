import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockFrom, mockUpdate, mockIn, mockSend } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockUpdate: vi.fn(),
  mockIn: vi.fn(),
  mockSend: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc, from: mockFrom },
}));
vi.mock("@/services/email/email", () => ({
  sendCommissionChangeEmail: mockSend,
}));

import { sendCommissionChangeEmails } from "../notify";

function claimed(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    kind: "scheduled",
    email: `${id}@org.test`,
    recipient_name: "Aina",
    change_id: "change-1",
    rate: "10.00",
    previous_rate: "8.00",
    effective_at: "2027-03-01T00:00:00+08:00",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIn.mockResolvedValue({ error: null });
  mockUpdate.mockReturnValue({ in: mockIn });
  mockFrom.mockReturnValue({ update: mockUpdate });
  mockSend.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("sendCommissionChangeEmails", () => {
  it("claims a batch, sends each email and records them as sent", async () => {
    mockRpc.mockResolvedValue({
      data: [claimed("a"), claimed("b")],
      error: null,
    });
    const stats = await sendCommissionChangeEmails(100);
    expect(mockRpc).toHaveBeenCalledWith("claim_commission_change_emails", {
      p_limit: 100,
    });
    expect(mockSend).toHaveBeenCalledWith("a@org.test", {
      recipientName: "Aina",
      kind: "scheduled",
      currentRate: 8,
      newRate: 10,
      effectiveAt: "2027-03-01T00:00:00+08:00",
    });
    expect(mockFrom).toHaveBeenCalledWith("commission_change_emails");
    expect(mockUpdate).toHaveBeenCalledWith({ sent_at: expect.any(String) });
    expect(mockIn).toHaveBeenCalledWith("id", ["a", "b"]);
    expect(stats).toEqual({ claimed: 2, sent: 2, failed: 0, more: false });
  });

  it("releases a failed email so a later run retries it, and records the rest", async () => {
    mockRpc.mockResolvedValue({
      data: [claimed("a"), claimed("b")],
      error: null,
    });
    mockSend
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("daily quota reached"));
    const stats = await sendCommissionChangeEmails(100);
    expect(mockUpdate).toHaveBeenCalledWith({ sent_at: expect.any(String) });
    expect(mockIn).toHaveBeenCalledWith("id", ["a"]);
    expect(mockUpdate).toHaveBeenCalledWith({ claimed_at: null });
    expect(mockIn).toHaveBeenCalledWith("id", ["b"]);
    expect(stats).toEqual({ claimed: 2, sent: 1, failed: 1, more: false });
  });

  it("says there may be more when it filled the batch", async () => {
    mockRpc.mockResolvedValue({
      data: [claimed("a"), claimed("b")],
      error: null,
    });
    expect((await sendCommissionChangeEmails(2)).more).toBe(true);
  });

  it("does nothing when nothing is queued", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    expect(await sendCommissionChangeEmails()).toEqual({
      claimed: 0,
      sent: 0,
      failed: 0,
      more: false,
    });
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("greets a nameless recipient and sends a cancellation", async () => {
    mockRpc.mockResolvedValue({
      data: [claimed("a", { kind: "cancelled", recipient_name: null })],
      error: null,
    });
    await sendCommissionChangeEmails();
    expect(mockSend).toHaveBeenCalledWith(
      "a@org.test",
      expect.objectContaining({ recipientName: "there", kind: "cancelled" }),
    );
  });

  it("throws when the claim fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    await expect(sendCommissionChangeEmails()).rejects.toThrow(/db down/);
  });
});
