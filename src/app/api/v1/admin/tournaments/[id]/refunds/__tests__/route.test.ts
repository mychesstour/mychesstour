import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appIdFor } from "@/test/identity";

const { mockGetClaims, mockRpc, mockRefund } = vi.hoisted(() => ({
  mockGetClaims: vi.fn(),
  mockRpc: vi.fn(),
  mockRefund: vi.fn(),
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ getAll: () => [], set: vi.fn() }),
}));
vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/refunds/part-of-fee", () => ({
  refundPartOfFee: mockRefund,
}));

import { POST } from "../route";

const ADMIN = "aaaaaaaa-0000-0000-0000-000000000001";
const TOUR = "cccccccc-0000-0000-0000-000000000001";
const REG = "dddddddd-0000-0000-0000-000000000001";
const VALID = {
  registration_ids: [REG],
  amount_cents: 3000,
  note: " Fee set too high ",
};

const refund = (body: unknown, id = TOUR) =>
  POST(
    new NextRequest(`http://localhost/api/v1/admin/tournaments/${id}/refunds`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: ADMIN } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockRefund.mockResolvedValue({ ok: true, refunds: 1, totalCents: 3000 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/tournaments/[id]/refunds", () => {
  it("queues the refunds with the reason", async () => {
    const res = await refund(VALID);
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ refunds: 1, total_cents: 3000 });
    expect(mockRpc).toHaveBeenCalledWith("has_global_permission", {
      p_permission: "platform.refund.create",
    });
    expect(mockRefund).toHaveBeenCalledExactlyOnceWith({
      adminId: appIdFor(ADMIN),
      tournamentId: TOUR,
      registrationIds: [REG],
      amountCents: 3000,
      note: "Fee set too high",
    });
  });

  it("refuses a visitor and a non-admin", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await refund(VALID)).status).toBe(403);
    mockGetClaims.mockResolvedValue({ data: null, error: null });
    expect((await refund(VALID)).status).toBe(401);
    expect(mockRefund).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", "{"],
    ["no body", null],
    ["no players", { ...VALID, registration_ids: [] }],
    ["a bad player id", { ...VALID, registration_ids: ["x"] }],
    ["no amount", { ...VALID, amount_cents: 0 }],
    ["a fraction of a sen", { ...VALID, amount_cents: 10.5 }],
    ["an amount as text", { ...VALID, amount_cents: "3000" }],
    ["no reason", { ...VALID, note: "  " }],
    ["a long reason", { ...VALID, note: "x".repeat(301) }],
  ])("refuses %s", async (_label, body) => {
    expect((await refund(body)).status).toBe(400);
    expect(mockRefund).not.toHaveBeenCalled();
  });

  it("refuses a bad tournament id", async () => {
    expect((await refund(VALID, "nope")).status).toBe(400);
  });

  it.each([
    [{ kind: "forbidden" }, 403, "FORBIDDEN"],
    [{ kind: "not_found" }, 404, "NOT_FOUND"],
    [
      { kind: "refused", code: "REFUND_ALREADY_QUEUED", message: "Wait." },
      409,
      "REFUND_ALREADY_QUEUED",
    ],
    [{ kind: "error", error: { message: "boom" } }, 500, "INTERNAL_ERROR"],
  ])("answers %o with %i", async (result, status, code) => {
    mockRefund.mockResolvedValue({ ok: false, ...result });
    const res = await refund(VALID);
    expect(res.status).toBe(status);
    expect((await res.json()).error.code).toBe(code);
  });
});
