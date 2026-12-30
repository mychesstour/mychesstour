import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockDeleteUser, mockRemoveAllUnder } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockDeleteUser: vi.fn(),
  mockRemoveAllUnder: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    rpc: mockRpc,
    auth: { admin: { deleteUser: mockDeleteUser } },
  },
}));
vi.mock("@/services/supabase/storage", () => ({
  removeAllUnder: mockRemoveAllUnder,
}));

import { ACCOUNT_PURGE_BATCH, purgeDueAccounts } from "../purge";

const due = (n: number, blocked_by: string | null = null) => ({
  user_id: `u-${n}`,
  player_id: `p-${n}`,
  blocked_by,
});

function respond(
  accounts: unknown[],
  purge: { data: unknown; error: unknown } = { data: "deleted", error: null },
) {
  mockRpc.mockImplementation(async (name: string) =>
    name === "accounts_due_for_purge" ? { data: accounts, error: null } : purge,
  );
}

const purged = () =>
  mockRpc.mock.calls
    .filter(([name]) => name === "purge_account")
    .map(([, args]) => args.p_user_id);

beforeEach(() => {
  vi.clearAllMocks();
  mockRemoveAllUnder.mockResolvedValue(null);
  mockDeleteUser.mockResolvedValue({ error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("purgeDueAccounts", () => {
  it("empties the player's folders, then deletes the account", async () => {
    respond([due(1)]);
    expect(await purgeDueAccounts()).toEqual({
      deleted: 1,
      closed: 0,
      blocked: 0,
      failed: 0,
      more: false,
    });
    expect(mockRemoveAllUnder.mock.calls).toEqual([
      ["avatars", "players/p-1"],
      ["oku-documents", "players/p-1"],
    ]);
    expect(purged()).toEqual(["u-1"]);
    expect(mockRemoveAllUnder.mock.invocationCallOrder[1]).toBeLessThan(
      mockRpc.mock.invocationCallOrder[1],
    );
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("soft-deletes the login of an account it closed", async () => {
    respond([due(1)], { data: "closed", error: null });
    expect(await purgeDueAccounts()).toMatchObject({ deleted: 0, closed: 1 });
    expect(mockDeleteUser).toHaveBeenCalledWith("u-1", true);
  });

  it("looks for no files once the player is gone", async () => {
    respond([{ ...due(1), player_id: null }], { data: "closed", error: null });
    expect(await purgeDueAccounts()).toMatchObject({ closed: 1 });
    expect(mockRemoveAllUnder).not.toHaveBeenCalled();
  });

  it("reports a closed account whose login couldn't be deleted", async () => {
    respond([due(1)], { data: "closed", error: null });
    mockDeleteUser.mockResolvedValue({ error: { message: "auth down" } });
    expect(await purgeDueAccounts()).toMatchObject({ closed: 0, failed: 1 });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("auth down"),
    );
  });

  it("skips and reports an account with something in flight", async () => {
    respond([due(1), due(2, "ACCOUNT_HAS_PENDING_PAYMENT")]);
    expect(await purgeDueAccounts()).toMatchObject({ deleted: 1, blocked: 1 });
    expect(purged()).toEqual(["u-1"]);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("ACCOUNT_HAS_PENDING_PAYMENT"),
    );
  });

  it("keeps the account when its files can't be removed", async () => {
    respond([due(1), due(2)]);
    mockRemoveAllUnder.mockResolvedValueOnce({ message: "storage down" });
    expect(await purgeDueAccounts()).toMatchObject({ deleted: 1, failed: 1 });
    expect(purged()).toEqual(["u-2"]);
  });

  it("carries on after an account the database refuses", async () => {
    respond([due(1), due(2)]);
    mockRpc
      .mockResolvedValueOnce({ data: [due(1), due(2)], error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { message: "ACCOUNT_IN_FLIGHT" },
      });
    expect(await purgeDueAccounts()).toMatchObject({ deleted: 1, failed: 1 });
  });

  it("asks for another call only after a full batch that all went", async () => {
    const batch = Array.from({ length: ACCOUNT_PURGE_BATCH }, (_, i) => due(i));
    respond(batch);
    expect(await purgeDueAccounts()).toMatchObject({ more: true });
    respond([...batch.slice(1), due(99, "ACCOUNT_HAS_PENDING_REFUND")]);
    expect(await purgeDueAccounts()).toMatchObject({ more: false });
  });

  it("throws when the due accounts can't be listed", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(purgeDueAccounts()).rejects.toThrow("boom");
  });
});
