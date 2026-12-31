import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantRecipients } from "@/services/email/participant-recipients";
import type { EmailRecipient } from "@/services/email/recipients";

const { mockFrom, mockIn, answer, mockConfirm, mockLoadContacts } = vi.hoisted(
  () => {
    const answer: { data: unknown; error: unknown } = { data: [], error: null };
    const mockIn = vi.fn(async () => ({ ...answer }));
    return {
      answer,
      mockIn,
      mockFrom: vi.fn(() => ({ select: vi.fn(() => ({ in: mockIn })) })),
      mockConfirm: vi.fn(),
      mockLoadContacts: vi.fn(),
    };
  },
);

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

vi.mock("@/services/email/email", () => ({
  sendRegistrationConfirmationEmail: mockConfirm,
}));

vi.mock("@/services/email/participant-recipients", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/email/participant-recipients")
  >()),
  loadParticipantRecipientsFor: mockLoadContacts,
}));

import { notifyRegistrationsConfirmed } from "../notify";

type Person = [email: string, name: string, locale?: EmailRecipient["locale"]];

const FARID: Person = ["farid@example.com", "Farid"];
const SITI: Person = ["mum@example.com", "Siti"];

function contacts(
  participantName: string,
  guardians: Person[],
  own: Person[] = [],
): ParticipantRecipients {
  return {
    participant: { first_name: participantName, last_name: null },
    participantCanSignIn: own.length > 0,
    recipients: new Map(
      [...guardians, ...own].map(([email, name, locale = "en"]) => [
        email.toLowerCase(),
        { email, name, locale },
      ]),
    ),
    participantAddresses: new Set(own.map(([email]) => email.toLowerCase())),
  };
}

const KL_OPEN = {
  name: "KL Open",
  slug: "kl-open-2026",
  start_date: "2026-08-10",
  end_date: "2026-08-12",
  timezone: "Asia/Kuala_Lumpur",
  venue_name: "Dewan Besar",
  venue_state: "Selangor",
};

function registration(
  player: string,
  cents: number,
  [email, first_name]: Person,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: `reg-${player}`,
    status: "confirmed",
    player_id: player,
    tournament: KL_OPEN,
    payment: { gross_amount_cents: cents, payer: { email, first_name } },
    ...overrides,
  };
}

function given(
  rows: ReturnType<typeof registration>[],
  people: Record<string, ParticipantRecipients>,
) {
  answer.data = rows;
  mockLoadContacts.mockResolvedValue(new Map(Object.entries(people)));
}

const notify = (...players: string[]) =>
  notifyRegistrationsConfirmed(players.map((player) => `reg-${player}`));

function sentTo(email: string) {
  const calls = mockConfirm.mock.calls.filter(([to]) => to === email);
  expect(calls).toHaveLength(1);
  return calls[0][1];
}

