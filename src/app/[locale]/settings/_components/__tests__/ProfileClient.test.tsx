// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PlayerProfile } from "@/app/[locale]/profile/types";

vi.mock("@/services/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("../HelpersCard", () => ({ default: () => null }));
vi.mock("../OkuVerificationCard", () => ({ default: () => null }));

import ProfileClient from "../ProfileClient";

const mockFetch = vi.fn();

const PROFILE = {
  player_id: "p1",
  email: "aina@example.com",
  first_name: "Aina",
  last_name: "Rahman",
  avatar_url: null,
  date_of_birth: "1990-01-01",
  gender: "female",
  nationality: "MY",
  oku_status: "none",
  oku_review_note: null,
  fide_id: 36095765,
  fide_rating: null,
  fide_rating_updated_at: null,
  fide_name_verified: null,
  fide_name: null,
  title: null,
  national_rating_id: null,
  national_rating_verified: false,
  national_rating: null,
} as unknown as PlayerProfile;

const KEEP = "The number is right, save it";
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const typeMcfId = (value: string) =>
  fireEvent.change(screen.getByLabelText("MCF ID"), { target: { value } });
const reply = (ok: boolean, body: unknown) =>
  mockFetch.mockResolvedValueOnce({ ok, json: () => Promise.resolve(body) });
const sentBodies = () =>
  mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body));

describe("ProfileClient MCF ID", () => {
  beforeEach(() => vi.stubGlobal("fetch", mockFetch));
  afterEach(() => {
    cleanup();
    mockFetch.mockReset();
    vi.unstubAllGlobals();
  });

  it("saves an unlisted ID once the player says the number is right", async () => {
    render(<ProfileClient profile={PROFILE} />);
    click(/edit/i);
    typeMcfId("261200098");
    click("Save Changes");
    reply(false, {
      error: { code: "MCF_ID_UNLISTED", message: "Please check the number." },
    });
    click("Confirm & Save");
    expect(await screen.findByText("Please check the number.")).toBeDefined();

    reply(true, { success: true });
    click(KEEP);
    expect(
      await screen.findByText("261200098 (not confirmed yet)"),
    ).toBeDefined();
    expect(sentBodies()).toEqual([
      { national_rating_id: 261200098 },
      {
        national_rating_id: 261200098,
        accept_unlisted_national_rating_id: true,
      },
    ]);

    click(/edit/i);
    expect(screen.queryByRole("button", { name: KEEP })).toBeNull();
  });

  it("leaves an unchanged unconfirmed ID out, and clears a removed one", async () => {
    render(
      <ProfileClient profile={{ ...PROFILE, national_rating_id: 261200098 }} />,
    );
    click(/edit/i);
    reply(true, { success: true });
    click("Save Changes");
    expect(
      await screen.findByText("261200098 (not confirmed yet)"),
    ).toBeDefined();

    click(/edit/i);
    typeMcfId("");
    reply(true, { success: true });
    click("Save Changes");
    await screen.findByRole("button", { name: /edit/i });
    expect(screen.queryByText(/not confirmed yet/)).toBeNull();
    expect(sentBodies()).toEqual([{}, { national_rating_id: null }]);
  });
});
