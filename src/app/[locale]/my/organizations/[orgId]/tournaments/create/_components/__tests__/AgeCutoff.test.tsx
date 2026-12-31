// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Restriction } from "../../types";
import FormatStep from "../steps/FormatStep";
import {
  TournamentWizardProvider,
  useTournamentWizard,
} from "../TournamentWizardContext";

const UNDER_10: Restriction[] = [{ id: "r1", kind: "max_age", value: "10" }];

function Ready({
  restrictions = UNDER_10,
  children,
}: {
  restrictions?: Restriction[];
  children: React.ReactNode;
}) {
  const { isHydrated, formatData, setFormatData } = useTournamentWizard();
  React.useEffect(() => {
    if (isHydrated && !formatData.startDate) {
      setFormatData((f) => ({
        ...f,
        startDate: "2099-07-15",
        restrictions,
      }));
    }
  }, [isHydrated, formatData.startDate, setFormatData, restrictions]);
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

  const renderWith = (restrictions: Restriction[]) =>
    render(
      <TournamentWizardProvider orgId="org-1" commission={null}>
        <Ready restrictions={restrictions}>
          <FormatStep />
        </Ready>
      </TournamentWizardProvider>,
    );

  it("explains each cutoff for a minimum age (#1277)", () => {
    renderWith([{ id: "r1", kind: "min_age", value: "50" }]);

    expect(
      screen.getByText(/50 and over: born 1 Jan 2049 or earlier/),
    ).toBeDefined();
    expect(
      screen.getByText(/50 and over: born 15 Jul 2049 or earlier/),
    ).toBeDefined();
    expect(
      screen.getByText(
        /FIDE standard for senior.* born 31 Dec 2049 or earlier/,
      ),
    ).toBeDefined();
    expect(screen.queryByText(/Under \d+: born/)).toBeNull();
  });

  it("gives both ends of an age range", () => {
    renderWith([
      { id: "r1", kind: "min_age", value: "8" },
      { id: "r2", kind: "max_age", value: "12" },
    ]);
    expect(
      screen.getByText(
        /8 and over: born 1 Jan 2091 or earlier.*Under 12: born 1 Jan 2087 or later/,
      ),
    ).toBeDefined();
  });

  it("offers a minimum age in the restriction picker", () => {
    renderWith([{ id: "r1", kind: "max_rating", value: "" }]);
    const picker = screen.getByLabelText("Restriction type");
    fireEvent.change(picker, { target: { value: "min_age" } });
    expect(screen.getByRole("option", { name: "Min Age" })).toHaveProperty(
      "selected",
      true,
    );
  });
});
