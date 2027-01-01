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
import { CLAIM_NUDGE_KEY } from "@/lib/nudges";
import ClaimProfileForm from "../ClaimProfileForm";

const mockFetch = vi.fn();

function fill() {
  fireEvent.change(screen.getByLabelText("First name"), {
    target: { value: " Ada " },
  });
  fireEvent.change(screen.getByLabelText("Last name"), {
    target: { value: "Tan" },
  });
  fireEvent.change(screen.getByLabelText("Identity document"), {
    target: { value: "nric" },
  });
  fireEvent.change(screen.getByLabelText("MyKad or MyKid number"), {
    target: { value: "900101145678" },
  });
}

const send = () =>
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("fetch", mockFetch);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mockFetch.mockReset();
});

describe("ClaimProfileForm", () => {
  it("sends the details and says only that they were received", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    render(<ClaimProfileForm requestedAt={null} />);
    fill();
    send();
    await screen.findByText("Request received");
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("/api/v1/me/profile-claims");
    expect(JSON.parse(init.body)).toEqual({
      first_name: "Ada",
      last_name: "Tan",
      nationality: null,
      id_type: "nric",
      id_number: "900101145678",
    });
    expect(screen.getByText(/If the details match/)).toBeDefined();
    expect(window.localStorage.getItem(CLAIM_NUDGE_KEY)).toBe("1");
  });

  it("shows when a request was sent, and still lets the player send another", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    render(<ClaimProfileForm requestedAt="2026-12-30T17:00:00Z" />);
    expect(screen.getByText("Request sent on 31 Dec 2026")).toBeDefined();
    fill();
    send();
    await screen.findByText("Request received");
  });

  it("asks for what is missing and focuses the first field", async () => {
    render(<ClaimProfileForm requestedAt={null} />);
    send();
    expect(screen.getByText("Enter your first name.")).toBeDefined();
    expect(screen.getByText("Enter your last name.")).toBeDefined();
    expect(mockFetch).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("First name")),
    );
  });

  it("asks for the nationality only with a passport", () => {
    render(<ClaimProfileForm requestedAt={null} />);
    fill();
    expect(screen.queryByText("Nationality")).toBeNull();
    fireEvent.change(screen.getByLabelText("Identity document"), {
      target: { value: "passport" },
    });
    fireEvent.change(screen.getByLabelText("Passport number"), {
      target: { value: "A1234567" },
    });
    send();
    expect(screen.getByText("Choose the nationality.")).toBeDefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("shows the server's message, or a fallback", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: { message: "Too many claims today." } }),
    });
    render(<ClaimProfileForm requestedAt={null} />);
    fill();
    send();
    expect(await screen.findByText("Too many claims today.")).toBeDefined();
    mockFetch.mockRejectedValueOnce(new Error("offline"));
    send();
    expect(
      await screen.findByText(/We couldn't reach the server/),
    ).toBeDefined();
  });
});
