import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFrom,
  mockRpc,
  mockCreateUser,
  mockDeleteUser,
  mockTerms,
  tables,
  calls,
} = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of [
      "select",
      "eq",
      "is",
      "in",
      "maybeSingle",
      "single",
      "insert",
      "update",
      "delete",
    ]) {
      b[m] = vi.fn((...args: unknown[]) => {
        calls.push({ table, method: m, args });
        return b;
      });
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(
        tables[table]?.shift() ?? { data: null, error: null },
      ).then(onfulfilled, onrejected);
    return b;
  }
  return {
    tables,
    calls,
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
    mockRpc: vi.fn(),
    mockCreateUser: vi.fn(),
    mockDeleteUser: vi.fn(),
    mockTerms: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: mockFrom,
    rpc: mockRpc,
    auth: { admin: { createUser: mockCreateUser, deleteUser: mockDeleteUser } },
  },
}));
vi.mock("@/services/legal/terms-acceptance", () => ({
  recordOwnTermsAcceptance: mockTerms,
}));

import {
  accountClaimErrorResponse,
  accountClaimUrl,
  cancelAccountHandover,
  completeAccountHandover,
  getAccountClaimByToken,
  startAccountHandover,
  type AccountClaimView,
} from "../account-claims";
import type { DependentView } from "../dependents";
import { hashInvitationToken } from "@/services/organizations/invitations";

const TOKEN = "a".repeat(43);
const NOW = new Date("2026-11-24T12:00:00Z");

function claimRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    status: "pending",
    email: "ada@example.com",
    expires_at: "2026-11-27T12:00:00Z",
    guardian_user_id: "g-1",
    dependent_player_id: "d-1",
    dependent: {
      first_name: "Ada",
      last_name: "Adult",
      user_id: null,
    },
    guardian: { player: { first_name: "Gwen", last_name: "Guardian" } },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  calls.length = 0;
});

describe("getAccountClaimByToken", () => {
  it("reads a live claim by the token's hash", async () => {
    tables.account_handover = [{ data: claimRow(), error: null }];
    tables.guardianships = [{ data: { id: "gs-1" }, error: null }];

    expect(await getAccountClaimByToken(TOKEN, NOW)).toEqual({
      id: 7,
      dependentPlayerId: "d-1",
      tokenHash: hashInvitationToken(TOKEN),
      state: "pending",
      email: "ada@example.com",
      expiresAt: "2026-11-27T12:00:00Z",
      playerFirstName: "Ada",
      playerLastName: "Adult",
      guardianName: "Gwen Guardian",
    });
  });

  it.each([
    ["expired", { expires_at: "2026-11-24T11:00:00Z" }],
    ["accepted", { status: "accepted" }],
    ["closed", { status: "revoked" }],
    ["closed", { status: "declined" }],
  ])("reports a %s claim", async (state, overrides) => {
    tables.account_handover = [{ data: claimRow(overrides), error: null }];
    expect((await getAccountClaimByToken(TOKEN, NOW))?.state).toBe(state);
  });

  it("closes a claim whose guardian no longer acts for the player", async () => {
    tables.account_handover = [{ data: claimRow(), error: null }];
    tables.guardianships = [{ data: null, error: null }];
    expect((await getAccountClaimByToken(TOKEN, NOW))?.state).toBe("closed");
  });

  it("closes a claim for a record that already has a login", async () => {
    tables.account_handover = [
      {
        data: claimRow({
          dependent: {
            first_name: "Ada",
            last_name: "Adult",
            user_id: "acc-1",
          },
        }),
        error: null,
      },
    ];
    tables.guardianships = [{ data: { id: "gs-1" }, error: null }];
    expect((await getAccountClaimByToken(TOKEN, NOW))?.state).toBe("closed");
  });

  it("returns null for a malformed or unknown token, without a lookup for malformed", async () => {
    expect(await getAccountClaimByToken("short", NOW)).toBeNull();
    expect(mockFrom).not.toHaveBeenCalled();
    tables.account_handover = [{ data: null, error: null }];
    expect(await getAccountClaimByToken(TOKEN, NOW)).toBeNull();
  });

  it("throws when the lookup fails", async () => {
    tables.account_handover = [{ data: null, error: { message: "db down" } }];
    await expect(getAccountClaimByToken(TOKEN, NOW)).rejects.toThrow(/db down/);
  });
});

