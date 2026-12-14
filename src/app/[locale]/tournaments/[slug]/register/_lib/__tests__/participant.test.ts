import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockListDependents, mockGetDependent } = vi.hoisted(() => ({
  mockListDependents: vi.fn(),
  mockGetDependent: vi.fn(),
}));

vi.mock("@/services/guardianship/dependents", () => ({
  listDependents: mockListDependents,
  getDependent: mockGetDependent,
}));

import {
  loadRegisterParticipants,
  resolveReturnParticipant,
} from "../participant";
import { playerIdFor } from "@/test/identity";

const SELF = playerIdFor("u1");

const AINA = {
  id: "dep-1",
  first_name: "Aina",
  last_name: "Rahman",
  basis: "minor",
  date_of_birth: "2012-05-01",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockListDependents.mockResolvedValue({ ok: true, data: [AINA] });
  mockGetDependent.mockResolvedValue({ ok: true, data: AINA });
});

describe("loadRegisterParticipants", () => {
  it("offers yourself first, then each active dependent", async () => {
    const choice = await loadRegisterParticipants("u1", undefined);
    expect(choice).toEqual({
      ok: true,
      participants: [
        { id: SELF, firstName: "You", name: "Myself", isSelf: true },
        { id: "dep-1", firstName: "Aina", name: "Aina Rahman", isSelf: false },
      ],
      options: [
        { id: SELF, name: "Myself", isSelf: true, disabled: false },
        { id: "dep-1", name: "Aina Rahman", isSelf: false, disabled: false },
      ],
      selected: { id: SELF, firstName: "You", name: "Myself", isSelf: true },
    });
    expect(mockListDependents).toHaveBeenCalledWith("u1");
  });

  it("selects the requested dependent", async () => {
    const choice = await loadRegisterParticipants("u1", "dep-1");
    expect(choice.ok && choice.selected?.id).toBe("dep-1");
  });

  it("selects nobody for a player the caller doesn't look after", async () => {
    const choice = await loadRegisterParticipants("u1", "stranger");
    expect(choice.ok && choice.selected).toBeNull();
  });

  it("leaves out a minor who has turned 18, as their guardian can no longer register them", async () => {
    mockListDependents.mockResolvedValue({
      ok: true,
      data: [AINA, { ...AINA, id: "dep-2", date_of_birth: "2008-11-20" }],
    });
    const choice = await loadRegisterParticipants("u1", "dep-2", "2026-11-25");
    expect(choice.ok && choice.participants.map((p) => p.id)).toEqual([
      SELF,
      "dep-1",
    ]);
    expect(choice.ok && choice.selected).toBeNull();
  });

  it("still shows a minor who has turned 18 in the picker, disabled", async () => {
    mockListDependents.mockResolvedValue({
      ok: true,
      data: [AINA, { ...AINA, id: "dep-2", date_of_birth: "2008-11-26" }],
    });
    const choice = await loadRegisterParticipants(
      "u1",
      undefined,
      "2026-11-26",
    );
    expect(choice.ok && choice.options.map((o) => [o.id, o.disabled])).toEqual([
      [SELF, false],
      ["dep-1", false],
      ["dep-2", true],
    ]);
    expect(choice.ok && choice.options[2].name).toMatch(
      /^Aina Rahman \(born .*2008\)$/,
    );
  });

  it("tells dependents who share a name apart by date of birth", async () => {
    mockListDependents.mockResolvedValue({
      ok: true,
      data: [
        { ...AINA, id: "dep-1", date_of_birth: "2012-05-01" },
        {
          ...AINA,
          id: "dep-2",
          first_name: "aina ",
          last_name: "RAHMAN",
          date_of_birth: "2015-03-09",
        },
        {
          ...AINA,
          id: "dep-3",
          first_name: "Siti",
          date_of_birth: "2013-01-01",
        },
      ],
    });
    const choice = await loadRegisterParticipants(
      "u1",
      undefined,
      "2026-11-26",
    );
    expect(choice.ok && choice.participants.map((p) => p.id)).toEqual([
      SELF,
      "dep-1",
      "dep-2",
      "dep-3",
    ]);
    const names = choice.ok ? choice.options.map((o) => o.name) : [];
    expect(names[1]).toMatch(/^Aina Rahman \(born .*2012\)$/);
    expect(names[2]).toMatch(/\(born .*2015\)$/);
    expect(names[1]).not.toBe(names[2]);
    expect(names[3]).toBe("Siti Rahman");
  });

  it("names same-named players apart on the checkout form too (#862)", async () => {
    mockListDependents.mockResolvedValue({
      ok: true,
      data: [
        { ...AINA, id: "dep-1", date_of_birth: "2012-05-01" },
        { ...AINA, id: "dep-2", date_of_birth: "2015-03-09" },
      ],
    });
    const choice = await loadRegisterParticipants(
      "u1",
      undefined,
      "2026-11-26",
    );
    const players = choice.ok ? choice.participants.slice(1) : [];
    expect(players.map((p) => p.name)).toEqual([
      "Aina Rahman (born 1 May 2012)",
      "Aina Rahman (born 9 Mar 2015)",
    ]);
    expect(players.map((p) => p.firstName)).toEqual(["Aina", "Aina"]);
  });

  it("reports a failed lookup", async () => {
    mockListDependents.mockResolvedValue({ ok: false, error: "boom" });
    expect(await loadRegisterParticipants("u1", undefined)).toEqual({
      ok: false,
      error: "boom",
    });
  });
});

describe("resolveReturnParticipant", () => {
  it("is yourself without a request", async () => {
    expect((await resolveReturnParticipant("u1", undefined))?.isSelf).toBe(
      true,
    );
    expect(mockGetDependent).not.toHaveBeenCalled();
  });

  it("is the dependent the caller looks after", async () => {
    const p = await resolveReturnParticipant("u1", "dep-1");
    expect(p).toEqual({
      id: "dep-1",
      firstName: "Aina",
      name: "Aina Rahman",
      isSelf: false,
    });
    expect(mockGetDependent).toHaveBeenCalledWith("u1", "dep-1");
  });

  it("falls back to yourself for anyone else", async () => {
    mockGetDependent.mockResolvedValue({ ok: true, data: null });
    const p = await resolveReturnParticipant("u1", "stranger");
    expect(p?.id).toBe(SELF);
    expect(p?.isSelf).toBe(true);
  });
});
