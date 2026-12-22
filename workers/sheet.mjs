// Reads one uploaded spreadsheet in a process of its own, started by src/server/documents/sheets.ts with a
// memory and a time limit. A hostile file can end this process and nothing else.
// The file comes in on stdin, the limits as an argument, and the answer goes out as JSON: { rows } or { refused }.
// Every limit counts what is really there while reading. Sizes and counts the file states about itself are not used.
import { inflateRawSync } from "node:zlib";
import { parse } from "csv-parse/sync";

/** @type {{ rows: number, columns: number, cell: number, text: number, unpacked: number, cells: number }} */
const limits = JSON.parse(process.argv[2]);

class Refused extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const unreadable = () => new Refused("unreadable");

/** Collects cells by their address. Empty cells cost nothing, however far down they claim to be. */
class Sheet {
  rows = [];
  width = 0;
  text = 0;
  cells = 0;
  count() {
    if (++this.cells > limits.cells) throw new Refused("text");
  }
  put(row, column, value) {
    if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return;
    if (row > limits.rows) throw new Refused("rows");
    if (column >= limits.columns) throw new Refused("columns");
    const kept = typeof value === "string" ? value.replaceAll("\u0000", "").slice(0, limits.cell + 1) : value;
    this.text += typeof kept === "string" ? kept.length : 8;
    if (this.text > limits.text) throw new Refused("text");
    (this.rows[row - 1] ??= [])[column] = kept;
    this.width = Math.max(this.width, column + 1);
  }
  all() {
    return Array.from(this.rows, (row) => Array.from({ length: this.width }, (_, i) => row?.[i] ?? null));
  }
}

// ---- The zip

function openZip(bytes) {
  let end = bytes.length - 22;
  const stop = Math.max(0, end - 65_535);
  while (end >= stop && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < stop) throw unreadable();
  const entries = new Map();
  let at = bytes.readUInt32LE(end + 16);
  for (let i = bytes.readUInt16LE(end + 10); i > 0; i--) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw unreadable();
    const nameLength = bytes.readUInt16LE(at + 28);
    entries.set(bytes.toString("utf8", at + 46, at + 46 + nameLength), { method: bytes.readUInt16LE(at + 10), packed: bytes.readUInt32LE(at + 20), at: bytes.readUInt32LE(at + 42) });
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  let left = limits.unpacked;
  return (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.at + 30 > bytes.length || bytes.readUInt32LE(entry.at) !== 0x04034b50) throw unreadable();
    const from = entry.at + 30 + bytes.readUInt16LE(entry.at + 26) + bytes.readUInt16LE(entry.at + 28);
    const packed = bytes.subarray(from, from + entry.packed);
    if (entry.method !== 0 && entry.method !== 8) throw unreadable();
    let data = packed;
    if (entry.method === 8) {
      try {
        data = inflateRawSync(packed, { maxOutputLength: Math.max(1, left) });
      } catch (error) {
        throw error.code === "ERR_BUFFER_TOO_LARGE" ? new Refused("unpacked") : unreadable();
      }
    }
    left -= data.length;
    if (left < 0) throw new Refused("unpacked");
    return data.toString("utf8");
  };
}

// ---- The XML inside

const NAMED = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const decode = (text) => (text.includes("&") ? text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w{2,4}));/gi, (all, hex, decimal, name) => {
  if (name) return NAMED[name] ?? all;
  const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
  return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
}) : text);

