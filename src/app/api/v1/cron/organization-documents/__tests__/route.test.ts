import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockPurge } = vi.hoisted(() => ({ mockPurge: vi.fn() }));

vi.mock("@/services/organizations/document-retention", () => ({
  purgeExpiredOrganizationDocuments: mockPurge,
}));

import { POST } from "../route";

const SECRET = "test-cron-secret";

const RESULT = { organizations: 2, documents: 3, failed: 0, more: false };

function makeReq(auth?: string) {
  return new NextRequest(
    "http://localhost/api/v1/cron/organization-documents",
    {
      method: "POST",
      headers: auth ? { Authorization: auth } : {},
    },
  );
}

const authed = () => POST(makeReq(`Bearer ${SECRET}`));

describe("POST /api/v1/cron/organization-documents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockPurge.mockResolvedValue(RESULT);
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is a 500 when CRON_SECRET isn't configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await authed();
    expect(res.status).toBe(500);
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("is a 401 without the secret", async () => {
    const res = await POST(makeReq("Bearer wrong"));
    expect(res.status).toBe(401);
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("runs the purge and returns its result", async () => {
    const res = await authed();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: RESULT });
    expect(console.info).toHaveBeenCalledWith(
      "Verification document purge: 3 document(s) of 2 organization(s) removed, 0 organization(s) failed",
    );
  });

  it("is a 500 with no error detail when the purge fails", async () => {
    mockPurge.mockRejectedValue(
      new Error("organization_documents_due_for_purge failed: boom"),
    );
    const res = await authed();
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(json)).not.toContain("boom");
  });
});
