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
import { currentConsent, onBehalfConsent } from "@/lib/reference/legal";

const { mockUpload } = vi.hoisted(() => ({ mockUpload: vi.fn() }));

vi.mock("@/services/supabase/client", () => ({
  createClient: () => ({
    storage: { from: () => ({ upload: mockUpload }) },
  }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import OkuVerificationCard from "../OkuVerificationCard";

const USER = "user-1";

function ok(body: unknown = {}) {
  return { ok: true, status: 200, json: async () => body };
}

const consentBox = () =>
  screen.getByRole("checkbox", {
    name: new RegExp(currentConsent("health").statement.en.slice(0, 40)),
  });
const submitButton = () =>
  screen.getByRole("button", {
    name: "Submit for verification",
  }) as HTMLButtonElement;

function chooseFile() {
  const file = new File(["card"], "card.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("OKU card file"), {
    target: { files: [file] },
  });
}

describe("OkuVerificationCard — health data consent (#451)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockUpload.mockReset();
    mockUpload.mockResolvedValue({ error: null });
  });
  afterEach(cleanup);

  it("can't submit a card until consent is ticked", () => {
    render(
      <OkuVerificationCard
        playerId={USER}
        status="none"
        rejectionReason={null}
        prizeConsent
      />,
    );
    chooseFile();
    expect((consentBox() as HTMLInputElement).checked).toBe(false);
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(consentBox());
    expect(submitButton().disabled).toBe(false);
  });

  it("records consent before the card is uploaded", async () => {
    mockFetch.mockResolvedValue(ok());
    render(
      <OkuVerificationCard
        playerId={USER}
        status="none"
        rejectionReason={null}
        prizeConsent
      />,
    );
    chooseFile();
    fireEvent.click(consentBox());
    fireEvent.click(submitButton());

    expect(
      await screen.findByText(/your oku card is under review/i),
    ).toBeTruthy();
    expect(mockFetch.mock.calls[0][0]).toBe("/api/v1/profile/consents");
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      category: "health",
    });
    // The bucket refuses a card without consent, so the grant must come first.
    expect(mockFetch.mock.invocationCallOrder[0]).toBeLessThan(
      mockUpload.mock.invocationCallOrder[0],
    );
    expect(mockFetch.mock.calls[1][0]).toBe("/api/v1/profile/oku");
  });

  it("uploads nothing when consent can't be recorded", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: "Try again later." } }),
    });
    render(
      <OkuVerificationCard
        playerId={USER}
        status="none"
        rejectionReason={null}
        prizeConsent
      />,
    );
    chooseFile();
    fireEvent.click(consentBox());
    fireEvent.click(submitButton());

    expect(await screen.findByText("Try again later.")).toBeTruthy();
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it("offers no withdrawal when no card is on file", () => {
    render(
      <OkuVerificationCard
        playerId={USER}
        status="none"
        rejectionReason={null}
        prizeConsent
      />,
    );
    expect(screen.queryByRole("button", { name: /withdraw consent/i })).toBe(
      null,
    );
  });

  it("withdraws consent after confirmation, deleting the card", async () => {
    mockFetch.mockResolvedValue(ok());
    render(
      <OkuVerificationCard
        playerId={USER}
        status="verified"
        rejectionReason={null}
        prizeConsent
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /withdraw consent and delete/i }),
    );
    // Nothing is sent until the player confirms.
    expect(mockFetch).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Withdraw and delete" }),
    );

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith("/api/v1/profile/oku", {
        method: "DELETE",
      }),
    );
    // Back to the uploader, with an unticked consent box.
    expect(await screen.findByLabelText("OKU card file")).toBeTruthy();
    expect((consentBox() as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText(/you can register for oku fee categories/i)).toBe(
      null,
    );
  });

  describe("agreeing to the new wording (#1180)", () => {
    const show = (
      status: "none" | "pending" | "verified" | "rejected",
      prizeConsent: boolean,
    ) =>
      render(
        <OkuVerificationCard
          playerId={USER}
          status={status}
          rejectionReason={null}
          prizeConsent={prizeConsent}
        />,
      );
    const agree = () =>
      screen.queryByRole("button", {
        name: "Agree",
      }) as HTMLButtonElement | null;

    it("records a new consent and keeps the card", async () => {
      mockFetch.mockResolvedValue(ok());
      show("verified", false);
      expect(agree()?.disabled).toBe(true);
      fireEvent.click(consentBox());
      fireEvent.click(agree()!);

      expect(await screen.findByText(/Your answer is saved/)).toBeTruthy();
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe("/api/v1/profile/consents");
      expect(agree()).toBeNull();
      expect(
        screen.getByText(/you can register for oku fee categories/i),
      ).toBeTruthy();
    });

    it("says why when it can't be recorded", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ error: { message: "Try again later." } }),
      });
      show("pending", false);
      fireEvent.click(consentBox());
      fireEvent.click(agree()!);
      expect(await screen.findByText("Try again later.")).toBeTruthy();
      expect(agree()).toBeTruthy();
    });

    it("isn't asked of a player who already agreed or has no card", () => {
      show("verified", true);
      expect(agree()).toBeNull();
      cleanup();
      show("none", false);
      expect(agree()).toBeNull();
    });
  });

  it("keeps the card when the player backs out", () => {
    render(
      <OkuVerificationCard
        playerId={USER}
        status="pending"
        rejectionReason={null}
        prizeConsent
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /withdraw consent and delete/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep my OKU card" }));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.getByText(/your oku card is under review/i)).toBeTruthy();
  });
});

