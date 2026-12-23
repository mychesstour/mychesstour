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
import type { HelpersOverview } from "@/services/guardianship/helpers";

const mockFetch = vi.fn();

import HelpersCard from "../HelpersCard";

const FUTURE = "2026-11-27T00:00:00.000Z";

function overview(overrides: Partial<HelpersOverview> = {}): HelpersOverview {
  return {
    can_invite: true,
    acts_for_others: false,
    has_helper: false,
    helpers: [
      {
        guardianship_id: "g1",
        name: "Hal Helper",
        relationship: "carer",
        authorisation_method: "player_invite",
        created_at: "2026-11-20T00:00:00.000Z",
      },
    ],
    invitations: [
      {
        id: "i1",
        target_email: "pending@example.com",
        relationship: "coach",
        expires_at: FUTURE,
        state: "pending",
      },
      {
        id: "i2",
        target_email: "lapsed@example.com",
        relationship: "other",
        expires_at: "2026-11-01T00:00:00.000Z",
        state: "expired",
      },
    ],
    helping: [
      {
        guardianship_id: "g2",
        name: "Ada Adult",
        relationship: "carer",
        authorisation_method: "player_invite",
        created_at: "2026-11-21T00:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

function reply(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body };
}

function routeFetch(data: HelpersOverview) {
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (
      url === "/api/v1/me/helpers" &&
      (!init || !init.method || init.method === "GET")
    ) {
      return reply(200, { data });
    }
    if (url === "/api/v1/me/helpers" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return reply(201, {
        data: { id: "new", target_email: body.target_email, email_sent: true },
      });
    }
    if (init?.method === "DELETE") return reply(200, { data: {} });
    return reply(404, {});
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("HelpersCard", () => {
  it("lists helpers, invitations and the players the user helps", async () => {
    routeFetch(overview());
    render(<HelpersCard />);
    expect(await screen.findByText("Hal Helper")).toBeTruthy();
    expect(screen.getByText("pending@example.com")).toBeTruthy();
    expect(screen.getByText("lapsed@example.com")).toBeTruthy();
    expect(screen.getByText("Ada Adult")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Send the invitation to pending@example.com again",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Send the invitation to lapsed@example.com again",
      }),
    ).toBeTruthy();
  });

  it("points to Send again when the invitation email didn't go out", async () => {
    routeFetch(overview({ helpers: [], invitations: [], helping: [] }));
    render(<HelpersCard />);
    const input = await screen.findByLabelText("Their email address");
    mockFetch.mockImplementationOnce(async () =>
      reply(201, {
        data: {
          id: "new",
          target_email: "nobody@example.com",
          email_sent: false,
        },
      }),
    );
    fireEvent.change(input, { target: { value: "nobody@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "The invitation to nobody@example.com was saved, but the email didn't go out. Check the address, then use Send again under Invitations.",
      ),
    );
  });

  it("invites a helper by email and relationship", async () => {
    routeFetch(overview({ helpers: [], invitations: [], helping: [] }));
    render(<HelpersCard />);
    const input = await screen.findByLabelText("Their email address");
    fireEvent.change(input, { target: { value: " carer@example.com " } });
    fireEvent.change(screen.getByLabelText("They are your"), {
      target: { value: "parent" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "Invitation sent to carer@example.com",
      ),
    );
    const post = mockFetch.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );
    expect(JSON.parse(String(post?.[1].body))).toEqual({
      target_email: "carer@example.com",
      relationship: "parent",
    });
  });

  it("shows the server's message when the invitation is refused", async () => {
    routeFetch(overview({ helpers: [], invitations: [], helping: [] }));
    render(<HelpersCard />);
    const input = await screen.findByLabelText("Their email address");
    mockFetch.mockImplementationOnce(async () =>
      reply(409, {
        error: { message: "This person already helps with this account." },
      }),
    );
    fireEvent.change(input, { target: { value: "c@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "already helps",
    );
  });

  it("removes a helper after confirming", async () => {
    routeFetch(overview());
    render(<HelpersCard />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove: Hal Helper" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove helper" }));
    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith("/api/v1/me/helpers/g1", {
        method: "DELETE",
      }),
    );
  });

  it("steps down for a player the user helps", async () => {
    routeFetch(overview());
    render(<HelpersCard />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Step down: Ada Adult" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Step down" }));
    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith("/api/v1/me/helpers/g2", {
        method: "DELETE",
      }),
    );
  });

  it("withdraws and resends invitations", async () => {
    routeFetch(overview());
    render(<HelpersCard />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Withdraw the invitation to pending@example.com",
      }),
    );
    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/v1/me/helper-invitations/i1",
        {
          method: "DELETE",
        },
      ),
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Send the invitation to lapsed@example.com again",
      }),
    );
    await waitFor(() => {
      const post = mockFetch.mock.calls.find(
        ([, init]) => init?.method === "POST",
      );
      expect(JSON.parse(String(post?.[1].body))).toEqual({
        target_email: "lapsed@example.com",
        relationship: "other",
      });
    });
  });

  it("replaces the invite form with how to change helpers once the player has one (#867)", async () => {
    routeFetch(overview({ has_helper: true, invitations: [], helping: [] }));
    render(<HelpersCard />);
    expect(await screen.findByText("Hal Helper")).toBeTruthy();
    expect(screen.getByText("Your helper")).toBeTruthy();
    expect(screen.getByText(/remove your current helper first/)).toBeTruthy();
    expect(screen.queryByLabelText("Their email address")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove: Hal Helper" }),
    ).toBeTruthy();
  });

  it("hides the invite form from someone who can't invite", async () => {
    routeFetch(
      overview({
        can_invite: false,
        helpers: [],
        invitations: [],
        helping: [],
      }),
    );
    render(<HelpersCard />);
    expect(
      await screen.findByText(/available to players aged 18 or over/),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Their email address")).toBeNull();
  });

  it("explains that a player who acts for others can't appoint a helper (#834)", async () => {
    routeFetch(
      overview({
        can_invite: false,
        acts_for_others: true,
        helpers: [],
        invitations: [],
        helping: [],
      }),
    );
    render(<HelpersCard />);
    expect(
      await screen.findByText(
        /can't appoint a helper while you act for other players/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "dependents" }).getAttribute("href"),
    ).toBe("/settings/dependents");
    expect(screen.queryByLabelText("Their email address")).toBeNull();
    expect(
      screen.queryByText(/available to players aged 18 or over/),
    ).toBeNull();
  });

  it("says so when the overview can't be loaded", async () => {
    mockFetch.mockResolvedValue(reply(500, {}));
    render(<HelpersCard />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "couldn't load your helpers",
    );
  });
});
