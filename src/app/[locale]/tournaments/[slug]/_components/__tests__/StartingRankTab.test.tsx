import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import StartingRankTab from "../StartingRankTab";
import type { StartingRankPlayer } from "../../types";
import { malayTranslator } from "@/test/intl";

// ── Fixtures ─────────────────────────────────────────────────

const samplePlayers: StartingRankPlayer[] = [
  {
    rank: 1,
    player_id: "u1",
    name: "Alice Wong",
    title: "WFM",
    fide_id: 123456,
    fide_rating_verified: true,
    fide_rating: 2100,
    national_rating: null,
    nationality: "MY",
    national_rating_id: 10001,
    gender: "female",
  },
  {
    rank: 2,
    player_id: "u2",
    name: "Bob Lee",
    title: null,
    fide_id: null,
    fide_rating_verified: false,
    fide_rating: null,
    national_rating: 1500,
    nationality: "SG",
    national_rating_id: null,
    gender: "male",
  },
  {
    rank: 3,
    player_id: "u3",
    name: "Carol Chan",
    title: null,
    fide_id: null,
    fide_rating_verified: false,
    fide_rating: null,
    national_rating: null,
    nationality: null,
    national_rating_id: null,
    gender: null,
  },
];

function render(props: {
  startingRank: StartingRankPlayer[] | null;
  canViewStartingRank: boolean;
  tournamentStarted: boolean;
  isAuthenticated: boolean;
  isNationalRated?: boolean;
}): string {
  return renderToStaticMarkup(<StartingRankTab isNationalRated {...props} />);
}

function headersOf(html: string): string[] {
  return [...html.matchAll(/role="columnheader"[^>]*>([^<]*)</g)].map(
    ([, text]) => text,
  );
}

// ── Access control ────────────────────────────────────────────

describe("access control", () => {
  it("shows sign-in message for unauthenticated users who cannot view", () => {
    const html = render({
      startingRank: null,
      canViewStartingRank: false,
      tournamentStarted: false,
      isAuthenticated: false,
    });
    expect(html).toContain("Sign in and register yourself or a dependent");
  });

  it("shows register message for authenticated users who cannot view", () => {
    const html = render({
      startingRank: null,
      canViewStartingRank: false,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("Register yourself or a dependent");
  });

  it("does not show the sign-in message when canViewStartingRank is true", () => {
    const html = render({
      startingRank: [],
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).not.toContain("Sign in and register");
  });

  it("does not show access message when tournament has started regardless of auth", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: true,
      isAuthenticated: false,
    });
    expect(html).not.toContain("Sign in and register");
    expect(html).not.toContain("Register yourself or a dependent");
  });
});

// ── Empty state ───────────────────────────────────────────────

