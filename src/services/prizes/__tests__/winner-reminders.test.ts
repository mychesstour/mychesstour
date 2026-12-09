import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockFrom, mockSend, mockRecipients, orgResult } = vi.hoisted(
  () => {
    const orgResult: { value: { data: unknown; error: unknown } } = {
      value: { data: [], error: null },
    };
    const builder: Record<string, unknown> = {};
    for (const m of ["select", "in"]) builder[m] = vi.fn(() => builder);
    builder.then = (onfulfilled: (v: unknown) => unknown) =>
      Promise.resolve(orgResult.value).then(onfulfilled);
    return {
      orgResult,
      mockRpc: vi.fn(),
      mockFrom: vi.fn(() => builder),
      mockSend: vi.fn(),
      mockRecipients: vi.fn(),
    };
  },
);

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc, from: mockFrom },
}));
vi.mock("@/services/email/email", () => ({
  sendWinnersReminderEmail: mockSend,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadOrganizationRecipients: mockRecipients,
}));

import { sendWinnerReminders } from "../winner-reminders";

const row = (over: Record<string, unknown> = {}) => ({
  stage: "first",
  tournament_id: "t-1",
  organization_id: "org-1",
  name: "Merdeka Open",
  end_date: "2026-12-06",
  distribution: "organizer",
  ...over,
});

const recipients = (...emails: string[]) =>
  new Map(
    emails.map((email) => [
      email,
      { email, name: email.split("@")[0], locale: "en" as const },
    ]),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://mychesstour.com");
  orgResult.value = { data: [{ id: "org-1", name: "KL Chess" }], error: null };
  mockSend.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("sendWinnerReminders", () => {
  it("claims the due reminders and emails each organization's owners and admins", async () => {
    mockRpc.mockResolvedValue({
      data: [
        row(),
        row({
          tournament_id: "t-2",
          stage: "second",
          distribution: "platform",
        }),
      ],
      error: null,
    });
    mockRecipients.mockResolvedValue(
      recipients("owner@kl.test", "admin@kl.test"),
    );

    expect(await sendWinnerReminders()).toEqual({
      reminders: 2,
      emailed: 4,
      failed: 0,
    });
    expect(mockRpc).toHaveBeenCalledWith("claim_winner_reminders", {
      p_second_after_days: 7,
    });
    expect(mockRecipients).toHaveBeenCalledWith(["org-1"]);
    expect(mockSend).toHaveBeenCalledWith(
      "owner@kl.test",
      {
        recipientName: "owner",
        orgName: "KL Chess",
        tournamentName: "Merdeka Open",
        endDate: "2026-12-06",
        finalAfter: "2027-01-05",
        stage: "first",
        platformPrizes: false,
        manageUrl:
          "https://mychesstour.com/en/my/organizations/org-1/tournaments/t-1#winners",
      },
      "en",
    );
    expect(mockSend).toHaveBeenCalledWith(
      "admin@kl.test",
      expect.objectContaining({ stage: "second", platformPrizes: true }),
      "en",
    );
  });

  it("does nothing when no reminder is due", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    expect(await sendWinnerReminders()).toEqual({
      reminders: 0,
      emailed: 0,
      failed: 0,
    });
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("counts failed emails and recipients it couldn't load", async () => {
    mockRpc.mockResolvedValue({
      data: [row(), row({ tournament_id: "t-2", organization_id: "org-2" })],
      error: null,
    });
    mockRecipients
      .mockResolvedValueOnce(recipients("owner@kl.test", "admin@kl.test"))
      .mockRejectedValueOnce(new Error("boom"));
    mockSend
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("bounced"));

    expect(await sendWinnerReminders()).toEqual({
      reminders: 2,
      emailed: 1,
      failed: 2,
    });
  });

  it("falls back when the organization's name can't be read", async () => {
    mockRpc.mockResolvedValue({ data: [row()], error: null });
    orgResult.value = { data: null, error: { message: "boom" } };
    mockRecipients.mockResolvedValue(recipients("owner@kl.test"));
    await sendWinnerReminders();
    expect(mockSend.mock.calls[0][1].orgName).toBe("your organization");
  });

  it("throws when the reminders can't be claimed", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(sendWinnerReminders()).rejects.toThrow(
      "claim_winner_reminders failed: boom",
    );
  });
});
