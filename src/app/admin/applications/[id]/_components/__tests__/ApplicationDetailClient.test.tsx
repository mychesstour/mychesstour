// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ApplicationDetailClient from "../ApplicationDetailClient";
import type { DocumentGuidance } from "@/lib/organizations/document-guidance";
import type { ApplicationDetail, RegistrationNumberMatch } from "../../page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

afterEach(cleanup);

function renderWith(
  matches: RegistrationNumberMatch[],
  guidance: DocumentGuidance | null = null,
) {
  const application: ApplicationDetail = {
    id: "org-1",
    name: "Kelab Catur",
    description: null,
    links: null,
    email: null,
    phone: null,
    past_tournament_refs: null,
    entity_type: "society",
    registration_number: "PPM-001-14",
    registration_number_matches: matches,
    registered_name: "Persatuan Catur",
    status: "pending",
    review_note: null,
    created_at: "2026-12-20T02:00:00Z",
    reviewed_at: null,
    applicant: null,
    bank_account: null,
    documents: [],
    history: [],
  };
  render(
    <ApplicationDetailClient application={application} guidance={guidance} />,
  );
}

describe("registration number warning", () => {
  it("links to the approved organization, above the buttons", () => {
    renderWith([{ id: "org-2", name: "Georgetown Club", status: "approved" }]);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("PPM-001-14 is also on:");
    expect(alert.textContent).toContain("Georgetown Club (approved)");
    expect(alert.textContent).toContain("can't be approved");
    expect(
      screen
        .getByRole("link", { name: "Georgetown Club" })
        .getAttribute("href"),
    ).toBe("/admin/applications/org-2");
    expect(
      alert.compareDocumentPosition(
        screen.getByRole("button", { name: /Approve/ }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("says only one can be approved when the others are pending", () => {
    renderWith([{ id: "org-2", name: "Georgetown Club", status: "pending" }]);
    expect(screen.getByRole("alert").textContent).toContain(
      "Only one of them can be approved.",
    );
  });

  it("shows nothing without a match", () => {
    renderWith([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("document guidance", () => {
  it("shows what the applicant was asked for, next to the documents", () => {
    renderWith([], {
      required: "ROS registration certificate",
      helpful: "authorization letter from the president",
    });
    expect(screen.getByText("ROS registration certificate")).toBeDefined();
    expect(
      screen.getByText("authorization letter from the president"),
    ).toBeDefined();
  });

  it("leaves out the helpful documents when there are none", () => {
    renderWith([], { required: "MyKad or passport", helpful: null });
    expect(screen.getByText("MyKad or passport")).toBeDefined();
    expect(screen.queryByText("Also Helpful")).toBeNull();
  });
});
