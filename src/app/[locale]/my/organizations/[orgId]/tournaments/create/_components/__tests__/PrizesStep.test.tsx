// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import PrizesStep from "../steps/PrizesStep";
import {
  TournamentWizardProvider,
  useTournamentWizard,
} from "../TournamentWizardContext";

const PRIZES_STEP = 3;
const EMPTY = "Add at least one prize, or remove this category.";

function Step() {
  const { isHydrated, triggerStepHandler, prizesData } = useTournamentWizard();
  if (!isHydrated) return null;
  return (
    <>
      <PrizesStep />
      <button type="button" onClick={() => triggerStepHandler(PRIZES_STEP)}>
        Next
      </button>
      <output>{prizesData.categories.map((c) => c.name).join()}</output>
      <output data-testid="oku">
        {prizesData.categories
          .filter((c) => c.is_oku)
          .map((c) => c.name)
          .join()}
      </output>
    </>
  );
}

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("PrizesStep", () => {
  it("doesn't continue with a category that has no prizes", () => {
    render(
      <TournamentWizardProvider orgId="org-1" commission={null}>
        <Step />
      </TournamentWizardProvider>,
    );
    click("+ Add Prize Category");
    fireEvent.change(screen.getByPlaceholderText("Category name"), {
      target: { value: "Open" },
    });
    click("Remove prize row");
    expect(screen.queryByText(EMPTY)).toBeNull();

    click("Next");
    expect(screen.getByText(EMPTY)).toBeDefined();
    expect(screen.getAllByRole("status")[0].textContent).toBe("");

    click("+ Add Prize");
    expect(screen.queryByText(EMPTY)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("0"), {
      target: { value: "100" },
    });
    click("Next");
    expect(screen.getAllByRole("status")[0].textContent).toBe("Open");
  });

  it("marks a category as an OKU prize only when the box is ticked", () => {
    render(
      <TournamentWizardProvider orgId="org-1" commission={null}>
        <Step />
      </TournamentWizardProvider>,
    );
    click("+ Add Prize Category");
    fireEvent.change(screen.getByPlaceholderText("Category name"), {
      target: { value: "OKU" },
    });
    fireEvent.change(screen.getByPlaceholderText("0"), {
      target: { value: "100" },
    });
    const box = screen.getByRole("checkbox", {
      name: "This is an OKU category",
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    click("Next");
    expect(screen.getByTestId("oku").textContent).toBe("");

    fireEvent.click(box);
    expect(
      screen.getByText(/Only a player whose OKU card we have approved/),
    ).toBeDefined();
    click("Next");
    expect(screen.getByTestId("oku").textContent).toBe("OKU");
  });
});
