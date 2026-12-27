import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: { message: string } | null };

const { mockFrom, mockSend, calls, results } = vi.hoisted(() => {
  const calls: Record<string, [string, unknown[]][]> = {};
  const results: Record<string, Result> = {};
  const mockFrom = vi.fn((table: string) => {
    calls[table] = [];
    const builder: Record<string, unknown> = {
      then: (
        resolve: (r: Result) => unknown,
        reject: (e: unknown) => unknown,
      ) => Promise.resolve(results[table]).then(resolve, reject),
    };
    for (const method of [
      "select",
      "in",
      "eq",
      "neq",
      "not",
      "is",
      "lt",
      "lte",
      "order",
      "limit",
      "maybeSingle",
    ]) {
      builder[method] = (...args: unknown[]) => {
        calls[table].push([method, args]);
        return builder;
      };
    }
    return builder;
  });
  return { mockFrom, mockSend: vi.fn(), calls, results };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/email/email", () => ({
  sendCommissionChangeEmail: mockSend,
}));

import { loadOrganizerRecipients, notifyCommissionChange } from "../notify";

const CHANGE = {
  id: 21,
  plan: "standard" as const,
  rate: 10,
  min_cents: 300,
  effective_at: "2027-03-01T00:00:00+08:00",
  created_at: "2027-01-20T09:00:00+08:00",
  cancelled_at: null,
  scheduled_by: "Admin",
  cancelled_by: null,
};

function member(
  email: string | null,
  firstName: string | null = "Aina",
  plans: { id: number; plan: string; created_at: string }[] = [],
) {
  return { user: { email, first_name: firstName }, organization: { plans } };
}

beforeEach(() => {
  vi.clearAllMocks();
  results.organization_staff = {
    data: [member("aina@org.test"), member("bob@org.test", "Bob")],
    error: null,
  };
  results.commission_rates = {
    data: { rate: "8.00", min_cents: 200 },
    error: null,
  };
  mockSend.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadOrganizerRecipients", () => {
  it("asks only for owners and admins of approved, undeleted organizations and live users", async () => {
    await loadOrganizerRecipients("standard");
    expect(calls.organization_staff).toEqual([
      [
        "select",
        [
          "user:users!inner(email, locale, ...players!user_id(first_name)), roles!inner(name), organization:organizations!inner(id, plans:organization_pricing_plans(id, plan, created_at))",
        ],
      ],
      ["in", ["roles.name", ["owner", "admin"]]],
      ["not", ["organization.approved_at", "is", null]],
      ["is", ["organization.deleted_at", null]],
      ["is", ["user.deleted_at", null]],
    ]);
  });

  it("lists each address once, whatever its case, and skips members with no email", async () => {
    results.organization_staff = {
      data: [
        member("aina@org.test"),
        member("AINA@org.test", "Aina again"),
        member(null),
        member("cara@org.test", "  "),
      ],
      error: null,
    };
    const recipients = await loadOrganizerRecipients("standard");
    expect([...recipients.values()]).toEqual([
      { email: "aina@org.test", name: "Aina", locale: "en" },
      { email: "cara@org.test", name: "", locale: "en" },
    ]);
  });

  it("throws when the query fails", async () => {
    results.organization_staff = {
      data: null,
      error: { message: "db down" },
    };
    await expect(loadOrganizerRecipients("standard")).rejects.toThrow(
      /db down/,
    );
  });

  it("emails only organizations whose latest plan is the change's plan", async () => {
    results.organization_staff = {
      data: [
        member("std@org.test", "Std"),
        member("body@org.test", "Body", [
          { id: 1, plan: "standard", created_at: "2026-01-01T00:00:00Z" },
          { id: 2, plan: "sports_body", created_at: "2026-06-01T00:00:00Z" },
        ]),
        member("back@org.test", "Back", [
          { id: 3, plan: "sports_body", created_at: "2026-01-01T00:00:00Z" },
          { id: 4, plan: "standard", created_at: "2026-06-01T00:00:00Z" },
        ]),
      ],
      error: null,
    };
    const standard = await loadOrganizerRecipients("standard");
    expect([...standard.values()].map((r) => r.email)).toEqual([
      "std@org.test",
      "back@org.test",
    ]);
    const sportsBody = await loadOrganizerRecipients("sports_body");
    expect([...sportsBody.values()].map((r) => r.email)).toEqual([
      "body@org.test",
    ]);
  });
});

describe("notifyCommissionChange", () => {
  it("emails every organizer the new rate, the rate before it and when it takes effect", async () => {
    await notifyCommissionChange(CHANGE, "scheduled");
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend).toHaveBeenCalledWith(
      "aina@org.test",
      {
        recipientName: "Aina",
        kind: "scheduled",
        currentRate: 8,
        newRate: 10,
        currentMinCents: 200,
        newMinCents: 300,
        effectiveAt: "2027-03-01T00:00:00+08:00",
      },
      "en",
    );
    expect(mockSend).toHaveBeenCalledWith(
      "bob@org.test",
      expect.objectContaining({ recipientName: "Bob" }),
      "en",
    );
  });

  it("takes the rate before as the latest live change made earlier that is in effect by then", async () => {
    await notifyCommissionChange(CHANGE, "scheduled");
    expect(calls.commission_rates).toEqual([
      ["select", ["rate, min_cents"]],
      ["eq", ["plan", "standard"]],
      ["neq", ["id", 21]],
      ["is", ["cancelled_at", null]],
      ["lt", ["created_at", "2027-01-20T09:00:00+08:00"]],
      ["lte", ["effective_at", "2027-03-01T00:00:00+08:00"]],
      ["order", ["effective_at", { ascending: false }]],
      ["order", ["created_at", { ascending: false }]],
      ["limit", [1]],
      ["maybeSingle", []],
    ]);
  });

  it("uses the change's own rate when there is no earlier one", async () => {
    results.commission_rates = { data: null, error: null };
    await notifyCommissionChange(CHANGE, "scheduled");
    expect(mockSend).toHaveBeenCalledWith(
      "aina@org.test",
      expect.objectContaining({
        currentRate: 10,
        newRate: 10,
        currentMinCents: 300,
        newMinCents: 300,
      }),
      "en",
    );
  });

  it("sends a cancellation the same way", async () => {
    await notifyCommissionChange(
      { ...CHANGE, cancelled_at: "2027-01-25T09:00:00+08:00" },
      "cancelled",
    );
    expect(mockSend).toHaveBeenCalledWith(
      "aina@org.test",
      expect.objectContaining({
        kind: "cancelled",
        currentRate: 8,
        newRate: 10,
      }),
      "en",
    );
  });

  it("still sends to the others when one email fails, and logs the failure", async () => {
    mockSend
      .mockRejectedValueOnce(new Error("rejected by Cloudflare"))
      .mockResolvedValueOnce(undefined);
    await notifyCommissionChange(CHANGE, "scheduled");
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith(
      "Failed to send 1/2 commission change emails (scheduled, change 21)",
      ["rejected by Cloudflare"],
    );
  });

  it("throws without sending when the rate before can't be loaded", async () => {
    results.commission_rates = { data: null, error: { message: "timeout" } };
    await expect(notifyCommissionChange(CHANGE, "scheduled")).rejects.toThrow(
      /timeout/,
    );
    expect(mockSend).not.toHaveBeenCalled();
  });
});
