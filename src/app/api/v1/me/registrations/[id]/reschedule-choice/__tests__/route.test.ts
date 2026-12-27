import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { appIdFor, playerIdFor } from "@/test/identity";

const { mockGetClaims, mockRpc, mockAdminRpc, regBuilder, mockRevalidateTag } =
  vi.hoisted(() => {
    const regBuilder: Record<string, unknown> & {
      result: { data: unknown; error: unknown };
    } = {
      result: { data: null, error: null },
    };
    for (const m of ["select", "eq", "maybeSingle"]) {
      regBuilder[m] = vi.fn(() => regBuilder);
    }
    regBuilder.then = (onfulfilled: (v: unknown) => unknown) =>
      Promise.resolve(regBuilder.result).then(onfulfilled);
    return {
      mockGetClaims: vi.fn(),
      mockRpc: vi.fn(),
      mockAdminRpc: vi.fn(),
      regBuilder,
      mockRevalidateTag: vi.fn(),
    };
  });

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: vi.fn(() => regBuilder),
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi
    .fn()
    .mockResolvedValue({ getAll: vi.fn().mockReturnValue([]), set: vi.fn() }),
}));
vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockAdminRpc, from: vi.fn(() => regBuilder) },
}));
vi.mock("next/cache", () => ({ revalidateTag: mockRevalidateTag }));

import { POST } from "../route";

const USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const DEPENDENT_ID = "aaaaaaaa-0000-0000-0000-000000000002";
const REG_ID = "eeeeeeee-0000-0000-0000-000000000001";

function choose(body: unknown, id = REG_ID) {
  return POST(
    new NextRequest(
      `http://localhost/api/v1/me/registrations/${id}/reschedule-choice`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: USER_ID } },
    error: null,
  });
  regBuilder.result = {
    data: {
      player_id: playerIdFor(appIdFor(USER_ID)),
      tournament: { slug: "kl-open" },
    },
    error: null,
  };
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockAdminRpc.mockResolvedValue({
    data: { registration_id: REG_ID, choice: "keep", refund_id: null },
    error: null,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/me/registrations/[id]/reschedule-choice", () => {
  it("requires a session", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
    expect((await choose({ choice: "keep" })).status).toBe(401);
  });

  it("validates the id and the choice", async () => {
    expect((await choose({ choice: "keep" }, "nope")).status).toBe(404);
    expect((await choose("{")).status).toBe(400);
    expect((await choose({ choice: "maybe" })).status).toBe(400);
  });

  it("records the player's own choice", async () => {
    const res = await choose({ choice: "keep" });
    expect(res.status).toBe(200);
    expect(mockAdminRpc).toHaveBeenCalledWith("choose_reschedule_option", {
      p_registration_id: REG_ID,
      p_actor_id: appIdFor(USER_ID),
      p_choice: "keep",
    });
    expect(mockRpc).toHaveBeenCalledWith("can_act_for", {
      p_player_id: playerIdFor(appIdFor(USER_ID)),
    });
    expect(mockRevalidateTag).not.toHaveBeenCalled();
  });

  it("refreshes the listings when a seat is given up", async () => {
    mockAdminRpc.mockResolvedValue({
      data: { registration_id: REG_ID, choice: "refund", refund_id: "rf-1" },
      error: null,
    });
    expect((await choose({ choice: "refund" })).status).toBe(200);
    expect(mockRevalidateTag).toHaveBeenCalledWith("tournaments", "max");
    expect(mockRevalidateTag).toHaveBeenCalledWith("tournament:kl-open", "max");
  });

  it("lets a guardian choose for their dependent", async () => {
    regBuilder.result = {
      data: { player_id: DEPENDENT_ID, tournament: { slug: "kl-open" } },
      error: null,
    };
    expect((await choose({ choice: "keep" })).status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("can_act_for", {
      p_player_id: DEPENDENT_ID,
    });
  });

  it("hides someone else's registration", async () => {
    regBuilder.result = {
      data: { player_id: DEPENDENT_ID, tournament: { slug: "kl-open" } },
      error: null,
    };
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await choose({ choice: "refund" })).status).toBe(404);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("is a 404 for an unknown registration and a 500 when it can't be loaded", async () => {
    regBuilder.result = { data: null, error: null };
    expect((await choose({ choice: "keep" })).status).toBe(404);
    regBuilder.result = { data: null, error: { message: "boom" } };
    expect((await choose({ choice: "keep" })).status).toBe(500);
  });

  it("is a 500 when the guardianship check fails", async () => {
    regBuilder.result = {
      data: { player_id: DEPENDENT_ID, tournament: { slug: "kl-open" } },
      error: null,
    };
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await choose({ choice: "keep" })).status).toBe(500);
  });

  it("maps the database's refusals", async () => {
    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "x" },
    });
    expect((await choose({ choice: "keep" })).status).toBe(404);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0001", message: "RESCHEDULE_CHOICE_FORBIDDEN" },
    });
    expect((await choose({ choice: "keep" })).status).toBe(404);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "RESCHEDULE_CHOICE_CLOSED: deadline_passed",
      },
    });
    const closed = await choose({ choice: "refund" });
    expect(closed.status).toBe(409);
    expect((await closed.json()).error.message).toMatch(
      /time to choose has passed/,
    );

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "RESCHEDULE_CHOICE_CLOSED: already_refunded",
      },
    });
    expect(
      (await (await choose({ choice: "keep" })).json()).error.message,
    ).toMatch(/already been requested/);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "RESCHEDULE_CHOICE_CLOSED: nothing_to_refund",
      },
    });
    expect(
      (await (await choose({ choice: "refund" })).json()).error.message,
    ).toMatch(/entry was free/);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "RESCHEDULE_CHOICE_CLOSED: charged_back",
      },
    });
    expect(
      (await (await choose({ choice: "refund" })).json()).error.message,
    ).toMatch(/disputed with the bank/);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "XX000", message: "boom" },
    });
    expect((await choose({ choice: "keep" })).status).toBe(500);
  });
});
