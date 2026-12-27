export type XlsCell = string | number;
export type XlsRow = (XlsCell | undefined)[];

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const HEADER_BYTES = 512;
const HEADER_FAT_ENTRIES = 109;
const DIRECTORY_ENTRY_BYTES = 128;
const LAST_SECTOR_ID = 0xfffffffa;
const STREAM_ENTRY = 2;
const WORKBOOK_STREAMS = new Set(["Workbook", "Book"]);

const BIFF8 = 0x0600;
const WORKSHEET = 0x0010;
const RECORD = {
  eof: 0x000a,
  continue: 0x003c,
  mulRk: 0x00bd,
  sharedStrings: 0x00fc,
  labelSst: 0x00fd,
  number: 0x0203,
  rk: 0x027e,
  bof: 0x0809,
} as const;

export class XlsFormatError extends Error {
  constructor(message: string) {
    super(`Not a readable .xls workbook: ${message}`);
    this.name = "XlsFormatError";
  }
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

function utf16(bytes: Uint8Array): string {
  return new TextDecoder("utf-16le").decode(bytes);
}

function workbookStream(file: Uint8Array): Uint8Array {
  if (
    file.length < HEADER_BYTES ||
    CFB_SIGNATURE.some((byte, i) => file[i] !== byte)
  ) {
    throw new XlsFormatError("wrong file signature");
  }
  const view = viewOf(file);
  const sectorBytes = 1 << view.getUint16(30, true);
  const sector = (id: number): Uint8Array => {
    const start = (id + 1) * sectorBytes;
    if (start >= file.length) throw new XlsFormatError("sector out of range");
    return file.subarray(start, start + sectorBytes);
  };

  const fatSectors: number[] = [];
  for (let i = 0; i < HEADER_FAT_ENTRIES; i++) {
    fatSectors.push(view.getUint32(76 + i * 4, true));
  }
  let next = view.getUint32(68, true);
  const extraFatSectors = view.getUint32(72, true);
  for (let n = 0; n < extraFatSectors && next < LAST_SECTOR_ID; n++) {
    const entries = viewOf(sector(next));
    const last = sectorBytes / 4 - 1;
    for (let i = 0; i < last; i++) {
      fatSectors.push(entries.getUint32(i * 4, true));
    }
    next = entries.getUint32(last * 4, true);
  }
  const fat = viewOf(
    concat(fatSectors.filter((id) => id < LAST_SECTOR_ID).map(sector)),
  );

  const chain = (first: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    let id = first;
    while (id < LAST_SECTOR_ID) {
      if (parts.length * 4 >= fat.byteLength || id * 4 >= fat.byteLength) {
        throw new XlsFormatError("broken sector chain");
      }
      parts.push(sector(id));
      id = fat.getUint32(id * 4, true);
    }
    return concat(parts);
  };

  const directory = chain(view.getUint32(48, true));
  const entries = viewOf(directory);
  const smallStreamLimit = view.getUint32(56, true);
  for (
    let at = 0;
    at + DIRECTORY_ENTRY_BYTES <= directory.length;
    at += DIRECTORY_ENTRY_BYTES
  ) {
    const nameBytes = entries.getUint16(at + 64, true);
    if (entries.getUint8(at + 66) !== STREAM_ENTRY || nameBytes < 2) continue;
    const name = utf16(directory.subarray(at, at + nameBytes - 2));
    if (!WORKBOOK_STREAMS.has(name)) continue;
    const size = entries.getUint32(at + 120, true);
    if (size < smallStreamLimit) {
      throw new XlsFormatError("workbook is too small to hold a list");
    }
    return chain(entries.getUint32(at + 116, true)).subarray(0, size);
  }
  throw new XlsFormatError("no workbook stream");
}

interface BiffRecord {
  type: number;
  data: Uint8Array;
}

function readRecords(stream: Uint8Array): BiffRecord[] {
  const view = viewOf(stream);
  const records: BiffRecord[] = [];
  let at = 0;
  while (at + 4 <= stream.length) {
    const type = view.getUint16(at, true);
    const end = at + 4 + view.getUint16(at + 2, true);
    if (end > stream.length) throw new XlsFormatError("truncated record");
    records.push({ type, data: stream.subarray(at + 4, end) });
    at = end;
  }
  return records;
}

class SegmentReader {
  private segment = 0;
  private at = 0;

  constructor(private readonly segments: Uint8Array[]) {}

