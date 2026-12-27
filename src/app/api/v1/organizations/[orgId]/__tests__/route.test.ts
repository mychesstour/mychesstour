import { beforeEach, describe, expect, it, vi } from "vitest";
import { appIdFor } from "@/test/identity";
import { NextRequest } from "next/server";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockFrom, mockGetClaims, mockPermissionRpc, mockRemove, builder } =
  vi.hoisted(() => {
    const builder: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "update"]) {
      builder[m] = vi.fn(() => builder);
    }
    builder.single = vi.fn();

    return {
      builder,
      mockFrom: vi.fn(() => builder),
      mockGetClaims: vi.fn(),
      mockPermissionRpc: vi.fn(),
      mockRemove: vi.fn(),
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: mockFrom,
    storage: { from: vi.fn(() => ({ remove: mockRemove })) },
  },
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: mockFrom,
    auth: { getClaims: mockGetClaims },
    rpc: mockPermissionRpc,
  }),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: vi.fn().mockReturnValue([]),
    set: vi.fn(),
  }),
}));

import { PATCH } from "../route";
import { hitWindow } from "@/services/rate-limit/window";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const AVATAR_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/avatars`;

const params = (orgId = ORG_ID) => ({ params: Promise.resolve({ orgId }) });

function makePatch(body: unknown, orgId = ORG_ID) {
  return new NextRequest(`http://localhost/api/v1/organizations/${orgId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const single = () => builder.single as ReturnType<typeof vi.fn>;

/**
 * The route reads the org first, then updates it — both terminate in .single().
 * `existing` answers the read; `updated` answers the write.
 */
