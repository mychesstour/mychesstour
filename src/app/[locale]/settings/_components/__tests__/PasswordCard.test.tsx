// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { axeViolations } from "@/test/axe";

const { changePassword } = vi.hoisted(() => ({ changePassword: vi.fn() }));

vi.mock("../../_actions/changePassword", () => ({ changePassword }));

import PasswordCard from "../PasswordCard";

const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

function open() {
  const view = render(<PasswordCard />);
  fireEvent.click(screen.getByRole("button", { name: "Change Password" }));
  return view;
}

function fillAndSubmit() {
  for (const [label, value] of [
    ["Current Password", "Old-pass1"],
    ["New Password", "New-pass1"],
    ["Confirm Password", "New-pass1"],
  ]) {
    fireEvent.change(input(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Change Password" }));
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("PasswordCard", () => {
  it("shows the form only when asked, with a link to the reset page", async () => {
    const { container } = open();
    expect(
      screen
        .getByRole("link", { name: "Forgot your current password?" })
        .getAttribute("href"),
    ).toBe("/auth/forgot-password");
    expect(input("Current Password").autocomplete).toBe("current-password");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("sends the three fields, then closes and says what happens to other devices", async () => {
    changePassword.mockResolvedValue({
      changed: true,
      error: null,
      fieldErrors: {},
    });
    open();
    fillAndSubmit();
    expect((await screen.findByRole("status")).textContent).toContain(
      "other devices are being signed out",
    );
    expect(Object.fromEntries(changePassword.mock.calls[0][0])).toEqual({
      currentPassword: "Old-pass1",
      password: "New-pass1",
      confirmPassword: "New-pass1",
    });
    expect(screen.queryByLabelText("Current Password")).toBeNull();
  });

  it("moves to the field with the error and keeps what was typed", async () => {
    changePassword.mockResolvedValue({
      changed: false,
      error: null,
      fieldErrors: { currentPassword: "That isn't your current password." },
    });
    open();
    fillAndSubmit();
    await screen.findByText("That isn't your current password.");
    await waitFor(() =>
      expect(document.activeElement).toBe(input("Current Password")),
    );
    expect(input("New Password").value).toBe("New-pass1");
  });

  it("says so when the request fails", async () => {
    changePassword.mockRejectedValue(new Error("offline"));
    open();
    fillAndSubmit();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Network error",
    );
  });
});
