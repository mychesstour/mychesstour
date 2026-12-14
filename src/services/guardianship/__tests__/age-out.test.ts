import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockFrom, builder, usersResult, mockSend } = vi.hoisted(() => {
  const usersResult: { value: { data: unknown; error: unknown } } = {
    value: { data: [], error: null },
  };
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "in", "delete", "eq"])
    builder[m] = vi.fn(() => builder);
  builder.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(usersResult.value).then(resolve);
  return {
    mockRpc: vi.fn(),
    mockFrom: vi.fn(() => builder),
    builder,
    usersResult,
    mockSend: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc, from: mockFrom },
}));
vi.mock("@/services/email/email", () => ({
  sendGuardianshipAgeOutEmail: mockSend,
}));

import { runGuardianshipAgeOuts } from "../age-out";
import { agedOutResponse } from "../aged-out-response";

const GUARDIAN = {
  id: "g-1",
  email: "gwen@test.local",
  contact_email: null,
  first_name: "Gwen",
  last_name: "Guardian",
};
const CHILD = {
  id: "c-1",
  email: null,
  contact_email: null,
  first_name: "Sara",
  last_name: "Child",
};

function rpcReturns(ended: unknown[], notices: unknown[]) {
  mockRpc.mockImplementation(async (fn: string) =>
    fn === "end_aged_out_minor_guardianships"
      ? { data: ended, error: null }
      : { data: notices, error: null },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  usersResult.value = { data: [GUARDIAN, CHILD], error: null };
  mockSend.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("agedOutResponse", () => {
  it("refuses a change during the grace period", async () => {
    const res = agedOutResponse(
      { first_name: "Sara", basis: "minor", date_of_birth: "2008-11-20" },
      "2026-11-25",
    );
    expect(res?.status).toBe(409);
    const json = await res!.json();
    expect(json.error.code).toBe("AGED_OUT");
    expect(json.error.message).toContain("Sara turned 18");
  });

  it("lets a 17-year-old's guardian and an adult's helper through", () => {
    expect(
      agedOutResponse(
        { first_name: "Sara", basis: "minor", date_of_birth: "2008-12-20" },
        "2026-11-25",
      ),
    ).toBeNull();
    expect(
      agedOutResponse(
        {
          first_name: "Aziz",
          basis: "authorised",
          date_of_birth: "1960-01-01",
        },
        "2026-11-25",
      ),
    ).toBeNull();
  });
});

describe("runGuardianshipAgeOuts", () => {
  it("ends guardianships first, then claims notices, with the shared day counts", async () => {
    rpcReturns([], []);

    expect(await runGuardianshipAgeOuts()).toEqual({
      ended: 0,
      notices: 0,
      emailed: 0,
      failed: 0,
    });
    expect(mockRpc.mock.calls.map(([fn]) => fn)).toEqual([
      "end_aged_out_minor_guardianships",
      "claim_guardianship_age_out_notices",
    ]);
    expect(mockRpc).toHaveBeenCalledWith("end_aged_out_minor_guardianships", {
      p_grace_days: 30,
    });
    expect(mockRpc).toHaveBeenCalledWith("claim_guardianship_age_out_notices", {
      p_notice_days: 30,
      p_grace_days: 30,
    });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("emails the guardian each notice, and the player when they have a contact address", async () => {
    usersResult.value = {
      data: [GUARDIAN, { ...CHILD, contact_email: "sara@test.local" }],
      error: null,
    };
    rpcReturns(
      [
        {
          guardianship_id: "gs-1",
          guardian_user_id: "g-1",
          dependent_player_id: "c-1",
          turns_18_on: "2026-10-01",
        },
      ],
      [
        {
          stage: "upcoming",
          guardianship_id: "gs-2",
          guardian_user_id: "g-1",
          dependent_player_id: "c-1",
          turns_18_on: "2026-12-05",
          access_ends_on: "2027-01-04",
        },
      ],
    );

    const stats = await runGuardianshipAgeOuts();

    expect(stats).toEqual({ ended: 1, notices: 1, emailed: 4, failed: 0 });
    expect(mockSend).toHaveBeenCalledWith(
      "gwen@test.local",
      expect.objectContaining({
        audience: "guardian",
        stage: "ended",
        recipientName: "Gwen",
        playerName: "Sara Child",
        turns18On: "1 Oct 2026",
        accessEndsOn: "31 Oct 2026",
      }),
      "en",
    );
    expect(mockSend).toHaveBeenCalledWith(
      "sara@test.local",
      expect.objectContaining({
        audience: "player",
        stage: "upcoming",
        guardianName: "Gwen Guardian",
      }),
      "en",
    );
  });

  it("counts a failed email without failing the run", async () => {
    rpcReturns(
      [],
      [
        {
          stage: "turned_18",
          guardianship_id: "gs-2",
          guardian_user_id: "g-1",
          dependent_player_id: "c-1",
          turns_18_on: "2026-11-20",
          access_ends_on: "2026-12-20",
        },
      ],
    );
    mockSend.mockRejectedValue(new Error("resend down"));

    expect(await runGuardianshipAgeOuts()).toEqual({
      ended: 0,
      notices: 1,
      emailed: 0,
      failed: 1,
    });
  });

  it("releases the notice of a failed email so the next run sends it again", async () => {
    usersResult.value = {
      data: [GUARDIAN, { ...CHILD, contact_email: "sara@test.local" }],
      error: null,
    };
    rpcReturns(
      [
        {
          guardianship_id: "gs-1",
          guardian_user_id: "g-1",
          dependent_player_id: "c-1",
          turns_18_on: "2026-10-01",
        },
      ],
      [
        {
          stage: "turned_18",
          guardianship_id: "gs-2",
          guardian_user_id: "g-1",
          dependent_player_id: "c-1",
          turns_18_on: "2026-11-20",
          access_ends_on: "2026-12-20",
        },
      ],
    );
    mockSend.mockImplementation(
      async (to: string, params: { stage: string }) => {
        if (to === "sara@test.local" && params.stage === "ended") {
          throw new Error("resend down");
        }
      },
    );

    expect(await runGuardianshipAgeOuts()).toEqual({
      ended: 1,
      notices: 1,
      emailed: 3,
      failed: 1,
    });
    expect(mockFrom).toHaveBeenCalledWith("guardianship_age_out_notices");
    expect(builder.delete).toHaveBeenCalledTimes(1);
    expect(builder.eq).toHaveBeenCalledWith("guardianship_id", "gs-1");
    expect(builder.eq).toHaveBeenCalledWith("stage", "ended");
  });

  it("keeps the notices when every email went out", async () => {
    rpcReturns(
      [],
      [
        {
          stage: "upcoming",
          guardianship_id: "gs-2",
          guardian_user_id: "g-1",
          dependent_player_id: "c-1",
          turns_18_on: "2026-12-05",
          access_ends_on: "2027-01-04",
        },
      ],
    );

    await runGuardianshipAgeOuts();

    expect(builder.delete).not.toHaveBeenCalled();
  });

  it("releases every notice when the people to email can't be loaded", async () => {
    usersResult.value = { data: null, error: { message: "down" } };
    rpcReturns(
      [],
      [
        {
          stage: "upcoming",
          guardianship_id: "gs-2",
          guardian_user_id: "g-1",
          dependent_player_id: "c-1",
          turns_18_on: "2026-12-05",
          access_ends_on: "2027-01-04",
        },
      ],
    );

    expect(await runGuardianshipAgeOuts()).toMatchObject({ failed: 1 });
    expect(mockSend).not.toHaveBeenCalled();
    expect(builder.eq).toHaveBeenCalledWith("guardianship_id", "gs-2");
    expect(builder.eq).toHaveBeenCalledWith("stage", "upcoming");
  });

  it("throws when the database refuses, so the cron reports failure", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(runGuardianshipAgeOuts()).rejects.toThrow(
      "end_aged_out_minor_guardianships failed",
    );
  });
});
