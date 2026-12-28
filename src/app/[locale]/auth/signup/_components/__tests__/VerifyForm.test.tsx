// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockAssign } = vi.hoisted(() => ({ mockAssign: vi.fn() }));

vi.mock("../StepTracker", () => ({ default: () => null }));

vi.mock("../SignUpContext", () => ({
  useSignUpForm: () => ({
    form: {
      email: "player@example.com",
      password: "Password1!",
      firstName: "Alice",
      lastName: "Wong",
    },
    setForm: vi.fn(),
    clearForm: vi.fn(),
  }),
}));

import { useLocale } from "next-intl";
import VerifyForm from "../VerifyForm";

afterEach(cleanup);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const VALID_CODE = "ABC123";

function getCodeInput(): HTMLInputElement {
  return screen.getByLabelText("Verification Code") as HTMLInputElement;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("VerifyForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    vi.mocked(useLocale).mockReturnValue("en");
    vi.stubGlobal("location", { ...window.location, assign: mockAssign });
  });

  // --- Rendering ------------------------------------------------------------

  it("renders the verification code input", () => {
    render(<VerifyForm />);
    expect(getCodeInput()).toBeDefined();
  });

  it("displays the user's email address", () => {
    render(<VerifyForm />);
    // Use getAllByText to handle potential multiple matches, then assert at least one exists
    const matches = screen.getAllByText("player@example.com");
    expect(matches.length).toBeGreaterThan(0);
  });

  it("shows the initial 15:00 expiry countdown", () => {
    render(<VerifyForm />);
    const matches = screen.getAllByText("15:00");
    expect(matches.length).toBeGreaterThan(0);
  });

  it("shows the 'Resend code' link initially (no cooldown)", () => {
    render(<VerifyForm />);
    const matches = screen.getAllByText(/resend code/i);
    expect(matches.length).toBeGreaterThan(0);
  });

  it("Verify Email button is disabled when input is empty", () => {
    render(<VerifyForm />);
    const btn = screen
      .getAllByRole("button")
      .find((b) => b.textContent?.includes("Verify Email")) as
      | HTMLButtonElement
      | undefined;
    expect(btn).toBeDefined();
    expect(btn!.disabled).toBe(true);
  });

  // --- Code input -----------------------------------------------------------

  it("strips non-alphanumeric characters from code input", async () => {
    render(<VerifyForm />);
    const input = getCodeInput();

    await act(async () => {
      fireEvent.change(input, { target: { value: "AB!@#1" } });
    });

    expect(input.value).toBe("AB1");
  });

  it("uppercases the entered code", async () => {
    render(<VerifyForm />);
    const input = getCodeInput();

    await act(async () => {
      fireEvent.change(input, { target: { value: "abc" } });
    });

    expect(input.value).toBe("ABC");
  });

  // --- Auto-submit on 6 chars -----------------------------------------------

  it("calls the verify-code API when 6 chars are entered", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ message: "Account created successfully" }),
      }),
    );

    render(<VerifyForm />);
    await act(async () => {
      fireEvent.change(getCodeInput(), { target: { value: VALID_CODE } });
    });

    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "/api/v1/auth/signup/verify-code",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it.each([
    ["en", null, "/en"],
    ["ms", null, "/ms"],
    ["en", "/invitations/abc", "/en/invitations/abc"],
    ["ms", "/invitations/abc", "/ms/invitations/abc"],
    ["ms", "/admin", "/admin"],
  ])(
    "loads the next page in full, so the navbar shows the new session (%s, %s) (#1214)",
    async (locale, returnTo, expected) => {
      vi.mocked(useLocale).mockReturnValue(locale);
      if (returnTo) sessionStorage.setItem("signup_return_to", returnTo);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ message: "Email verified successfully" }),
        }),
      );

      render(<VerifyForm />);
      await act(async () => {
        fireEvent.change(getCodeInput(), { target: { value: VALID_CODE } });
      });

      expect(mockAssign.mock.calls).toEqual([[expected]]);
      expect(
        (
          screen.getByRole("button", {
            name: "Verifying…",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    },
  );

  it("stays on the page when verification fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: { code: "CODE_INVALID", message: "Incorrect code." },
        }),
      }),
    );

    render(<VerifyForm />);
    await act(async () => {
      fireEvent.change(getCodeInput(), { target: { value: VALID_CODE } });
    });

    expect(mockAssign).not.toHaveBeenCalled();
  });

  it("shows an inline error when verification fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: {
            code: "CODE_INVALID",
            message: "Incorrect code. Please try again.",
          },
        }),
      }),
    );

    render(<VerifyForm />);
    await act(async () => {
      fireEvent.change(getCodeInput(), { target: { value: VALID_CODE } });
    });

    expect(screen.getByText(/incorrect code/i)).toBeDefined();
  });

  it("shows 'Network error' when fetch throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("Network down")),
    );

    render(<VerifyForm />);
    await act(async () => {
      fireEvent.change(getCodeInput(), { target: { value: VALID_CODE } });
    });

    expect(screen.getByText(/network error/i)).toBeDefined();
  });

  // --- Timer ----------------------------------------------------------------

  it("shows 'Code has expired' after the 15-minute timer elapses", async () => {
    vi.useFakeTimers();
    render(<VerifyForm />);

    await act(async () => {
      vi.advanceTimersByTime(15 * 60 * 1000 + 500);
    });

    expect(screen.getByText(/code has expired/i)).toBeDefined();
    vi.useRealTimers();
  });

  // --- Resend ---------------------------------------------------------------

  it("calls the request-code API when Resend code is clicked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ message: "Verification code resent" }),
      }),
    );

    render(<VerifyForm />);
    const resendLink = screen
      .getAllByText(/resend code/i)
      .find((el) => el.tagName === "BUTTON")!;

    await act(async () => {
      fireEvent.click(resendLink);
    });

    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "/api/v1/auth/signup/request-code",
      expect.objectContaining({ method: "POST" }),
    );
  });

  // --- Verify Email button direct click (covers line 218) -------------------

  it("calls verify-code API when Verify Email button is clicked directly", async () => {
    // Use a deferred promise so we can control when the first (auto-submit)
    // fetch resolves, leaving the button enabled for a second click.
    let resolveFirst!: (v: unknown) => void;
    const firstFetch = new Promise((res) => {
      resolveFirst = res;
    });

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        // First call: auto-submit triggered by typing 6 chars — we hold it
        // open so that isVerifying stays true initially, then resolve it so
        // the component resets isVerifying to false before we click the button.
        .mockReturnValueOnce(firstFetch)
        // Second call: the direct button click
        .mockResolvedValue({
          ok: true,
          json: async () => ({ message: "ok" }),
        }),
    );

    render(<VerifyForm />);

    // Type 6 chars → triggers auto-submit (first fetch call)
    await act(async () => {
      fireEvent.change(getCodeInput(), { target: { value: VALID_CODE } });
    });

    // Resolve the first fetch so isVerifying resets and button is re-enabled
    await act(async () => {
      resolveFirst({
        ok: false,
        json: async () => ({
          error: { code: "CODE_INVALID", message: "invalid" },
        }),
      });
    });

    // Now click the button directly
    const btn = screen
      .getAllByRole("button")
      .find((b) =>
        b.textContent?.includes("Verify Email"),
      ) as HTMLButtonElement;

    await act(async () => {
      fireEvent.click(btn);
    });

    // fetch should have been called at least twice (auto-submit + button click)
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch)).toHaveBeenLastCalledWith(
      "/api/v1/auth/signup/verify-code",
      expect.objectContaining({ method: "POST" }),
    );
  });

  // --- Cooldown timer counts down to zero (covers lines 55-60) --------------

  it("shows Resend code link again after cooldown timer reaches zero", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ message: "Verification code resent" }),
      }),
    );

    render(<VerifyForm />);

    const resendLink = screen
      .getAllByText(/resend code/i)
      .find((el) => el.tagName === "BUTTON")!;

    await act(async () => {
      fireEvent.click(resendLink);
    });

    // Advance 15 minutes + 1 second to exhaust the cooldown
    await act(async () => {
      vi.advanceTimersByTime(15 * 60 * 1000 + 1000);
    });

    const resendLinks = screen
      .getAllByText(/resend code/i)
      .filter((el) => el.tagName === "BUTTON");
    expect(resendLinks.length).toBeGreaterThan(0);

    vi.useRealTimers();
  });

  // --- Resend resets expiry timer (covers lines 138-143) --------------------

  it("shows Code has expired after resend resets the expiry timer and time elapses", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ message: "Verification code resent" }),
      }),
    );

    render(<VerifyForm />);

    // Click resend — this resets the expiry timer
    const resendLink = screen
      .getAllByText(/resend code/i)
      .find((el) => el.tagName === "BUTTON")!;

    await act(async () => {
      fireEvent.click(resendLink);
    });

    // Advance 15 minutes + 1 second to expire the new timer
    await act(async () => {
      vi.advanceTimersByTime(15 * 60 * 1000 + 1000);
    });

    expect(screen.getByText(/code has expired/i)).toBeDefined();

    vi.useRealTimers();
  });

  it("says the code has six characters, not digits", () => {
    render(<VerifyForm />);
    expect(screen.getByText(/We sent a 6-character code to/)).toBeDefined();
    expect(getCodeInput().getAttribute("aria-describedby")).toBe("code-expiry");
  });

  it("announces a wrong code and links it to the field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: { code: "CODE_INVALID", message: "Incorrect code." },
        }),
      }),
    );

    render(<VerifyForm />);
    await act(async () => {
      fireEvent.change(getCodeInput(), { target: { value: VALID_CODE } });
    });

    expect(screen.getByRole("alert").textContent).toBe("Incorrect code.");
    expect(getCodeInput().getAttribute("aria-invalid")).toBe("true");
    expect(getCodeInput().getAttribute("aria-describedby")).toBe(
      "code-error code-expiry",
    );
  });

  it("announces when the code expires", async () => {
    vi.useFakeTimers();
    render(<VerifyForm />);

    await act(async () => {
      vi.advanceTimersByTime(15 * 60 * 1000 + 1000);
    });

    expect(screen.getByRole("alert").textContent).toMatch(/code has expired/i);
    vi.useRealTimers();
  });

  it("keeps focus on the resend button through the cooldown and announces the new code", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
    );

    render(<VerifyForm />);
    const resend = screen.getByRole("button", { name: "Resend code" });
    resend.focus();

    await act(async () => {
      fireEvent.click(resend);
    });

    expect(document.activeElement).toBe(resend);
    expect(resend.getAttribute("aria-disabled")).toBe("true");
    expect(resend.textContent).toBe("Resend again in 15:00");
    expect(screen.getByRole("status").textContent).toBe(
      "We sent a new code to player@example.com.",
    );

    vi.mocked(fetch).mockClear();
    await act(async () => {
      fireEvent.click(resend);
    });
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
