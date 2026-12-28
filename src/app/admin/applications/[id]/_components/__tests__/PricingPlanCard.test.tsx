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
import PricingPlanCard from "../PricingPlanCard";

const { mockRefresh } = vi.hoisted(() => ({ mockRefresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const PLANS = [
  {
    id: 2,
    plan: "sports_body" as const,
    reason: "Certificate 12/2026",
    created_at: "2026-12-20T02:00:00Z",
  },
  {
    id: 1,
    plan: "standard" as const,
    reason: null,
    created_at: "2026-12-01T02:00:00Z",
  },
];

const show = (canChange = true) =>
  render(
    <PricingPlanCard
      organizationId="org-1"
      plans={PLANS}
      canChange={canChange}
    />,
  );
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("PricingPlanCard", () => {
  it("lists the plans, newest first, with why each was given", () => {
    show();
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "Sports body from 20 Dec 2026Certificate 12/2026",
      "Standard from 1 Dec 2026",
    ]);
  });

  it("only shows them to an admin who can't change the plan", () => {
    show(false);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("needs a reason", () => {
    show();
    click("Change plan");
    click("Move to Standard");
    expect(screen.getByRole("alert").textContent).toBe(
      "Give a reason for the change.",
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("moves the organization to the other plan", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    show();
    click("Change plan");
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: " Granted by mistake " },
    });
    click("Move to Standard");
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledOnce());
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("/api/v1/admin/organizations/org-1/pricing-plan");
    expect(JSON.parse(init.body)).toEqual({
      plan: "standard",
      reason: "Granted by mistake",
    });
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says why a change was refused and keeps the reason", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      json: async () => ({
        error: { message: "The organization is already on that plan." },
      }),
    });
    show();
    click("Change plan");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Why" } });
    click("Move to Standard");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The organization is already on that plan.",
    );
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "Why",
    );
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
