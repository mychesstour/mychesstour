import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  results,
  mockFrom,
  mockSendRescheduled,
  mockSendReview,
  mockSendCancellation,
  mockLoadContacts,
  mockChargedBack,
} = vi.hoisted(() => {
  const results: Record<string, { data: unknown; error: unknown }> = {};
  function builder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "single"]) b[m] = vi.fn(() => b);
    b.then = (onfulfilled: (v: unknown) => unknown) =>
      Promise.resolve(results[table]).then(onfulfilled);
    return b;
  }
  return {
    results,
    mockFrom: vi.fn((table: string) => builder(table)),
    mockSendRescheduled: vi.fn(),
    mockSendReview: vi.fn(),
    mockSendCancellation: vi.fn(),
    mockLoadContacts: vi.fn(),
    mockChargedBack: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/registrations/charged-back", () => ({
  loadChargedBackIds: mockChargedBack,
}));
vi.mock("@/services/email/email", () => ({
  sendTournamentRescheduledEmail: mockSendRescheduled,
  sendRescheduleReviewEmail: mockSendReview,
  sendCancellationReviewEmail: mockSendCancellation,
}));
vi.mock("@/services/email/participant-recipients", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/email/participant-recipients")
  >()),
  loadParticipantRecipientsFor: mockLoadContacts,
}));

import { notifyCancellationReviewers } from "@/services/cancellations/notify";
import {
  loadOrgManagerRecipients,
  notifyRescheduledPlayers,
  notifyRescheduleReviewers,
} from "../notify";

const DATES = {
  oldStart: "2027-03-06",
  oldEnd: "2027-03-07",
  newStart: "2027-04-10",
  newEnd: "2027-04-11",
  timeZone: "Asia/Kuala_Lumpur",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockSendRescheduled.mockResolvedValue(undefined);
  mockSendReview.mockResolvedValue(undefined);
  mockSendCancellation.mockResolvedValue(undefined);
  mockChargedBack.mockResolvedValue({ ids: new Set(), error: null });
  results.organization_staff = {
    data: [
      {
        user: { email: "Owner@x.com", first_name: "Olivia", locale: "ms" },
        roles: { name: "owner" },
      },
      {
        user: { email: "admin@x.com", first_name: "Adi", locale: "en" },
        roles: { name: "admin" },
      },
      {
        user: { email: "staff@x.com", first_name: "Sam", locale: "en" },
        roles: { name: "member" },
      },
      {
        user: { email: null, first_name: "Nobody", locale: "en" },
        roles: { name: "admin" },
      },
    ],
    error: null,
  };
  results.organizations = {
    data: { name: "KL Chess", email: "hello@x.com" },
    error: null,
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadOrgManagerRecipients", () => {
  it("lists owners and admins plus the organization's address in the owner's language", async () => {
    expect(await loadOrgManagerRecipients("org-1")).toEqual([
      { email: "Owner@x.com", name: "Olivia", locale: "ms" },
      { email: "admin@x.com", name: "Adi", locale: "en" },
      { email: "hello@x.com", name: "KL Chess", locale: "ms" },
    ]);
  });

  it("doesn't repeat the organization's address when a manager uses it", async () => {
    results.organizations = {
      data: { name: "KL Chess", email: "owner@X.com" },
      error: null,
    };
    expect(await loadOrgManagerRecipients("org-1")).toHaveLength(2);
  });

  it("is null when the members can't be loaded", async () => {
    results.organization_staff = {
      data: null,
      error: { message: "boom" },
    };
    expect(await loadOrgManagerRecipients("org-1")).toBeNull();
  });
});

describe("requests closed at the start", () => {
  it.each([
    [
      "a cancellation",
      () =>
        notifyCancellationReviewers("org-1", {
          tournamentName: "KL Open",
          approved: false,
          closedAtStart: true,
        }),
      mockSendCancellation,
    ],
    [
      "new dates",
      () =>
        notifyRescheduleReviewers("org-1", {
          tournamentName: "KL Open",
          approved: false,
          dates: DATES,
          closedAtStart: true,
        }),
      mockSendReview,
    ],
  ])("says so in each manager's language, for %s", async (_kind, run, send) => {
    await run();

    const reasons = new Map(
      send.mock.calls.map(([, params, locale]) => [
        locale,
        params.rejectionReason,
      ]),
    );
    expect(reasons.get("en")).toMatch(/^Nobody reviewed it before/);
    expect(reasons.get("ms")).toMatch(/^Permohonan ini tidak disemak/);
  });
});