describe("empty state", () => {
  it("shows empty state when authorized but no players registered", () => {
    const html = render({
      startingRank: [],
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("No confirmed registrations yet");
  });

  it("shows empty state when startingRank is null but canViewStartingRank is true", () => {
    const html = render({
      startingRank: null,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("No confirmed registrations yet");
  });
});

// ── Player table ──────────────────────────────────────────────

describe("player table", () => {
  it("renders player names", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("Alice Wong");
    expect(html).toContain("Bob Lee");
    expect(html).toContain("Carol Chan");
  });

  it("links each name to that player's public profile", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: false,
    });
    const links = [
      ...html.matchAll(/<a[^>]*href="([^"]*\/players\/[^"]*)"[^>]*>([^<]*)</g),
    ].map(([, href, name]) => [href, name]);
    expect(links).toEqual([
      ["/players/u1", "Alice Wong"],
      ["/players/u2", "Bob Lee"],
      ["/players/u3", "Carol Chan"],
    ]);
  });

  it("renders rank numbers", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain(">1<");
    expect(html).toContain(">2<");
    expect(html).toContain(">3<");
  });

  it("renders FIDE title badge when present", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("WFM");
  });

  it("renders table header columns", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("Nat.");
    expect(html).toContain("Name");
    expect(html).toContain("FIDE ID");
    expect(html).toContain("NAT ID");
    expect(html).toContain("FIDE RTG");
    expect(html).toContain("NAT RTG");
    expect(html).not.toContain("Gender");
  });

  it("puts each federation's ID before its rating, FIDE first", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(headersOf(html).slice(3)).toEqual([
      "FIDE ID",
      "FIDE RTG",
      "NAT ID",
      "NAT RTG",
    ]);
    const alice = html.split('role="row"')[2];
    expect(alice.indexOf(">123456<")).toBeLessThan(alice.indexOf(">2100<"));
    expect(alice.indexOf(">2100<")).toBeLessThan(alice.indexOf(">10001<"));
  });

  it("leaves national rating IDs and ratings out when the tournament isn't national-rated", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
      isNationalRated: false,
    });
    expect(headersOf(html).slice(3)).toEqual(["FIDE ID", "FIDE RTG"]);
    expect(html).not.toContain("10001");
    expect(html).not.toContain("1500");
    for (const row of html.split('role="row"').slice(2))
      expect(row.split('role="cell"')).toHaveLength(6);
  });

  it("gives every row a cell for each column", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    const rows = html.split('role="row"').slice(1);
    expect(rows).toHaveLength(samplePlayers.length + 1);
    expect(rows[0].split('role="columnheader"')).toHaveLength(8);
    for (const row of rows.slice(1))
      expect(row.split('role="cell"')).toHaveLength(8);
  });

  it("renders FIDE rating value", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("2100");
  });

  it("renders national rating value for player with national_rating", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("1500");
  });

  it("renders dash for player with no ratings", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("—");
  });

  it("renders FIDE ID as a link to ratings.fide.com", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("123456");
    expect(html).toContain("https://ratings.fide.com/profile/123456");
  });

  it("does not render FIDE ID link when FIDE ID is absent", () => {
    const html = render({
      startingRank: [samplePlayers[1]], // Bob Lee has no FIDE ID
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).not.toContain("ratings.fide.com");
    expect(html).not.toContain("123456");
  });

  describe("a player's IDs and ratings", () => {
    function ratingCells(player: Partial<StartingRankPlayer>): string[] {
      const html = render({
        startingRank: [{ ...samplePlayers[2], ...player }],
        canViewStartingRank: true,
        tournamentStarted: false,
        isAuthenticated: true,
      });
      return html
        .split('role="cell"')
        .slice(4, 8)
        .map((cell) => cell.replace(/^[^>]*>/, "").match(/>([^<]+)</)![1]);
    }

    it("shows an unconfirmed FIDE ID without a link, as unrated", () => {
      const player = { fide_id: 654321, fide_rating_verified: false };
      expect(ratingCells(player)).toEqual(["654321", "Unrated", "—", "—"]);
      expect(
        render({
          startingRank: [{ ...samplePlayers[2], ...player }],
          canViewStartingRank: true,
          tournamentStarted: false,
          isAuthenticated: true,
        }),
      ).not.toContain("ratings.fide.com");
    });

    it("shows a national rating ID with no rating as unrated", () => {
      expect(ratingCells({ national_rating_id: 20002 })).toEqual([
        "—",
        "—",
        "20002",
        "Unrated",
      ]);
    });

    it("shows a confirmed FIDE ID with no rating as unrated", () => {
      expect(
        ratingCells({ fide_id: 654321, fide_rating_verified: true }),
      ).toEqual(["654321", "Unrated", "—", "—"]);
    });

    it("says Tiada rating in Malay", () => {
      expect(malayTranslator("StartingRank")("unrated")).toBe("Tiada rating");
    });

    it("leaves everything blank for a player with no ID", () => {
      expect(ratingCells({})).toEqual(["—", "—", "—", "—"]);
    });
  });

  it("renders national rating ID when present", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("10001");
  });

  it("draws the flag as an image with the country's name", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toMatch(/<img[^>]*\/my\.svg/);
    expect(html).toContain('title="Malaysia"');
    expect(html).toContain('<span class="sr-only">Malaysia</span>');
    expect(html).toMatch(/<img[^>]*\/sg\.svg/);
    expect(html).toContain('<span class="sr-only">Singapore</span>');
  });

  it("shows a code it doesn't recognise as text", () => {
    const html = render({
      startingRank: [{ ...samplePlayers[0], nationality: "ZZ" }],
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain(">ZZ</span>");
    expect(html).not.toContain("<img");
  });

  it("shows a dash for a player with no nationality", () => {
    const html = render({
      startingRank: [{ ...samplePlayers[0], nationality: null }],
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain(
      '<div role="cell"><span class="text-text-disabled">—</span>',
    );
    expect(html).not.toContain("<img");
  });

  it("heads the country column Negara in Malay", () => {
    expect(malayTranslator("StartingRank")("nationality")).toBe("Negara");
  });

  it("puts ID and RTG first in the Malay column headings", () => {
    const t = malayTranslator("StartingRank");
    expect(t("fideId")).toBe("ID FIDE");
    expect(t("fideRating")).toBe("RTG FIDE");
    expect(t("nationalRatingId")).toBe("ID NAT");
    expect(t("nationalRating")).toBe("RTG NAT");
  });

  it("renders female gender icon for female players", () => {
    const html = render({
      startingRank: [samplePlayers[0]], // Alice is female
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain('stroke="#ec4899"');
    expect(html).toContain('<span class="sr-only">Female</span>');
  });

  it("renders male gender icon for male players", () => {
    const html = render({
      startingRank: [samplePlayers[1]], // Bob is male
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain('stroke="#3b82f6"');
    expect(html).toContain('<span class="sr-only">Male</span>');
  });

  it("puts the gender icon, then the title, before the name in one cell", () => {
    const html = render({
      startingRank: [samplePlayers[0]],
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    const cell = html.split('role="cell"')[3];
    const order = ["Female</span>", "WFM</span>", "Alice Wong</a>"].map(
      (text) => cell.indexOf(text),
    );
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("shows only the name for a player with no gender or title", () => {
    const html = render({
      startingRank: [samplePlayers[2]],
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    const cell = html.split('role="cell"')[3];
    expect(cell).toContain("Carol Chan");
    expect(cell).not.toContain("<svg");
    expect(cell).not.toContain("—");
  });

  it("shows plural 'players' for multiple players", () => {
    const html = render({
      startingRank: samplePlayers,
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("3 players");
  });

  it("shows singular 'player' for exactly one player", () => {
    const html = render({
      startingRank: [samplePlayers[0]],
      canViewStartingRank: true,
      tournamentStarted: false,
      isAuthenticated: true,
    });
    expect(html).toContain("1 player");
    expect(html).not.toContain("1 players");
  });
});
