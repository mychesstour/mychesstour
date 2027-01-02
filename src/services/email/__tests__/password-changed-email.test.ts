import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));

vi.mock("../transport", () => ({ deliverEmail: mockSend }));

import { sendPasswordChangedEmail } from "../email";

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockResolvedValue({ error: null });
});

describe("sendPasswordChangedEmail", () => {
  it.each([
    ["en", "Your MY Chess Tour password was changed"],
    ["ms", "Kata laluan MY Chess Tour anda telah ditukar"],
  ] as const)(
    "says what to do if it wasn't them, in %s",
    async (locale, subject) => {
      await sendPasswordChangedEmail("ada@x.my", "Ada <T>", locale);
      const sent = mockSend.mock.calls[0][0];
      expect(sent).toMatchObject({ to: "ada@x.my", subject });
      expect(sent.html).toContain("Ada &lt;T&gt;");
      expect(sent.html).toContain(`/${locale}/auth/forgot-password"`);
      expect(sent.html).not.toMatch(/\{\{/);
    },
  );

  it("throws when the email can't be sent", async () => {
    mockSend.mockResolvedValue({ error: { message: "down" } });
    await expect(sendPasswordChangedEmail("a@x.my", "A", "en")).rejects.toThrow(
      "down",
    );
  });
});
