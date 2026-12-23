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
  id: "change-1",
  rate: 10,
  effective_at: "2027-03-01T00:00:00+08:00",
  created_at: "2027-01-20T09:00:00+08:00",
  cancelled_at: null,
  scheduled_by: "Admin",
  cancelled_by: null,
};

function member(email: string | null, firstName: string | null = "Aina") {
  return { user: { email, first_name: firstName } };
}

beforeEach(() => {
  vi.clearAllMocks();
  results.organization_memberships = {
    data: [member("aina@org.test"), member("bob@org.test", "Bob")],
    error: null,
  };
  results.commission_rates = { data: { rate: 8 }, error: null };
  mockSend.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadOrganizerRecipients", () => {
  it("asks only for owners and admins of approved, undeleted organizations and live users", async () => {
    await loadOrganizerRecipients();
    expect(calls.organization_memberships).toEqual([
      [
        "select",
        [
          "user:users!inner(email, locale, ...players!user_id(first_name)), roles!inner(name), organization:organizations!inner(id)",
        ],
      ],
      ["in", ["roles.name", ["owner", "admin"]]],
      ["not", ["organization.approved_at", "is", null]],
      ["is", ["organization.deleted_at", null]],
      ["is", ["user.deleted_at", null]],
    ]);
  });

  it("lists each address once, whatever its case, and skips members with no email", async () => {
    results.organization_memberships = {
      data: [
        member("aina@org.test"),
        member("AINA@org.test", "Aina again"),
        member(null),
        member("cara@org.test", "  "),
      ],
      error: null,
    };
    const recipients = await loadOrganizerRecipients();
    expect([...recipients.values()]).toEqual([
      { email: "aina@org.test", name: "Aina", locale: "en" },
      { email: "cara@org.test", name: "", locale: "en" },
    ]);
  });

  it("throws when the query fails", async () => {
    results.organization_memberships = {
      data: null,
      error: { message: "db down" },
    };
    await expect(loadOrganizerRecipients()).rejects.toThrow(/db down/);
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
      ["select", ["rate"]],
      ["neq", ["id", "change-1"]],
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
      expect.objectContaining({ currentRate: 10, newRate: 10 }),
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
      "Failed to send 1/2 commission change emails (scheduled, change change-1)",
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
