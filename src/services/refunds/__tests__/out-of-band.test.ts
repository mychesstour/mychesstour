import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

const { mockRpc, mockFrom, mockSendAlert, mockAdmins, tournamentResult } =
  vi.hoisted(() => {
    const tournamentResult: { value: { data: unknown; error: unknown } } = {
      value: { data: null, error: null },
    };
    const mockFrom = vi.fn(() => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "maybeSingle"]) b[m] = vi.fn(() => b);
      b.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve(tournamentResult.value).then(ok);
      return b;
    });
    return {
      mockRpc: vi.fn(),
      mockFrom,
      mockSendAlert: vi.fn(),
      mockAdmins: vi.fn(),
      tournamentResult,
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc, from: mockFrom },
}));
vi.mock("@/services/email/email", () => ({
  sendAdminPayoutAlertEmail: mockSendAlert,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadPlatformAdminRecipients: mockAdmins,
}));

import { recordOutOfBandRefund } from "../out-of-band";

beforeEach(() => {
  vi.clearAllMocks();
  tournamentResult.value = {
    data: { name: "KL Open", organizer: { name: "KL Club" } },
    error: null,
  };
  mockAdmins.mockResolvedValue(
    new Map([["a-1", { email: "ops@mct.test", name: "Ops", locale: "en" }]]),
  );
  mockSendAlert.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("recordOutOfBandRefund", () => {
  it("records the refund and alerts the admins after the response", async () => {
    mockRpc.mockResolvedValue({
      data: {
        recorded: true,
        tournament_id: "t-1",
        refund_ids: ["rf-1", "rf-2"],
        registration_ids: ["reg-1", "reg-2"],
        amount_cents: 11000,
      },
      error: null,
    });

    const result = await recordOutOfBandRefund(
      "purchase-1",
      "refund-1",
      11000,
      "fpx_b2c",
    );

    expect(mockRpc).toHaveBeenCalledWith("record_out_of_band_refund", {
      p_chip_purchase_id: "purchase-1",
      p_chip_refund_id: "refund-1",
      p_amount_cents: 11000,
      p_payment_method: "fpx_b2c",
    });
    expect(result).toMatchObject({ recorded: true });
    expect(mockSendAlert).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockSendAlert).toHaveBeenCalledWith(
      "ops@mct.test",
      expect.objectContaining({
        alert: "out_of_band_refund",
        tournamentName: "KL Open",
        organizationName: "KL Club",
        amountCents: 11000,
        detail: expect.stringContaining("2 registration(s)"),
        path: "/admin/tournaments/t-1",
      }),
    );
  });

  it("alerts the admins when it can't attribute the refund", async () => {
    mockRpc.mockResolvedValue({
      data: {
        recorded: false,
        reason: "unmatched",
        tournament_id: "t-1",
        refundable_cents: 11000,
      },
      error: null,
    });

    await recordOutOfBandRefund("purchase-1", "refund-1", 2500, null);
    await runAfterCallbacks();

    expect(mockRpc).toHaveBeenCalledWith(
      "record_out_of_band_refund",
      expect.objectContaining({ p_payment_method: undefined }),
    );
    expect(mockSendAlert).toHaveBeenCalledWith(
      "ops@mct.test",
      expect.objectContaining({
        alert: "out_of_band_refund_unmatched",
        amountCents: 2500,
        detail: expect.stringContaining("RM 110.00"),
      }),
    );
  });

  it.each(["unknown_purchase", "already_recorded"])(
    "stays quiet when %s",
    async (reason) => {
      mockRpc.mockResolvedValue({
        data: { recorded: false, reason },
        error: null,
      });
      await recordOutOfBandRefund("purchase-1", "refund-1", 2500, null);
      await runAfterCallbacks();
      expect(mockSendAlert).not.toHaveBeenCalled();
    },
  );

  it("hands back the database error", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(
      recordOutOfBandRefund("purchase-1", "refund-1", 2500, null),
    ).resolves.toEqual({
      error: { message: "down" },
    });
  });
});
