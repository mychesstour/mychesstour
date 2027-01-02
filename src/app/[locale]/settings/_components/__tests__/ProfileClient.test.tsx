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
import type { PlayerProfile } from "@/app/[locale]/profile/types";

vi.mock("../../_actions/changePassword", () => ({ changePassword: vi.fn() }));
vi.mock("@/services/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/components/ui/country-dropdown", () => ({
  CountryDropdown: ({
    onChange,
    placeholder,
    ...props
  }: {
    onChange: (country: { alpha2: string }) => void;
    placeholder: string;
  }) => (
    <select {...props} onChange={(e) => onChange({ alpha2: e.target.value })}>
      <option value="">{placeholder}</option>
      <option value="MY">Malaysia</option>
    </select>
  ),
}));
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
  fide_rating_verified: true,
  fide_rating: null,
  fide_rating_updated_at: null,
  fide_name_verified: null,
  fide_name: null,
  title: null,
  national_rating_ids: [],
} as unknown as PlayerProfile;

const KEEP = "The number is right, save it";
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const typeId = (label: string) => (value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const MALAYSIAN = {
  country: "MY",
  national_rating_id: 261200098,
  verified: false,
  rating: null,
};
const typeMalaysianId = typeId("National rating ID (Malaysia)");
const typeFideId = typeId("FIDE ID");
const reply = (ok: boolean, body: unknown) =>
  mockFetch.mockResolvedValueOnce({ ok, json: () => Promise.resolve(body) });
const sentBodies = () =>
  mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body));

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
});
afterEach(() => {
  cleanup();
  mockFetch.mockReset();
  vi.unstubAllGlobals();
});

describe("ProfileClient national rating IDs", () => {
  it("adds an ID for a country, and saves an unlisted one once the player says it's right", async () => {
    render(<ProfileClient profile={PROFILE} />);
    click(/edit/i);
    click("Add a national rating ID");
    typeId("National rating ID")("261200098");
    click("Save Changes");
    expect(
      screen.getByText("Select the country this ID is from."),
    ).toBeDefined();
    expect(document.activeElement).toBe(screen.getByLabelText("Country"));

    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "MY" },
    });
    click("Save Changes");
    reply(false, {
      error: {
        code: "NATIONAL_RATING_ID_UNLISTED",
        message: "Please check the number.",
        country: "MY",
      },
    });
    click("Confirm & Save");
    expect(await screen.findByText("Please check the number.")).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("alert")),
    );

    reply(true, { success: true });
    click(KEEP);
    expect(
      await screen.findByText("261200098 (not confirmed yet)"),
    ).toBeDefined();
    const change = { country: "MY", national_rating_id: 261200098 };
    expect(sentBodies()).toEqual([
      { national_rating_ids: [change] },
      { national_rating_ids: [{ ...change, accept_unlisted: true }] },
    ]);

    click(/edit/i);
    expect(screen.queryByRole("button", { name: KEEP })).toBeNull();
  });

  it("leaves an unchanged unconfirmed ID out, and clears a removed one", async () => {
    render(
      <ProfileClient
        profile={{ ...PROFILE, national_rating_ids: [MALAYSIAN] }}
      />,
    );
    click(/edit/i);
    reply(true, { success: true });
    click("Save Changes");
    expect(
      await screen.findByText("261200098 (not confirmed yet)"),
    ).toBeDefined();

    click(/edit/i);
    typeMalaysianId("");
    reply(true, { success: true });
    click("Save Changes");
    await screen.findByRole("button", { name: /edit/i });
    expect(screen.queryByText(/not confirmed yet/)).toBeNull();
    expect(sentBodies()).toEqual([
      {},
      { national_rating_ids: [{ country: "MY", national_rating_id: null }] },
    ]);
  });

  it("locks a confirmed ID and says when an ID can't be checked", () => {
    render(
      <ProfileClient
        profile={{
          ...PROFILE,
          national_rating_ids: [
            { ...MALAYSIAN, verified: true, rating: 1500 },
            { ...MALAYSIAN, country: "SG", national_rating_id: 77 },
          ],
        }}
      />,
    );
    expect(screen.getByText("National Rating (Malaysia)")).toBeDefined();
    expect(screen.queryByText("National Rating (Singapore)")).toBeNull();
    click(/edit/i);
    expect(screen.queryByLabelText("National rating ID (Malaysia)")).toBeNull();
    expect(
      screen.getByLabelText("National rating ID (Singapore)"),
    ).toBeDefined();
    expect(screen.getByText(/can't check IDs from this country/)).toBeDefined();
  });
});

