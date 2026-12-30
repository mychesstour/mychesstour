import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAppUserId,
  getAuthClaims,
  getNavUser,
  hasOrgPermission,
  hasGlobalPermission,
  requireOrgPermission,
  requireGlobalPermission,
} from "../permission";
import { lookupAppUserId } from "@/services/supabase/identity";
import { appIdFor } from "@/test/identity";
import { runWithAuditContext, withAuditHeaders } from "../audit-context";

const mockLookupAppUserId = vi.mocked(lookupAppUserId);

vi.mock("next/headers", () => ({
  cookies: vi.fn(() => ({ getAll: vi.fn(() => []), set: vi.fn() })),
}));

vi.mock("@/services/supabase/server");

import * as supabaseServer from "@/services/supabase/server";

const createClient = vi.mocked(supabaseServer.createClient);

const sessionFrom = vi.fn();

function mockNavQueries(
  avatarData: { avatar_path?: string } | null,
  orgRows: unknown[] = [],
  deletionCancelledAt: string | null = null,
) {
  const usersChain = {
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        maybeSingle: vi.fn().mockResolvedValue({
          data: { deletion_cancelled_at: deletionCancelledAt },
        }),
      }),
    }),
  };
  const playersChain = {
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        maybeSingle: vi.fn().mockResolvedValue({ data: avatarData }),
      }),
    }),
  };
  const membershipsChain = {
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        not: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            order: vi.fn().mockResolvedValue({ data: orgRows }),
          }),
        }),
      }),
    }),
  };
  sessionFrom.mockImplementation((table: string) => {
    if (table === "players") return playersChain;
    if (table === "users") return usersChain;
    if (table === "organization_staff") return membershipsChain;
    throw new Error(`session read of ${table}`);
  });
}

function makeClient({
  claims = null as unknown,
  rpcResult = null as unknown,
} = {}) {
  return {
    rpc: vi.fn().mockResolvedValue({ data: rpcResult }),
    from: sessionFrom,
    auth: {
      getClaims: vi.fn().mockResolvedValue({ data: { claims } }),
    },
  };
}

describe("getNavUser", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns null when there are no auth claims", async () => {
    createClient.mockResolvedValue(makeClient({ claims: null }) as never);
    expect(await getNavUser()).toBeNull();
  });

  it("returns claims and avatarUrl when the user has an avatar", async () => {
    const claims = {
      sub: "u1",
      email: "alice@example.com",
      user_metadata: { first_name: "Alice" },
      role: "authenticated",
    };
    createClient.mockResolvedValue(makeClient({ claims }) as never);
    mockNavQueries({ avatar_path: "players/p1/avatar.png" });

    const result = await getNavUser();

    expect(result).toEqual({
      claims: {
        id: appIdFor("u1"),
        authUserId: "u1",
        email: "alice@example.com",
        userMetadata: { first_name: "Alice" },
        role: "authenticated",
      },
      avatarUrl: `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/avatars/players/p1/avatar.png`,
      organizations: [],
      deletionCancelled: false,
    });
  });

  it("says when signing in cancelled an account deletion", async () => {
    createClient.mockResolvedValue(
      makeClient({
        claims: { sub: "u1", email: "alice@example.com", user_metadata: {} },
      }) as never,
    );
    mockNavQueries(null, [], "2026-12-30T04:00:00Z");
    expect((await getNavUser())?.deletionCancelled).toBe(true);
  });

  it("returns null avatarUrl when the user has no avatar", async () => {
    const claims = {
      sub: "u1",
      email: "alice@example.com",
      user_metadata: {},
      role: "authenticated",
    };
    createClient.mockResolvedValue(makeClient({ claims }) as never);
    mockNavQueries(null);

    const result = await getNavUser();

    expect(result?.avatarUrl).toBeNull();
  });

  it("maps org memberships to the switcher shape", async () => {
    const claims = {
      sub: "u1",
      email: "alice@example.com",
      user_metadata: {},
      role: "authenticated",
    };
    createClient.mockResolvedValue(makeClient({ claims }) as never);
    mockNavQueries(null, [
      {
        organizations: { id: "o1", name: "KL Chess Club", avatar_path: null },
        roles: { name: "owner" },
      },
    ]);

    const result = await getNavUser();

    expect(result?.organizations).toEqual([
      { id: "o1", name: "KL Chess Club", avatar_url: null, role: "owner" },
    ]);
  });
});

