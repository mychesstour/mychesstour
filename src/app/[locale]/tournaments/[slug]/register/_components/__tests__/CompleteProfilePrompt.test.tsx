// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import CompleteProfilePrompt from "../CompleteProfilePrompt";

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

describe("CompleteProfilePrompt", () => {
  it("renders only the requested fields", () => {
    render(<CompleteProfilePrompt missing={["fide_id"]} onSaved={vi.fn()} />);
    expect(screen.getByText("FIDE ID")).toBeDefined();
    expect(screen.queryByText("Gender")).toBeNull();
    expect(screen.queryByText("Date of Birth")).toBeNull();
  });

  it("shows a validation error and does not call the API when gender is unset", async () => {
    const onSaved = vi.fn();
    render(<CompleteProfilePrompt missing={["gender"]} onSaved={onSaved} />);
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
      <CompleteProfilePrompt missing={["nationality"]} onSaved={onSaved} />,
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
      <CompleteProfilePrompt
        missing={["identity_document"]}
        dateOfBirth="2015-05-01"
        saveUrl="/api/v1/me/dependents/d1"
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
    expect(focusedProblem()).toBe(
      "Choose MyKad, MyKid or passport.",
    );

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
    expect(onSaved).toHaveBeenCalledWith({ id_last4: "0001" });
  });

  it("checks a MyKad number against a date of birth given with it", async () => {
    const onSaved = vi.fn();
    render(
      <CompleteProfilePrompt
        missing={["date_of_birth", "identity_document"]}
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
    expect(onSaved).toHaveBeenCalledWith({
      date_of_birth: "1990-01-01",
      id_last4: "5678",
    });
  });

  it("accepts a passport for a player whose nationality is on file", async () => {
    const onSaved = vi.fn();
    render(
      <CompleteProfilePrompt
        missing={["identity_document"]}
        dateOfBirth="1990-01-01"
        nationality="SG"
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
    expect(onSaved).toHaveBeenCalledWith({ id_last4: "567E" });
  });

  it("strips non-digits from ID inputs", async () => {
    render(<CompleteProfilePrompt missing={["fide_id"]} onSaved={vi.fn()} />);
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
      <CompleteProfilePrompt
        missing={["gender", "fide_id"]}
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
    expect(onSaved).toHaveBeenCalledWith({
      gender: "female",
      fide_id: 5834567,
    });
  });

  it("saves an unlisted MCF ID after the player confirms the number", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: vi.fn().mockResolvedValue({
        error: { code: "MCF_ID_UNLISTED", message: "Please check the number." },
      }),
    });
    const onSaved = vi.fn();
    render(
      <CompleteProfilePrompt
        missing={["national_rating_id"]}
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
    await save("Save & Continue");
    expect(screen.getByText("Please check the number.")).toBeDefined();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: keep })).toBeDefined();

    fireEvent.change(input, { target: { value: "261200099" } });
    expect(screen.queryByRole("button", { name: keep })).toBeNull();

    fireEvent.change(input, { target: { value: "261200098" } });
    await save(keep);
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({
      national_rating_id: 261200098,
      accept_unlisted_national_rating_id: true,
    });
    expect(onSaved).toHaveBeenCalledWith({
      national_rating_id: 261200098,
    });
  });

  it("saves unlisted FIDE and MCF IDs once the player confirms each number", async () => {
    const refuse = (code: string) =>
      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: vi.fn().mockResolvedValue({ error: { code, message: code } }),
      });
    const onSaved = vi.fn();
    render(
      <CompleteProfilePrompt
        missing={["fide_id", "national_rating_id"]}
        onSaved={onSaved}
      />,
    );
    const save = async (name: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name }));
      });
    const keep = "The number is right, save it";
    const [fide, mcf] = screen.getAllByRole("textbox");
    fireEvent.change(fide, { target: { value: "35700001" } });
    fireEvent.change(mcf, { target: { value: "261200098" } });

    refuse("MCF_ID_UNLISTED");
    await save("Save & Continue");
    refuse("FIDE_ID_UNLISTED");
    await save(keep);
    expect(screen.getByText("FIDE_ID_UNLISTED")).toBeDefined();
    expect(onSaved).not.toHaveBeenCalled();

    await save(keep);
    expect(JSON.parse(mockFetch.mock.calls[2][1].body)).toEqual({
      fide_id: 35700001,
      accept_unlisted_fide_id: true,
      national_rating_id: 261200098,
      accept_unlisted_national_rating_id: true,
    });
    expect(onSaved).toHaveBeenCalledWith({
      fide_id: 35700001,
      national_rating_id: 261200098,
    });
  });

  it("surfaces the API error message when the PATCH fails", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: vi.fn().mockResolvedValue({
        error: { message: "fide_id can only be set once; contact support" },
      }),
    });
    const onSaved = vi.fn();
    render(<CompleteProfilePrompt missing={["fide_id"]} onSaved={onSaved} />);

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
      <CompleteProfilePrompt
        missing={["gender"]}
        onSaved={vi.fn()}
        saveUrl="/api/v1/me/dependents/dep-1"
        playerName="Aina"
      />,
    );
    expect(
      screen.getByText("A few of Aina's details are needed for this tournament"),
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
    render(<CompleteProfilePrompt missing={["nationality"]} onSaved={vi.fn()} />);
    expect(screen.getByLabelText("Nationality").getAttribute("role")).toBe(
      "combobox",
    );
  });

  it("announces a validation error", async () => {
    render(<CompleteProfilePrompt missing={["gender"]} onSaved={vi.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save & Continue" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Please select your gender.",
    );
  });

  it("is a section with a heading and describes the ID fields with the set-once note", () => {
    render(<CompleteProfilePrompt missing={["fide_id"]} onSaved={vi.fn()} />);
    expect(
      screen.getByRole("heading", {
        name: "A few details are needed for this tournament",
      }),
    ).toBeDefined();
    const noteId = screen
      .getByLabelText("FIDE ID")
      .getAttribute("aria-describedby");
    expect(document.getElementById(noteId ?? "")?.textContent).toMatch(
      /can only be set once/,
    );
  });
});
