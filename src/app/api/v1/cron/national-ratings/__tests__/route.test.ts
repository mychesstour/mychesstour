import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockImport } = vi.hoisted(() => ({ mockImport: vi.fn() }));

vi.mock("@/services/national-ratings/import", () => ({
  importMcfRatings: mockImport,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";
const RESULT = {
  listed: 3670,
  added: 2,
  rated: 5,
  dropped: 0,
  skipped: 0,
  removed: 0,
};

function makeReq(auth?: string) {
  return new NextRequest("http://localhost/api/v1/cron/national-ratings", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

describe("POST /api/v1/cron/national-ratings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockImport.mockResolvedValue(RESULT);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("401s without the right bearer secret", async () => {
    expect((await POST(makeReq())).status).toBe(401);
    expect((await POST(makeReq("Bearer nope"))).status).toBe(401);
    expect(mockImport).not.toHaveBeenCalled();
  });

  it("500s when CRON_SECRET is not configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await POST(makeReq("Bearer whatever"))).status).toBe(500);
    expect(mockImport).not.toHaveBeenCalled();
  });

  it("imports the list and returns the counts", async () => {
    const res = await POST(makeReq(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: RESULT });
  });

  it("500s without the reason when the import fails", async () => {
    mockImport.mockRejectedValue(new Error("LIST_TOO_SMALL: 1 listed"));
    const res = await POST(makeReq(`Bearer ${SECRET}`));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("LIST_TOO_SMALL");
  });
});
