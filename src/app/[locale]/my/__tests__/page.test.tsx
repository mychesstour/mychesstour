import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const {
  mockGetAuthClaims,
  mockListInvitations,
  mockRegistrationsClient,
  mockCallRoute,
} = vi.hoisted(() => ({
  mockGetAuthClaims: vi.fn(),
  mockListInvitations: vi.fn(),
  mockRegistrationsClient: vi.fn(),
  mockCallRoute: vi.fn(),
}));

vi.mock("@/lib/http/call-route", () => ({ callRoute: mockCallRoute }));
vi.mock("@/app/api/v1/me/registrations/route", () => ({ GET: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("redirect");
  }),
}));
vi.mock("@/components/NavBar", () => ({ default: () => null }));
vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockGetAuthClaims,
}));
vi.mock("@/services/organizations/invitations", () => ({
  listInvitationsForUser: mockListInvitations,
}));
vi.mock("../_components/PlayerDashboardShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../_components/InvitationsPanel", () => ({ default: () => null }));
vi.mock("../tournaments/_components/RegistrationsClient", () => ({
  default: (props: { registrations: unknown }) => {
    mockRegistrationsClient(props);
    return null;
  },
}));

import MyDashboardPage from "../page";

async function renderedRegistrations(): Promise<unknown> {
  renderToStaticMarkup(await MyDashboardPage());
  return mockRegistrationsClient.mock.calls[0][0].registrations;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetAuthClaims.mockResolvedValue({ id: "user-1" });
  mockListInvitations.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MyDashboardPage", () => {
  it("passes the loaded registrations through", async () => {
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: "reg-1" }] }),
    });

    expect(await renderedRegistrations()).toEqual([{ id: "reg-1" }]);
    expect(mockCallRoute).toHaveBeenCalledWith(
      expect.any(Function),
      "/api/v1/me/registrations",
      {},
    );
  });

  it("reports a failed load instead of an empty list", async () => {
    mockCallRoute.mockResolvedValue({ ok: false, status: 500 });

    expect(await renderedRegistrations()).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("HTTP 500"),
    );
  });

  it("reports a thrown load instead of an empty list", async () => {
    mockCallRoute.mockRejectedValue(new Error("down"));

    expect(await renderedRegistrations()).toBeNull();
  });
});
