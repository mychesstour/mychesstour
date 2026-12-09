import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCreateClient = vi.hoisted(() =>
  vi.fn(() => ({ mock: "anon-client" })),
);

vi.mock("@supabase/supabase-js", () => ({
  createClient: mockCreateClient,
}));

import { createAnonClient } from "../anon";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createAnonClient", () => {
  it("uses the public key with no session, so RLS sees an anonymous reader", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proj.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY = "anon-key";

    const client = createAnonClient();

    expect(mockCreateClient).toHaveBeenCalledWith(
      "https://proj.supabase.co",
      "anon-key",
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    expect(client).toEqual({ mock: "anon-client" });
  });
});
