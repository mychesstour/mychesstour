import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockRpc,
  mockSendReminder,
  mockSendCancelled,
  mockRecipients,
  mockPool,
  mockNotifyAdmins,
  mockQueueReturn,
} = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockSendReminder: vi.fn(),
  mockSendCancelled: vi.fn(),
  mockRecipients: vi.fn(),
  mockPool: vi.fn(),
  mockNotifyAdmins: vi.fn(),
  mockQueueReturn: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));
vi.mock("@/services/email/email", () => ({
  sendFundingDeadlineReminderEmail: mockSendReminder,
  sendUnfundedTournamentCancelledEmail: mockSendCancelled,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadOrganizationRecipients: mockRecipients,
}));
vi.mock("../pool", () => ({ loadPrizePoolPosition: mockPool }));
vi.mock("../notify", () => ({ notifyAdminsOfPrizes: mockNotifyAdmins }));
vi.mock("../returns", () => ({ queuePrizePoolReturn: mockQueueReturn }));

import {
  cancelUnfundedTournament,
  remindUnfundedTournament,
} from "../unfunded";

const TOURNAMENT = {
  id: "t-1",
  name: "KL Open",
  organization_id: "org-1",
  timezone: "Asia/Kuala_Lumpur",
  start_date: "2026-12-30",
  registration_deadline: "2026-12-28T15:59:00Z",
  funding_reminder_sent_at: null,
  organization: { name: "KL Club" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockRecipients.mockResolvedValue(
    new Map([
      ["u-1", { email: "owner@club.test", name: "Aina", locale: "ms" }],
    ]),
  );
  mockPool.mockResolvedValue({
    ok: true,
    position: { declared_cents: 30000, funded_cents: 10000 },
  });
  mockSendReminder.mockResolvedValue(undefined);
  mockSendCancelled.mockResolvedValue(undefined);
  mockQueueReturn.mockResolvedValue({
    tournamentId: "t-1",
    reason: "tournament_cancelled",
    queued: 1,
    totalCents: 10000,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("remindUnfundedTournament", () => {
  it("claims the reminder, then emails every organization manager in their language", async () => {
    await expect(
      remindUnfundedTournament(TOURNAMENT, "deadline_near"),
    ).resolves.toBe("reminded");
    expect(mockRpc).toHaveBeenCalledWith("claim_funding_reminder", {
      p_tournament_id: "t-1",
    });
    expect(mockSendReminder).toHaveBeenCalledWith(
      "owner@club.test",
      expect.objectContaining({
        orgName: "KL Club",
        tournamentName: "KL Open",
        stage: "deadline_near",
        unfundedCents: 20000,
        registrationDeadline: TOURNAMENT.registration_deadline,
        startDate: "2026-12-30",
        manageUrl: expect.stringContaining(
          "/ms/my/organizations/org-1/tournaments/t-1",
        ),
      }),
      "ms",
    );
  });

  it("sends nothing when another run already claimed it", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    await expect(
      remindUnfundedTournament(TOURNAMENT, "deadline_near"),
    ).resolves.toBe("already_reminded");
    expect(mockSendReminder).not.toHaveBeenCalled();
  });

  it("reports an error when the claim fails, and sends nothing", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(
      remindUnfundedTournament(TOURNAMENT, "deadline_passed"),
    ).resolves.toBe("error");
    expect(mockSendReminder).not.toHaveBeenCalled();
  });
});

describe("cancelUnfundedTournament", () => {
  it("cancels, queues the pool's return and tells the organizer and the admins", async () => {
    await expect(cancelUnfundedTournament(TOURNAMENT)).resolves.toBe(true);
    expect(mockRpc).toHaveBeenCalledWith("cancel_unfunded_tournament", {
      p_tournament_id: "t-1",
    });
    expect(mockQueueReturn).toHaveBeenCalledWith("t-1");
    expect(mockSendCancelled).toHaveBeenCalledWith(
      "owner@club.test",
      expect.objectContaining({
        tournamentName: "KL Open",
        startDate: "2026-12-30",
        fundedCents: 10000,
      }),
      "ms",
    );
    expect(mockNotifyAdmins).toHaveBeenCalledWith(
      "t-1",
      "unfunded_cancelled",
      10000,
    );
  });

  it("does nothing more when the database didn't cancel it", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    await expect(cancelUnfundedTournament(TOURNAMENT)).resolves.toBe(false);
    expect(mockQueueReturn).not.toHaveBeenCalled();
    expect(mockSendCancelled).not.toHaveBeenCalled();
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });

  it("is false when the cancel fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(cancelUnfundedTournament(TOURNAMENT)).resolves.toBe(false);
    expect(mockSendCancelled).not.toHaveBeenCalled();
  });

  it("still tells everyone when the return couldn't be queued; the daily run retries it", async () => {
    mockQueueReturn.mockResolvedValue({ error: { message: "locked" } });
    await expect(cancelUnfundedTournament(TOURNAMENT)).resolves.toBe(true);
    expect(mockSendCancelled).toHaveBeenCalled();
    expect(mockNotifyAdmins).toHaveBeenCalled();
  });
});
