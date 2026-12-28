import { describe, expect, it, vi } from "vitest";

const { result } = vi.hoisted(() => ({
  result: { data: null as unknown, error: null as unknown },
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: () => ({ select: () => ({ order: async () => result }) }),
  },
}));

import { loadProfileClaims } from "../queue";

const entry = (id: string, start_date: string) => ({
  status: "confirmed",
  tournament: { id, name: `Tournament ${id}`, start_date },
});

describe("loadProfileClaims", () => {
  it("lists the old profile's entries newest first, with the prize won", async () => {
    result.data = [
      {
        id: "claim-1",
        status: "pending",
        created_at: "2026-12-20",
        reviewed_at: null,
        review_note: null,
        claimant: {
          email: "ada@example.com",
          created_at: "2026-12-19",
          deleted_at: null,
          player: {
            first_name: "Ada",
            last_name: "Tan",
            details: { date_of_birth: "1990-01-01" },
          },
        },
        profile: {
          id: "old",
          first_name: "Ada",
          last_name: "Tan",
          created_at: "2020-01-01",
          details: {
            date_of_birth: "1990-01-01",
            id_type: "nric",
            id_last4: "5678",
          },
          guardianships: [{ status: "revoked" }],
          registrations: [entry("a", "2023-01-01"), entry("b", "2024-01-01")],
          prizes: [
            { tournament_id: "a", placement: 2, category: { name: "Open" } },
            { tournament_id: "b", placement: null, category: { name: "Best" } },
          ],
        },
      },
    ];
    const [claim] = await loadProfileClaims();
    expect(claim.claimant).toMatchObject({
      name: "Ada Tan",
      account_closed: false,
    });
    expect(claim.profile.has_guardian).toBe(false);
    expect(
      claim.profile.history.map((h) => [h.tournament_id, h.prize]),
    ).toEqual([
      ["b", "Best"],
      ["a", "Open, place 2"],
    ]);
  });

  it("throws when the claims can't be loaded", async () => {
    result.data = null;
    result.error = { message: "db down" };
    await expect(loadProfileClaims()).rejects.toThrow("db down");
  });
});
