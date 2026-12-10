import { beforeEach, describe, expect, it, vi } from "vitest";

const { builder, result } = vi.hoisted(() => {
  const result: { value: { data: unknown; error: unknown } } = {
    value: { data: [], error: null },
  };
  const builder: Record<string, ReturnType<typeof vi.fn> | unknown> = {};
  for (const m of ["select", "eq", "neq", "is", "order"]) {
    builder[m] = vi.fn(() => builder);
  }
  builder.then = (ok: (v: unknown) => unknown) =>
    Promise.resolve(result.value).then(ok);
  return { builder, result };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: vi.fn(() => builder) },
}));

import { loadUnverifiedBankAccounts } from "../unverified";

beforeEach(() => {
  vi.clearAllMocks();
  result.value = { data: [], error: null };
});

describe("loadUnverifiedBankAccounts", () => {
  it("lists active, unverified accounts of approved, live organizations, oldest first", async () => {
    await loadUnverifiedBankAccounts();
    const b = builder as Record<string, ReturnType<typeof vi.fn>>;
    expect(b.eq).toHaveBeenCalledWith("is_active", true);
    expect(b.neq).toHaveBeenCalledWith("status", "verified");
    expect(b.eq).toHaveBeenCalledWith(
      "organization.approval_status",
      "approved",
    );
    expect(b.is).toHaveBeenCalledWith("organization.deleted_at", null);
    expect(b.order).toHaveBeenCalledWith("created_at", { ascending: true });
  });

  it("masks the account number and says whether CHIP has it", async () => {
    result.value = {
      data: [
        {
          id: "b1",
          organization_id: "o1",
          bank_name: "Maybank",
          account_number: "514012345678",
          status: "pending",
          rejection_reason: null,
          chip_bank_account_id: 84,
          created_at: "2026-12-01T00:00:00Z",
          organization: { name: "KL Chess Club" },
        },
      ],
      error: null,
    };

    const { data } = await loadUnverifiedBankAccounts();

    expect(data).toEqual([
      {
        id: "b1",
        organization_id: "o1",
        organization_name: "KL Chess Club",
        bank_name: "Maybank",
        account_number_last4: "5678",
        status: "pending",
        rejection_reason: null,
        registered_with_chip: true,
        created_at: "2026-12-01T00:00:00Z",
      },
    ]);
    expect(JSON.stringify(data)).not.toContain("514012345678");
  });

  it("returns the error when the query fails", async () => {
    result.value = { data: null, error: { message: "db down" } };
    await expect(loadUnverifiedBankAccounts()).resolves.toEqual({
      data: null,
      error: "db down",
    });
  });
});
