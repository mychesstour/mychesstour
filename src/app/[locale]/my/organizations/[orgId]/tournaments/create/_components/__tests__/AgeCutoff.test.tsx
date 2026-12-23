// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FormatStep from "../steps/FormatStep";
import {
  TournamentWizardProvider,
  useTournamentWizard,
} from "../TournamentWizardContext";

function Ready({ children }: { children: React.ReactNode }) {
  const { isHydrated, formatData, setFormatData } = useTournamentWizard();
  React.useEffect(() => {
    if (isHydrated && !formatData.startDate) {
      setFormatData((f) => ({
        ...f,
        startDate: "2099-07-15",
        restrictions: [{ id: "r1", kind: "max_age", value: "10" }],
      }));
    }
  }, [isHydrated, formatData.startDate, setFormatData]);
  return isHydrated && formatData.startDate ? children : null;
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("FormatStep age cutoff", () => {
  it("offers three cutoffs, each with the birth dates it admits", () => {
    render(
      <TournamentWizardProvider orgId="org-1" commission={null}>
        <Ready>
          <FormatStep />
        </Ready>
      </TournamentWizardProvider>,
    );
    const january = screen.getByRole("radio", { name: /^1 January/ });
    const birthday = screen.getByRole("radio", { name: /^Player's birthday/ });
    expect(screen.getByRole("radio", { name: /^31 December/ })).toBeDefined();
    expect(january).toHaveProperty("checked", true);

    expect(
      screen.getByText(/Under 10: born 1 Jan 2089 or later/),
    ).toBeDefined();
    expect(
      screen.getByText(/Under 10: born 16 Jul 2089 or later/),
    ).toBeDefined();
    expect(
      screen.getByText(/Under 10: born 1 Jan 2090 or later/),
    ).toBeDefined();

    fireEvent.click(birthday);
    expect(birthday).toHaveProperty("checked", true);
    expect(january).toHaveProperty("checked", false);
  });
});
