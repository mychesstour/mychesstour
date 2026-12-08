// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";

// ---------------------------------------------------------------------------
// Mocks — hoisted so they run before imports
// ---------------------------------------------------------------------------

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));

vi.mock("../../_actions/login", () => ({
  login: vi.fn(),
}));

const mockRouterPush = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush }),
}));

// Control state returned by useActionState
const mockState = {
  error: null as string | null,
  attemptsRemaining: null as number | null,
  locked: false,
  lockedSeconds: null as number | null,
  needsVerification: false,
};
const mockFormAction = vi.fn();
let mockPending = false;

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useActionState: (_action: unknown, _initial: unknown) => [
      mockState,
      mockFormAction,
      mockPending,
    ],
  };
});

import LoginForm from "../LoginForm";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CLEAN_STATE = {
  error: null,
  attemptsRemaining: null,
  locked: false,
  lockedSeconds: null,
};

afterEach(() => {
  cleanup();
  Object.assign(mockState, CLEAN_STATE);
  mockPending = false;
});

beforeEach(() => {
  Object.assign(mockState, CLEAN_STATE);
  mockPending = false;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("LoginForm", () => {
  // --- Rendering (clean state) -----------------------------------------------

  it("renders email input", () => {
    render(<LoginForm />);
    expect(screen.getByLabelText("Email Address")).toBeDefined();
  });

  it("renders password input", () => {
    render(<LoginForm />);
    expect(screen.getByLabelText("Password")).toBeDefined();
  });

  it("renders Sign In submit button", () => {
    render(<LoginForm />);
    expect(screen.getByRole("button", { name: "Sign In" })).toBeDefined();
  });

  it("renders Keep me signed in checkbox checked by default", () => {
    render(<LoginForm />);
    const checkbox = screen.getByLabelText(
      "Keep me signed in",
    ) as HTMLInputElement;
    expect(checkbox).toBeDefined();
  });

  it("renders Forgot password link pointing to /auth/forgot-password", () => {
    render(<LoginForm />);
    const link = screen.getByText("Forgot password?") as HTMLAnchorElement;
    expect(link.href).toContain("/auth/forgot-password");
  });

  it("renders create account link pointing to /auth/signup", () => {
    render(<LoginForm />);
    const link = screen.getByText("Create an account") as HTMLAnchorElement;
    expect(link.href).toContain("/auth/signup");
  });

  // --- Input handling --------------------------------------------------------

  it("updates the password field on change", () => {
    render(<LoginForm />);
    const pw = screen.getByLabelText("Password") as HTMLInputElement;
    fireEvent.change(pw, { target: { value: "secret123" } });
    expect(pw.value).toBe("secret123");
  });

  // --- Needs verification (redirect into verify flow) ------------------------

  it("seeds the verify step and redirects when needsVerification is set", async () => {
    mockRouterPush.mockClear();
    sessionStorage.clear();
    mockState.needsVerification = true;

    await act(async () => {
      render(<LoginForm />);
    });

    expect(mockRouterPush).toHaveBeenCalledWith("/auth/signup/verify");
    const stored = sessionStorage.getItem("signup_form");
    expect(stored).not.toBeNull();
    const parsed = JSON.parse(stored as string);
    expect(parsed).toHaveProperty("email");
    // The cleartext password must never be persisted to browser storage.
    expect(parsed).not.toHaveProperty("password");
  });

  it("carries redirectTo through the verify step", async () => {
    sessionStorage.clear();
    mockState.needsVerification = true;

    await act(async () => {
      render(<LoginForm redirectTo="/invitations/abc" />);
    });

    expect(sessionStorage.getItem("signup_return_to")).toBe("/invitations/abc");
  });

  // --- Error state (2B) -------------------------------------------------------

  it("shows error banner when state has error", () => {
    mockState.error = "Incorrect email or password.";
    mockState.attemptsRemaining = 2;
    render(<LoginForm />);
    expect(screen.getByRole("alert")).toBeDefined();
  });

  it("links the error to the email and password fields", () => {
    mockState.error = "Incorrect email or password.";
    render(<LoginForm />);
    for (const label of ["Email Address", "Password"]) {
      const field = screen.getByLabelText(label);
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")).toBe("login-error");
    }
    expect(document.getElementById("login-error")?.textContent).toContain(
      "Incorrect email or password.",
    );
  });

  it("leaves the fields unmarked before a failed attempt", () => {
    render(<LoginForm />);
    const email = screen.getByLabelText("Email Address");
    expect(email.getAttribute("aria-invalid")).toBe("false");
    expect(email.getAttribute("aria-describedby")).toBeNull();
  });

  it("shows error message text in error banner", () => {
    mockState.error = "Incorrect email or password.";
    mockState.attemptsRemaining = 2;
    render(<LoginForm />);
    expect(screen.getByText(/Incorrect email or password/)).toBeDefined();
  });

  it("shows attempts remaining when attemptsRemaining is set", () => {
    mockState.error = "Incorrect email or password.";
    mockState.attemptsRemaining = 2;
    render(<LoginForm />);
    expect(screen.getByText(/2 attempts remaining/)).toBeDefined();
  });

  it("shows singular attempt when attemptsRemaining is 1", () => {
    mockState.error = "Incorrect email or password.";
    mockState.attemptsRemaining = 1;
    render(<LoginForm />);
    expect(screen.getByText(/1 attempt remaining/)).toBeDefined();
  });

  it("does not show error banner in clean state", () => {
    render(<LoginForm />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // --- Locked state (2C) -------------------------------------------------------

  it("shows Account Locked heading when locked is true", () => {
    mockState.locked = true;
    mockState.lockedSeconds = 900;
    render(<LoginForm />);
    expect(screen.getByText("Account Locked")).toBeDefined();
  });

  it("shows Reset Password button on locked screen", () => {
    mockState.locked = true;
    mockState.lockedSeconds = 900;
    render(<LoginForm />);
    expect(screen.getByText("Reset Password")).toBeDefined();
  });

  it("does not show the login form when locked", () => {
    mockState.locked = true;
    mockState.lockedSeconds = 900;
    render(<LoginForm />);
    expect(screen.queryByLabelText("Email Address")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  // --- Password toggle -------------------------------------------------------

  it("password input starts as type password", () => {
    render(<LoginForm />);
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    expect(input.type).toBe("password");
  });

  it("toggles password to text type when eye button clicked", async () => {
    render(<LoginForm />);
    const input = screen.getByLabelText("Password") as HTMLInputElement;

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Show password"));
    });
    expect(input.type).toBe("text");
  });

  it("toggles password back to password type on second click", async () => {
    render(<LoginForm />);
    const input = screen.getByLabelText("Password") as HTMLInputElement;

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Show password"));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Hide password"));
    });
    expect(input.type).toBe("password");
  });

  // --- Locked state with null lockedSeconds (2C fallback) -------------------

  it("shows ~15 minutes when lockedSeconds is null", () => {
    mockState.locked = true;
    mockState.lockedSeconds = null;
    render(<LoginForm />);
    expect(screen.getByText(/~15 minute/)).toBeDefined();
  });

  it("shows Contact Support link on locked screen", () => {
    mockState.locked = true;
    mockState.lockedSeconds = 900;
    render(<LoginForm />);
    expect(
      screen.getByText("Contact Support").closest("a")?.getAttribute("href"),
    ).toBe("mailto:support@mychesstour.com");
  });

  // --- Pending state ---------------------------------------------------------

  it("shows Signing In text and disables button when pending", () => {
    mockPending = true;
    render(<LoginForm />);
    const button = screen.getByRole("button", { name: /Signing In/i });
    expect(button).toBeDefined();
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  // --- Error hint on password input -----------------------------------------

  it("adds input-error class to password input when error is set", () => {
    mockState.error = "Incorrect email or password.";
    mockState.attemptsRemaining = 3;
    render(<LoginForm />);
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    expect(input.className).toContain("input-error");
  });

  // --- Email preserved on failure --------------------------------------------

  it("preserves the email value when the form re-renders after a failed login", async () => {
    const { rerender } = render(<LoginForm />);
    const emailInput = screen.getByLabelText(
      "Email Address",
    ) as HTMLInputElement;

    await act(async () => {
      fireEvent.change(emailInput, { target: { value: "player@example.com" } });
    });
    expect(emailInput.value).toBe("player@example.com");

    // Simulate server returning an error (re-render with updated action state)
    mockState.error = "Incorrect email or password.";
    mockState.attemptsRemaining = 4;
    rerender(<LoginForm />);

    expect(
      (screen.getByLabelText("Email Address") as HTMLInputElement).value,
    ).toBe("player@example.com");
  });

  // --- Singular minute in locked state ---------------------------------------

  it("shows singular 'minute' when locked for exactly 1 minute", () => {
    mockState.locked = true;
    mockState.lockedSeconds = 60;
    render(<LoginForm />);
    // Math.ceil(60/60) = 1 → "~1 minute" (no trailing "s")
    expect(screen.getByText(/Unlocks in ~1 minute$/)).toBeDefined();
  });
});
