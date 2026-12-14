import { beforeEach, describe, expect, it, vi } from "vitest";

const { results, calls, mockFrom } = vi.hoisted(() => {
  const results: Array<{ data: unknown; error: unknown }> = [];
  const calls: Array<{ table: string; ops: Array<[string, ...unknown[]]> }> = [];
  function makeBuilder(table: string) {
    const call = { table, ops: [] as Array<[string, ...unknown[]]> };
    calls.push(call);
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "neq", "is", "in", "or", "order", "limit"]) {
      b[m] = vi.fn((...args: unknown[]) => {
        call.ops.push([m, ...args]);
        return b;
      });
    }
    b.then = (onfulfilled: (v: unknown) => unknown, onrejected?: (r: unknown) => unknown) =>
      Promise.resolve(results.shift() ?? { data: [], error: null }).then(onfulfilled, onrejected);
    return b;
  }
  return { results, calls, mockFrom: vi.fn((table: string) => makeBuilder(table)) };
});

vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: { from: mockFrom } }));

const { mockLoadPayees } = vi.hoisted(() => ({ mockLoadPayees: vi.fn() }));
vi.mock("../payee", () => ({ loadPrizePayees: mockLoadPayees }));

function payeesOf(entries: Array<[string, string, "winner" | "guardian_of_minor"]>) {
  return {
    ok: true,
    payees: new Map(
      entries.map(([winnerId, payeeId, reason]) => [winnerId, { winnerId, payeeId, reason }]),
    ),
  };
}

import { canRetryAward, listAdminAwards, listTournamentAwards } from "../awards";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "a1",
    tournament_id: "t1",
    player_id: "u1",
    category: "Open",
    place: "1",
    amount_cents: 30000,
    settled_amount_cents: null,
    approval: "pending",
    status: "pending",
    rejection_reason: null,
    failure_reason: null,
    chip_receipt_url: null,
    created_at: "2026-11-18T00:00:00Z",
    reviewed_at: null,
    withdrawn_at: null,
    forfeited_at: null,
    processed_at: null,
    payee_player_id: null,
    payee_reason: null,
    tournament: { name: "KL Open", organization: { name: "Chess Club" } },
    winner: { first_name: "Aina", last_name: "Rahman" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  results.length = 0;
  calls.length = 0;
  mockLoadPayees.mockImplementation(async (ids: string[]) =>
    payeesOf(ids.map((id) => [id, id, "winner"])),
  );
});

describe("listTournamentAwards", () => {
  it("shapes rows with names and each winner's active bank status", async () => {
    results.push(
      {
        data: [
          row(),
          row({ id: "a2", player_id: "u2", winner: { first_name: "Ben", last_name: null } }),
          row({ id: "a3", player_id: "u1", place: null }),
        ],
        error: null,
      },
      { data: [{ player_id: "u1", status: "verified" }], error: null },
    );

    const result = await listTournamentAwards("t1");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.awards.map((a) => [a.id, a.winner_name, a.winner_bank_status])).toEqual([
      ["a1", "Aina Rahman", "verified"],
      ["a2", "Ben", null],
      ["a3", "Aina Rahman", "verified"],
    ]);
    expect(result.awards[0]).toMatchObject({ tournament_name: "KL Open", organization_name: "Chess Club" });
    expect(result.awards[0]).not.toHaveProperty("tournament");
    expect(result.awards[0]).not.toHaveProperty("winner");

    expect(calls[0].table).toBe("prize_awards");
    expect(calls[0].ops).toContainEqual(["eq", "tournament_id", "t1"]);
    expect(calls[1].table).toBe("player_bank_accounts");
    expect(calls[1].ops).toContainEqual(["in", "player_id", ["u1", "u2"]]);
    expect(calls[1].ops).toContainEqual(["eq", "is_active", true]);
    expect(calls[1].ops).toContainEqual(["select", "player_id, status"]);
    expect(result.awards[0]).not.toHaveProperty("winner_bank_holder_name");
  });

  it("names a deleted winner and skips the bank lookup when nobody has an account id", async () => {
    results.push({
      data: [row({ player_id: null, winner: null, tournament: { name: null, organization: null } })],
      error: null,
    });

    const result = await listTournamentAwards("t1");

    expect(result).toEqual({
      ok: true,
      awards: [
        expect.objectContaining({
          winner_name: "Deleted account",
          winner_bank_status: null,
          tournament_name: null,
          organization_name: null,
        }),
      ],
    });
    expect(calls).toHaveLength(1);
  });

  it("treats a missing tournament join and null data as empty", async () => {
    results.push({ data: [row({ tournament: null, winner: { first_name: null, last_name: null } })], error: null });
    results.push({ data: null, error: null });

    const result = await listTournamentAwards("t1");

    expect(result.ok && result.awards[0]).toMatchObject({
      tournament_name: null,
      organization_name: null,
      winner_name: "Deleted account",
      winner_bank_status: null,
    });

    results.push({ data: null, error: null });
    expect(await listTournamentAwards("t1")).toEqual({ ok: true, awards: [] });
  });

  it("reports a failed award query", async () => {
    results.push({ data: null, error: { code: "57014", message: "timeout" } });
    expect(await listTournamentAwards("t1")).toEqual({
      ok: false,
      error: { code: "57014", message: "timeout" },
    });
  });

  it("reports a failed bank lookup", async () => {
    results.push({ data: [row()], error: null }, { data: null, error: { code: "XX000", message: "down" } });
    expect(await listTournamentAwards("t1")).toEqual({
      ok: false,
      error: { code: "XX000", message: "down" },
    });
  });
});