/** Walks over the tags once, from start to end. */
function scan(xml, { open = () => {}, close = () => {}, text = () => {} }) {
  let at = 0;
  for (;;) {
    const start = xml.indexOf("<", at);
    if (start < 0) return;
    if (start > at) text(xml.slice(at, start), false);
    const skipTo = (mark, from) => {
      const found = xml.indexOf(mark, from);
      if (found < 0) throw unreadable();
      return found;
    };
    if (xml.startsWith("<!--", start)) {
      at = skipTo("-->", start + 4) + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", start)) {
      const stop = skipTo("]]>", start + 9);
      text(xml.slice(start + 9, stop), true);
      at = stop + 3;
      continue;
    }
    if (xml[start + 1] === "!") throw unreadable(); // no spreadsheet program writes a DOCTYPE
    let stop = start + 1;
    for (let quote = ""; ; stop++) {
      const c = xml[stop];
      if (c === undefined) throw unreadable();
      if (quote) { if (c === quote) quote = ""; } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    at = stop + 1;
    if (xml[start + 1] === "?") continue;
    const closing = xml[start + 1] === "/";
    const alone = xml[stop - 1] === "/";
    const body = xml.slice(start + (closing ? 2 : 1), alone ? stop - 1 : stop);
    const name = /^[^\s]*/.exec(body)[0];
    const local = name.slice(name.indexOf(":") + 1);
    if (!closing) open(local, body);
    if (closing || alone) close(local);
  }
}

const patterns = new Map();
/** One attribute, whatever its prefix: id finds r:id as well. */
function attribute(body, name) {
  let pattern = patterns.get(name);
  if (!pattern) patterns.set(name, (pattern = new RegExp(`\\s(?:[\\w.-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  const found = pattern.exec(body);
  return found ? decode(found[1] ?? found[2]) : undefined;
}

function relations(xml, folder) {
  const found = [];
  if (xml) scan(xml, { open(tag, body) {
    if (tag !== "Relationship") return;
    const target = attribute(body, "Target") ?? "";
    const parts = [];
    for (const part of (target.startsWith("/") ? target.slice(1) : folder + target).split("/")) part === ".." ? parts.pop() : part !== "." && parts.push(part);
    found.push({ id: attribute(body, "Id"), type: (attribute(body, "Type") ?? "").split("/").pop(), path: parts.join("/") });
  } });
  return found;
}

/** Spreadsheet programs stop at 255 characters. Without an end, two million brackets keep the pattern below busy for minutes. */
const LONGEST_FORMAT = 255;

/** Whether a number format shows a day. "d" and "y" are enough, and "m" when it is not minutes. */
function showsDate(id, code) {
  if (code === undefined) return (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58);
  const plain = code.slice(0, LONGEST_FORMAT).replace(/"[^"]*"|\\.|\[[^\]]*\]|_.|\*./g, "").split(";")[0].toLowerCase();
  return !plain.includes("general") && (/[dy]/.test(plain) || (plain.includes("m") && !/[hs]/.test(plain)));
}

function dateStyles(xml) {
  const codes = new Map();
  const dates = [];
  const inside = new Set();
  if (xml) scan(xml, {
    open(tag, body) {
      if (tag === "numFmt" && inside.has("numFmts")) codes.set(Number(attribute(body, "numFmtId")), attribute(body, "formatCode") ?? "");
      else if (tag === "xf" && inside.has("cellXfs")) dates.push(Number(attribute(body, "numFmtId") ?? 0));
      inside.add(tag);
    },
    close: (tag) => inside.delete(tag),
  });
  // Millions of cells can point to one format, so each is looked at once.
  const known = new Map();
  return dates.map((id) => {
    if (!known.has(id)) known.set(id, showsDate(id, codes.get(id)));
    return known.get(id);
  });
}

/** The text of <t> parts. Reading aids for Japanese (<rPh>) are not part of the text. */
function textCollector() {
  let aid = false;
  let on = false;
  return {
    value: "",
    open(tag) { if (tag === "rPh") aid = true; else if (tag === "t") on = !aid; },
    close(tag) { if (tag === "rPh") aid = false; else if (tag === "t") on = false; },
    text(piece, raw) { if (on) this.value += raw ? piece : decode(piece); },
  };
}

function sharedTexts(xml) {
  const texts = [];
  let current = null;
  if (xml) scan(xml, {
    open(tag) { if (tag === "si") current = textCollector(); else current?.open(tag); },
    close(tag) { if (tag === "si" && current) { texts.push(current.value); current = null; } else current?.close(tag); },
    text(piece, raw) { current?.text(piece, raw); },
  });
  return texts;
}

function columnOf(letters) {
  let n = 0;
  for (const c of letters) n = n * 26 + c.charCodeAt(0) - 64;
  return n - 1;
}

function readXlsx(bytes) {
  const unpack = openZip(bytes);
  const main = relations(unpack("_rels/.rels"), "").find((r) => r.type === "officeDocument")?.path ?? "xl/workbook.xml";
  const folder = main.slice(0, main.lastIndexOf("/") + 1);
  const workbook = unpack(main);
  if (!workbook) throw unreadable();
  let first;
  let from1904 = false;
  scan(workbook, { open(tag, body) {
    if (tag === "sheet") first ??= attribute(body, "id") ?? "";
    else if (tag === "workbookPr") from1904 = /^(1|true)$/.test(attribute(body, "date1904") ?? "");
  } });
  const parts = relations(unpack(`${folder}_rels/${main.slice(folder.length)}.rels`), folder);
  const part = (type) => parts.find((r) => r.type === type)?.path ?? "";
  const xml = unpack(parts.find((r) => r.id === first)?.path ?? "");
  if (!xml) throw unreadable();
  const texts = sharedTexts(unpack(part("sharedStrings")));
  const isDate = dateStyles(unpack(part("styles")));

  const valueOf = (cell) => {
    if (cell.type === "inlineStr") return cell.inline.value;
    if (cell.raw === "") return null;
    if (cell.type === "s") return texts[Number(cell.raw)] ?? null;
    if (cell.type === "str" || cell.type === "e") return cell.raw;
    if (cell.type === "b") return cell.raw === "1" ? "yes" : "no";
    if (cell.type === "d") return cell.raw.slice(0, 10);
    const number = Number(cell.raw);
    if (!Number.isFinite(number)) return cell.raw;
    if (!isDate[cell.style] || number < 0 || number > 2_958_465) return number;
    return new Date((from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + Math.floor(number) * 86_400_000).toISOString().slice(0, 10);
  };

  const sheet = new Sheet();
  let row = 0;
  let column = -1;
  let cell = null;
  let inValue = false;
  scan(xml, {
    open(tag, body) {
      if (tag === "row") {
        row = Number(attribute(body, "r") ?? row + 1);
        column = -1;
      } else if (tag === "c") {
        sheet.count();
        const address = /^([A-Z]{1,3})(\d{1,10})$/.exec(attribute(body, "r") ?? "");
        column = address ? columnOf(address[1]) : column + 1;
        if (address) row = Number(address[2]);
        if (!Number.isSafeInteger(row) || row < 1) throw unreadable();
        cell = { type: attribute(body, "t") ?? "n", style: Number(attribute(body, "s") ?? 0), raw: "", inline: textCollector() };
      } else if (tag === "v") inValue = true;
      else cell?.inline.open(tag);
    },
    close(tag) {
      if (tag === "c" && cell) {
        sheet.put(row, column, valueOf(cell));
        cell = null;
      } else if (tag === "v") inValue = false;
      else cell?.inline.close(tag);
    },
    text(piece, raw) {
      if (!cell) return;
      if (inValue) cell.raw += raw ? piece : decode(piece);
      else cell.inline.text(piece, raw);
    },
  });
  return sheet.all();
}

// ---- CSV

function readCsv(bytes) {
  let content;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    content = new TextDecoder("windows-1252").decode(bytes);
  }
  if (content.includes("\u0000")) throw unreadable();
  const head = content.split(/\r?\n/, 10).join("\n");
  const delimiter = [";", "\t", ","].map((d) => ({ d, n: head.split(d).length })).sort((a, b) => b.n - a.n)[0].d;
  const lines = parse(content, { bom: true, delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, to: limits.rows + 20 });
  const sheet = new Sheet();
  lines.forEach((line, r) => line.forEach((value, c) => sheet.put(r + 1, c, value)));
  return sheet.all();
}

let answer;
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  answer = { rows: bytes[0] === 0x50 && bytes[1] === 0x4b ? readXlsx(bytes) : readCsv(bytes) };
} catch (error) {
  answer = { refused: error instanceof Refused ? error.code : "unreadable" };
}
process.stdout.write(JSON.stringify(answer));