describe("notifyRescheduleReviewers", () => {
  it("emails each manager in their language", async () => {
    await notifyRescheduleReviewers("org-1", {
      tournamentName: "KL Open",
      approved: true,
      dates: DATES,
      choiceDeadline: "2027-01-17T04:00:00Z",
    });
    expect(mockSendReview).toHaveBeenCalledTimes(3);
    expect(mockSendReview).toHaveBeenCalledWith(
      "Owner@x.com",
      expect.objectContaining({
        recipientName: "Olivia",
        approved: true,
        dates: DATES,
      }),
      "ms",
    );
  });

  it("logs failed sends without throwing", async () => {
    mockSendReview.mockRejectedValueOnce(new Error("down"));
    await notifyRescheduleReviewers("org-1", {
      tournamentName: "KL Open",
      approved: false,
      dates: DATES,
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/1\/3/));
  });

  it("sends nothing when managers can't be loaded", async () => {
    results.organization_staff = {
      data: null,
      error: { message: "boom" },
    };
    await notifyRescheduleReviewers("org-1", {
      tournamentName: "KL Open",
      approved: false,
      dates: DATES,
    });
    expect(mockSendReview).not.toHaveBeenCalled();
  });
});

describe("notifyRescheduledPlayers", () => {
  const params = {
    tournamentName: "KL Open",
    dates: DATES,
    choiceDeadline: "2027-01-17T04:00:00Z",
    reason: "Hall flooded",
  };

  function contacts(
    email: string,
    first: string,
    extra: [string, string][] = [],
  ) {
    return {
      participant: { first_name: first, last_name: "Tan" },
      participantCanSignIn: true,
      recipients: new Map([
        [email, { email, name: first, locale: "en" as const }],
        ...extra.map(
          ([e, n]) =>
            [e, { email: e, name: n, locale: "en" as const }] as const,
        ),
      ]),
      participantAddresses: new Set([email]),
    };
  }

  it("emails each participant, their guardian and the payer once", async () => {
    results.tournament_reschedule_responses = {
      data: [
        {
          registration: {
            player_id: "u1",
            payment: {
              payer: { email: "payer@x.com", first_name: "Pat", locale: "ms" },
            },
          },
        },
        {
          registration: {
            player_id: "u2",
            payment: {
              payer: { email: "b@x.com", first_name: "Ben", locale: "en" },
            },
          },
        },
        { registration: { player_id: null, payment: null } },
      ],
      error: null,
    };
    mockLoadContacts.mockResolvedValue(
      new Map([
        ["u1", contacts("a@x.com", "Aina", [["guardian@x.com", "Gina"]])],
        ["u2", contacts("b@x.com", "Ben")],
      ]),
    );

    await notifyRescheduledPlayers(4, params);

    expect(mockLoadContacts).toHaveBeenCalledWith(["u1", "u2"]);
    expect(mockSendRescheduled.mock.calls.map((c) => c[0])).toEqual([
      "a@x.com",
      "guardian@x.com",
      "payer@x.com",
      "b@x.com",
    ]);
    expect(
      mockSendRescheduled.mock.calls
        .filter(([, sent]) => sent.entries[0].isPayer)
        .map(([email]) => email),
    ).toEqual(["payer@x.com", "b@x.com"]);
    expect(mockSendRescheduled).toHaveBeenCalledWith(
      "a@x.com",
      expect.objectContaining({
        recipientName: "Aina",
        entries: [
          expect.objectContaining({
            playerName: "Aina Tan",
            isRecipient: true,
          }),
        ],
        reason: "Hall flooded",
      }),
      "en",
    );
    expect(mockSendRescheduled).toHaveBeenCalledWith(
      "guardian@x.com",
      expect.objectContaining({
        entries: [
          expect.objectContaining({
            playerName: "Aina Tan",
            isRecipient: false,
          }),
        ],
      }),
      "en",
    );
    expect(mockSendRescheduled).toHaveBeenCalledWith(
      "payer@x.com",
      expect.anything(),
      "ms",
    );
  });

  it("sends a payer of several checkouts one email, and a guardian only their players (#1250)", async () => {
    const payer = { email: "pat@x.com", first_name: "Pat", locale: "en" };
    const entry = (n: number, checkout_attempt_id: string) => ({
      registration: {
        id: `r${n}`,
        tournament_id: "t1",
        player_id: `u${n}`,
        payment: {
          id: n,
          gross_amount_cents: n === 3 ? 0 : 5000,
          refunds: [],
          checkout_attempt_id,
          payer,
        },
      },
    });
    results.tournament_reschedule_responses = {
      data: [entry(4, "c2"), entry(1, "c1"), entry(2, "c1"), entry(3, "c1")],
      error: null,
    };
    mockLoadContacts.mockResolvedValue(
      new Map([
        ["u1", contacts("pat@x.com", "Pat")],
        ["u2", contacts("b@x.com", "Ben", [["g@x.com", "Gina"]])],
        ["u3", contacts("c@x.com", "Cal", [["g@x.com", "Gina"]])],
        ["u4", contacts("d@x.com", "Dee")],
      ]),
    );

    await notifyRescheduledPlayers(4, params);

    const told = mockSendRescheduled.mock.calls.map(([to, { entries }]) => [
      to,
      entries.map(
        (e: Record<string, unknown>) =>
          `${e.playerName} ${e.refund} ${e.checkoutId}${e.isPayer ? " payer" : ""}`,
      ),
    ]);
    expect(told).toHaveLength(5);
    expect(Object.fromEntries(told)).toEqual({
      "pat@x.com": [
        "Pat Tan available c1 payer",
        "Ben Tan available c1 payer",
        "Cal Tan free c1 payer",
        "Dee Tan available c2 payer",
      ],
      "g@x.com": ["Ben Tan available c1", "Cal Tan free c1"],
      "b@x.com": ["Ben Tan available c1"],
      "c@x.com": ["Cal Tan free c1"],
      "d@x.com": ["Dee Tan available c2"],
    });
  });

  it("says which players have no refund to choose", async () => {
    const entry = (
      id: string,
      player: string,
      cents: number,
      refundedCents = 0,
    ) => ({
      registration: {
        id,
        tournament_id: "t1",
        player_id: player,
        payment: {
          gross_amount_cents: cents,
          refunds: [{ amount_cents: refundedCents }],
          payer: null,
        },
      },
    });
    results.tournament_reschedule_responses = {
      data: [
        entry("r1", "u1", 5000),
        entry("r2", "u2", 0),
        entry("r3", "u3", 5000),
        entry("r4", "u4", 5000, 5000),
      ],
      error: null,
    };
    mockChargedBack.mockResolvedValue({ ids: new Set(["r3"]), error: null });
    mockLoadContacts.mockResolvedValue(
      new Map([
        ["u1", contacts("paid@x.com", "Pia")],
        ["u2", contacts("free@x.com", "Fay")],
        ["u3", contacts("disputed@x.com", "Dee")],
        ["u4", contacts("refunded@x.com", "Ren")],
      ]),
    );

    await notifyRescheduledPlayers(4, params);

    expect(mockChargedBack).toHaveBeenCalledWith(["t1"]);
    expect(
      mockSendRescheduled.mock.calls.map((c) => [c[0], c[1].entries[0].refund]),
    ).toEqual([
      ["paid@x.com", "available"],
      ["free@x.com", "free"],
      ["disputed@x.com", "charged_back"],
      ["refunded@x.com", "refunded"],
    ]);
  });

  it("sends nothing when the choices can't be loaded", async () => {
    results.tournament_reschedule_responses = {
      data: null,
      error: { message: "boom" },
    };
    await notifyRescheduledPlayers(4, params);
    expect(mockLoadContacts).not.toHaveBeenCalled();
    expect(mockSendRescheduled).not.toHaveBeenCalled();
  });

  it("sends nothing when contacts can't be loaded", async () => {
    results.tournament_reschedule_responses = {
      data: [{ registration: { player_id: "u1", payment: null } }],
      error: null,
    };
    mockLoadContacts.mockResolvedValue(null);
    await notifyRescheduledPlayers(4, params);
    expect(mockSendRescheduled).not.toHaveBeenCalled();
  });
});
