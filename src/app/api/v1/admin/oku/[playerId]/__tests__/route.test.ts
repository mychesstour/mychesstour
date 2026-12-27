import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { runAfterCallbacks } from "@/test/after";

const { mockBuilder, mockFrom, mockGetClaims, mockRpc } = vi.hoisted(() => {
  function makeBuilder(finalResult: { data?: unknown; error?: unknown }) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "update", "maybeSingle"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) => Promise.resolve(finalResult).then(onfulfilled, onrejected);
    return b;
  }
  const mockBuilder = makeBuilder({ data: null, error: null });
  return {
    mockBuilder,
    mockFrom: vi.fn(() => mockBuilder),
    mockGetClaims: vi.fn(),
    mockRpc: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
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

const { mockNotifyOku } = vi.hoisted(() => ({ mockNotifyOku: vi.fn() }));
vi.mock("@/services/oku/notify", () => ({ notifyOkuReviewed: mockNotifyOku }));

import { PATCH } from "../route";

const ADMIN = "aaaaaaaa-0000-0000-0000-000000000001";
const USER = "bbbbbbbb-0000-0000-0000-000000000001";
const CARD = `players/${USER}/oku/1.png`;

function makeReq(playerId = USER, body: object = { action: "approve" }) {
  return new NextRequest(`http://localhost/api/v1/admin/oku/${playerId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ document_path: CARD, ...body }),
  });
}
function setBuilder(result: { data?: unknown; error?: unknown }) {
  mockBuilder.then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve(result).then(onfulfilled, onrejected);
}

function queueResults(...results: { data?: unknown; error?: unknown }[]) {
  mockBuilder.then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve(results.shift()).then(onfulfilled, onrejected);
}

describe("PATCH /api/v1/admin/oku/:playerId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: ADMIN } },
      error: null,
    });
    mockRpc.mockResolvedValue({ data: true, error: null });
    setBuilder({
      data: { player_id: USER, status: "approved" },
      error: null,
    });
    mockFrom.mockReturnValue(mockBuilder);
  });
  afterEach(() => vi.restoreAllMocks());

  it("400 for non-UUID user id", async () => {
    const res = await PATCH(makeReq("nope"), {
      params: Promise.resolve({ playerId: "nope" }),
    });
    expect(res.status).toBe(400);
  });

  it("401 when unauthenticated", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
    const res = await PATCH(makeReq(), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(401);
  });

  it("403 when not admin", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    const res = await PATCH(makeReq(), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(403);
  });

  it("400 for invalid action", async () => {
    const res = await PATCH(makeReq(USER, { action: "delete" }), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(400);
  });

  it("400 when rejecting without a reason", async () => {
    const res = await PATCH(makeReq(USER, { action: "reject" }), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(400);
  });

  it("200 on approve", async () => {
    const res = await PATCH(makeReq(USER, { action: "approve" }), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.status).toBe("approved");
    expect(mockFrom).toHaveBeenCalledWith("oku_verifications");
    expect(mockBuilder.eq).toHaveBeenCalledWith("status", "pending");
    expect(mockBuilder.eq).toHaveBeenCalledWith("document_path", CARD);
    // Sent after the response, not before it.
    expect(mockNotifyOku).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockNotifyOku).toHaveBeenCalledOnce();
    expect(mockNotifyOku).toHaveBeenCalledWith(USER);
  });

  it("200 on reject with a reason", async () => {
    setBuilder({
      data: { player_id: USER, status: "rejected" },
      error: null,
    });
    const res = await PATCH(
      makeReq(USER, { action: "reject", review_note: "Blurry scan" }),
      { params: Promise.resolve({ playerId: USER }) },
    );
    expect(res.status).toBe(200);
    await runAfterCallbacks();
    expect(mockNotifyOku).toHaveBeenCalledWith(USER);
  });

  it.each([undefined, "", 7])(
    "400 when document_path is %s",
    async (document_path) => {
      const res = await PATCH(
        makeReq(USER, { action: "approve", document_path }),
        { params: Promise.resolve({ playerId: USER }) },
      );
      expect(res.status).toBe(400);
      expect(mockFrom).not.toHaveBeenCalled();
    },
  );

  it.each([
    { action: "approve" },
    { action: "reject", review_note: "Blurry scan" },
  ])("409 on $action when the card has been replaced", async (body) => {
    queueResults(
      { data: null, error: null },
      { data: { status: "pending" }, error: null },
    );
    const res = await PATCH(makeReq(USER, body), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("OKU_DOCUMENT_CHANGED");
    await runAfterCallbacks();
    expect(mockNotifyOku).not.toHaveBeenCalled();
  });

  it("404 when another admin has already reviewed the card", async () => {
    queueResults(
      { data: null, error: null },
      { data: { status: "approved" }, error: null },
    );
    const res = await PATCH(makeReq(), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(404);
  });

  it("404 when there is no pending submission to review", async () => {
    setBuilder({ data: null, error: null });
    const res = await PATCH(makeReq(), {
      params: Promise.resolve({ playerId: USER }),
    });
    expect(res.status).toBe(404);
    // Nothing was reviewed, so the player hears nothing.
    await runAfterCallbacks();
    expect(mockNotifyOku).not.toHaveBeenCalled();
  });
});
