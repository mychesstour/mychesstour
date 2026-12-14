import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

const {
  mockFrom,
  mockNotifyConfirmed,
  mockNotifyLateChoices,
  mockLoadAdmins,
  mockSendAlert,
  tables,
} = vi.hoisted(() => {
  const tables: Record<string, unknown> = {};
  const mockFrom = vi.fn((table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "maybeSingle"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: tables[table] ?? null, error: null }).then(ok);
    return b;
  });
  return {
    mockFrom,
    mockNotifyConfirmed: vi.fn(),
    mockNotifyLateChoices: vi.fn(),
    mockLoadAdmins: vi.fn(),
    mockSendAlert: vi.fn(),
    tables,
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/registrations/notify", () => ({
  notifyRegistrationConfirmed: mockNotifyConfirmed,
}));
vi.mock("@/services/reschedules/notify", () => ({
  notifyLateRescheduleChoices: mockNotifyLateChoices,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadPlatformAdminRecipients: mockLoadAdmins,
}));
vi.mock("@/services/email/email", () => ({
  sendAdminPayoutAlertEmail: mockSendAlert,
}));

import { followUpCheckoutSettlement } from "../follow-up";
import type { CheckoutSettlement } from "../settle";

const TOURNAMENT_ID = "tttttttt-0000-4000-8000-000000000001";
const ATTEMPT_ID = "cccccccc-0000-4000-8000-000000000001";

function settlement(
  overrides: Partial<CheckoutSettlement> = {},
): CheckoutSettlement {
  return {
    checkout_attempt_id: ATTEMPT_ID,
    registration_ids: [],
    already_processed: false,
    amount_mismatch: false,
    newly_confirmed: [],
    refund_queued: [],
    reschedule_request_id: null,
    reschedule_choice_opened: [],
    duplicate_payment: false,
    duplicate_registration_ids: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(tables)) delete tables[key];
  mockLoadAdmins.mockResolvedValue(
    new Map([
      [
        "admin@test.local",
        { email: "admin@test.local", name: "Ada", locale: "en" },
      ],
    ]),
  );
  mockSendAlert.mockResolvedValue(undefined);
});

describe("followUpCheckoutSettlement", () => {
  it("sends a confirmation for each newly confirmed registration", async () => {
    followUpCheckoutSettlement(
      TOURNAMENT_ID,
      "chip-1",
      settlement({ newly_confirmed: ["reg-1", "reg-2"] }),
    );
    await runAfterCallbacks();

    expect(mockNotifyConfirmed.mock.calls.map(([id]) => id)).toEqual([
      "reg-1",
      "reg-2",
    ]);
    expect(mockNotifyLateChoices).not.toHaveBeenCalled();
    expect(mockSendAlert).not.toHaveBeenCalled();
  });

  it("sends no confirmation for a registration refunded because the tournament was cancelled", async () => {
    followUpCheckoutSettlement(
      TOURNAMENT_ID,
      "chip-1",
      settlement({
        newly_confirmed: ["reg-1", "reg-2"],
        refund_queued: ["reg-1"],
      }),
    );
    await runAfterCallbacks();

    expect(mockNotifyConfirmed.mock.calls.map(([id]) => id)).toEqual(["reg-2"]);
  });

  it("emails the reschedule choice to registrations it opened one for", async () => {
    followUpCheckoutSettlement(
      TOURNAMENT_ID,
      "chip-1",
      settlement({
        newly_confirmed: ["reg-1"],
        reschedule_request_id: "req-1",
        reschedule_choice_opened: ["reg-1"],
      }),
    );
    await runAfterCallbacks();

    expect(mockNotifyLateChoices).toHaveBeenCalledWith("req-1", ["reg-1"]);
  });

  it("alerts the platform admins to a duplicate payment", async () => {
    tables.tournaments = { name: "Open", organizer: { name: "Org" } };
    tables.payments = [{ gross_amount_cents: 4300 }];

    followUpCheckoutSettlement(
      TOURNAMENT_ID,
      "chip-1",
      settlement({
        duplicate_payment: true,
        duplicate_registration_ids: ["reg-1"],
      }),
    );
    await runAfterCallbacks();

    expect(mockSendAlert).toHaveBeenCalledWith(
      "admin@test.local",
      expect.objectContaining({
        alert: "duplicate_payment",
        tournamentName: "Open",
        organizationName: "Org",
        amountCents: 4300,
        path: `/admin/tournaments/${TOURNAMENT_ID}`,
        detail: expect.stringContaining("chip-1"),
      }),
    );
  });
});
