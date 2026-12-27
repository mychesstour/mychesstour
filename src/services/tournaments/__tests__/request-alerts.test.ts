import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, results, mockSend, mockLoadAdmins } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  results: {} as Record<string, { data: unknown; error: unknown }>,
  mockSend: vi.fn(),
  mockLoadAdmins: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    rpc: mockRpc,
    from: (table: string) => ({
      select: () => ({
        eq: () => ({ single: () => Promise.resolve(results[table]) }),
      }),
    }),
  },
}));
vi.mock("@/services/email/email", () => ({
  sendAdminPayoutAlertEmail: mockSend,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadPlatformAdminRecipients: mockLoadAdmins,
}));

import { notifyAdminsOfRequest, sendRequestReminders } from "../request-alerts";

const tournament = {
  name: "KL Open",
  start_date: "2027-03-06",
  timezone: "Asia/Kuala_Lumpur",
  organization: { name: "KL Chess" },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockSend.mockResolvedValue(undefined);
  mockLoadAdmins.mockResolvedValue(
    new Map([
      ["ana@x.com", { email: "ana@x.com", name: "Ana", locale: "en" }],
      ["bo@x.com", { email: "bo@x.com", name: "Bo", locale: "en" }],
    ]),
  );
  results.tournament_cancellation_requests = {
    data: { reason: "Hall flooded", tournament },
    error: null,
  };
  results.tournament_reschedule_requests = {
    data: {
      reason: "Hall busy",
      new_start_date: "2027-04-10",
      new_end_date: "2027-04-11",
      tournament,
    },
    error: null,
  };
});

describe("notifyAdminsOfRequest", () => {
  it("emails every admin who can review a cancellation", async () => {
    await notifyAdminsOfRequest("cancellation", 4);

    expect(mockLoadAdmins).toHaveBeenCalledWith(
      "platform.tournament_cancellation.review",
    );
    expect(mockSend.mock.calls.map(([to]) => to)).toEqual([
      "ana@x.com",
      "bo@x.com",
    ]);
    expect(mockSend.mock.calls[0][1]).toEqual({
      alert: "cancellation_requested",
      recipientName: "Ana",
      tournamentName: "KL Open",
      organizationName: "KL Chess",
      detail: "The tournament starts on 6 Mar 2027. Reason given: Hall flooded",
      path: "/admin/cancellations",
    });
  });

  it("names the new dates in a reschedule", async () => {
    await notifyAdminsOfRequest("reschedule", 9);

    expect(mockLoadAdmins).toHaveBeenCalledWith(
      "platform.tournament_reschedule.review",
    );
    expect(mockSend.mock.calls[0][1]).toMatchObject({
      alert: "reschedule_requested",
      detail: expect.stringMatching(/New dates: 10 Apr.*11 Apr 2027/),
      path: "/admin/reschedules",
    });
  });

  it("logs a failure instead of throwing", async () => {
    mockLoadAdmins.mockRejectedValue(new Error("db down"));
    await expect(
      notifyAdminsOfRequest("cancellation", 4),
    ).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("sendRequestReminders", () => {
  it("reminds admins of each request the database returned", async () => {
    mockRpc.mockResolvedValue({
      data: [
        { kind: "cancellation", request_id: 4, stage: "three_days" },
        { kind: "reschedule", request_id: 9, stage: "one_day" },
      ],
      error: null,
    });

    await expect(sendRequestReminders()).resolves.toEqual({
      reminders: 2,
      failed: 0,
    });
    expect(mockSend.mock.calls.map(([, params]) => params.alert)).toEqual([
      "cancellation_waiting",
      "cancellation_waiting",
      "reschedule_waiting",
      "reschedule_waiting",
    ]);
  });

  it("counts a request it couldn't load and carries on", async () => {
    mockRpc.mockResolvedValue({
      data: [
        { kind: "cancellation", request_id: 4, stage: "one_day" },
        { kind: "reschedule", request_id: 9, stage: "one_day" },
      ],
      error: null,
    });
    results.tournament_cancellation_requests = {
      data: null,
      error: { message: "db down" },
    };

    await expect(sendRequestReminders()).resolves.toEqual({
      reminders: 2,
      failed: 1,
    });
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it("throws when the reminders can't be claimed", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    await expect(sendRequestReminders()).rejects.toThrow("db down");
  });
});
