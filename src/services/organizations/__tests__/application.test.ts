import { describe, expect, it } from "vitest";
import {
  applicationHistory,
  latestApplication,
  toApplicationSummary,
} from "../application";

describe("latestApplication", () => {
  it("picks the highest id, whatever the order", () => {
    expect(latestApplication([{ id: 4 }, { id: 9 }, { id: 2 }])).toEqual({
      id: 9,
    });
  });

  it("is null when there is none", () => {
    expect(latestApplication([])).toBeNull();
    expect(latestApplication(undefined)).toBeNull();
  });
});

const base = {
  submitted_at: "2026-01-01T00:00:00Z",
  entity_type: "company" as const,
  registration_number: "202001234567",
  registered_name: "KL Chess Sdn Bhd",
  past_tournament_refs: null,
};

describe("toApplicationSummary", () => {
  it("shows the latest decision, and a review note only for a rejection", () => {
    expect(
      toApplicationSummary({
        id: "org-1",
        name: "KL Chess",
        created_at: "2025-12-31T00:00:00Z",
        applications: [
          {
            ...base,
            id: 1,
            status: "rejected",
            review_note: "Blurry SSM",
            reviewed_at: "2026-01-02T00:00:00Z",
          },
          {
            ...base,
            id: 2,
            status: "approved",
            review_note: "Looks good",
            reviewed_at: "2026-01-05T00:00:00Z",
          },
        ],
      }),
    ).toEqual({
      id: "org-1",
      name: "KL Chess",
      approval_status: "approved",
      rejection_reason: null,
      created_at: "2025-12-31T00:00:00Z",
      reviewed_at: "2026-01-05T00:00:00Z",
    });
  });
});

describe("applicationHistory", () => {
  it("lists each submission, then its decision, oldest first", () => {
    const lee = { first_name: "Lee", last_name: "Wei Hao" };
    const admin = { first_name: "Admin", last_name: "One" };
    expect(
      applicationHistory([
        {
          id: 6,
          status: "pending",
          review_note: null,
          submitted_at: "2026-01-03T00:00:00Z",
          reviewed_at: null,
          submitter: lee,
          reviewer: null,
        },
        {
          id: 5,
          status: "rejected",
          review_note: "Blurry SSM",
          submitted_at: "2026-01-01T00:00:00Z",
          reviewed_at: "2026-01-02T00:00:00Z",
          submitter: lee,
          reviewer: admin,
        },
      ]).map(({ event, reason, created_at, actor }) => [
        event,
        reason,
        created_at,
        actor,
      ]),
    ).toEqual([
      ["submitted", null, "2026-01-01T00:00:00Z", lee],
      ["rejected", "Blurry SSM", "2026-01-02T00:00:00Z", admin],
      ["resubmitted", null, "2026-01-03T00:00:00Z", lee],
    ]);
  });
});
