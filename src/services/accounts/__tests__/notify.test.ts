import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
  requested: vi.fn(),
  cancelled: vi.fn(),
  deleted: vi.fn(),
  passwordChanged: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mocks.maybeSingle }) }),
    }),
  },
}));
vi.mock("@/services/email/email", () => ({
  sendAccountDeletionRequestedEmail: mocks.requested,
  sendAccountDeletionCancelledEmail: mocks.cancelled,
  sendAccountDeletedEmail: mocks.deleted,
  sendPasswordChangedEmail: mocks.passwordChanged,
}));

import {
  ACCOUNT_EMAIL_BATCH,
  loadAccountHolder,
  notifyAccountDeleted,
  notifyPasswordChanged,
  sendAccountDeletionEmails,
} from "../notify";

const row = (n: number, step: "requested" | "cancelled") => ({
  user_id: `u-${n}`,
  email: `u${n}@x.my`,
  name: `User ${n}`,
  locale: n % 2 ? "ms" : "en",
  step,
  kept_until: step === "requested" ? "2027-01-30T17:00:00Z" : null,
  helper_access_ended: n === 1,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("sendAccountDeletionEmails", () => {
  it("sends each step's email in the user's language", async () => {
    mocks.rpc.mockResolvedValue({
      data: [row(1, "requested"), row(2, "cancelled")],
      error: null,
    });
    expect(await sendAccountDeletionEmails()).toEqual({
      sent: 2,
      failed: 0,
      more: false,
    });
    expect(mocks.requested).toHaveBeenCalledWith(
      "u1@x.my",
      {
        recipientName: "User 1",
        keptUntil: "2027-01-30T17:00:00Z",
        helperAccessEnded: true,
      },
      "ms",
    );
    expect(mocks.cancelled).toHaveBeenCalledWith("u2@x.my", "User 2", "en");
  });

  it("takes only one user's email after they sign in", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    await sendAccountDeletionEmails("u-7");
    expect(mocks.rpc).toHaveBeenCalledWith("claim_account_deletion_emails", {
      p_limit: ACCOUNT_EMAIL_BATCH,
      p_user_id: "u-7",
    });
  });

  it("reports a failed email and still sends the others", async () => {
    mocks.rpc.mockResolvedValue({
      data: [row(1, "requested"), row(2, "requested")],
      error: null,
    });
    mocks.requested.mockRejectedValueOnce(new Error("down"));
    expect(await sendAccountDeletionEmails()).toMatchObject({
      sent: 1,
      failed: 1,
    });
    expect(console.error).toHaveBeenCalledWith(
      "Account u-1: the deletion requested email failed",
      "down",
    );
  });

  it("asks for another call after a full batch", async () => {
    mocks.rpc.mockResolvedValue({
      data: Array.from({ length: ACCOUNT_EMAIL_BATCH }, (_, i) =>
        row(i, "cancelled"),
      ),
      error: null,
    });
    expect(await sendAccountDeletionEmails()).toMatchObject({ more: true });
  });

  it("throws when the emails can't be taken", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(sendAccountDeletionEmails()).rejects.toThrow("boom");
  });
});

describe("loadAccountHolder", () => {
  const user = {
    email: "ada@x.my",
    locale: "ms",
    closed_at: null,
    player: { first_name: "Ada", last_name: "Tan" },
  };

  it("reads the address, name and language", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: user, error: null });
    expect(await loadAccountHolder("u-1")).toEqual({
      email: "ada@x.my",
      name: "Ada Tan",
      locale: "ms",
    });
  });

  it("finds no one to email in a closed account", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: { ...user, closed_at: "2027-01-01T00:00:00Z" },
      error: null,
    });
    expect(await loadAccountHolder("u-1")).toBeNull();
  });

  it("throws when the account can't be read", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: null,
      error: { message: "boom" },
    });
    await expect(loadAccountHolder("u-1")).rejects.toThrow("boom");
  });
});

describe("notifyAccountDeleted", () => {
  it("logs a failed email without naming the address", async () => {
    mocks.deleted.mockRejectedValue(new Error("down"));
    await notifyAccountDeleted("u-1", {
      email: "ada@x.my",
      name: "Ada",
      locale: "en",
    });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("u-1");
    expect(logged).not.toContain("ada@x.my");
  });
});

describe("notifyPasswordChanged", () => {
  const holder = {
    email: "ada@x.my",
    locale: "ms",
    closed_at: null,
    player: { first_name: "Ada", last_name: "Lim" },
  };

  it("emails the account holder in their language", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: holder, error: null });
    await notifyPasswordChanged("u-1");
    expect(mocks.passwordChanged).toHaveBeenCalledWith(
      "ada@x.my",
      "Ada Lim",
      "ms",
    );
  });

  it("logs a failure instead of throwing", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: holder, error: null });
    mocks.passwordChanged.mockRejectedValue(new Error("down"));
    await expect(notifyPasswordChanged("u-1")).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});