  private current(): Uint8Array {
    while (this.at >= (this.segments[this.segment]?.length ?? Infinity)) {
      this.segment++;
      this.at = 0;
    }
    const bytes = this.segments[this.segment];
    if (!bytes) throw new XlsFormatError("shared strings end early");
    return bytes;
  }

  uint8(): number {
    const bytes = this.current();
    return bytes[this.at++];
  }

  uint16(): number {
    return this.uint8() + this.uint8() * 0x100;
  }

  uint32(): number {
    return this.uint16() + this.uint16() * 0x10000;
  }

  skip(count: number): void {
    let left = count;
    while (left > 0) {
      const step = Math.min(left, this.current().length - this.at);
      this.at += step;
      left -= step;
    }
  }

  characters(count: number, wide: boolean): string {
    let text = "";
    let isWide = wide;
    let left = count;
    while (left > 0) {
      if (this.at >= this.segments[this.segment].length) {
        isWide = (this.uint8() & 1) === 1;
      }
      const bytes = this.current();
      const width = isWide ? 2 : 1;
      const step = Math.min(left, Math.floor((bytes.length - this.at) / width));
      if (step === 0) throw new XlsFormatError("split character");
      const chunk = bytes.subarray(this.at, this.at + step * width);
      text += isWide ? utf16(chunk) : String.fromCharCode(...chunk);
      this.at += step * width;
      left -= step;
    }
    return text;
  }
}

function readSharedStrings(segments: Uint8Array[]): string[] {
  const reader = new SegmentReader(segments);
  reader.skip(4);
  const count = reader.uint32();
  const strings: string[] = [];
  for (let i = 0; i < count; i++) {
    const length = reader.uint16();
    const flags = reader.uint8();
    const formattingRuns = flags & 8 ? reader.uint16() : 0;
    const phoneticBytes = flags & 4 ? reader.uint32() : 0;
    strings.push(reader.characters(length, (flags & 1) === 1));
    reader.skip(formattingRuns * 4 + phoneticBytes);
  }
  return strings;
}

function rkNumber(raw: number): number {
  let value: number;
  if (raw & 2) {
    value = raw >> 2;
  } else {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setInt32(0, raw & ~3);
    value = bits.getFloat64(0);
  }
  return raw & 1 ? value / 100 : value;
}

export function readFirstSheet(file: Uint8Array): XlsRow[] {
  const records = readRecords(workbookStream(file));
  if (
    records[0]?.type !== RECORD.bof ||
    viewOf(records[0].data).getUint16(0, true) !== BIFF8
  ) {
    throw new XlsFormatError("only Excel 97-2003 workbooks are supported");
  }

  const stringsAt = records.findIndex((r) => r.type === RECORD.sharedStrings);
  let strings: string[] = [];
  if (stringsAt !== -1) {
    const segments = [records[stringsAt].data];
    for (let i = stringsAt + 1; records[i]?.type === RECORD.continue; i++) {
      segments.push(records[i].data);
    }
    strings = readSharedStrings(segments);
  }

  const sheetAt = records.findIndex(
    (r) =>
      r.type === RECORD.bof && viewOf(r.data).getUint16(2, true) === WORKSHEET,
  );
  if (sheetAt === -1) throw new XlsFormatError("no worksheet");

  const rows: XlsRow[] = [];
  const put = (row: number, column: number, value: XlsCell | undefined) => {
    (rows[row] ??= [])[column] = value;
  };
  for (let i = sheetAt + 1; i < records.length; i++) {
    const { type, data } = records[i];
    if (type === RECORD.eof) break;
    const cell = viewOf(data);
    if (type === RECORD.labelSst) {
      put(
        cell.getUint16(0, true),
        cell.getUint16(2, true),
        strings[cell.getUint32(6, true)],
      );
    } else if (type === RECORD.number) {
      put(
        cell.getUint16(0, true),
        cell.getUint16(2, true),
        cell.getFloat64(6, true),
      );
    } else if (type === RECORD.rk) {
      put(
        cell.getUint16(0, true),
        cell.getUint16(2, true),
        rkNumber(cell.getInt32(6, true)),
      );
    } else if (type === RECORD.mulRk) {
      const first = cell.getUint16(2, true);
      const count = (data.length - 6) / 6;
      for (let n = 0; n < count; n++) {
        put(
          cell.getUint16(0, true),
          first + n,
          rkNumber(cell.getInt32(6 + n * 6, true)),
        );
      }
    }
  }
  return Array.from(rows, (row) => row ?? []);
}
