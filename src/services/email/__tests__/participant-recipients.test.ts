import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, tables, eqCalls } = vi.hoisted(() => {
  const tables: Record<string, { data: unknown; error: unknown }> = {};
  const eqCalls: Array<[string, string, unknown]> = [];

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    b.select = vi.fn(() => b);
    for (const m of ["eq", "in"]) {
      b[m] = vi.fn((col: string, val: unknown) => {
        eqCalls.push([table, col, val]);
        return b;
      });
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(tables[table] ?? { data: null, error: null }).then(
        onfulfilled,
        onrejected,
      );
    return b;
  }

  return {
    tables,
    eqCalls,
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

import {
  canActInSettings,
  loadParticipantRecipients,
  loadParticipantRecipientsFor,
  nameForRecipient,
} from "../participant-recipients";

const PLAYER = "dddddddd-0000-4000-8000-000000000001";

function asPlayerRow(participant: Record<string, unknown>) {
  const { email, locale, account_type, ...rest } = participant;
  return {
    ...rest,
    account: account_type === "self" ? { email, locale } : null,
  };
}

function given(
  participant: Record<string, unknown> | null,
  guardians: Array<{
    email: string | null;
    first_name: string | null;
    locale?: string;
  }> = [],
) {
  tables.player_profiles = {
    data: participant ? [{ id: PLAYER, ...asPlayerRow(participant) }] : [],
    error: null,
  };
  tables.guardianships = {
    data: guardians.map((guardian) => ({
      dependent_player_id: PLAYER,
      guardian,
    })),
    error: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  eqCalls.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadParticipantRecipients", () => {
  it("emails a managed child's active guardians, who see the child's name", async () => {
    given(
      {
        email: null,
        contact_email: null,
        first_name: "Aina",
        last_name: "Rahman",
        account_type: "managed",
      },
      [
        { email: "mum@example.com", first_name: "Siti" },
        { email: "dad@example.com", first_name: "Rahman" },
      ],
    );

    const contacts = await loadParticipantRecipients(PLAYER);

    expect([...contacts!.recipients.values()]).toEqual([
      { email: "mum@example.com", name: "Siti", locale: "en" },
      { email: "dad@example.com", name: "Rahman", locale: "en" },
    ]);
    expect(
      nameForRecipient(contacts!, {
        email: "mum@example.com",
        name: "Siti",
        locale: "en",
      }),
    ).toBe("Aina Rahman");
    expect(eqCalls).toContainEqual(["guardianships", "status", "active"]);
    expect(eqCalls).toContainEqual([
      "guardianships",
      "dependent_player_id",
      [PLAYER],
    ]);
  });

  it("adds an adult dependent's contact email, written to them", async () => {
    given(
      {
        email: null,
        contact_email: "badrul@example.com",
        first_name: "Badrul",
        last_name: "Hisham",
        account_type: "managed",
      },
      [{ email: "carer@example.com", first_name: "Hana" }],
    );

    const contacts = await loadParticipantRecipients(PLAYER);

    expect([...contacts!.recipients.keys()]).toEqual([
      "carer@example.com",
      "badrul@example.com",
    ]);
    expect(
      nameForRecipient(contacts!, {
        email: "Badrul@example.com",
        name: "Badrul",
        locale: "en",
      }),
    ).toBeNull();
  });

  it("writes to the guardian when the contact email is the guardian's own", async () => {
    given(
      {
        email: null,
        contact_email: "Carer@Example.com",
        first_name: "Badrul",
        last_name: "Hisham",
        account_type: "managed",
      },
      [{ email: "carer@example.com", first_name: "Hana" }],
    );

    const contacts = await loadParticipantRecipients(PLAYER);

    expect(contacts!.recipients.size).toBe(1);
    expect(contacts!.participantAddresses.size).toBe(0);
  });

  it("emails a self-managed player and copies their helper", async () => {
    given(
      {
        email: "adam@example.com",
        contact_email: null,
        first_name: "Adam",
        last_name: "Adult",
        account_type: "self",
      },
      [{ email: "helper@example.com", first_name: "Hana" }],
    );

    const contacts = await loadParticipantRecipients(PLAYER);

    expect([...contacts!.recipients.keys()]).toEqual([
      "helper@example.com",
      "adam@example.com",
    ]);
    expect(contacts!.participantAddresses).toEqual(
      new Set(["adam@example.com"]),
    );
  });

  it("is just the player when nobody acts for them", async () => {
    given({
      email: "farid@example.com",
      contact_email: null,
      first_name: "Farid",
      last_name: null,
      account_type: "self",
    });

    const contacts = await loadParticipantRecipients(PLAYER);

    expect([...contacts!.recipients.values()]).toEqual([
      { email: "farid@example.com", name: "Farid", locale: "en" },
    ]);
    expect(contacts!.participant).toEqual({
      first_name: "Farid",
      last_name: null,
    });
  });

  it("writes to each person in their own language", async () => {
    given(
      {
        email: null,
        contact_email: "badrul@example.com",
        first_name: null,
        last_name: null,
        account_type: "managed",
        locale: "en",
      },
      [{ email: "carer@example.com", first_name: "Hana", locale: "ms" }],
    );

    const contacts = await loadParticipantRecipients(PLAYER);

    expect([...contacts!.recipients.values()]).toEqual([
      { email: "carer@example.com", name: "Hana", locale: "ms" },
      { email: "badrul@example.com", name: "", locale: "ms" },
    ]);
    expect(
      nameForRecipient(
        contacts!,
        contacts!.recipients.get("carer@example.com")!,
      ),
    ).toBe("pemain anda");
  });

  it("uses a self-managed player's own language for them", async () => {
    given(
      {
        email: "adam@example.com",
        contact_email: null,
        first_name: "Adam",
        last_name: null,
        account_type: "self",
        locale: "ms",
      },
      [{ email: "helper@example.com", first_name: "Hana", locale: "en" }],
    );

    const contacts = await loadParticipantRecipients(PLAYER);

    expect(contacts!.recipients.get("adam@example.com")!.locale).toBe("ms");
    expect(contacts!.recipients.get("helper@example.com")!.locale).toBe("en");
  });

  it("returns null and logs when the player can't be loaded", async () => {
    tables.users = { data: null, error: { message: "boom" } };
    expect(await loadParticipantRecipients(PLAYER)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  it("returns null and logs when the player doesn't exist", async () => {
    given(null);
    expect(await loadParticipantRecipients(PLAYER)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("loadParticipantRecipientsFor", () => {
  const OTHER = "dddddddd-0000-4000-8000-000000000002";

  it("loads many players in two queries, each with their own guardians", async () => {
    tables.player_profiles = {
      data: [
        {
          id: PLAYER,
          contact_email: null,
          first_name: "Aina",
          last_name: "Rahman",
          account: null,
        },
        {
          id: OTHER,
          contact_email: null,
          first_name: "Farid",
          last_name: null,
          account: { email: "farid@example.com", locale: "en" },
        },
      ],
      error: null,
    };
    tables.guardianships = {
      data: [
        {
          dependent_player_id: PLAYER,
          guardian: { email: "mum@example.com", first_name: "Siti" },
        },
      ],
      error: null,
    };

    const all = await loadParticipantRecipientsFor([PLAYER, OTHER, PLAYER]);

    expect(mockFrom).toHaveBeenCalledTimes(2);
    expect(eqCalls).toContainEqual(["player_profiles", "id", [PLAYER, OTHER]]);
    expect([...all!.get(PLAYER)!.recipients.keys()]).toEqual([
      "mum@example.com",
    ]);
    expect([...all!.get(OTHER)!.recipients.keys()]).toEqual([
      "farid@example.com",
    ]);
  });

  it("asks nothing for no players", async () => {
    expect(await loadParticipantRecipientsFor([])).toEqual(new Map());
    expect(mockFrom).not.toHaveBeenCalled();
  });
});

describe("canActInSettings (#716)", () => {
  it("is true only for a self-managed player's own address", async () => {
    given(
      {
        email: "adam@example.com",
        contact_email: null,
        first_name: "Adam",
        last_name: "Adult",
        account_type: "self",
      },
      [{ email: "helper@example.com", first_name: "Hana" }],
    );
    const contacts = (await loadParticipantRecipients(PLAYER))!;
    expect(contacts.participantCanSignIn).toBe(true);
    expect(
      canActInSettings(contacts, {
        email: "adam@example.com",
        name: "Adam",
        locale: "en",
      }),
    ).toBe(true);
    expect(
      canActInSettings(contacts, {
        email: "helper@example.com",
        name: "Hana",
        locale: "en",
      }),
    ).toBe(false);
  });

  it("is false for a dependent's contact email, who has no login", async () => {
    given({
      email: null,
      contact_email: "badrul@example.com",
      first_name: "Badrul",
      last_name: "Hisham",
      account_type: "managed",
    });
    const contacts = (await loadParticipantRecipients(PLAYER))!;
    expect(contacts.participantCanSignIn).toBe(false);
    expect(
      canActInSettings(contacts, {
        email: "badrul@example.com",
        name: "Badrul",
        locale: "en",
      }),
    ).toBe(false);
  });
});
