// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CLAIM_NUDGE_KEY, PROFILE_NUDGE_KEY } from "@/lib/nudges";
import ClaimNudge from "../ClaimNudge";
import ProfileNudge from "../ProfileNudge";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("ClaimNudge", () => {
  it("links to the claim form", () => {
    render(<ClaimNudge />);
    const link = screen.getByRole("link", { name: "Claim your old profile →" });
    expect(link.getAttribute("href")).toBe("/settings/claim-profile");
  });

  it("is dismissed on its own, without the profile nudge", () => {
    render(
      <>
        <ClaimNudge />
        <ProfileNudge />
      </>,
    );
    fireEvent.click(screen.getAllByLabelText("Dismiss")[0]);
    expect(screen.queryByText("Claim your old profile →")).toBeNull();
    expect(screen.getByText("Complete profile →")).toBeDefined();
    expect(window.localStorage.getItem(CLAIM_NUDGE_KEY)).toBe("1");
    expect(window.localStorage.getItem(PROFILE_NUDGE_KEY)).toBeNull();
  });
});
