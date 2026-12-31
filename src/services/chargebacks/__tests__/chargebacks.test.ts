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
  remindAdminsOfOpenChargebacks,
} from "../chargebacks";

const RECORDED = {
  recorded: true,
  chargeback_id: 1,
  tournament_id: "t-1",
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
      p_gateway_chargeback_id: "cb-pay-1",
      p_gateway_transaction_id: "purchase-1",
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
        chargeback_id: 1,
        tournament_id: "t-1",
        restored_cents: 10000,
        refund_by_hand_cents: 0,
      },
      error: null,
    });

    await recordChargebackReversal("cb-pay-1", "purchase-1");
    await runAfterCallbacks();

    expect(mockRpc).toHaveBeenCalledWith("record_chargeback_reversal", {
      p_gateway_reversal_id: "cb-pay-1",
      p_gateway_transaction_id: "purchase-1",
    });
    expect(mockSendAlert.mock.calls[0][1]).toMatchObject({
      alert: "chargeback_reversed",
      amountCents: 10000,
    });
  });

  it("says when a cancelled tournament now owes the payer", async () => {
    mockRpc.mockResolvedValue({
      data: {
        recorded: true,
        chargeback_id: 1,
        tournament_id: "t-1",
        restored_cents: 10000,
        refund_by_hand_cents: 10000,
      },
      error: null,
    });

    await recordChargebackReversal("cb-pay-1", "purchase-1");
    await runAfterCallbacks();

    expect(JSON.stringify(mockSendAlert.mock.calls[0][1])).toMatch(
      /cancelled, so RM 100\.00 is now owed to the payer/,
    );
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

describe("remindAdminsOfOpenChargebacks", () => {
  const OPEN = {
    id: 1,
    status: "open",
    tournament_id: "t-1",
    tournament_name: "KL Open",
    organization_name: "KL Club",
    payer_name: "Pat Payer",
    player_names: ["Kai Kid"],
    amount_cents: 10000,
    booked_cents: 10000,
    opened_at: "2026-12-05T17:00:00Z",
  };

  it("emails every admin about each open chargeback, and no resolved one", async () => {
    mockAdmins.mockResolvedValue(
      new Map([
        ["a-1", { email: "ops@mct.test", name: "Ops", locale: "en" }],
        ["a-2", { email: "two@mct.test", name: "Two", locale: "en" }],
      ]),
    );
    mockRpc.mockResolvedValue({
      data: [
        OPEN,
        { ...OPEN, id: 2, tournament_name: "Ipoh Open", booked_cents: 0 },
        { ...OPEN, id: 3, status: "lost" },
        { ...OPEN, id: 4, status: "reversed" },
      ],
      error: null,
    });

    expect(await remindAdminsOfOpenChargebacks()).toEqual({
      open: 2,
      recipients: 2,
    });

    expect(mockAdmins).toHaveBeenCalledWith("platform.chargeback.read");
    expect(mockSendAlert).toHaveBeenCalledTimes(4);
    expect(mockSendAlert).toHaveBeenCalledWith("two@mct.test", {
      alert: "chargeback_still_open",
      recipientName: "Two",
      tournamentName: "KL Open",
      organizationName: "KL Club",
      amountCents: 10000,
      detail: "Open since 6 Dec 2026.",
      path: "/admin/chargebacks",
    });
    expect(mockSendAlert.mock.calls[2][1]).toMatchObject({
      tournamentName: "Ipoh Open",
      detail: expect.stringMatching(/correct the ledger by hand/),
    });
  });

  it("emails nobody when none is open", async () => {
    mockRpc.mockResolvedValue({
      data: [{ ...OPEN, status: "lost" }],
      error: null,
    });

    expect(await remindAdminsOfOpenChargebacks()).toEqual({
      open: 0,
      recipients: 0,
    });
    expect(mockSendAlert).not.toHaveBeenCalled();
  });

  it("carries on when one email fails", async () => {
    mockRpc.mockResolvedValue({
      data: [OPEN, { ...OPEN, id: 2 }],
      error: null,
    });
    mockSendAlert.mockRejectedValueOnce(new Error("bounced"));

    await remindAdminsOfOpenChargebacks();

    expect(mockSendAlert).toHaveBeenCalledTimes(2);
  });

  it("fails when the chargebacks can't be read or nobody can be reminded", async () => {
    const error = { message: "db down" };
    mockRpc.mockResolvedValueOnce({ data: null, error });
    await expect(remindAdminsOfOpenChargebacks()).rejects.toBe(error);

    mockRpc.mockResolvedValue({ data: [OPEN], error: null });
    mockAdmins.mockResolvedValue(new Map());
    await expect(remindAdminsOfOpenChargebacks()).rejects.toThrow(
      /No platform admins/,
    );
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
