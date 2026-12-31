import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, tables, mockSendOutcome } = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "single"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(tables[table]?.shift() ?? { data: null, error: null }).then(
        onfulfilled,
        onrejected,
      );
    return b;
  }

  return {
    tables,
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
    mockSendOutcome: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

vi.mock("@/services/email/email", () => ({
  sendRefundOutcomeEmail: mockSendOutcome,
}));

import { notifyRefundSettlement } from "../notify";

const REFUND = 55;

const FARID = { first_name: "Farid", last_name: "Hamzah", user_id: "farid-id" };
const AINA = { first_name: "Aina", last_name: "Rahman", user_id: null };

function line(
  participant: unknown = FARID,
  reason = "tournament_cancelled",
  grossCents = 11000,
) {
  return {
    reason,
    payment: { gross_amount_cents: grossCents },
    registration: { participant },
  };
}

function givenRefund(
  checkout: Record<string, unknown> = {},
  refunds: unknown[] = [line()],
) {
  tables.checkout_refunds = [
    {
      data: {
        checkout_attempt: {
          payment_method: "razer_grabpay",
          payer_user_id: "farid-id",
          payer: { email: "farid@example.com", first_name: "Farid" },
          tournament: { name: "KL Open" },
          ...checkout,
        },
        refunds,
      },
      error: null,
    },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  mockSendOutcome.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("notifyRefundSettlement", () => {
  it("writes to the payer in their saved language", async () => {
    givenRefund({
      payment_method: "visa",
      payer: { email: "farid@example.com", first_name: "Farid", locale: "ms" },
      tournament: null,
    });
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({
        tournamentName: "kejohanan anda",
        paymentMethod: "kad Visa anda",
      }),
      "ms",
    );
  });

  it("emails a completed refund when this call settled it", async () => {
    givenRefund();
    await notifyRefundSettlement(REFUND, { newly_settled: true, newly_failed: false });

    expect(mockSendOutcome).toHaveBeenCalledWith("farid@example.com", {
      recipientName: "Farid",
      aboutPlayers: [],
      tournamentName: "KL Open",
      amountCents: 11000,
      paymentMethod: "GrabPay",
      completed: true,
      duplicate: false,
    }, "en");
  });

  it("emails a guardian who paid, naming the dependent (#716)", async () => {
    givenRefund(
      {
        payer_user_id: "siti-id",
        payer: { email: "mum@example.com", first_name: "Siti" },
      },
      [line(AINA)],
    );
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).toHaveBeenCalledTimes(1);
    expect(mockSendOutcome).toHaveBeenCalledWith(
      "mum@example.com",
      expect.objectContaining({ recipientName: "Siti", aboutPlayers: ["Aina Rahman"] }), "en",
    );
  });

  it("sends one email for everybody in the refund, with the total", async () => {
    givenRefund({}, [
      line(FARID, "tournament_cancelled", 5500),
      line(AINA, "duplicate_payment", 2100),
    ]);
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).toHaveBeenCalledTimes(1);
    expect(mockSendOutcome).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({
        aboutPlayers: ["Farid Hamzah", "Aina Rahman"],
        amountCents: 7600,
        duplicate: false,
      }),
      "en",
    );
  });

  it("says so when it returns a second payment for the same entry (#1006)", async () => {
    givenRefund({}, [line(FARID, "duplicate_payment")]);
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({ duplicate: true }), "en",
    );
  });

  it("emails a failed refund when this call recorded the first failure", async () => {
    givenRefund();
    await notifyRefundSettlement(REFUND, { newly_settled: false, newly_failed: true });

    expect(mockSendOutcome).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({ completed: false }), "en",
    );
  });

  it.each([
    ["an already-processed refund", { newly_settled: false, newly_failed: false }],
    ["a missing result", null],
    ["a result without the flags (older function)", {}],
  ])("sends nothing for %s", async (_label, result) => {
    givenRefund();
    await notifyRefundSettlement(REFUND, result);

    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockSendOutcome).not.toHaveBeenCalled();
  });

  it("falls back when the name, tournament and payment method are missing", async () => {
    givenRefund(
      {
        payment_method: null,
        payer: { email: "farid@example.com", first_name: null },
        tournament: null,
      },
      [line(null)],
    );
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).toHaveBeenCalledWith("farid@example.com", {
      recipientName: "",
      aboutPlayers: [],
      tournamentName: "your tournament",
      amountCents: 11000,
      paymentMethod: "your original payment method",
      completed: true,
      duplicate: false,
    }, "en");
  });

  it("sends nothing when the payer has no address", async () => {
    givenRefund({ payer: null });
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).not.toHaveBeenCalled();
  });

  it("swallows a load error", async () => {
    tables.checkout_refunds = [{ data: null, error: { message: "db down" } }];
    await expect(
      notifyRefundSettlement(REFUND, { newly_settled: true }),
    ).resolves.toBeUndefined();
    expect(mockSendOutcome).not.toHaveBeenCalled();
  });

  it("swallows a send failure", async () => {
    givenRefund();
    mockSendOutcome.mockRejectedValue(new Error("resend down"));
    await expect(
      notifyRefundSettlement(REFUND, { newly_settled: true }),
    ).resolves.toBeUndefined();
  });
});