describe("ProfileClient identity document", () => {
  it("checks the number, saves it after the lock warning, then shows only its end", async () => {
    render(<ProfileClient profile={PROFILE} />);
    click(/edit/i);
    fireEvent.change(screen.getByLabelText("Identity document"), {
      target: { value: "nric" },
    });
    const type = (value: string) =>
      fireEvent.change(screen.getByLabelText("MyKad or MyKid number"), {
        target: { value },
      });
    type("900102-14-5678");
    click("Save Changes");
    expect(screen.getAllByText(/don't match the date of birth/)).toHaveLength(
      1,
    );
    expect(document.activeElement).toBe(
      screen.getByLabelText("MyKad or MyKid number"),
    );
    expect(mockFetch).not.toHaveBeenCalled();

    type("900101-14-5678");
    click("Save Changes");
    reply(true, { success: true });
    click("Confirm & Save");
    expect(await screen.findByText("MyKad or MyKid ending 5678")).toBeDefined();
    expect(sentBodies()).toEqual([
      {
        id_type: "nric",
        id_number: "900101-14-5678",
      },
    ]);

    click(/edit/i);
    expect(screen.queryByLabelText("Identity document")).toBeNull();
  });

  it("shows the passport on file", () => {
    render(
      <ProfileClient
        profile={{
          ...PROFILE,
          id_type: "passport",
          id_last4: "567E",
        }}
      />,
    );
    expect(screen.getByText("Passport ending 567E")).toBeDefined();
  });
});

describe("ProfileClient FIDE ID", () => {
  const NO_ID = {
    ...PROFILE,
    fide_id: null,
    fide_rating_verified: false,
    national_rating_ids: [
      { ...MALAYSIAN, national_rating_id: 4242, verified: true },
    ],
  };
  const UNCONFIRMED = { ...NO_ID, fide_id: 35700001 };

  it("saves an unlisted ID once the player says the number is right", async () => {
    render(<ProfileClient profile={NO_ID} />);
    click(/edit/i);
    typeFideId("35700001");
    click("Save Changes");
    reply(false, {
      error: { code: "FIDE_ID_UNLISTED", message: "Please check the number." },
    });
    click("Confirm & Save");
    expect(await screen.findByText("Please check the number.")).toBeDefined();

    typeFideId("35700002");
    expect(screen.queryByRole("button", { name: KEEP })).toBeNull();
    typeFideId("35700001");
    reply(true, { success: true });
    click(KEEP);
    expect(
      await screen.findByText("35700001 (not confirmed yet)"),
    ).toBeDefined();
    expect(sentBodies()).toEqual([
      { fide_id: 35700001 },
      { fide_id: 35700001, accept_unlisted_fide_id: true },
    ]);
  });

  it("leaves an unchanged unconfirmed ID out, and clears a removed one", async () => {
    render(<ProfileClient profile={UNCONFIRMED} />);
    click(/edit/i);
    expect(screen.getByText(/FIDE hasn't listed this ID/)).toBeDefined();
    reply(true, { success: true });
    click("Save Changes");
    expect(
      await screen.findByText("35700001 (not confirmed yet)"),
    ).toBeDefined();

    click(/edit/i);
    typeFideId("");
    reply(true, { success: true });
    click("Save Changes");
    await screen.findByRole("button", { name: /edit/i });
    expect(screen.queryByText(/not confirmed yet/)).toBeNull();
    expect(sentBodies()).toEqual([{}, { fide_id: null }]);
  });

  it("replaces an unconfirmed ID with one FIDE lists", async () => {
    render(<ProfileClient profile={UNCONFIRMED} />);
    click(/edit/i);
    typeFideId("35700002");
    click("Save Changes");
    reply(true, { success: true });
    click("Confirm & Save");
    expect(await screen.findByText("35700002")).toBeDefined();
    expect(sentBodies()).toEqual([{ fide_id: 35700002 }]);
  });
});

describe("ProfileClient profile claim", () => {
  it("shows when a claim was sent in place of the invitation to claim", () => {
    const { rerender } = render(<ProfileClient profile={PROFILE} />);
    expect(screen.getByText(/claim your old profile to keep/)).toBeDefined();
    rerender(
      <ProfileClient
        profile={PROFILE}
        claimRequestedAt="2026-12-30T17:00:00Z"
      />,
    );
    expect(screen.queryByText(/claim your old profile to keep/)).toBeNull();
    expect(screen.getByText("Request sent on 31 Dec 2026")).toBeDefined();
  });
});
