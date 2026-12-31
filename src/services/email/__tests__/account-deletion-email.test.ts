import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));

vi.mock("../transport", () => ({ deliverEmail: mockSend }));

import {
  sendAccountDeletedEmail,
  sendAccountDeletionCancelledEmail,
  sendAccountDeletionRequestedEmail,
} from "../email";

const sent = () =>
  mockSend.mock.calls[0][0] as { to: string; html: string; subject: string };

const REQUEST = {
  recipientName: "Ada <T>",
  keptUntil: "2027-01-30T17:00:00Z",
  helperAccessEnded: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockResolvedValue({ error: null });
});

describe("account deletion emails", () => {
  it.each([
    ["en", "31 Jan 2027", "Your helper can no longer act for you."],
    ["ms", "31 Jan 2027", "Pembantu anda tidak lagi boleh bertindak"],
  ] as const)(
    "gives the last day to sign in, as a Malaysia date, in %s",
    async (locale, date, helperLine) => {
      await sendAccountDeletionRequestedEmail("ada@x.my", REQUEST, locale);
      expect(sent().html).toContain(date);
      expect(sent().html).toContain("Ada &lt;T&gt;");
      expect(sent().html).toContain(`/${locale}/auth/login"`);
      expect(sent().html).not.toContain(helperLine);
      expect(sent().html).not.toMatch(/\{\{/);

      mockSend.mockClear();
      await sendAccountDeletionRequestedEmail(
        "ada@x.my",
        { ...REQUEST, helperAccessEnded: true },
        locale,
      );
      expect(sent().html).toContain(helperLine);
    },
  );

  it.each(["en", "ms"] as const)(
    "links to the password reset page after a cancellation in %s",
    async (locale) => {
      await sendAccountDeletionCancelledEmail("ada@x.my", "Ada", locale);
      expect(sent().html).toContain(`/${locale}/auth/forgot-password"`);
      expect(sent().html).not.toMatch(/\{\{/);
    },
  );

  it.each(["en", "ms"] as const)(
    "names nothing personal but the greeting once the account is gone in %s",
    async (locale) => {
      await sendAccountDeletedEmail("zul@x.my", "Zulaikha", locale);
      expect(sent().html.split("Zulaikha")).toHaveLength(2);
      expect(sent().html).not.toContain("zul@x.my");
      expect(sent().html).not.toMatch(/\{\{/);
    },
  );

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "down" } });
    await expect(
      sendAccountDeletedEmail("ada@x.my", "Ada", "en"),
    ).rejects.toThrow("down");
  });
});