describe("listAdminAwards", () => {
  it("puts open awards before recent closed ones", async () => {
    results.push(
      { data: [row({ id: "open" })], error: null },
      { data: [row({ id: "done", approval: "approved", status: "paid" })], error: null },
      { data: [], error: null },
    );

    const result = await listAdminAwards();

    expect(result.ok && result.awards.map((a) => a.id)).toEqual(["open", "done"]);
    expect(calls[0].ops).toContainEqual(["neq", "approval", "rejected"]);
    expect(calls[0].ops).toContainEqual(["is", "processed_at", null]);
    expect(calls[1].ops).toContainEqual(["or", "processed_at.not.is.null,approval.eq.rejected"]);
    expect(calls[1].ops).toContainEqual(["limit", 50]);
  });

  it("adds each winner's bank holder name and whether it matches the submitted holder", async () => {
    results.push(
      { data: [row({ id: "a1", player_id: "u1" }), row({ id: "a2", player_id: "u2" })], error: null },
      { data: [], error: null },
      {
        data: [
          { player_id: "u1", status: "verified", account_holder: "Aina Rahman", bank_holder_name: "AINA BINTI RAHMAN" },
          { player_id: "u2", status: "name_mismatch", account_holder: "Ben", bank_holder_name: "SOMEONE ELSE" },
        ],
        error: null,
      },
    );

    const result = await listAdminAwards();

    expect(calls[2].ops).toContainEqual([
      "select",
      "player_id, status, account_holder, bank_holder_name, entered_by, user:player_profiles!player_id(first_name, last_name)",
    ]);
    expect(
      result.ok &&
        result.awards.map((a) => [a.id, a.winner_bank_status, a.winner_bank_holder_name, a.winner_bank_name_check]),
    ).toEqual([
      ["a1", "verified", "AINA BINTI RAHMAN", "match"],
      ["a2", "name_mismatch", "SOMEONE ELSE", "mismatch"],
    ]);
  });

  it("checks a helper-entered account against the player's name, not the typed holder (#718)", async () => {
    results.push(
      { data: [row({ id: "a1", player_id: "u1" })], error: null },
      { data: [], error: null },
      {
        data: [
          {
            player_id: "u1",
            status: "verified",
            account_holder: "Hana Helper",
            bank_holder_name: "HANA HELPER",
            entered_by: "helper-1",
            user: { first_name: "Aziz", last_name: "Adult" },
          },
        ],
        error: null,
      },
    );

    const result = await listAdminAwards();

    expect(result.ok && result.awards[0].winner_bank_name_check).toBe("mismatch");
  });

  it("reads a minor's bank status from the guardian who is paid (#718)", async () => {
    mockLoadPayees.mockResolvedValue(payeesOf([["child-1", "guardian-1", "guardian_of_minor"]]));
    results.push(
      { data: [row({ id: "a1", player_id: "child-1" })], error: null },
      { data: [], error: null },
      {
        data: [
          {
            player_id: "guardian-1",
            status: "verified",
            account_holder: "Maria Mother",
            bank_holder_name: "MARIA MOTHER",
            entered_by: null,
            user: { first_name: "Maria", last_name: "Mother" },
          },
        ],
        error: null,
      },
    );

    const result = await listAdminAwards();

    expect(calls[2].ops).toContainEqual(["in", "player_id", ["guardian-1"]]);
    expect(result.ok && result.awards[0]).toMatchObject({
      payee_player_id: "guardian-1",
      payee_reason: "guardian_of_minor",
      winner_bank_status: "verified",
      winner_bank_name_check: "match",
    });
  });

  it("keeps the payee recorded at the claim", async () => {
    results.push(
      {
        data: [
          row({ id: "a1", player_id: "child-1", payee_player_id: "guardian-2", payee_reason: "guardian_of_minor" }),
        ],
        error: null,
      },
      { data: [], error: null },
      { data: [], error: null },
    );

    const result = await listAdminAwards();

    expect(mockLoadPayees).toHaveBeenCalledWith([]);
    expect(calls[2].ops).toContainEqual(["in", "player_id", ["guardian-2"]]);
    expect(result.ok && result.awards[0].payee_reason).toBe("guardian_of_minor");
  });

  it("copes with null data from both queries", async () => {
    results.push({ data: null, error: null }, { data: null, error: null });
    expect(await listAdminAwards()).toEqual({ ok: true, awards: [] });
  });

  it("reports either query failing", async () => {
    results.push({ data: null, error: { message: "open failed" } }, { data: [], error: null });
    expect(await listAdminAwards()).toEqual({ ok: false, error: { code: undefined, message: "open failed" } });

    results.push({ data: [], error: null }, { data: null, error: { code: "1", message: "recent failed" } });
    expect(await listAdminAwards()).toEqual({ ok: false, error: { code: "1", message: "recent failed" } });
  });
});

describe("canRetryAward", () => {
  const base = { approval: "approved", status: "pending", processed_at: null };

  it.each([
    ["an approved pending award", base, true],
    ["a claim with no instruction", { ...base, status: "processing", chip_send_instruction_id: null }, true],
    ["a claim with no instruction field", { ...base, status: "processing" }, true],
    ["a send already with CHIP", { ...base, status: "processing", chip_send_instruction_id: 9 }, false],
    ["an award awaiting review", { ...base, approval: "pending" }, false],
    ["a rejected award", { ...base, approval: "rejected" }, false],
    ["a settled award", { ...base, processed_at: "2026-11-18T00:00:00Z" }, false],
    ["a failed award", { ...base, status: "failed" }, false],
  ])("%s → %s", (_label, award, expected) => {
    expect(canRetryAward(award)).toBe(expected);
  });
});
