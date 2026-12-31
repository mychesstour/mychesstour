import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockClaims, mockRpc, mockRevalidateTag, tournament } = vi.hoisted(
  () => ({
    mockClaims: vi.fn(),
    mockRpc: vi.fn(),
    mockRevalidateTag: vi.fn(),
    tournament: { data: { slug: "kl-open" }, error: null },
  }),
);

vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockClaims,
}));
vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => tournament }) }),
    }),
  }),
}));
vi.mock("next/cache", () => ({ revalidateTag: mockRevalidateTag }));

import { POST } from "../route";

const ATTEMPT = "cccccccc-0000-4000-8000-000000000001";
const A = "eeeeeeee-0000-4000-8000-000000000001";
const B = "eeeeeeee-0000-4000-8000-000000000002";
const CHOICES = [
  { registration_id: A, choice: "keep" },
  { registration_id: B, choice: "refund" },
];

const send = (body: unknown, id = ATTEMPT) =>
  POST(
    new NextRequest(
      `http://localhost/api/v1/me/checkouts/${id}/reschedule-choices`,
      {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockClaims.mockResolvedValue({ id: "user-1" });
  mockRpc.mockResolvedValue({
    data: { tournament_id: "t-1", refunded: 1 },
    error: null,
  });
});

describe("POST /api/v1/me/checkouts/[id]/reschedule-choices", () => {
  it("saves every answer in one call, as the signed-in payer", async () => {
    const res = await send({ choices: CHOICES });
    expect(res.status).toBe(200);
    expect(mockRpc.mock.calls).toEqual([
      [
        "choose_reschedule_options",
        {
          p_checkout_attempt_id: ATTEMPT,
          p_payer_user_id: "user-1",
          p_choices: CHOICES,
        },
      ],
    ]);
  });

  it("refreshes the listings only when a seat is given up", async () => {
    await send({ choices: CHOICES });
    expect(mockRevalidateTag).toHaveBeenCalledWith("tournaments", "max");
    expect(mockRevalidateTag).toHaveBeenCalledWith("tournament:kl-open", "max");
    mockRevalidateTag.mockClear();
    mockRpc.mockResolvedValue({
      data: { tournament_id: "t-1", refunded: 0 },
      error: null,
    });
    await send({ choices: CHOICES });
    expect(mockRevalidateTag).not.toHaveBeenCalled();
  });

  it.each([
    ["a body that isn't JSON", "{"],
    ["no choices", {}],
    ["an empty list", { choices: [] }],
    ["a bad id", { choices: [{ registration_id: "x", choice: "keep" }] }],
    ["an unknown choice", { choices: [{ registration_id: A, choice: "no" }] }],
    ["a missing choice", { choices: [CHOICES[0], { registration_id: B }] }],
    ["an empty entry", { choices: [null] }],
  ])("400s on %s", async (_what, body) => {
    expect((await send(body)).status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("401s when signed out and 404s on a bad checkout id", async () => {
    expect((await send({ choices: CHOICES }, "nope")).status).toBe(404);
    mockClaims.mockResolvedValue(null);
    expect((await send({ choices: CHOICES })).status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["P0002", "no reschedule response", 404, /no change of dates/],
    ["P0001", "RESCHEDULE_CHOICE_FORBIDDEN", 404, /no change of dates/],
    ["P0001", "RESCHEDULE_CHOICE_PLAYERS_MISMATCH", 409, /have changed/],
    ["P0001", "RESCHEDULE_CHOICE_CLOSED: already_answered", 409, /are final/],
    ["P0001", "RESCHEDULE_CHOICE_CLOSED: deadline_passed", 409, /has passed/],
    ["P0001", "RESCHEDULE_CHOICE_CLOSED: tournament_cancelled", 409, /cancel/],
    ["P0001", "RESCHEDULE_CHOICE_CLOSED: nothing_to_refund", 409, /None of/],
    ["XX000", "boom", 500, /./],
  ])("answers %s %s with %i", async (code, message, status, says) => {
    mockRpc.mockResolvedValue({ data: null, error: { code, message } });
    const res = await send({ choices: CHOICES });
    expect(res.status).toBe(status);
    expect((await res.json()).error.message).toMatch(says);
    expect(mockRevalidateTag).not.toHaveBeenCalled();
  });
});
