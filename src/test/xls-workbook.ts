type Cell = string | number | null;

const SECTOR = 512;
const END_OF_CHAIN = 0xfffffffe;
const FAT_SECTOR = 0xfffffffd;
const FREE = 0xffffffff;
const MIN_STREAM = 4096;

function bytes(length: number, fill: (view: DataView) => void): Uint8Array {
  const out = new Uint8Array(length);
  fill(new DataView(out.buffer));
  return out;
}

function join(parts: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts));
}

function record(type: number, data: Uint8Array): Uint8Array {
  const head = bytes(4, (v) => {
    v.setUint16(0, type, true);
    v.setUint16(2, data.length, true);
  });
  return join([head, data]);
}

function bof(kind: number): Uint8Array {
  return record(
    0x809,
    bytes(16, (v) => {
      v.setUint16(0, 0x600, true);
      v.setUint16(2, kind, true);
    }),
  );
}

function sharedStrings(strings: string[], splitAt?: number): Uint8Array {
  const count = bytes(8, (v) => {
    v.setUint32(0, strings.length, true);
    v.setUint32(4, strings.length, true);
  });
  const parts = strings.map((text) => {
    const wide = /[^\x00-\xff]/.test(text);
    const head = bytes(3, (v) => {
      v.setUint16(0, text.length, true);
      v.setUint8(2, wide ? 1 : 0);
    });
    return join([head, Buffer.from(text, wide ? "utf16le" : "latin1")]);
  });
  const all = join([count, ...parts]);
  if (splitAt === undefined) return record(0xfc, all);
  return join([
    record(0xfc, all.slice(0, splitAt)),
    record(0x3c, join([new Uint8Array([0]), all.slice(splitAt)])),
  ]);
}

export function xlsWorkbook(
  rows: Cell[][],
  { splitStringsAt }: { splitStringsAt?: number } = {},
): Uint8Array {
  const strings = [
    ...new Set(rows.flat().filter((c): c is string => typeof c === "string")),
  ];
  const cells = rows.flatMap((row, r) =>
    row.flatMap((cell, c) => {
      if (cell === null) return [];
      const at = (length: number, value: (v: DataView) => void) =>
        bytes(length, (v) => {
          v.setUint16(0, r, true);
          v.setUint16(2, c, true);
          value(v);
        });
      if (typeof cell === "string") {
        return [
          record(
            0xfd,
            at(10, (v) => v.setUint32(6, strings.indexOf(cell), true)),
          ),
        ];
      }
      return Number.isInteger(cell)
        ? [
            record(
              0x27e,
              at(10, (v) => v.setInt32(6, (cell << 2) | 2, true)),
            ),
          ]
        : [
            record(
              0x203,
              at(14, (v) => v.setFloat64(6, cell, true)),
            ),
          ];
    }),
  );
  const eof = record(0x0a, new Uint8Array());
  const stream = join([
    bof(5),
    sharedStrings(strings, splitStringsAt),
    eof,
    bof(0x10),
    ...cells,
    eof,
  ]);

  const size = Math.max(stream.length, MIN_STREAM);
  const streamSectors = Math.ceil(size / SECTOR);
  const body = new Uint8Array(streamSectors * SECTOR);
  body.set(stream);

  const header = bytes(SECTOR, (v) => {
    [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) =>
      v.setUint8(i, b),
    );
    v.setUint16(30, 9, true);
    v.setUint16(32, 6, true);
    v.setUint32(44, 1, true);
    v.setUint32(48, 1, true);
    v.setUint32(56, MIN_STREAM, true);
    v.setUint32(60, END_OF_CHAIN, true);
    v.setUint32(68, END_OF_CHAIN, true);
    for (let i = 0; i < 109; i++) v.setUint32(76 + i * 4, FREE, true);
    v.setUint32(76, 0, true);
  });
  const fat = bytes(SECTOR, (v) => {
    for (let i = 0; i < SECTOR / 4; i++) v.setUint32(i * 4, FREE, true);
    v.setUint32(0, FAT_SECTOR, true);
    v.setUint32(4, END_OF_CHAIN, true);
    for (let i = 0; i < streamSectors; i++) {
      const last = i === streamSectors - 1;
      v.setUint32((i + 2) * 4, last ? END_OF_CHAIN : i + 3, true);
    }
  });
  const directory = bytes(SECTOR, (v) => {
    const name = "Workbook";
    [...name].forEach((ch, i) =>
      v.setUint16(128 + i * 2, ch.charCodeAt(0), true),
    );
    v.setUint16(128 + 64, (name.length + 1) * 2, true);
    v.setUint8(128 + 66, 2);
    v.setUint32(128 + 116, 2, true);
    v.setUint32(128 + 120, size, true);
  });
  return join([header, fat, directory, body]);
}
