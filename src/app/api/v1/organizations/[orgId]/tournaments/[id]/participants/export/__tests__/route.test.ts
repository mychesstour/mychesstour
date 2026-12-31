import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { tournamentBuilder, mockFrom, mockAuthorize, mockLoadRoster } =
  vi.hoisted(() => {
    const tournamentBuilder: Record<string, unknown> & {
      result: { data: unknown; error: unknown };
    } = { result: { data: null, error: null } };
    for (const m of ["select", "eq", "single"]) {
      tournamentBuilder[m] = vi.fn(() => tournamentBuilder);
    }
    tournamentBuilder.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(tournamentBuilder.result).then(onfulfilled, onrejected);

    return {
      tournamentBuilder,
      mockFrom: vi.fn(() => tournamentBuilder),
      mockAuthorize: vi.fn(),
      mockLoadRoster: vi.fn(),
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => ({ from: mockFrom })),
}));

vi.mock("../../../_lib/authorize", () => ({
  authorizeTournamentManager: mockAuthorize,
}));

vi.mock("@/services/registrations/roster", () => ({
  loadRoster: mockLoadRoster,
}));

import { GET } from "../route";

const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";

const TOURNAMENT = {
  id: TOUR_ID,
  name: "KL Rapid Open 2026",
  slug: "kl-rapid-open-2026",
  time_control_category: "rapid",
  venue_country: "MY",
  rounds: 7,
  format: "swiss",
  end_date: "2026-11-10",
  timezone: "Asia/Kuala_Lumpur",
};

const ENTRIES = [
  {
    index: 1,
    registration_id: "r1",
    user_id: "u1",
    first_name: "Alice",
    last_name: "Tan, Jr.",
    title: "WFM",
    gender: "female",
    date_of_birth: "2008-03-14",
    nationality: "MY",
    is_oku: true,
    fide_id: 5701234,
    fide_rating_verified: true,
    fide_rating: 1750,
    national_rating_id: 1234,
    national_rating_verified: true,
    national_rating: 1690,
    tier: "standard",
    status: "confirmed",
    charged_back: false,
    registered_at: "2026-11-01T02:30:00+00:00",
  },
  {
    index: 2,
    registration_id: "r2",
    user_id: "u2",
    first_name: "=cmd",
    last_name: "Lim",
    title: null,
    gender: null,
    date_of_birth: null,
    nationality: null,
    is_oku: false,
    fide_id: 35700001,
    fide_rating_verified: false,
    fide_rating: null,
    national_rating_id: 261200098,
    national_rating_verified: false,
    national_rating: null,
    tier: "student_u18",
    status: "pending_payment",
    charged_back: false,
    registered_at: "2026-11-02T16:05:00+00:00",
  },
];

function call() {
  const req = new NextRequest(
    `http://localhost/api/v1/organizations/${ORG_ID}/tournaments/${TOUR_ID}/participants/export`,
  );
  return GET(req, { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) });
}

function sheetRows(workbook: string): string[][] {
  return [...workbook.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map(([, row]) =>
    [...row.matchAll(/<(?:v|t)(?: [^>]*)?>(.*?)<\/(?:v|t)>/g)].map(
      ([, cell]) => cell,
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T23:59:00+08:00"));
  mockAuthorize.mockResolvedValue({ ok: true, userId: "u-admin" });
  tournamentBuilder.result = { data: TOURNAMENT, error: null };
  mockLoadRoster.mockResolvedValue({ ok: true, entries: ENTRIES });
});

afterEach(() => vi.useRealTimers());

describe("GET participants/export", () => {
  it("is refused from the 3rd day after the tournament, without reading the players", async () => {
    vi.setSystemTime(new Date("2026-11-13T00:00:00+08:00"));
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toEqual({
      code: "PARTICIPANT_EXPORT_CLOSED",
      message:
        "The participant list could be exported until 12 Nov 2026. The results are final now.",
    });
    expect(mockLoadRoster).not.toHaveBeenCalled();
  });

  it("goes by the tournament's time zone", async () => {
    vi.setSystemTime(new Date("2026-11-13T00:00:00+08:00"));
    tournamentBuilder.result = {
      data: { ...TOURNAMENT, timezone: "Europe/London" },
      error: null,
    };
    expect((await call()).status).toBe(200);
  });

  it("downloads an Excel workbook, never cached", async () => {
    const res = await call();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="kl-rapid-open-2026-participants.xlsx"',
    );
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("puts the confirmed players on its one sheet, in Swiss-Manager's columns", async () => {
    const workbook = await (await call()).text();
    expect(workbook.match(/<sheet /g)).toHaveLength(1);
    expect(sheetRows(workbook)).toEqual([
      "ID_No Name Sex Fed Clubnumber ClubName Birthday Rtg_Nat Fide_No Rtg_Int Title K Group".split(
        " ",
      ),
      [
        "1234",
        "Tan, Jr., Alice",
        "f",
        "MAS",
        "20080314",
        "1690",
        "5701234",
        "1750",
        "WFM",
        "OKU",
      ],
    ]);
  });

  it("keeps a name that looks like a formula as text", async () => {
    mockLoadRoster.mockResolvedValue({
      ok: true,
      entries: [{ ...ENTRIES[0], last_name: "=cmd" }],
    });
    const workbook = await (await call()).text();
    expect(workbook).toContain(
      't="inlineStr"><is><t xml:space="preserve">=cmd, Alice</t>',
    );
    expect(workbook).not.toContain("<f>");
  });

  it("names the file after the tournament when it has no slug yet", async () => {
    tournamentBuilder.result = {
      data: { ...TOURNAMENT, slug: null, name: "Draft: Kejohanan Catur!" },
      error: null,
    };
    const res = await call();
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="draft-kejohanan-catur-participants.xlsx"',
    );
  });

  it("exports just the header when nobody has registered", async () => {
    mockLoadRoster.mockResolvedValue({ ok: true, entries: [] });
    expect(sheetRows(await (await call()).text())).toHaveLength(1);
  });

  it("rates players by the tournament's format", async () => {
    await call();
    expect(mockLoadRoster).toHaveBeenCalledWith(TOUR_ID, "rapid", "MY");
  });

  it("passes on the manager gate's refusal", async () => {
    mockAuthorize.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "FORBIDDEN", message: "Access denied" } },
        { status: 403 },
      ),
    });

    const res = await call();
    expect(res.status).toBe(403);
    expect(mockAuthorize).toHaveBeenCalledWith(
      ORG_ID,
      TOUR_ID,
      "registration.export",
      "export participants",
    );
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockLoadRoster).not.toHaveBeenCalled();
  });

  it("scopes the tournament to the organization", async () => {
    await call();
    expect(tournamentBuilder.eq).toHaveBeenCalledWith("id", TOUR_ID);
    expect(tournamentBuilder.eq).toHaveBeenCalledWith(
      "organization_id",
      ORG_ID,
    );
  });

  it("returns 404 for a tournament outside the organization", async () => {
    tournamentBuilder.result = {
      data: null,
      error: { code: "PGRST116", message: "no rows" },
    };
    const res = await call();
    expect(res.status).toBe(404);
    expect(mockLoadRoster).not.toHaveBeenCalled();
  });

  it("returns 500 rather than a partial roster when loading fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoadRoster.mockResolvedValue({
      ok: false,
      context: "users",
      error: { message: "db down" },
    });
    const res = await call();
    expect(res.status).toBe(500);
  });
});
