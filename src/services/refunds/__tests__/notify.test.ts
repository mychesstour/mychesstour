import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, mockRpc, tables, mockSendOutcome, mockSendSummary } = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "in", "order"]) {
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
    mockRpc: vi.fn(),
    mockSendOutcome: vi.fn(),
    mockSendSummary: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/email/email", () => ({
  sendRefundOutcomeEmail: mockSendOutcome,
  sendRefundSummaryEmail: mockSendSummary,
}));

import { notifyRefundSettlement, sendRefundSummary } from "../notify";

const REFUND = 55;

const FARID = { first_name: "Farid", last_name: "Hamzah", user_id: "farid-id" };
const AINA = { first_name: "Aina", last_name: "Rahman", user_id: null };

function line(
  participant: unknown = FARID,
  reason = "tournament_cancelled",
  amountCents = 11000,
  note: string | null = null,
) {
  return {
    reason,
    note,
    amount_cents: amountCents,
    registration: { participant },
  };
}

const CHECKOUT = {
  payment_method: "razer_grabpay",
  payer_user_id: "farid-id",
  tournament_id: "t-1",
  payer: { email: "farid@example.com", first_name: "Farid" },
  tournament: { name: "KL Open" },
};

function givenRefund(
  checkout: Record<string, unknown> = {},
  refunds: Record<string, unknown>[] = [line()],
  outcome = "completed",
) {
  const data = refunds.map((refund, i) => ({
    id: i + 1,
    checkout_refund: { checkout_attempt: { ...CHECKOUT, ...checkout } },
    ...refund,
  }));
  tables.refunds = [
    { data, error: null },
    { data, error: null },
  ];
  mockRpc.mockResolvedValue({
    data: data.map(({ id }) => ({ refund_id: id, outcome })),
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  mockSendOutcome.mockResolvedValue(undefined);
  mockSendSummary.mockResolvedValue(undefined);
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
      partReason: null,
    }, "en");
  });

  it("gives the reason for a refund of part of the fee (#1281)", async () => {
    givenRefund({}, [line(FARID, "overcharged", 3000, "Fee set too high")]);
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({
        amountCents: 3000,
        partReason: "Fee set too high",
      }),
      "en",
    );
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

  it("sends one summary for every refund the payer has in the tournament (#1251)", async () => {
    givenRefund({}, [
      line(FARID, "tournament_cancelled", 5500),
      {
        ...line(AINA, "tournament_cancelled", 2100, "Fee set too high"),
        checkout_refund: {
          checkout_attempt: { ...CHECKOUT, payment_method: "fpx" },
        },
      },
    ]);
    mockRpc.mockResolvedValue({
      data: [
        { refund_id: 1, outcome: "completed" },
        { refund_id: 2, outcome: "failed" },
      ],
      error: null,
    });
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockRpc).toHaveBeenCalledWith("claim_refund_summary", {
      p_payer_user_id: "farid-id",
      p_tournament_id: "t-1",
      p_max_wait: "24 hours",
    });
    expect(mockSendOutcome).not.toHaveBeenCalled();
    expect(mockSendSummary.mock.calls).toEqual([
      [
        "farid@example.com",
        {
          recipientName: "Farid",
          tournamentName: "KL Open",
          refunds: [
            {
              playerName: "Farid Hamzah",
              amountCents: 5500,
              paymentMethod: "GrabPay",
              outcome: "completed",
              partReason: null,
            },
            {
              playerName: "Aina Rahman",
              amountCents: 2100,
              paymentMethod: expect.any(String),
              outcome: "failed",
              partReason: "Fee set too high",
            },
          ],
        },
        "en",
      ],
    ]);
  });

  it("sends nothing while the payer's other refunds are unfinished", async () => {
    givenRefund();
    mockRpc.mockResolvedValue({ data: [], error: null });
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).not.toHaveBeenCalled();
    expect(mockSendSummary).not.toHaveBeenCalled();
  });

  it("keeps a second payment's refund in its own email, for all its players", async () => {
    givenRefund({}, [
      line(FARID, "duplicate_payment", 5500),
      line(AINA, "duplicate_payment", 2100),
    ]);
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockSendSummary).not.toHaveBeenCalled();
    expect(mockSendOutcome).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({
        aboutPlayers: ["Farid Hamzah", "Aina Rahman"],
        amountCents: 7600,
        duplicate: true,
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
    givenRefund({}, [line()], "failed");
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
      partReason: null,
    }, "en");
  });

  it("sends nothing when the payer has no address", async () => {
    givenRefund({ payer: null });
    await notifyRefundSettlement(REFUND, { newly_settled: true });

    expect(mockSendOutcome).not.toHaveBeenCalled();
  });

  it("swallows a load error", async () => {
    tables.refunds = [{ data: null, error: { message: "db down" } }];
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

describe("sendRefundSummary", () => {
  it.each([
    ["the claim fails", { data: null, error: { message: "db down" } }],
    ["nothing is due any more", { data: [], error: null }],
  ])("sends nothing when %s", async (_label, claim) => {
    givenRefund();
    mockRpc.mockResolvedValue(claim);
    await expect(sendRefundSummary("farid-id", "t-1")).resolves.toBeUndefined();

    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockSendOutcome).not.toHaveBeenCalled();
    expect(mockSendSummary).not.toHaveBeenCalled();
  });
});
