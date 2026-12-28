import { describe, expect, it } from "vitest";
import {
  organizerListQuery,
  pageForOrganizer,
  parseOrganizerListFilters,
  sortForOrganizer,
} from "../organizer-list";

const NOW = new Date("2027-03-10T04:00:00Z");

function row(
  id: string,
  status: "draft" | "published" | "cancelled",
  start_date: string | null = null,
  overrides: object = {},
) {
  return {
    id,
    name: id,
    start_date,
    end_date: start_date,
    timezone: "Asia/Kuala_Lumpur",
    max_participants: null,
    status,
    created_at: "2027-01-01T00:00:00Z",
    ...overrides,
  };
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);
const NO_FILTERS = { q: "", status: "", page: 1 } as const;

describe("sortForOrganizer", () => {
  it("puts ongoing and upcoming tournaments first, then drafts, finished and cancelled ones", () => {
    const sorted = sortForOrganizer(
      [
        row("cancelled", "cancelled", "2027-04-01"),
        row("finished in January", "published", "2027-01-05"),
        row("older draft", "draft"),
        row("next month", "published", "2027-04-20"),
        row("finished in February", "published", "2027-02-05"),
        row("newer draft", "draft", "2027-03-15", {
          created_at: "2027-02-01T00:00:00Z",
        }),
        row("next week", "published", "2027-03-17"),
        row("on now", "published", "2027-03-09", { end_date: "2027-03-10" }),
      ],
      NOW,
    );
    expect(sorted.map(({ id, status }) => [id, status])).toEqual([
      ["on now", "ongoing"],
      ["next week", "published"],
      ["next month", "published"],
      ["newer draft", "draft"],
      ["older draft", "draft"],
      ["finished in February", "completed"],
      ["finished in January", "completed"],
      ["cancelled", "cancelled"],
    ]);
  });

  it("uses today at the venue", () => {
    const lateEvening = new Date("2027-03-10T17:00:00Z");
    const [first] = sortForOrganizer(
      [row("one day", "published", "2027-03-10")],
      lateEvening,
    );
    expect(first.status).toBe("completed");
  });
});

describe("pageForOrganizer", () => {
  const many = sortForOrganizer(
    Array.from({ length: 45 }, (_, i) =>
      row(`Open ${String(i + 1).padStart(2, "0")}`, "draft", null, {
        created_at: new Date(Date.UTC(2027, 0, 45 - i)).toISOString(),
      }),
    ),
    NOW,
  );

  it("reaches every tournament through its pages", () => {
    const pages = [1, 2, 3].map((page) =>
      pageForOrganizer(many, { ...NO_FILTERS, page }),
    );
    expect(pages.map(({ rows }) => rows.length)).toEqual([20, 20, 5]);
    expect(pages.flatMap(({ rows }) => ids(rows))).toEqual(ids(many));
    expect(pages[0]).toMatchObject({ total: 45, page: 1, pageCount: 3 });
  });

  it("shows the last page for a page past the end", () => {
    expect(pageForOrganizer(many, { ...NO_FILTERS, page: 99 })).toMatchObject({
      page: 3,
      pageCount: 3,
    });
  });

  it("filters by name and by status", () => {
    const mixed = sortForOrganizer(
      [
        row("KL Open", "published", "2027-04-01"),
        row("KL Rapid", "draft"),
        row("Ipoh Open", "published", "2027-01-01"),
      ],
      NOW,
    );
    const find = (q: string, status: "" | "draft" | "completed" = "") =>
      ids(pageForOrganizer(mixed, { q, status, page: 1 }).rows);
    expect(find("open")).toEqual(["KL Open", "Ipoh Open"]);
    expect(find("kl", "draft")).toEqual(["KL Rapid"]);
    expect(find("", "completed")).toEqual(["Ipoh Open"]);
    expect(pageForOrganizer(mixed, { ...NO_FILTERS, q: "%" })).toMatchObject({
      total: 0,
      page: 1,
      pageCount: 1,
    });
  });
});

describe("list filters in the address", () => {
  it("ignores values it doesn't know", () => {
    expect(
      parseOrganizerListFilters({ q: "  kl ", status: "paid", page: "-2" }),
    ).toEqual({ q: "kl", status: "", page: 1 });
  });

  it("reads back what it writes", () => {
    const filters = { q: "KL & Ipoh", status: "draft", page: 2 } as const;
    const query = organizerListQuery(filters);
    expect(parseOrganizerListFilters(new URLSearchParams(query))).toEqual(
      filters,
    );
    expect(organizerListQuery(NO_FILTERS)).toBe("");
  });
});
