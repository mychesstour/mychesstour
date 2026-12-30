// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import DetailsForm, { type DetailsSection } from "../DetailsForm";

function section(changes: Partial<DetailsSection>): DetailsSection {
  return {
    id: "u1",
    heading: null,
    playerName: null,
    saveUrl: "/api/v1/profile",
    missing: [],
    optional: [],
    dateOfBirth: null,
    nationality: null,
    ratingCountry: "MY",
    ...changes,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  mockFetch.mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue({ success: true }),
  });
});

function focusedProblem() {
  const [errorId] = (
    document.activeElement?.getAttribute("aria-describedby") ?? ""
  ).split(" ");
  return document.getElementById(errorId)?.textContent;
}

describe("DetailsForm for one player", () => {
  it("renders only the requested fields", () => {
    render(
      <DetailsForm
        sections={[section({ missing: ["fide_id"] })]}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText("FIDE ID")).toBeDefined();
    expect(screen.queryByText("Gender")).toBeNull();
    expect(screen.queryByText("Date of Birth")).toBeNull();
  });

  it("shows a validation error and does not call the API when gender is unset", async () => {
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[section({ missing: ["gender"] })]}
        onSaved={onSaved}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(screen.getByText("Please select your gender.")).toBeDefined();
    expect(document.activeElement).toBe(screen.getByLabelText("Gender"));
    expect(focusedProblem()).toBe("Please select your gender.");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("requires a nationality to be selected when requested", async () => {
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[section({ missing: ["nationality"] })]}
        onSaved={onSaved}
      />,
    );
    expect(screen.getByText("Nationality")).toBeDefined();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(screen.getByText("Please select your nationality.")).toBeDefined();
    expect(focusedProblem()).toBe("Please select your nationality.");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("asks for an identity number that matches the player's date of birth", async () => {
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[
          section({
            missing: ["identity_document"],
            dateOfBirth: "2015-05-01",
            saveUrl: "/api/v1/me/dependents/d1",
          }),
        ]}
        onSaved={onSaved}
      />,
    );
    const save = () =>
      act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Save & Continue" }),
        );
      });
    await save();
    expect(focusedProblem()).toBe("Choose MyKad, MyKid or passport.");

    fireEvent.change(screen.getByLabelText("Identity document"), {
      target: { value: "nric" },
    });
    const type = (value: string) =>
      fireEvent.change(screen.getByLabelText("MyKad or MyKid number"), {
        target: { value },
      });
    type("150502-14-0001");
    await save();
    expect(focusedProblem()).toMatch(/date of birth/);
    expect(mockFetch).not.toHaveBeenCalled();

    type("150501-14-0001");
    await save();
    expect(mockFetch.mock.calls[0][0]).toBe("/api/v1/me/dependents/d1");
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      id_type: "nric",
      id_number: "150501-14-0001",
    });
    expect(onSaved).toHaveBeenCalledWith({ u1: { id_last4: "0001" } }, true);
  });

  it("checks a MyKad number against a date of birth given with it", async () => {
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[
          section({ missing: ["date_of_birth", "identity_document"] }),
        ]}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByLabelText("Date of Birth"), {
      target: { value: "1990-01-01" },
    });
    fireEvent.change(screen.getByLabelText("Identity document"), {
      target: { value: "nric" },
    });
    fireEvent.change(screen.getByLabelText("MyKad or MyKid number"), {
      target: { value: "900101145678" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(onSaved).toHaveBeenCalledWith(
      {
        u1: {
          date_of_birth: "1990-01-01",
          id_last4: "5678",
        },
      },
      true,
    );
  });

  it("accepts a passport for a player whose nationality is on file", async () => {
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[
          section({
            missing: ["identity_document"],
            dateOfBirth: "1990-01-01",
            nationality: "SG",
          }),
        ]}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByLabelText("Identity document"), {
      target: { value: "passport" },
    });
    fireEvent.change(screen.getByLabelText("Passport number"), {
      target: { value: "K1234567E" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      id_type: "passport",
      id_number: "K1234567E",
    });
    expect(onSaved).toHaveBeenCalledWith({ u1: { id_last4: "567E" } }, true);
  });

  it("strips non-digits from ID inputs", async () => {
    render(
      <DetailsForm
        sections={[section({ missing: ["fide_id"] })]}
        onSaved={vi.fn()}
      />,
    );
    const input = screen.getByPlaceholderText(
      "e.g. 5834567",
    ) as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: "58a34!567" } });
    });
    expect(input.value).toBe("5834567");
  });

  it("PATCHes only the completed fields and reports them via onSaved", async () => {
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[section({ missing: ["gender", "fide_id"] })]}
        onSaved={onSaved}
      />,
    );

    await act(async () => {
      fireEvent.change(screen.getByRole("combobox"), {
        target: { value: "female" },
      });
      fireEvent.change(screen.getByPlaceholderText("e.g. 5834567"), {
        target: { value: "5834567" },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/profile",
      expect.objectContaining({ method: "PATCH" }),
    );
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body).toEqual({ gender: "female", fide_id: 5834567 });
    expect(onSaved).toHaveBeenCalledWith(
      {
        u1: {
          gender: "female",
          fide_id: 5834567,
        },
      },
      true,
    );
  });

  it("saves an unlisted national rating ID after the player confirms the number", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: vi.fn().mockResolvedValue({
        error: {
          code: "NATIONAL_RATING_ID_UNLISTED",
          message: "Please check the number.",
        },
      }),
    });
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[section({ optional: ["national_rating_id"] })]}
        onSaved={onSaved}
      />,
    );
    const input = screen.getByRole("textbox");
    const keep = "The number is right, save it";
    const save = async (name: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name }));
      });

    fireEvent.change(input, { target: { value: "261200098" } });
    await save("Save national rating ID");
    expect(screen.getByText("Please check the number.")).toBeDefined();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: keep })).toBeDefined();

    fireEvent.change(input, { target: { value: "261200099" } });
    expect(screen.queryByRole("button", { name: keep })).toBeNull();

    fireEvent.change(input, { target: { value: "261200098" } });
    await save(keep);
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({
      national_rating_ids: [
        { country: "MY", national_rating_id: 261200098, accept_unlisted: true },
      ],
    });
    expect(onSaved).toHaveBeenCalledWith(
      {
        u1: {
          national_rating_id: 261200098,
        },
      },
      true,
    );
  });

  it("saves unlisted FIDE and national rating IDs once the player confirms each number", async () => {
    const refuse = (code: string) =>
      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: vi.fn().mockResolvedValue({ error: { code, message: code } }),
      });
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[
          section({ missing: ["fide_id"], optional: ["national_rating_id"] }),
        ]}
        onSaved={onSaved}
      />,
    );
    const save = async (name: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name }));
      });
    const keep = "The number is right, save it";
    const [fide, national] = screen.getAllByRole("textbox");
    fireEvent.change(fide, { target: { value: "35700001" } });
    fireEvent.change(national, { target: { value: "261200098" } });

    refuse("NATIONAL_RATING_ID_UNLISTED");
    await save("Save & Continue");
    refuse("FIDE_ID_UNLISTED");
    await save(keep);
    expect(screen.getByText("FIDE_ID_UNLISTED")).toBeDefined();
    expect(onSaved).not.toHaveBeenCalled();

    await save(keep);
    expect(JSON.parse(mockFetch.mock.calls[2][1].body)).toEqual({
      fide_id: 35700001,
      accept_unlisted_fide_id: true,
      national_rating_ids: [
        { country: "MY", national_rating_id: 261200098, accept_unlisted: true },
      ],
    });
    expect(onSaved).toHaveBeenCalledWith(
      {
        u1: {
          fide_id: 35700001,
          national_rating_id: 261200098,
        },
      },
      true,
    );
  });

  it("surfaces the API error message when the PATCH fails", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: vi.fn().mockResolvedValue({
        error: { message: "fide_id can only be set once; contact support" },
      }),
    });
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[section({ missing: ["fide_id"] })]}
        onSaved={onSaved}
      />,
    );

    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText("e.g. 5834567"), {
        target: { value: "5834567" },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });

    expect(
      screen.getByText("fide_id can only be set once; contact support"),
    ).toBeDefined();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("saves to the given URL and names the player", async () => {
    render(
      <DetailsForm
        sections={[
          section({
            missing: ["gender"],
            saveUrl: "/api/v1/me/dependents/dep-1",
            playerName: "Aina",
          }),
        ]}
        onSaved={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "A few of Aina's details are needed for this tournament",
      ),
    ).toBeDefined();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(screen.getByText("Please select Aina's gender.")).toBeDefined();

    await act(async () => {
      fireEvent.change(screen.getByRole("combobox"), {
        target: { value: "female" },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/v1/me/dependents/dep-1",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("names the nationality picker with its label", () => {
    render(
      <DetailsForm
        sections={[section({ missing: ["nationality"] })]}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Nationality").getAttribute("role")).toBe(
      "combobox",
    );
  });

  it("announces a validation error", async () => {
    render(
      <DetailsForm
        sections={[section({ missing: ["gender"] })]}
        onSaved={vi.fn()}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Please select your gender.",
    );
  });

  it("is a section with a heading and describes the ID fields with the note about them", () => {
    render(
      <DetailsForm
        sections={[section({ missing: ["fide_id"] })]}
        onSaved={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "A few details are needed for this tournament",
      }),
    ).toBeDefined();
    const noteId = screen
      .getByLabelText("FIDE ID")
      .getAttribute("aria-describedby");
    expect(document.getElementById(noteId ?? "")?.textContent).toMatch(
      /only support can change it/,
    );
  });
});

describe("an optional national rating ID", () => {
  it("can only be saved once a number is typed", () => {
    const onOptionalTyped = vi.fn();
    render(
      <DetailsForm
        sections={[section({ optional: ["national_rating_id"] })]}
        onSaved={vi.fn()}
        onOptionalTyped={onOptionalTyped}
      />,
    );
    const save = screen.getByRole("button", {
      name: "Save national rating ID",
    });
    const input = screen.getByLabelText("National rating ID (optional)");
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(input, { target: { value: "12345" } });
    expect(save).toHaveProperty("disabled", false);
    expect(onOptionalTyped).toHaveBeenLastCalledWith("u1", true);
    fireEvent.change(input, { target: { value: "" } });
    expect(save).toHaveProperty("disabled", true);
    expect(onOptionalTyped).toHaveBeenLastCalledWith("u1", false);
  });

  it("is left out when another detail is saved without it", async () => {
    const onSaved = vi.fn();
    render(
      <DetailsForm
        sections={[
          section({ missing: ["gender"], optional: ["national_rating_id"] }),
        ]}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByLabelText("Gender"), {
      target: { value: "female" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      gender: "female",
    });
    expect(onSaved).toHaveBeenCalledWith({ u1: { gender: "female" } }, true);
  });

  it("saves only the players who have something to save", async () => {
    render(
      <DetailsForm
        sections={[
          section({ heading: "Myself", optional: ["national_rating_id"] }),
          section({
            id: "aina",
            heading: "Aina",
            saveUrl: "/api/v1/me/dependents/aina",
            optional: ["national_rating_id"],
          }),
        ]}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(
      within(screen.getByRole("group", { name: "Aina" })).getByRole("textbox"),
      { target: { value: "12345" } },
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Save national rating ID" }),
      );
    });
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/me/dependents/aina",
    ]);
  });
});