describe("accountClaimErrorResponse", () => {
  it.each([
    ["DEPENDENT_NOT_FOUND: x", 404, "NOT_FOUND"],
    ["EMAIL_TAKEN: x", 409, "EMAIL_TAKEN"],
    ["UNDER_18: x", 422, "UNDER_18"],
    ["CLAIM_NOT_ALLOWED: x", 422, "CLAIM_NOT_ALLOWED"],
    ["INVALID_EMAIL: x", 400, "VALIDATION_ERROR"],
    ["CLAIM_INVALID: x", 410, "CLAIM_CLOSED"],
    ["CLAIM_EMAIL_MISMATCH: x", 410, "CLAIM_CLOSED"],
  ])("maps %s to %i", async (message, status, code) => {
    const res = accountClaimErrorResponse({ message }, "testing");
    expect(res.status).toBe(status);
    expect((await res.json()).error.code).toBe(code);
  });

  it("asks to retry when another guardian started a handover at the same moment", async () => {
    const res = accountClaimErrorResponse(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "uq_account_handover_one_pending"',
      },
      "testing",
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("CLAIM_IN_PROGRESS");
  });

  it("sends a taken address to support", async () => {
    const res = accountClaimErrorResponse(
      { message: "EMAIL_TAKEN: x" },
      "testing",
    );
    expect((await res.json()).error.message).toMatch(
      /contact support@mychesstour\.com/,
    );
  });

  it("500s on anything else without leaking it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = accountClaimErrorResponse({ message: "boom" }, "testing");
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("boom");
  });
});

describe("accountClaimUrl", () => {
  it("points at the claim page in the given language", () => {
    expect(accountClaimUrl(TOKEN, "en")).toMatch(
      new RegExp(`/en/claim/${TOKEN}$`),
    );
    expect(accountClaimUrl(TOKEN, "ms")).toMatch(
      new RegExp(`/ms/claim/${TOKEN}$`),
    );
  });
});

function dependent(overrides: Partial<DependentView> = {}): DependentView {
  return {
    id: "d-1",
    guardianship_id: "gs-1",
    first_name: "Ada",
    last_name: "Adult",
    has_account: false,
    contact_email: null,
    relationship: "carer",
    basis: "authorised",
    authorisation_method: "guardian_attestation",
    added_at: "2026-11-24T00:00:00Z",
    date_of_birth: "1990-01-01",
    gender: null,
    nationality: null,
    fide_id: null,
    mcf_id: null,
    title: null,
    national_rating: null,
    oku_status: "none",
    oku_rejection_reason: null,
    ...overrides,
  };
}

const START = {
  guardianId: "g-1",
  email: "ada@example.com",
  tokenHash: "h".repeat(64),
  now: NOW,
};

