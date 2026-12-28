import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, tables, files, copyError, mockRemoveAllUnder } = vi.hoisted(
  () => ({
    mockRpc: vi.fn(),
    tables: {} as Record<string, { data: unknown; error: unknown }>,
    files: { log: [] as string[] },
    copyError: { value: null as null | { message: string; bucket: string } },
    mockRemoveAllUnder: vi.fn(),
  }),
);

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    rpc: mockRpc,
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        single: async () => tables[table],
        maybeSingle: async () => tables[table],
      };
      return builder;
    },
    storage: {
      from: (bucket: string) => ({
        copy: async (from: string, to: string) => {
          files.log.push(`copy ${bucket}/${from} ${to}`);
          return {
            error: copyError.value?.bucket === bucket ? copyError.value : null,
          };
        },
        remove: async ([path]: string[]) => {
          files.log.push(`remove ${bucket}/${path}`);
          return { error: null };
        },
      }),
    },
  },
}));
vi.mock("@/services/supabase/storage", () => ({
  removeAllUnder: mockRemoveAllUnder,
}));

import { approveProfileClaim, rejectProfileClaim } from "../claims";

const REVIEW = { requestId: "claim-1", adminId: "admin-1" };
const REFUSED = { data: null, error: { code: "P0001", message: "" } };

const removed = () => files.log.filter((entry) => entry.startsWith("remove"));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  files.log = [];
  copyError.value = null;
  mockRemoveAllUnder.mockResolvedValue(null);
  mockRpc.mockResolvedValue({ data: "new", error: null });
  tables.profile_claim_requests = {
    data: {
      status: "pending",
      user_id: "user-1",
      old: {
        id: "old",
        avatar_path: "players/old/1.png",
        oku: { document_path: "players/old/oku/1.pdf" },
      },
    },
    error: null,
  };
  tables.players = {
    data: {
      id: "new",
      avatar_path: null,
      oku: { document_path: "players/new/oku/2.pdf" },
    },
    error: null,
  };
});

describe("approveProfileClaim", () => {
  it("copies the claimant's files, approves, then deletes what was replaced", async () => {
    expect(await approveProfileClaim(REVIEW)).toEqual({ ok: true });
    expect(files.log).toEqual([
      "remove oku-documents/players/old/oku/2.pdf",
      "copy oku-documents/players/new/oku/2.pdf players/old/oku/2.pdf",
      "remove oku-documents/players/old/oku/1.pdf",
    ]);
    expect(mockRpc).toHaveBeenCalledWith("approve_profile_claim", {
      p_request_id: "claim-1",
      p_admin_id: "admin-1",
      p_oku_document_path: "players/new/oku/2.pdf",
      p_avatar_path: undefined,
    });
    expect(mockRemoveAllUnder.mock.calls).toEqual([
      ["avatars", "players/new"],
      ["oku-documents", "players/new"],
    ]);
  });

  it("deletes the copies and keeps the originals when the database refuses", async () => {
    mockRpc.mockResolvedValue({
      ...REFUSED,
      error: { code: "P0001", message: "CLAIM_SAME_TOURNAMENT: both" },
    });
    expect(await approveProfileClaim(REVIEW)).toEqual({
      ok: false,
      kind: "same_tournament",
    });
    expect(removed().at(-1)).toBe("remove oku-documents/players/old/oku/2.pdf");
    expect(removed()).not.toContain(
      "remove oku-documents/players/old/oku/1.pdf",
    );
    expect(mockRemoveAllUnder).not.toHaveBeenCalled();
  });

  it("keeps the copies when it can't tell whether the approval went through", async () => {
    const error = { code: "", message: "fetch failed" };
    mockRpc.mockResolvedValue({ data: null, error });
    expect(await approveProfileClaim(REVIEW)).toEqual({
      ok: false,
      kind: "unexpected",
      error,
    });
    expect(removed()).toHaveLength(1);
  });

  it("doesn't approve when a file can't be copied", async () => {
    copyError.value = { message: "storage down", bucket: "oku-documents" };
    const result = await approveProfileClaim(REVIEW);
    expect(result).toMatchObject({ ok: false, kind: "unexpected" });
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("touches no file for a claim that is gone or already reviewed", async () => {
    tables.profile_claim_requests = {
      data: { status: "approved", user_id: "user-1", old: { id: "old" } },
      error: null,
    };
    expect(await approveProfileClaim(REVIEW)).toEqual({
      ok: false,
      kind: "reviewed",
    });
    tables.profile_claim_requests = { data: null, error: null };
    expect(await approveProfileClaim(REVIEW)).toEqual({
      ok: false,
      kind: "not_found",
    });
    expect(files.log).toEqual([]);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("still succeeds when clearing the old folder fails", async () => {
    mockRemoveAllUnder.mockResolvedValue({ message: "storage down" });
    expect(await approveProfileClaim(REVIEW)).toEqual({ ok: true });
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});

describe("rejectProfileClaim", () => {
  it("passes the reason on, and names the database's refusal", async () => {
    mockRpc.mockResolvedValueOnce({ error: null });
    const params = { ...REVIEW, reviewNote: "Not the same person" };
    expect(await rejectProfileClaim(params)).toEqual({ ok: true });
    expect(mockRpc).toHaveBeenCalledWith("reject_profile_claim", {
      p_request_id: "claim-1",
      p_admin_id: "admin-1",
      p_review_note: "Not the same person",
    });
    mockRpc.mockResolvedValueOnce({
      error: { code: "42501", message: "FORBIDDEN: no" },
    });
    expect(await rejectProfileClaim(params)).toEqual({
      ok: false,
      kind: "forbidden",
    });
  });
});