describe("OkuVerificationCard — for a dependent (#830)", () => {
  const CHILD = "child-1";
  const onStatusChange = vi.fn();

  beforeEach(() => {
    mockFetch.mockReset();
    mockUpload.mockReset();
    mockUpload.mockResolvedValue({ error: null });
    onStatusChange.mockReset();
  });
  afterEach(cleanup);

  function renderForChild(status: "none" | "verified" = "none") {
    render(
      <OkuVerificationCard
        playerId={CHILD}
        status={status}
        rejectionReason={null}
        prizeConsent
        dependent={{ firstName: "Aina", basis: "minor" }}
        onStatusChange={onStatusChange}
      />,
    );
  }

  const childConsentBox = () =>
    screen.getByRole("checkbox", {
      name: new RegExp(
        onBehalfConsent("health", "minor").statement.en.slice(0, 40),
      ),
    });

  it("asks for the guardian's on-behalf consent, not the player's own", () => {
    renderForChild();
    expect(childConsentBox()).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", {
        name: new RegExp(currentConsent("health").statement.en.slice(0, 40)),
      }),
    ).toBe(null);
    expect(screen.getByText(/does aina hold a valid oku/i)).toBeTruthy();
  });

  it("records consent, uploads and submits for the dependent", async () => {
    mockFetch.mockResolvedValue(ok());
    renderForChild();
    const file = new File(["card"], "card.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Aina's OKU card file"), {
      target: { files: [file] },
    });
    fireEvent.click(childConsentBox());
    fireEvent.click(submitButton());

    expect(
      await screen.findByText(/aina's oku card is under review/i),
    ).toBeTruthy();
    expect(mockFetch.mock.calls[0][0]).toBe(
      `/api/v1/me/dependents/${CHILD}/consents`,
    );
    expect(mockUpload.mock.calls[0][0]).toMatch(
      new RegExp(`^players/${CHILD}/oku/\\d+\\.png$`),
    );
    expect(mockFetch.mock.calls[1][0]).toBe(
      `/api/v1/me/dependents/${CHILD}/oku`,
    );
    expect(onStatusChange).toHaveBeenCalledWith("pending");
  });

  it("withdraws through the dependent's endpoint", async () => {
    mockFetch.mockResolvedValue(ok());
    renderForChild("verified");
    expect(
      screen.getByText(/you can register aina for oku fee categories/i),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Withdraw consent and delete Aina's OKU card",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Withdraw and delete" }),
    );

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith(
        `/api/v1/me/dependents/${CHILD}/oku`,
        { method: "DELETE" },
      ),
    );
    expect(onStatusChange).toHaveBeenCalledWith("none");
  });
});