describe("startAccountHandover", () => {
  beforeEach(() => {
    mockRpc.mockResolvedValue({ data: false, error: null });
  });

  it("revokes the pending handover and records a new one for 72 hours", async () => {
    tables.account_handover = [
      { data: null, error: null },
      {
        data: { email: "ada@example.com", expires_at: "2026-11-27T12:00:00Z" },
        error: null,
      },
    ];
    const result = await startAccountHandover({
      ...START,
      dependent: dependent(),
    });

    expect(result).toEqual({
      data: { email: "ada@example.com", expires_at: "2026-11-27T12:00:00Z" },
      error: null,
    });
    expect(mockRpc).toHaveBeenCalledWith("email_registered", {
      p_email: "ada@example.com",
    });
    const update = calls.find((c) => c.method === "update");
    expect(update?.args[0]).toEqual({
      status: "revoked",
      revoked_at: NOW.toISOString(),
    });
    const insert = calls.find((c) => c.method === "insert");
    expect(insert?.args[0]).toEqual({
      dependent_player_id: "d-1",
      guardian_user_id: "g-1",
      target_email: "ada@example.com",
      token_hash: "h".repeat(64),
      sent_at: NOW.toISOString(),
      expires_at: "2026-11-27T12:00:00.000Z",
    });
  });

  it.each([
    ["CLAIM_NOT_ALLOWED", { has_account: true }],
    ["UNDER_18", { date_of_birth: "2015-01-01" }],
    ["UNDER_18", { date_of_birth: null }],
  ] as const)("refuses with %s", async (code, overrides) => {
    const result = await startAccountHandover({
      ...START,
      dependent: dependent(overrides),
    });
    expect(result.error?.message).toMatch(new RegExp(`^${code}:`));
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("refuses an address that already has an account", async () => {
    mockRpc.mockResolvedValue({ data: true, error: null });
    const result = await startAccountHandover({
      ...START,
      dependent: dependent(),
    });
    expect(result.error?.message).toMatch(/^EMAIL_TAKEN:/);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("passes a unique violation through for the error mapping", async () => {
    tables.account_handover = [
      { data: null, error: null },
      {
        data: null,
        error: { code: "23505", message: "uq_account_handover_one_pending" },
      },
    ];
    const result = await startAccountHandover({
      ...START,
      dependent: dependent(),
    });
    expect(result.error?.code).toBe("23505");
  });
});

describe("cancelAccountHandover", () => {
  it("revokes the pending handover and says whether there was one", async () => {
    tables.account_handover = [
      { data: [{ id: 7 }], error: null },
      { data: [], error: null },
    ];
    expect(await cancelAccountHandover("d-1", NOW)).toEqual({
      data: true,
      error: null,
    });
    expect(await cancelAccountHandover("d-1", NOW)).toEqual({
      data: false,
      error: null,
    });
    expect(calls.find((c) => c.method === "update")?.args[0]).toEqual({
      status: "revoked",
      revoked_at: NOW.toISOString(),
    });
  });
});

function view(overrides: Partial<AccountClaimView> = {}): AccountClaimView {
  return {
    id: 7,
    dependentPlayerId: "d-1",
    tokenHash: "h".repeat(64),
    state: "pending",
    email: "ada@example.com",
    expiresAt: "2026-11-27T12:00:00Z",
    playerFirstName: "Ada",
    playerLastName: "Adult",
    guardianName: "Gwen Guardian",
    ...overrides,
  };
}

const COMPLETE = { password: "Password1!", locale: "en" as const, now: NOW };

describe("completeAccountHandover", () => {
  beforeEach(() => {
    mockCreateUser.mockResolvedValue({
      data: { user: { id: "auth-1" } },
      error: null,
    });
    mockDeleteUser.mockResolvedValue({ data: null, error: null });
    mockTerms.mockResolvedValue(null);
    tables.player_details = [
      {
        data: { date_of_birth: "1990-01-01", contact_email: "ada@example.com" },
        error: null,
      },
      { data: null, error: null },
    ];
    tables.players = [
      { data: null, error: null },
      { data: [{ id: "d-1" }], error: null },
    ];
    tables.guardianships = [{ data: [{ id: "gs-1" }], error: null }];
    tables.account_handover = [{ data: [{ id: 7 }], error: null }];
  });

  it("creates a verified login and moves the dependent's record onto it", async () => {
    const result = await completeAccountHandover({
      ...COMPLETE,
      claim: view(),
    });

    expect(result).toEqual({ data: { userId: "auth-1" }, error: null });
    expect(mockCreateUser).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: "Password1!",
      email_confirm: true,
      user_metadata: {
        first_name: "Ada",
        last_name: "Adult",
        date_of_birth: "1990-01-01",
        locale: "en",
      },
    });
    const updates = calls
      .filter((c) => c.method === "update")
      .map((c) => [c.table, c.args[0]]);
    expect(updates).toEqual([
      ["users", { verified_at: NOW.toISOString() }],
      ["players", { user_id: "auth-1" }],
      ["player_details", { contact_email: null }],
      ["guardianships", { status: "claimed" }],
      [
        "account_handover",
        {
          status: "accepted",
          responded_at: NOW.toISOString(),
          auth_user_id: "auth-1",
        },
      ],
    ]);
    expect(mockTerms).toHaveBeenCalledWith("auth-1");
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("refuses a player who is under 18 before creating a login", async () => {
    tables.player_details = [
      {
        data: { date_of_birth: "2015-01-01", contact_email: null },
        error: null,
      },
    ];
    const result = await completeAccountHandover({
      ...COMPLETE,
      claim: view(),
    });
    expect(result.error?.message).toMatch(/^UNDER_18:/);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("returns Auth's refusal untouched", async () => {
    mockCreateUser.mockResolvedValue({
      data: { user: null },
      error: { code: "email_exists", message: "already registered" },
    });
    const result = await completeAccountHandover({
      ...COMPLETE,
      claim: view(),
    });
    expect(result.error?.code).toBe("email_exists");
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("undoes every step, newest first, when the Terms can't be recorded", async () => {
    mockTerms.mockResolvedValue({ message: "insert failed" });
    const result = await completeAccountHandover({
      ...COMPLETE,
      claim: view(),
    });

    expect(result.error?.message).toBe("insert failed");
    const undoUpdates = calls
      .filter((c) => c.method === "update")
      .slice(5)
      .map((c) => [c.table, c.args[0]]);
    expect(undoUpdates).toEqual([
      [
        "account_handover",
        { status: "pending", responded_at: null, auth_user_id: null },
      ],
      ["guardianships", { status: "active" }],
      ["player_details", { contact_email: "ada@example.com" }],
      ["players", { user_id: null }],
    ]);
    expect(mockDeleteUser).toHaveBeenCalledWith("auth-1");
  });

  it("deletes the new login when the record already has one", async () => {
    tables.players = [
      { data: null, error: null },
      { data: [], error: null },
    ];
    const result = await completeAccountHandover({
      ...COMPLETE,
      claim: view(),
    });
    expect(result.error?.message).toMatch(/^CLAIM_INVALID:/);
    expect(calls.filter((c) => c.method === "update")).toHaveLength(2);
    expect(mockDeleteUser).toHaveBeenCalledWith("auth-1");
  });
});