describe("DetailsForm for several players", () => {
  const ME = section({ heading: "Myself", missing: ["fide_id"] });
  const UZAIR = section({
    id: "uzair",
    heading: "Uzair Shahar",
    playerName: "Uzair",
    saveUrl: "/api/v1/me/dependents/uzair",
    missing: ["gender", "fide_id"],
  });
  const KEEP = "The number is right, save it";
  const group = (name: string) => within(screen.getByRole("group", { name }));
  const type = (name: string, value: string) =>
    fireEvent.change(group(name).getByLabelText("FIDE ID"), {
      target: { value },
    });
  const save = (name = "Save & Continue") =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  const refuse = (error: { code?: string; message: string }) => ({
    ok: false,
    json: vi.fn().mockResolvedValue({ error }),
  });
  const requests = () =>
    mockFetch.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)]);

  it("is one form with a named section each, one note and one button", () => {
    render(<DetailsForm sections={[ME, UZAIR]} onSaved={vi.fn()} />);
    expect(
      screen.getByRole("heading", {
        name: "A few details are needed for this tournament",
      }),
    ).toBeDefined();
    expect(group("Myself").queryByLabelText("Gender")).toBeNull();
    expect(group("Uzair Shahar").getByLabelText("Gender")).toBeDefined();
    expect(screen.getAllByText(/only support can change it/)).toHaveLength(1);
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("checks every section before saving any, and moves to the first error", async () => {
    render(<DetailsForm sections={[ME, UZAIR]} onSaved={vi.fn()} />);
    await save();
    expect(
      group("Myself").getByText("FIDE ID must contain digits only."),
    ).toBeDefined();
    expect(
      group("Uzair Shahar").getByText("Please select Uzair's gender."),
    ).toBeDefined();
    expect(
      group("Uzair Shahar").getByText("FIDE ID must contain digits only."),
    ).toBeDefined();
    expect(document.activeElement).toBe(
      group("Myself").getByLabelText("FIDE ID"),
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("saves each player with their own request", async () => {
    const onSaved = vi.fn();
    render(<DetailsForm sections={[ME, UZAIR]} onSaved={onSaved} />);
    type("Myself", "5834567");
    type("Uzair Shahar", "5834568");
    fireEvent.change(group("Uzair Shahar").getByLabelText("Gender"), {
      target: { value: "male" },
    });
    await save();
    expect(requests()).toEqual([
      ["/api/v1/profile", { fide_id: 5834567 }],
      ["/api/v1/me/dependents/uzair", { gender: "male", fide_id: 5834568 }],
    ]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith(
      {
        u1: { fide_id: 5834567 },
        uzair: { gender: "male", fide_id: 5834568 },
      },
      true,
    );
  });

  it("reports who was saved when another player is refused, and saves the rest again alone", async () => {
    const onSaved = vi.fn();
    const uzair = { ...UZAIR, missing: ["fide_id" as const] };
    const { rerender } = render(
      <DetailsForm sections={[ME, uzair]} onSaved={onSaved} />,
    );
    type("Myself", "5834567");
    type("Uzair Shahar", "5834568");
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({ success: true }),
    });
    mockFetch.mockResolvedValueOnce(refuse({ message: "That ID is taken" }));
    await save();
    expect(onSaved).toHaveBeenCalledWith({ u1: { fide_id: 5834567 } }, false);

    rerender(<DetailsForm sections={[uzair]} onSaved={onSaved} />);
    expect(screen.queryByRole("group", { name: "Myself" })).toBeNull();
    expect(group("Uzair Shahar").getByText("That ID is taken")).toBeDefined();
    expect(group("Uzair Shahar").getByLabelText("FIDE ID")).toHaveProperty(
      "value",
      "5834568",
    );

    mockFetch.mockClear();
    await save();
    expect(requests()).toEqual([
      ["/api/v1/me/dependents/uzair", { fide_id: 5834568 }],
    ]);
  });

  it("moves to the refused player's message when nobody was saved", async () => {
    const onSaved = vi.fn();
    render(<DetailsForm sections={[ME]} onSaved={onSaved} />);
    type("Myself", "5834567");
    mockFetch.mockRejectedValueOnce(new Error("offline"));
    await save();
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("accepts an unlisted ID only for the player whose number was questioned", async () => {
    const uzair = { ...UZAIR, missing: ["fide_id" as const] };
    render(<DetailsForm sections={[ME, uzair]} onSaved={vi.fn()} />);
    type("Myself", "5834567");
    type("Uzair Shahar", "35700001");
    mockFetch.mockResolvedValueOnce(refuse({ message: "Try again" }));
    mockFetch.mockResolvedValueOnce(
      refuse({ code: "FIDE_ID_UNLISTED", message: "Please check the number." }),
    );
    await save();
    expect(
      group("Uzair Shahar").getByText("Please check the number."),
    ).toBeDefined();

    mockFetch.mockClear();
    await save(KEEP);
    expect(requests()).toEqual([
      ["/api/v1/profile", { fide_id: 5834567 }],
      [
        "/api/v1/me/dependents/uzair",
        { fide_id: 35700001, accept_unlisted_fide_id: true },
      ],
    ]);
  });

  it("keeps what was typed when players come and go", () => {
    const uzair = {
      ...UZAIR,
      missing: ["nationality" as const, ...UZAIR.missing],
    };
    const show = (sections: DetailsSection[]) => (
      <DetailsForm sections={sections} onSaved={vi.fn()} />
    );
    const { rerender, container } = render(show([ME, uzair]));
    type("Uzair Shahar", "5834568");
    rerender(show([uzair]));
    rerender(show([]));
    expect(container.innerHTML).toBe("");
    rerender(show([ME, uzair]));
    expect(group("Uzair Shahar").getByLabelText("FIDE ID")).toHaveProperty(
      "value",
      "5834568",
    );
  });
});
