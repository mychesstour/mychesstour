// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import PasswordRequirements from "../PasswordRequirements";

const REQUIREMENTS = {
  minLength: false,
  hasUppercase: false,
  hasNumber: false,
  hasLowercase: true,
  hasSymbol: false,
};

afterEach(cleanup);

function renderChecklist(error = false) {
  const { container } = render(
    <PasswordRequirements id="pw" requirements={REQUIREMENTS} error={error} />,
  );
  return container.firstElementChild!;
}

describe("PasswordRequirements", () => {
  it("adds the met style to a met item without losing the shared one", () => {
    renderChecklist();
    const met = screen.getByText("1 lowercase letter");
    const unmet = screen.getByText("1 number");
    expect([...met.classList]).toEqual(["pw-req", "pw-req--met"]);
    expect([...unmet.classList]).toEqual(["pw-req"]);
  });

  it("adds the error style to the box without losing the shared one", () => {
    expect([...renderChecklist().classList]).toEqual(["pw-requirements"]);
    cleanup();
    expect([...renderChecklist(true).classList]).toEqual([
      "pw-requirements",
      "pw-requirements--error",
    ]);
  });
});
