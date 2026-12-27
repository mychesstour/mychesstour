import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, queues } = vi.hoisted(() => {
  const queues: Record<string, unknown[]> = {};
  const mockFrom = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    const next = () => Promise.resolve(queues[table]?.shift());
    chain.select = vi.fn(() => chain);
    chain.eq = vi.fn(() => chain);
    chain.order = vi.fn(next);
    chain.in = vi.fn(next);
    chain.maybeSingle = vi.fn(next);
    return chain;
  });
  return { mockFrom, queues };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => ({ from: mockFrom })),
}));

import {
  getHelperInvitationByToken,
  helperErrorResponse,
  helperInvitationUrl,
  loadHelpersOverview,
} from "../helpers";

const FUTURE = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
const PAST = new Date(Date.now() - 60 * 1000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(queues)) delete queues[key];
});

describe("getHelperInvitationByToken", () => {
  it("returns null for a malformed token without a query", async () => {
    expect(await getHelperInvitationByToken("nope")).toBeNull();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("describes a pending invitation with the hours left", async () => {
    queues.helper_invitations = [
      {
        data: {
          id: "i1",
          target_email: "carer@example.com",
          relationship: "carer",
          status: "pending",
          expires_at: FUTURE,
          player: { first_name: "Bea", last_name: "Player" },
        },
        error: null,
      },
    ];
    const view = await getHelperInvitationByToken("a".repeat(43));
    expect(view).toMatchObject({
      id: "i1",
      state: "pending",
      hoursLeft: 5,
      playerName: "Bea Player",
    });
  });

  it("reports a lapsed pending invitation as expired", async () => {
    queues.helper_invitations = [
      {
        data: {
          id: "i1",
          target_email: "carer@example.com",
          relationship: "carer",
          status: "pending",
          expires_at: PAST,
          player: null,
        },
        error: null,
      },
    ];
    const view = await getHelperInvitationByToken("a".repeat(43));
    expect(view?.state).toBe("expired");
    expect(view?.hoursLeft).toBe(0);
  });
});

describe("loadHelpersOverview", () => {
  it("lists helpers, pending invitations and only self-managed players helped", async () => {
    queues.guardianships = [
      {
        data: [
          {
            id: "g1",
            relationship: "carer",
            authorisation_method: "player_invite",
            created_at: "2026-11-01T00:00:00Z",
            guardian_user_id: "acc-hal",
          },
        ],
        error: null,
      },
      {
        data: [
          {
            id: "g2",
            relationship: "coach",
            authorisation_method: "player_invite",
            created_at: "2026-11-03T00:00:00Z",
            person: {
              first_name: "Ada",
              last_name: "Adult",
              user_id: "acc-ada",
            },
          },
          {
            id: "g3",
            relationship: "parent",
            authorisation_method: null,
            created_at: "2026-11-03T00:00:00Z",
            person: {
              first_name: "Kai",
              last_name: "Child",
              user_id: null,
            },
          },
        ],
        error: null,
      },
    ];
    queues.players = [
      {
        data: [{ user_id: "acc-hal", first_name: "Hal", last_name: "Helper" }],
        error: null,
      },
    ];
    queues.helper_invitations = [
      {
        data: [
          {
            id: "i1",
            target_email: "a@example.com",
            relationship: "carer",
            status: "pending",
            expires_at: FUTURE,
          },
          {
            id: "i2",
            target_email: "b@example.com",
            relationship: "other",
            status: "pending",
            expires_at: PAST,
          },
        ],
        error: null,
      },
    ];

    const result = await loadHelpersOverview("player", true);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.can_invite).toBe(false);
    expect(result.data.acts_for_others).toBe(true);
    expect(result.data.has_helper).toBe(true);
    expect(result.data.helpers).toEqual([
      {
        guardianship_id: "g1",
        name: "Hal Helper",
        relationship: "carer",
        authorisation_method: "player_invite",
        created_at: "2026-11-01T00:00:00Z",
      },
    ]);
    expect(result.data.invitations.map((i) => [i.id, i.state])).toEqual([
      ["i1", "pending"],
      ["i2", "expired"],
    ]);
    expect(result.data.helping.map((h) => h.guardianship_id)).toEqual(["g2"]);
  });

  it("lets an eligible player invite only while they act for nobody (#834)", async () => {
    queues.guardianships = [
      { data: [], error: null },
      { data: [], error: null },
    ];
    queues.helper_invitations = [{ data: [], error: null }];
    const result = await loadHelpersOverview("player", true);
    expect(result.ok && result.data).toMatchObject({
      can_invite: true,
      acts_for_others: false,
      has_helper: false,
    });
  });

  it("counts only a player_invite guardianship as having a helper (#867)", async () => {
    queues.guardianships = [
      {
        data: [
          {
            id: "g4",
            relationship: "coach",
            authorisation_method: "guardian_attestation",
            created_at: "2026-11-04T00:00:00Z",
            guardian_user_id: "acc-gus",
          },
        ],
        error: null,
      },
      { data: [], error: null },
    ];
    queues.players = [{ data: [], error: null }];
    queues.helper_invitations = [{ data: [], error: null }];
    const result = await loadHelpersOverview("player", true);
    expect(result.ok && result.data).toMatchObject({
      can_invite: true,
      has_helper: false,
    });
    expect(result.ok && result.data.helpers).toHaveLength(1);
  });

  it("counts a managed dependent as acting for others", async () => {
    queues.guardianships = [
      { data: [], error: null },
      {
        data: [
          {
            id: "g3",
            relationship: "parent",
            authorisation_method: null,
            created_at: "2026-11-03T00:00:00Z",
            person: {
              first_name: "Kai",
              last_name: "Child",
              user_id: null,
            },
          },
        ],
        error: null,
      },
    ];
    queues.helper_invitations = [{ data: [], error: null }];
    const result = await loadHelpersOverview("player", true);
    expect(result.ok && result.data).toMatchObject({
      can_invite: false,
      acts_for_others: true,
      helping: [],
    });
  });

  it("passes a database error back", async () => {
    const error = { message: "boom" };
    queues.guardianships = [
      { data: null, error },
      { data: [], error: null },
    ];
    queues.helper_invitations = [{ data: [], error: null }];
    expect(await loadHelpersOverview("player", false)).toEqual({
      ok: false,
      error,
    });
  });
});

describe("helperInvitationUrl", () => {
  it("points at the public invitation page", () => {
    expect(helperInvitationUrl("tok", "en")).toMatch(
      /\/en\/helper-invitations\/tok$/,
    );
    expect(helperInvitationUrl("tok", "ms")).toMatch(
      /\/ms\/helper-invitations\/tok$/,
    );
  });
});

describe("helperErrorResponse", () => {
  it.each([
    ["INVITATION_NOT_FOUND: x", 404],
    ["INVITATION_WRONG_ACCOUNT: x", 403],
    ["INVITATION_EXPIRED: x", 410],
    ["INVITATION_CLOSED: x", 409],
    ["HELPER_NOT_FOUND: x", 404],
    ["HELPER_SELF: x", 400],
    ["HELPER_ALREADY_ACTIVE: x", 409],
    ["HELPER_INVITE_NOT_ALLOWED: x", 403],
    ["HELPER_NOT_ELIGIBLE: x", 403],
    ["HELPER_HAS_DEPENDENTS: x", 409],
    ["GUARDIAN_HAS_HELPER: x", 409],
    ["PLAYER_HAS_HELPER: x", 409],
    ["GUARDIANSHIP_LIMIT_REACHED: x", 422],
    ["INVALID_HELPER_INVITATION: x", 400],
    ["INVALID_EMAIL: x", 400],
  ])("maps %s to %i", (message, status) => {
    expect(helperErrorResponse({ message }, "testing").status).toBe(status);
  });

  it("hides anything else behind a 500", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(helperErrorResponse({ message: "boom" }, "testing").status).toBe(
      500,
    );
  });
});
