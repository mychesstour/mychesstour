import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockRemove, mockStorageFrom, mockIn, mockDelete, mockFrom } =
  vi.hoisted(() => {
    const mockRemove = vi.fn();
    const mockIn = vi.fn();
    const mockDelete = vi.fn(() => ({ in: mockIn }));
    return {
      mockRpc: vi.fn(),
      mockRemove,
      mockStorageFrom: vi.fn(() => ({ remove: mockRemove })),
      mockIn,
      mockDelete,
      mockFrom: vi.fn(() => ({ delete: mockDelete })),
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    rpc: mockRpc,
    from: mockFrom,
    storage: { from: mockStorageFrom },
  },
}));

import {
  DOCUMENT_PURGE_BATCH,
  purgeExpiredOrganizationDocuments,
} from "../document-retention";

const due = (organization_id: string, document_id: string) => ({
  organization_id,
  document_id,
  storage_path: `users/u-${organization_id}/org-kyb/${document_id}.pdf`,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockRemove.mockResolvedValue({ data: [], error: null });
  mockIn.mockImplementation(async (_col: string, ids: string[]) => ({
    error: null,
    count: ids.length,
  }));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("purgeExpiredOrganizationDocuments", () => {
  it("removes each organization's files, then their rows", async () => {
    mockRpc.mockResolvedValue({
      data: [due("o1", "d1"), due("o1", "d2"), due("o2", "d3")],
      error: null,
    });

    const result = await purgeExpiredOrganizationDocuments();

    expect(mockRpc).toHaveBeenCalledWith(
      "organization_documents_due_for_purge",
      {
        p_limit: DOCUMENT_PURGE_BATCH,
      },
    );
    expect(mockStorageFrom).toHaveBeenCalledWith("organization-documents");
    expect(mockRemove).toHaveBeenNthCalledWith(1, [
      "users/u-o1/org-kyb/d1.pdf",
      "users/u-o1/org-kyb/d2.pdf",
    ]);
    expect(mockRemove).toHaveBeenNthCalledWith(2, [
      "users/u-o2/org-kyb/d3.pdf",
    ]);
    expect(mockFrom).toHaveBeenCalledWith("organization_documents");
    expect(mockDelete).toHaveBeenCalledWith({ count: "exact" });
    expect(mockIn).toHaveBeenNthCalledWith(1, "id", ["d1", "d2"]);
    expect(mockIn).toHaveBeenNthCalledWith(2, "id", ["d3"]);
    expect(result).toEqual({
      organizations: 2,
      documents: 3,
      failed: 0,
      more: false,
    });
  });

  it("keeps the rows when the files couldn't be removed, so the next run retries", async () => {
    mockRpc.mockResolvedValue({
      data: [due("o1", "d1"), due("o2", "d2")],
      error: null,
    });
    mockRemove
      .mockResolvedValueOnce({ data: null, error: { message: "storage down" } })
      .mockResolvedValueOnce({ data: [], error: null });

    const result = await purgeExpiredOrganizationDocuments();

    expect(mockIn).toHaveBeenCalledTimes(1);
    expect(mockIn).toHaveBeenCalledWith("id", ["d2"]);
    expect(result).toEqual({
      organizations: 2,
      documents: 1,
      failed: 1,
      more: false,
    });
  });

  it("counts a failed row delete as a failure", async () => {
    mockRpc.mockResolvedValue({ data: [due("o1", "d1")], error: null });
    mockIn.mockResolvedValueOnce({ error: { message: "boom" }, count: null });

    const result = await purgeExpiredOrganizationDocuments();

    expect(result).toEqual({
      organizations: 1,
      documents: 0,
      failed: 1,
      more: false,
    });
  });

  it("asks for another call when a full batch made progress", async () => {
    mockRpc.mockResolvedValue({
      data: Array.from({ length: DOCUMENT_PURGE_BATCH }, (_, i) =>
        due(`o${i}`, `d${i}`),
      ),
      error: null,
    });

    expect((await purgeExpiredOrganizationDocuments()).more).toBe(true);
  });

  it("stops asking when every organization in a full batch failed", async () => {
    mockRpc.mockResolvedValue({
      data: Array.from({ length: DOCUMENT_PURGE_BATCH }, (_, i) =>
        due(`o${i}`, `d${i}`),
      ),
      error: null,
    });
    mockRemove.mockResolvedValue({
      data: null,
      error: { message: "storage down" },
    });

    expect((await purgeExpiredOrganizationDocuments()).more).toBe(false);
  });

  it("does nothing when no organization is due", async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });

    const result = await purgeExpiredOrganizationDocuments();

    expect(mockRemove).not.toHaveBeenCalled();
    expect(result).toEqual({
      organizations: 0,
      documents: 0,
      failed: 0,
      more: false,
    });
  });

  it("throws when the work list can't be read", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(purgeExpiredOrganizationDocuments()).rejects.toThrow("boom");
  });
});
