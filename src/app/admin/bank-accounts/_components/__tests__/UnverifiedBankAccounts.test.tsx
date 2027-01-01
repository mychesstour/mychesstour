// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import UnverifiedBankAccounts from "../UnverifiedBankAccounts";
import type { UnverifiedBankAccount } from "@/services/payouts/unverified";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const NOW = new Date("2026-12-09T12:00:00Z");

function account(
  overrides: Partial<UnverifiedBankAccount> = {},
): UnverifiedBankAccount {
  return {
    id: "bbbbbbbb-0000-0000-0000-000000000001",
    organization_id: "oooooooo-0000-0000-0000-000000000001",
    organization_name: "KL Chess Club",
    bank_name: "Maybank",
    account_number_last4: "5678",
    status: "pending",
    rejection_reason: null,
    registered_with_gateway: false,
    created_at: "2026-12-06T09:00:00Z",
    ...overrides,
  };
}

describe("UnverifiedBankAccounts", () => {
  it("shows each account masked, how long it has waited, and links the organization", () => {
    render(<UnverifiedBankAccounts accounts={[account()]} now={NOW} />);

    expect(screen.getByText("Not verified (1)")).toBeTruthy();
    expect(screen.getByText(/Maybank •••• 5678 · waiting 3 days/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "KL Chess Club" }).getAttribute("href"),
    ).toBe("/admin/applications/oooooooo-0000-0000-0000-000000000001");
    expect(screen.getByText("Not registered with CHIP yet.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Register with CHIP" }),
    ).toBeTruthy();
  });

  it("offers a check, not a registration, for an account CHIP already has", () => {
    render(
      <UnverifiedBankAccounts
        accounts={[account({ registered_with_gateway: true })]}
        now={NOW}
      />,
    );
    expect(
      screen.getByText("Registered with CHIP, waiting for its verdict."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Check with CHIP" }),
    ).toBeTruthy();
  });

  it("gives CHIP's reason for a rejected account and no retry", () => {
    render(
      <UnverifiedBankAccounts
        accounts={[
          account({
            status: "rejected",
            rejection_reason: "Invalid crediting account.",
          }),
        ]}
        now={NOW}
      />,
    );
    expect(
      screen.getByText(/Rejected by CHIP: Invalid crediting account\./),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says so when every account is verified, or when the list can't load", () => {
    const { rerender } = render(
      <UnverifiedBankAccounts accounts={[]} now={NOW} />,
    );
    expect(
      screen.getByText("Every approved organization's account is verified."),
    ).toBeTruthy();

    rerender(<UnverifiedBankAccounts accounts={null} now={NOW} />);
    expect(
      screen.getByText("Couldn't load the accounts. Refresh to try again."),
    ).toBeTruthy();
  });

  it("retries the registration and reports CHIP's answer", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { outcome: "insufficient_balance" } }),
    });
    render(<UnverifiedBankAccounts accounts={[account()]} now={NOW} />);

    fireEvent.click(screen.getByRole("button", { name: "Register with CHIP" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "the Send balance can't cover the verification fee",
      ),
    );
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/admin/bank-accounts/bbbbbbbb-0000-0000-0000-000000000001/register",
      { method: "POST" },
    );
    expect(mockRefresh).toHaveBeenCalled();
  });

  it("shows the server's message when the retry is refused", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      json: async () => ({
        error: { message: "This account isn't waiting for verification." },
      }),
    });
    render(<UnverifiedBankAccounts accounts={[account()]} now={NOW} />);

    fireEvent.click(screen.getByRole("button", { name: "Register with CHIP" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "This account isn't waiting for verification.",
      ),
    );
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
