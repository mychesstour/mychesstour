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

import {
  loadChargebacks,
  recordChargeback,
  recordChargebackReversal,
} from "../chargebacks";

const RECORDED = {
  recorded: true,
  chargeback_id: "cb-1",
  tournament_id: "t-1",
  kind: "registration",
  booked_cents: 10000,
  organizer_loss_cents: 9200,
  registration_ids: ["reg-1"],
  shortfall_cents: 0,
};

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

describe("recordChargeback", () => {
  it("records it and alerts the admins after the response", async () => {
    mockRpc.mockResolvedValue({ data: RECORDED, error: null });

    const result = await recordChargeback(
      "cb-pay-1",
      "purchase-1",
      10000,
      "visa",
    );

    expect(mockRpc).toHaveBeenCalledWith("record_chargeback", {
      p_chip_payment_id: "cb-pay-1",
      p_chip_purchase_id: "purchase-1",
      p_amount_cents: 10000,
      p_payment_method: "visa",
    });
    expect(result).toMatchObject({ recorded: true });
    expect(mockSendAlert).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockSendAlert).toHaveBeenCalledWith("ops@mct.test", {
      alert: "chargeback_opened",
      recipientName: "Ops",
      tournamentName: "KL Open",
      organizationName: "KL Club",
      amountCents: 10000,
      detail:
        "CHIP payment cb-pay-1 on purchase purchase-1, booked against 1 registration(s), RM 92.00 off the organizer's revenue.",
      path: "/admin/chargebacks",
    });
  });

  it("says when the organizer has already been paid the money", async () => {
    mockRpc.mockResolvedValue({
      data: { ...RECORDED, shortfall_cents: 9200 },
      error: null,
    });

    await recordChargeback("cb-pay-1", "purchase-1", 10000, null);
    await runAfterCallbacks();

    expect(mockSendAlert.mock.calls[0][1].detail).toMatch(
      /RM 92\.00 has already been paid out beyond what is left: the organizer owes it back\.$/,
    );
  });

  it("names a prize funding chargeback as such", async () => {
    mockRpc.mockResolvedValue({
      data: {
        ...RECORDED,
        kind: "prize_funding",
        organizer_loss_cents: 0,
        registration_ids: [],
      },
      error: null,
    });

    await recordChargeback("cb-pay-1", "purchase-1", 10000, null);
    await runAfterCallbacks();

    expect(mockSendAlert.mock.calls[0][1].detail).toBe(
      "CHIP payment cb-pay-1 on purchase purchase-1, booked against a sponsor's prize funding.",
    );
  });

  it("alerts an unbooked chargeback separately", async () => {
    mockRpc.mockResolvedValue({
      data: {
        ...RECORDED,
        booked_cents: 0,
        organizer_loss_cents: 0,
        registration_ids: [],
      },
      error: null,
    });

    await recordChargeback("cb-pay-1", "purchase-1", 4500, null);
    await runAfterCallbacks();

    expect(mockSendAlert.mock.calls[0][1]).toMatchObject({
      alert: "chargeback_unmatched",
      amountCents: 4500,
    });
  });

  it("alerts nobody for a redelivery or an unknown purchase", async () => {
    mockRpc.mockResolvedValue({
      data: { recorded: false, reason: "already_recorded" },
      error: null,
    });
    await recordChargeback("cb-pay-1", "purchase-1", 10000, null);
    mockRpc.mockResolvedValue({
      data: { recorded: false, reason: "unknown_purchase" },
      error: null,
    });
    await recordChargeback("cb-pay-1", "purchase-1", 10000, null);
    await runAfterCallbacks();

    expect(mockSendAlert).not.toHaveBeenCalled();
  });

  it("passes a database error back to the caller", async () => {
    const error = { message: "db down" };
    mockRpc.mockResolvedValue({ data: null, error });

    expect(
      await recordChargeback("cb-pay-1", "purchase-1", 10000, null),
    ).toEqual({ error });
  });
});

describe("recordChargebackReversal", () => {
  it("records it and alerts the admins", async () => {
    mockRpc.mockResolvedValue({
      data: {
        recorded: true,
        chargeback_id: "cb-1",
        tournament_id: "t-1",
        kind: "registration",
        restored_cents: 10000,
      },
      error: null,
    });

    await recordChargebackReversal("cb-pay-1", "purchase-1");
    await runAfterCallbacks();

    expect(mockRpc).toHaveBeenCalledWith("record_chargeback_reversal", {
      p_chip_payment_id: "cb-pay-1",
      p_chip_purchase_id: "purchase-1",
    });
    expect(mockSendAlert.mock.calls[0][1]).toMatchObject({
      alert: "chargeback_reversed",
      amountCents: 10000,
    });
  });

  it("alerts nobody when there is nothing to reverse", async () => {
    mockRpc.mockResolvedValue({
      data: { recorded: false, reason: "unknown_chargeback" },
      error: null,
    });

    await recordChargebackReversal("cb-pay-1", "purchase-1");
    await runAfterCallbacks();

    expect(mockSendAlert).not.toHaveBeenCalled();
  });
});

describe("loadChargebacks", () => {
  it("loads every chargeback, or one tournament's", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });

    await loadChargebacks();
    await loadChargebacks("t-1");

    expect(mockRpc).toHaveBeenNthCalledWith(1, "list_chargebacks", {});
    expect(mockRpc).toHaveBeenNthCalledWith(2, "list_chargebacks", {
      p_tournament_id: "t-1",
    });
  });
});
