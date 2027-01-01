import { expect, it, vi } from "vitest";

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));
vi.mock("@/services/supabase/server", () => ({
  createClient: async () => ({ rpc: mockRpc }),
}));

import { listRescheduleForms } from "../choices";

const row = (
  checkout_attempt_id: string,
  registration_id: string,
  over: object = {},
) => ({
  checkout_attempt_id,
  tournament_name: "KL Open",
  timezone: "Asia/Kuala_Lumpur",
  old_start_date: "2027-03-06",
  old_end_date: "2027-03-07",
  new_start_date: "2027-04-10",
  new_end_date: "2027-04-11",
  choice_deadline: "2027-01-17T04:00:00Z",
  registration_id,
  first_name: "Aina",
  last_name: "Tan",
  gross_amount_cents: 5000,
  refundable_cents: 5000,
  is_charged_back: false,
  ...over,
});

it("makes one form per checkout, with why a player has no choice", async () => {
  mockRpc.mockResolvedValue({
    data: [
      row("a1", "r1"),
      row("a1", "r2", { gross_amount_cents: 0, refundable_cents: 0 }),
      row("a1", "r3", {
        is_charged_back: true,
        first_name: null,
        last_name: null,
      }),
      row("a1", "r5", { refundable_cents: 2000 }),
      row("a1", "r6", { refundable_cents: 0 }),
      row("a2", "r4"),
    ],
    error: null,
  });
  const forms = await listRescheduleForms();
  expect(forms.map((f) => [f.checkout_attempt_id, f.players])).toEqual([
    [
      "a1",
      [
        {
          registration_id: "r1",
          name: "Aina Tan",
          refundable_cents: 5000,
          refund: "available",
        },
        {
          registration_id: "r2",
          name: "Aina Tan",
          refundable_cents: 0,
          refund: "free",
        },
        {
          registration_id: "r3",
          name: null,
          refundable_cents: 5000,
          refund: "charged_back",
        },
        expect.objectContaining({
          refundable_cents: 2000,
          refund: "available",
        }),
        expect.objectContaining({ refundable_cents: 0, refund: "refunded" }),
      ],
    ],
    ["a2", [expect.objectContaining({ registration_id: "r4" })]],
  ]);
  expect(forms[0]).not.toHaveProperty("registration_id");
});

it("throws when they can't be loaded", async () => {
  mockRpc.mockResolvedValue({ data: null, error: { message: "down" } });
  await expect(listRescheduleForms()).rejects.toThrow("down");
});