describe("hasOrgPermission", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns true when user has the permission", async () => {
    const client = makeClient({ rpcResult: true });
    createClient.mockResolvedValue(client as never);

    expect(await hasOrgPermission("org1", "tournament.edit")).toBe(true);
    expect(client.rpc).toHaveBeenCalledWith("has_org_permission", {
      p_org_id: "org1",
      p_permission: "tournament.edit",
    });
  });

  it("returns false when user lacks the permission", async () => {
    createClient.mockResolvedValue(makeClient({ rpcResult: false }) as never);
    expect(await hasOrgPermission("org1", "org.manage")).toBe(false);
  });
});

describe("hasGlobalPermission", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns true for platform admin", async () => {
    const client = makeClient({ rpcResult: true });
    createClient.mockResolvedValue(client as never);

    expect(await hasGlobalPermission("platform.user.read")).toBe(true);
    expect(client.rpc).toHaveBeenCalledWith("has_global_permission", {
      p_permission: "platform.user.read",
    });
  });

  it("returns false for non-admin user", async () => {
    createClient.mockResolvedValue(makeClient({ rpcResult: false }) as never);
    expect(await hasGlobalPermission("platform.user.read")).toBe(false);
  });
});

describe("requireOrgPermission", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not throw when user has the permission", async () => {
    createClient.mockResolvedValue(makeClient({ rpcResult: true }) as never);
    await expect(
      requireOrgPermission("org1", "tournament.create"),
    ).resolves.toBeUndefined();
  });

  it("throws when user lacks the permission", async () => {
    createClient.mockResolvedValue(makeClient({ rpcResult: false }) as never);
    await expect(
      requireOrgPermission("org1", "tournament.create"),
    ).rejects.toThrow("Insufficient permissions");
  });
});

describe("requireGlobalPermission", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not throw when user has the permission", async () => {
    createClient.mockResolvedValue(makeClient({ rpcResult: true }) as never);
    await expect(
      requireGlobalPermission("platform.user.read"),
    ).resolves.toBeUndefined();
  });

  it("throws when user lacks the permission", async () => {
    createClient.mockResolvedValue(makeClient({ rpcResult: false }) as never);
    await expect(
      requireGlobalPermission("platform.user.read"),
    ).rejects.toThrow("Insufficient permissions");
  });
});

describe("identity resolution", () => {
  const claims = {
    sub: "auth-abc",
    email: "alice@example.com",
    user_metadata: {},
    role: "authenticated",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLookupAppUserId.mockImplementation(async (id: string) => id);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("exposes the resolved users.id as `id` and the JWT sub as `authUserId`", async () => {
    mockLookupAppUserId.mockResolvedValue("app-xyz");
    createClient.mockResolvedValue(makeClient({ claims }) as never);

    const identity = await getAuthClaims();

    expect(identity?.id).toBe("app-xyz");
    expect(identity?.authUserId).toBe("auth-abc");
    expect(mockLookupAppUserId).toHaveBeenCalledWith("auth-abc");
  });

  it("fails closed when a valid session has no linked users row", async () => {
    mockLookupAppUserId.mockResolvedValue(null);
    createClient.mockResolvedValue(makeClient({ claims }) as never);

    expect(await getAuthClaims()).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  it("does not attempt a lookup when there is no session", async () => {
    createClient.mockResolvedValue(makeClient({ claims: null }) as never);

    expect(await getAuthClaims()).toBeNull();
    expect(mockLookupAppUserId).not.toHaveBeenCalled();
  });

  it("getAppUserId returns the resolved users.id", async () => {
    mockLookupAppUserId.mockResolvedValue("app-xyz");
    createClient.mockResolvedValue(makeClient({ claims }) as never);

    expect(await getAppUserId()).toBe("app-xyz");
  });

  it("getAppUserId returns null when unauthenticated", async () => {
    createClient.mockResolvedValue(makeClient({ claims: null }) as never);

    expect(await getAppUserId()).toBeNull();
  });
});

describe("audit actor", () => {
  const claims = {
    sub: "auth-abc",
    email: "alice@example.com",
    user_metadata: {},
    role: "authenticated",
  };

  beforeEach(() => vi.clearAllMocks());

  const actorHeader = () => new Headers(withAuditHeaders()?.headers).get("x-audit-actor");

  it("getAuthClaims records the users.id, not the auth id, as the actor", async () => {
    mockLookupAppUserId.mockResolvedValue("app-xyz");
    createClient.mockResolvedValue(makeClient({ claims }) as never);

    const actor = await runWithAuditContext("org.update", async () => {
      await getAuthClaims();
      return actorHeader();
    });

    expect(actor).toBe("app-xyz");
  });

  it("records no actor when there is no session", async () => {
    createClient.mockResolvedValue(makeClient({ claims: null }) as never);

    const actor = await runWithAuditContext("invitation.decline", async () => {
      await getAuthClaims();
      return actorHeader();
    });

    expect(actor).toBeNull();
  });
});
