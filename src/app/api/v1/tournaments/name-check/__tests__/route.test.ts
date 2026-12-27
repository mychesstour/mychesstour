import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { builder } = vi.hoisted(() => {
  const builder: Record<string, unknown> & {
    result: { count: number | null; error: unknown };
  } = { result: { count: 0, error: null } };
  for (const m of ["select", "eq", "neq", "ilike"])
    builder[m] = vi.fn(() => builder);
  builder.then = (onfulfilled: (v: unknown) => unknown) =>
    Promise.resolve(builder.result).then(onfulfilled);
  return { builder };
});

vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({ from: vi.fn(() => builder) }),
}));

import { GET } from "../route";

function check(name: string) {
  return GET(
    new NextRequest(
      `http://localhost/api/v1/tournaments/name-check?name=${encodeURIComponent(name)}`,
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  builder.result = { count: 0, error: null };
});

describe("GET /api/v1/tournaments/name-check", () => {
  it("compares with published tournaments only", async () => {
    builder.result = { count: 1, error: null };
    const res = await check("KL Open");
    expect(await res.json()).toEqual({ available: false });
    expect(builder.eq).toHaveBeenCalledWith("status", "published");
  });

  it("matches the name literally", async () => {
    const res = await check("100%_Open");
    expect(await res.json()).toEqual({ available: true });
    expect(builder.ilike).toHaveBeenCalledWith("name", "100\\%\\_Open");
  });
});
