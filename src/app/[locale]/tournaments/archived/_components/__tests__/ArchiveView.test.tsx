// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ArchiveView from "../ArchiveView";
import type {
  ArchiveFilters,
  ArchivePage,
} from "@/lib/tournaments/archive-filters";

const NO_FILTERS: ArchiveFilters = {
  q: "",
  state: "",
  format: "",
  year: null,
  page: 1,
};

function page(overrides: Partial<ArchivePage> = {}): ArchivePage {
  return {
    tournaments: [
      {
        id: "t1",
        slug: "penang-open-2025",
        name: "Penang Open 2025",
        venue: { name: "Dewan", state: "Penang", country: "MY" },
        timezone: "Asia/Kuala_Lumpur",
        start_date: "2025-03-01",
        end_date: "2025-03-02",
        format: { type: "rapid" },
        time_control: {},
        is_fide_rated: false,
        is_national_rated: false,
        organization_name: "Penang Chess Club",
      },
    ],
    total: 1,
    page: 1,
    pageCount: 1,
    ...overrides,
  };
}

describe("ArchiveView", () => {
  afterEach(() => {
    cleanup();
  });

  it("lists archived tournaments linking to their pages", () => {
    render(
      <ArchiveView filters={NO_FILTERS} result={page()} thisYear={2027} />,
    );

    const link = screen.getByRole("link", { name: /Penang Open 2025/ });
    expect(link.getAttribute("href")).toBe("/tournaments/penang-open-2025");
    expect(link.textContent).toContain("by Penang Chess Club");
    expect(link.textContent).toContain("Rapid");
    expect(screen.getByText("1 tournament")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("keeps the filters in a GET form", () => {
    render(
      <ArchiveView
        filters={{ ...NO_FILTERS, q: "penang", year: 2026 }}
        result={page()}
        thisYear={2027}
      />,
    );

    expect(screen.getByRole("search").getAttribute("method")).toBe("get");
    expect(
      (screen.getByLabelText("Tournament or organizer") as HTMLInputElement)
        .value,
    ).toBe("penang");
    expect(
      (screen.getByLabelText("Year ended") as HTMLSelectElement).value,
    ).toBe("2026");
    expect(
      screen.getByRole("link", { name: "Clear filters" }).getAttribute("href"),
    ).toBe("/tournaments/archived");
  });

  it("pages with the filters kept", () => {
    render(
      <ArchiveView
        filters={{ ...NO_FILTERS, state: "Penang", page: 2 }}
        result={page({ total: 60, page: 2, pageCount: 3 })}
        thisYear={2027}
      />,
    );

    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "← Newer" }).getAttribute("href"),
    ).toBe("/tournaments/archived?state=Penang");
    expect(
      screen.getByRole("link", { name: "Older →" }).getAttribute("href"),
    ).toBe("/tournaments/archived?state=Penang&page=3");
  });

  it("says when nothing matches the filters", () => {
    render(
      <ArchiveView
        filters={{ ...NO_FILTERS, format: "blitz" }}
        result={page({ tournaments: [], total: 0 })}
      />,
    );

    expect(
      screen.getByText("No archived tournaments match these filters."),
    ).toBeTruthy();
  });

  it("says when the archive is empty", () => {
    render(
      <ArchiveView
        filters={NO_FILTERS}
        result={page({ tournaments: [], total: 0 })}
      />,
    );

    expect(
      screen.getByText("No tournaments have been archived yet."),
    ).toBeTruthy();
  });

  it("reports a failed search", () => {
    render(<ArchiveView filters={NO_FILTERS} result={null} />);

    expect(screen.getByRole("alert").textContent).toContain(
      "couldn't be loaded",
    );
  });
});
