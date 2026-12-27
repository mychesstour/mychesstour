import { afterEach, describe, expect, it, vi } from "vitest";
import { xlsWorkbook } from "@/test/xls-workbook";
import {
  MCF_RATING_LIST_URL,
  fetchMcfRatingList,
  parseMcfRatingList,
} from "../mcf";
import { XlsFormatError, readFirstSheet } from "../xls";

const HEADER = ["ID_No", "Name", "Sex", "rtg_nat", "fide_no"];

describe("readFirstSheet", () => {
  it("reads text and number cells, leaving empty ones out", () => {
    const rows = readFirstSheet(
      xlsWorkbook([
        ["a", null, "O’Contoh"],
        [1500, 12.5, "a"],
      ]),
    );
    expect(rows[0][0]).toBe("a");
    expect(rows[0][1]).toBeUndefined();
    expect(rows[0][2]).toBe("O’Contoh");
    expect(rows[1]).toEqual([1500, 12.5, "a"]);
  });

  it("joins a string split across two records", () => {
    const file = xlsWorkbook([["ABCDEFGHIJ"]], { splitStringsAt: 8 + 3 + 4 });
    expect(readFirstSheet(file)).toEqual([["ABCDEFGHIJ"]]);
  });

  it("refuses a page that isn't a workbook", () => {
    const page = new TextEncoder().encode("<html>".padEnd(2000, " "));
    expect(() => readFirstSheet(page)).toThrow(XlsFormatError);
  });

  it("refuses a download that was cut short", () => {
    const rows = Array.from({ length: 600 }, (_, i) => [`Contoh ${i}`, i]);
    const file = xlsWorkbook(rows);
    expect(() => readFirstSheet(file.slice(0, 6000))).toThrow(XlsFormatError);
  });
});

describe("parseMcfRatingList", () => {
  it("finds the columns by name and treats a rating of 0 as unrated", () => {
    const list = parseMcfRatingList(
      xlsWorkbook([
        ["rtg_nat", "Name", "ID_No"],
        [1500, "CONTOH  SATU ", "220300003"],
        [0, "CONTOH DUA", "220300007"],
      ]),
    );
    expect(list).toEqual({
      players: [
        { id: 220300003, name: "CONTOH SATU", rating: 1500 },
        { id: 220300007, name: "CONTOH DUA", rating: null },
      ],
      skipped: 0,
    });
  });

  it("skips rows it can't store and keeps the rest", () => {
    const list = parseMcfRatingList(
      xlsWorkbook([
        HEADER,
        ["ABC", "CONTOH SATU", "M", 1500, null],
        ["9999999999", "CONTOH DUA", "M", 1500, null],
        ["220300001", null, "M", 1500, null],
        ["220300002", "CONTOH TIGA", "M", 99999, null],
        ["220300003", "CONTOH EMPAT", "F", 1600, null],
      ]),
    );
    expect(list.players.map((p) => p.id)).toEqual([220300003]);
    expect(list.skipped).toBe(4);
  });

  it("keeps one row for an ID listed twice", () => {
    const list = parseMcfRatingList(
      xlsWorkbook([
        HEADER,
        ["220300003", "CONTOH SATU", "M", 1500, null],
        ["220300003", "CONTOH SATU", "M", 1510, null],
      ]),
    );
    expect(list.players).toEqual([
      { id: 220300003, name: "CONTOH SATU", rating: 1510 },
    ]);
  });

  it("refuses a list without a column it needs, or without players", () => {
    expect(() =>
      parseMcfRatingList(
        xlsWorkbook([
          ["ID_No", "Name"],
          ["1", "X"],
        ]),
      ),
    ).toThrow("rtg_nat");
    expect(() => parseMcfRatingList(xlsWorkbook([HEADER]))).toThrow(
      "no players",
    );
  });
});

describe("fetchMcfRatingList", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("downloads and parses MCF's list", async () => {
    const file = xlsWorkbook([
      HEADER,
      ["220300003", "CONTOH SATU", "M", 1500, null],
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(Buffer.from(file)));
    vi.stubGlobal("fetch", fetchMock);
    const list = await fetchMcfRatingList();
    expect(fetchMock.mock.calls[0][0]).toBe(MCF_RATING_LIST_URL);
    expect(list.players).toHaveLength(1);
  });

  it("throws when MCF answers with an error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 503 })),
    );
    await expect(fetchMcfRatingList()).rejects.toThrow("HTTP 503");
  });
});
