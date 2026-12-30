// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ProfileClaim } from "@/services/profile-claims/queue";
import ProfileClaimsClient from "../ProfileClaimsClient";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

const mockFetch = vi.fn();

function claim(overrides: Partial<ProfileClaim> = {}): ProfileClaim {
  return {
    id: "claim-1",
    status: "pending",
    created_at: "2026-12-20T00:00:00Z",
    reviewed_at: null,
    review_note: null,
    claimant: {
      name: "Ada Tan",
      email: "ada@example.com",
      date_of_birth: "1990-01-02",
      created_at: "2026-12-19T00:00:00Z",
      account_closed: false,
    },
    profile: {
      id: "old",
      name: "ADA  tan",
      date_of_birth: "1990-01-01",
      id_type: "nric",
      id_last4: "5678",
      created_at: "2020-01-01T00:00:00Z",
      has_guardian: false,
      history: [
        {
          tournament_id: "t1",
          tournament_name: "KL Open",
          start_date: "2024-05-01",
          status: "confirmed",
          prize: "Open, place 1",
        },
      ],
    },
    ...overrides,
  };
}

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ProfileClaimsClient", () => {
  it("compares the account with the old profile and shows its history", () => {
    render(<ProfileClaimsClient claims={[claim()]} />);
    expect(screen.getAllByText("Same")).toHaveLength(1);
    expect(screen.getAllByText("Different")).toHaveLength(1);
    expect(screen.getByText(/MyKad or MyKid ending 5678/)).toBeDefined();
    expect(screen.getByText("KL Open")).toBeDefined();
    expect(screen.getByText(/Prize: Open, place 1/)).toBeDefined();
  });

  it("approves only after a confirmation", async () => {
    render(<ProfileClaimsClient claims={[claim()]} />);
    click("Approve");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.getByText(/It can't be undone/)).toBeDefined();
    click("Confirm approval");
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("/api/v1/admin/profile-claims/claim-1");
    expect(JSON.parse(init.body)).toEqual({ action: "approve" });
  });

  it("needs a reason to reject", async () => {
    render(<ProfileClaimsClient claims={[claim()]} />);
    click("Reject");
    click("Confirm rejection");
    expect(screen.getByRole("alert").textContent).toMatch(/Give a reason/);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Not the same person" },
    });
    click("Confirm rejection");
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      action: "reject",
      review_note: "Not the same person",
    });
  });

  it("shows why an approval was refused", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ error: { message: "Both have an entry." } }),
    });
    render(<ProfileClaimsClient claims={[claim()]} />);
    click("Approve");
    click("Confirm approval");
    expect(await screen.findByText("Both have an entry.")).toBeDefined();
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("warns when the claim can't be approved any more", () => {
    const base = claim();
    render(
      <ProfileClaimsClient
        claims={[
          claim({
            claimant: { ...base.claimant, account_closed: true },
            profile: { ...base.profile, has_guardian: true, history: [] },
          }),
        ]}
      />,
    );
    expect(screen.getByText(/has closed their account/)).toBeDefined();
    expect(screen.getByText(/looks after this profile again/)).toBeDefined();
    expect(screen.getByText("No tournament entries.")).toBeDefined();
  });

  it("lists reviewed claims without actions", () => {
    render(
      <ProfileClaimsClient
        claims={[claim({ status: "rejected", review_note: "Wrong person" })]}
      />,
    );
    expect(screen.getByText("No pending claims.")).toBeDefined();
    click("Rejected(1)");
    expect(screen.getByText("Wrong person")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});