function setQueries(
  existing: { data: unknown; error?: unknown },
  updated: { data: unknown; error?: unknown } = { data: { id: ORG_ID } },
) {
  let call = 0;
  single().mockImplementation(() =>
    Promise.resolve(
      call++ === 0
        ? { data: existing.data, error: existing.error ?? null }
        : { data: updated.data, error: updated.error ?? null },
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: USER_ID } },
    error: null,
  });
  mockPermissionRpc.mockResolvedValue({ data: true, error: null });
  mockRemove.mockResolvedValue({ error: null });
  setQueries({ data: { id: ORG_ID, avatar_path: null } });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("PATCH /api/v1/organizations/[orgId]", () => {
  describe("authorization", () => {
    it("400 for a non-UUID orgId", async () => {
      const res = await PATCH(
        makePatch({ name: "X" }, "nope"),
        params("nope"),
      );
      expect(res.status).toBe(400);
    });

    it("401 when unauthenticated", async () => {
      mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
      const res = await PATCH(makePatch({ name: "X" }), params());
      expect(res.status).toBe(401);
    });

    it("429 once the user is over the save limit, changing nothing", async () => {
      vi.mocked(hitWindow).mockResolvedValueOnce(240);
      const res = await PATCH(makePatch({ name: "X" }), params());

      expect(hitWindow).toHaveBeenCalledWith(
        `development:ratelimit:organizationSave:user:${appIdFor(USER_ID)}`,
        30,
        600,
      );
      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("240");
      expect(mockFrom).not.toHaveBeenCalled();
    });

    it("404 when the organization does not exist", async () => {
      setQueries({ data: null, error: { code: "PGRST116" } });
      const res = await PATCH(makePatch({ name: "X" }), params());
      expect(res.status).toBe(404);
    });

    it("403 without org.update", async () => {
      mockPermissionRpc.mockResolvedValue({ data: false, error: null });
      const res = await PATCH(makePatch({ name: "X" }), params());
      expect(res.status).toBe(403);
      expect(builder.update).not.toHaveBeenCalled();
    });

    it("checks org.update for this organization", async () => {
      await PATCH(makePatch({ name: "X" }), params());
      expect(mockPermissionRpc).toHaveBeenCalledWith("has_org_permission", {
        p_org_id: ORG_ID,
        p_permission: "org.update",
      });
    });
  });

  describe("validation", () => {
    it("400 when no recognised field is supplied", async () => {
      const res = await PATCH(makePatch({ nonsense: true }), params());
      expect(res.status).toBe(400);
    });

    it("400 for an empty name", async () => {
      const res = await PATCH(makePatch({ name: "   " }), params());
      expect(res.status).toBe(400);
    });

    it("400 for an invalid email", async () => {
      const res = await PATCH(makePatch({ email: "nope" }), params());
      expect(res.status).toBe(400);
    });

    it("400 for links that aren't an array", async () => {
      const res = await PATCH(makePatch({ links: "https://x" }), params());
      expect(res.status).toBe(400);
    });

    it("400 for a phone number without its country code", async () => {
      const res = await PATCH(makePatch({ phone: "012-345 6789" }), params());
      expect(res.status).toBe(400);
    });

    it("stores the phone number in E.164", async () => {
      await PATCH(makePatch({ phone: "+60 12-345 6789" }), params());
      const written = (builder.update as ReturnType<typeof vi.fn>).mock
        .calls[0][0];
      expect(written.phone).toBe("+60123456789");
    });

    it("clears the phone number when it is blank", async () => {
      await PATCH(makePatch({ phone: "  " }), params());
      const written = (builder.update as ReturnType<typeof vi.fn>).mock
        .calls[0][0];
      expect(written.phone).toBeNull();
    });

    // Changing these after approval would silently invalidate the admin's KYB
    // decision, so the shape simply has no room for them.
    it.each([
      ["entity_type", "independent"],
      ["registration_number", "PPM-999"],
      ["past_tournament_refs", "KL Open 2025"],
      ["approved_at", "2026-01-01T00:00:00Z"],
      ["slug", "kl-chess"],
      ["agreement_version", "1999-01-01"],
    ])("never writes %s", async (field, value) => {
      await PATCH(makePatch({ name: "X", [field]: value }), params());
      const written = (builder.update as ReturnType<typeof vi.fn>).mock
        .calls[0][0];
      expect(written).not.toHaveProperty(field);
    });
  });

  describe("avatar", () => {
    it.each([
      "https://evil.example/logo.png",
      `${AVATAR_BASE}/organizations/${ORG_ID}/logo.png`,
      "organizations/cccccccc-0000-0000-0000-000000000009/logo.png",
      `organizations/${ORG_ID}/nested/logo.png`,
    ])(
      "400 for an avatar_path outside this organization's folder: %s",
      async (path) => {
        const res = await PATCH(makePatch({ avatar_path: path }), params());
        expect(res.status).toBe(400);
        expect(builder.update).not.toHaveBeenCalled();
      },
    );

    it("stores a path in this organization's folder and returns its URL", async () => {
      const path = `organizations/${ORG_ID}/logo.png`;
      setQueries(
        { data: { id: ORG_ID, avatar_path: null } },
        { data: { id: ORG_ID, name: "Org", avatar_path: path } },
      );
      const res = await PATCH(makePatch({ avatar_path: path }), params());
      expect(res.status).toBe(200);
      const written = (builder.update as ReturnType<typeof vi.fn>).mock
        .calls[0][0];
      expect(written.avatar_path).toBe(path);
      const { data } = await res.json();
      expect(data.avatar_url).toBe(`${AVATAR_BASE}/${path}`);
      expect("avatar_path" in data).toBe(false);
    });

    it("deletes the replaced object, best-effort", async () => {
      setQueries({
        data: {
          id: ORG_ID,
          avatar_path: `organizations/${ORG_ID}/old.png`,
        },
      });
      await PATCH(
        makePatch({ avatar_path: `organizations/${ORG_ID}/new.png` }),
        params(),
      );
      expect(mockRemove).toHaveBeenCalledWith([
        `organizations/${ORG_ID}/old.png`,
      ]);
    });

    it("leaves the old object alone when the avatar is untouched", async () => {
      setQueries({
        data: {
          id: ORG_ID,
          avatar_path: `organizations/${ORG_ID}/old.png`,
        },
      });
      await PATCH(makePatch({ name: "Renamed" }), params());
      expect(mockRemove).not.toHaveBeenCalled();
    });
  });

  describe("update", () => {
    it("200 with the updated organization", async () => {
      setQueries(
        { data: { id: ORG_ID, avatar_path: null } },
        { data: { id: ORG_ID, name: "Renamed" } },
      );
      const res = await PATCH(makePatch({ name: "Renamed" }), params());
      expect(res.status).toBe(200);
      expect((await res.json()).data.name).toBe("Renamed");
    });

    it("409 when the new name is already taken", async () => {
      setQueries(
        { data: { id: ORG_ID, avatar_path: null } },
        { data: null, error: { code: "23505", message: "duplicate key" } },
      );
      const res = await PATCH(makePatch({ name: "Taken" }), params());
      expect(res.status).toBe(409);
      expect((await res.json()).error.code).toBe("NAME_TAKEN");
    });

    it("500 on an unexpected update error", async () => {
      setQueries(
        { data: { id: ORG_ID, avatar_path: null } },
        { data: null, error: { code: "XX000", message: "boom" } },
      );
      const res = await PATCH(makePatch({ name: "X" }), params());
      expect(res.status).toBe(500);
    });
  });
});