beforeEach(() => {
  vi.clearAllMocks();
  answer.data = [];
  answer.error = null;
  mockConfirm.mockResolvedValue(undefined);
  given([registration("farid", 5500, FARID)], {
    farid: contacts("Farid Hamzah", [], [FARID]),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a checkout for one player", () => {
  it("emails the player the tournament, venue-local dates, venue and fee paid", async () => {
    await notify("farid");

    expect(mockIn).toHaveBeenCalledWith("id", ["reg-farid"]);
    expect(mockLoadContacts).toHaveBeenCalledWith(["farid"]);
    expect(mockConfirm.mock.calls).toEqual([
      [
        "farid@example.com",
        {
          recipientName: "Farid",
          tournamentName: "KL Open",
          tournamentSlug: "kl-open-2026",
          tournamentDates: "10 Aug – 12 Aug 2026 (MYT)",
          venue: "Dewan Besar, Selangor",
          entries: [
            {
              playerName: "Farid Hamzah",
              isRecipient: true,
              isPayer: true,
              feePaidCents: 5500,
            },
          ],
        },
        "en",
      ],
    ]);
  });

  it("emails a dependent's guardians, naming the dependent (#716)", async () => {
    given([registration("aina", 5500, SITI)], {
      aina: contacts("Aina Rahman", [SITI, ["dad@example.com", "Rahman"]]),
    });
    await notify("aina");

    expect(mockConfirm).toHaveBeenCalledTimes(2);
    const entries = [
      { playerName: "Aina Rahman", isRecipient: false, feePaidCents: 5500 },
    ];
    expect(sentTo("mum@example.com")).toMatchObject({
      recipientName: "Siti",
      entries,
    });
    expect(sentTo("dad@example.com")).toMatchObject({
      recipientName: "Rahman",
      entries,
    });
  });

  it("adds an adult dependent's contact email, written to them", async () => {
    const hana: Person = ["carer@example.com", "Hana"];
    given([registration("badrul", 5500, hana)], {
      badrul: contacts("Badrul", [hana], [["badrul@example.com", "Badrul"]]),
    });
    await notify("badrul");

    expect(sentTo("badrul@example.com").entries[0].isRecipient).toBe(true);
    expect(sentTo("carer@example.com").entries[0].isRecipient).toBe(false);
  });

  it("also tells a payer who isn't a guardian any more", async () => {
    given([registration("aina", 5500, ["Former@Example.com", "Fiona"])], {
      aina: contacts("Aina Rahman", [SITI]),
    });
    await notify("aina");

    expect(sentTo("Former@Example.com")).toMatchObject({
      recipientName: "Fiona",
      entries: [{ playerName: "Aina Rahman", isRecipient: false }],
    });
  });

  it("names the venue's own timezone", async () => {
    given(
      [
        registration("farid", 5500, FARID, {
          tournament: {
            ...KL_OPEN,
            start_date: "2026-09-05",
            end_date: "2026-09-05",
            timezone: "Asia/Bangkok",
            venue_state: null,
          },
        }),
      ],
      { farid: contacts("Farid", [], [FARID]) },
    );
    await notify("farid");

    expect(sentTo("farid@example.com")).toMatchObject({
      tournamentDates: "5 Sept 2026 (ICT)",
      venue: "Dewan Besar",
    });
  });

  it("reports a free registration as 0 when there is no payment amount", async () => {
    given([registration("farid", 0, FARID, { payment: null })], {
      farid: contacts("Farid", [], [FARID]),
    });
    await notify("farid");
    expect(sentTo("farid@example.com").entries[0].feePaidCents).toBe(0);
  });
});

describe("a checkout for several players (#1228)", () => {
  const RAHMAN: Person = ["dad@example.com", "Rahman", "ms"];

  beforeEach(() => {
    given(
      [
        registration("kai", 0, FARID),
        registration("farid", 5000, FARID),
        registration("aina", 4000, FARID),
      ],
      {
        farid: contacts("Farid Hamzah", [], [FARID]),
        aina: contacts("Aina", [FARID, RAHMAN]),
        kai: contacts("Kai", [FARID, RAHMAN], [["kai@example.com", "Kai"]]),
      },
    );
  });

  it("sends the payer one email with every player and fee, in the order given", async () => {
    await notify("farid", "aina", "kai");

    expect(sentTo("farid@example.com")).toMatchObject({
      recipientName: "Farid",
      entries: [
        { playerName: "Farid Hamzah", isRecipient: true, feePaidCents: 5000 },
        { playerName: "Aina", isRecipient: false, feePaidCents: 4000 },
        { playerName: "Kai", isRecipient: false, feePaidCents: 0 },
      ],
    });
  });

  it("tells a guardian who didn't pay only about their own players, in their language", async () => {
    await notify("farid", "aina", "kai");

    const { entries } = sentTo("dad@example.com");
    expect(entries.map((e: { playerName: string }) => e.playerName)).toEqual([
      "Aina",
      "Kai",
    ]);
    expect(
      mockConfirm.mock.calls.find(([to]) => to === "dad@example.com")?.[2],
    ).toBe("ms");
  });

  it("tells a player with their own address only about their own entry", async () => {
    await notify("farid", "aina", "kai");

    expect(sentTo("kai@example.com").entries).toEqual([
      { playerName: "Kai", isRecipient: true, isPayer: false, feePaidCents: 0 },
    ]);
    expect(mockConfirm).toHaveBeenCalledTimes(3);
  });

  it("leaves out a registration that isn't confirmed any more", async () => {
    given(
      [
        registration("farid", 5000, FARID),
        registration("aina", 4000, FARID, { status: "cancelled" }),
      ],
      { farid: contacts("Farid", [], [FARID]) },
    );
    await notify("farid", "aina");

    expect(mockLoadContacts).toHaveBeenCalledWith(["farid"]);
    expect(sentTo("farid@example.com").entries).toHaveLength(1);
  });

  it("still tells the others when one player's contacts are missing", async () => {
    mockLoadContacts.mockResolvedValue(
      new Map([["farid", contacts("Farid", [], [FARID])]]),
    );
    await notify("farid", "aina");

    expect(sentTo("farid@example.com").entries).toHaveLength(1);
    expect(console.error).toHaveBeenCalled();
  });
});

describe("when there is nothing to send", () => {
  it("does nothing for no registrations", async () => {
    await notifyRegistrationsConfirmed([]);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("sends nothing unless the registration is confirmed", async () => {
    given([registration("farid", 5500, FARID, { status: "cancelled" })], {});
    await notify("farid");
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("sends nothing when there is nobody to email", async () => {
    given([registration("aina", 0, SITI, { payment: null })], {
      aina: contacts("Aina Rahman", []),
    });
    await notify("aina");
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("sends nothing when the recipients can't be loaded", async () => {
    mockLoadContacts.mockResolvedValue(null);
    await notify("farid");
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("logs and returns when the registrations can't be loaded", async () => {
    answer.data = null;
    answer.error = { message: "boom" };
    await expect(notify("farid")).resolves.toBeUndefined();
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("never throws when the send fails", async () => {
    mockConfirm.mockRejectedValue(new Error("resend down"));
    await expect(notify("farid")).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});
