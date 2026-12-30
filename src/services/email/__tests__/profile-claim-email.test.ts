import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));

vi.mock("../transport", () => ({ deliverEmail: mockSend }));

import { sendProfileClaimReviewedEmail } from "../email";

const sent = () =>
  mockSend.mock.calls[0][0] as { html: string; subject: string };

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockResolvedValue({ error: null });
});

describe("sendProfileClaimReviewedEmail", () => {
  it.each(["en", "ms"] as const)(
    "tells the claimant about an approval in %s",
    async (locale) => {
      await sendProfileClaimReviewedEmail(
        "ada@example.com",
        { recipientName: "Ada <T>", reviewNote: null },
        locale,
      );
      expect(sent().html).toContain("Ada &lt;T&gt;");
      expect(sent().html).toContain(`/${locale}/profile"`);
      expect(sent().html).not.toMatch(/\{\{/);
    },
  );

  it.each(["en", "ms"] as const)(
    "gives the reason for a rejection in %s",
    async (locale) => {
      await sendProfileClaimReviewedEmail(
        "ada@example.com",
        { recipientName: "Ada", reviewNote: "Cost $& <b>" },
        locale,
      );
      expect(sent().html).toContain("Cost $&amp; &lt;b&gt;");
      expect(sent().html).not.toMatch(/\{\{/);
    },
  );

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "down" } });
    await expect(
      sendProfileClaimReviewedEmail(
        "ada@example.com",
        { recipientName: "Ada", reviewNote: null },
        "en",
      ),
    ).rejects.toThrow("down");
  });
});
