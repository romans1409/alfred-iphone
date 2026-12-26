import { inflateRawSync } from 'node:zlib';

// Legge .xlsx e .csv senza librerie esterne: un .xlsx è uno zip che contiene file XML.
// Una cella diventa: null, testo, numero, { date } oppure, se c'è una formula,
// { value, parts, calc, sum } (vedi `formula`). { missing } è una formula mai calcolata.

const MAX_BYTES = 20_000_000;
const MAX_UNZIPPED = 300_000_000;

export function readSpreadsheet(name, bytes) {
  const data = Buffer.from(bytes);
  if (!data.length) throw new Error('Il file è vuoto.');
  if (data.length > MAX_BYTES) throw new Error('Il file è troppo grande: il limite è 20 MB.');
  if (data.readUInt16BE(0) === 0x504b) return { name, sheets: readXlsx(data) };
  if (data.length > 8 && data.readUInt32BE(0) === 0xd0cf11e0) {
    throw new Error('È un vecchio file .xls oppure è protetto da password. Aprilo in Excel e salvalo come .xlsx senza password.');
  }
  const text = decode(data);
  if (/^\s*</.test(text) || text.includes('\0')) throw new Error('Formato non riconosciuto. Aprilo in Excel e salvalo come .xlsx.');
  return { name, sheets: [{ name: name.replace(/\.\w+$/, ''), rows: readCsv(text) }] };
}

/* ---------- CSV ---------- */

function decode(data) {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data); // Molte banche italiane esportano ancora così.
  }
}

function splitCsv(text, separator) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const push = () => { rows.at(-1).push(cell.trim() || null); cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === separator) push();
    else if (c === '\n') { push(); rows.push([]); } else if (c !== '\r') cell += c;
  }
  push();
  return rows;
}

/** Il separatore giusto è quello che dà lo stesso numero di colonne sul maggior numero di righe. */
function readCsv(text) {
  let best = { score: -1 };
  for (const separator of [';', '\t', ',', '|']) {
    const sample = splitCsv(text.slice(0, 20_000), separator).map((row) => row.length).filter((n) => n > 1);
    const counts = new Map();
    for (const n of sample) counts.set(n, (counts.get(n) ?? 0) + 1);
    const score = Math.max(0, ...counts.values());
    if (score > best.score) best = { score, separator };
  }
  return splitCsv(text, best.separator);
}

/* ---------- XLSX ---------- */

function unzip(data) {
  let end = data.length - 22;
  while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Il file è danneggiato.');
  const files = new Map();
  let at = data.readUInt32LE(end + 16);
  for (let n = data.readUInt16LE(end + 10); n > 0; n--) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('Il file è danneggiato.');
    const [nameLength, extra, comment] = [28, 30, 32].map((offset) => data.readUInt16LE(at + offset));
    files.set(data.toString('utf8', at + 46, at + 46 + nameLength), {
      method: data.readUInt16LE(at + 10), size: data.readUInt32LE(at + 20), at: data.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extra + comment;
  }
  return (name) => {
    const file = files.get(name);
    if (!file) return null;
    const start = file.at + 30 + data.readUInt16LE(file.at + 26) + data.readUInt16LE(file.at + 28);
    const raw = data.subarray(start, start + file.size);
    const content = file.method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: MAX_UNZIPPED });
    // Alcuni programmi scrivono <x:row> al posto di <row>.
    return content.toString('utf8').replace(/(<\/?)\w+:(?=\w)/g, '$1');
  };
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plainText = (xml) => xml.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, word) =>
  (word ? ENTITIES[word] ?? all : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec))));
const attribute = (xml, name) => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(xml); return m ? plainText(m[1]) : null; };
const elements = (xml, tag) => [...(xml ?? '').matchAll(new RegExp(`<${tag}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${tag}>)`, 'g'))]
  .map(([, attributes = '', body = '']) => ({ attributes, body }));
const joinText = (xml) => elements(xml.replace(/<rPh[\s\S]*?<\/rPh>/g, ''), 't').map((t) => plainText(t.body)).join('');

const DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58]);
const isDateFormat = (code) => /[dy]|mmm/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\.|_./g, ''));

function serialToDate(serial, from1904) {
  // Per Excel il 29 febbraio 1900 esiste: prima di marzo 1900 le date sarebbero sfasate, ma qui non servono.
  const date = new Date(Date.UTC(1899, 11, 30) + (Math.floor(serial) + (from1904 ? 1462 : 0)) * 86_400_000);
  return Number.isNaN(+date) || serial < 60 ? null : date.toISOString().slice(0, 10);
}

/**
 * Che cosa dice una formula: `parts` sono gli addendi di "=20+15,5"; `calc` se usa altre celle;
 * `sum` se somma più righe ('v') o più colonne ('h'), cioè se è un totale.
 */
function formula(text) {
  const clean = text.replace(/[\s$]/g, '').toUpperCase();
  if (/^\+?-?\d+(\.\d+)?([+-]\d+(\.\d+)?)+$/.test(clean)) return { parts: clean.match(/[+-]?\d+(\.\d+)?/g).map(Number) };
  const range = /^\+?(?:SUM|SUBTOTAL)\((?:\d+,)?([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/.exec(clean);
  if (range) return { calc: true, sum: range[2] !== range[4] ? 'v' : 'h' };
  return /[A-Z]/.test(clean) ? { calc: true } : {};
}

const columnIndex = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function readXlsx(data) {
  const file = unzip(data);
  const workbook = file('xl/workbook.xml');
  if (!workbook) throw new Error('Non è un file Excel.');
  const strings = elements(file('xl/sharedStrings.xml'), 'si').map((si) => joinText(si.body));
  const styles = file('xl/styles.xml') ?? '';
  const custom = new Map(elements(styles, 'numFmt').map(({ attributes }) => [Number(attribute(attributes, 'numFmtId')), attribute(attributes, 'formatCode')]));
  const isDate = elements(elements(styles, 'cellXfs')[0]?.body, 'xf').map(({ attributes }) => {
    const id = Number(attribute(attributes, 'numFmtId'));
    return custom.has(id) ? isDateFormat(custom.get(id)) : DATE_FORMATS.has(id);
  });
  const targets = new Map(elements(file('xl/_rels/workbook.xml.rels'), 'Relationship')
    .map(({ attributes }) => [attribute(attributes, 'Id'), attribute(attributes, 'Target')]));
  const from1904 = /date1904="(1|true)"/.test(workbook);

  return elements(workbook, 'sheet').flatMap(({ attributes }) => {
    const target = targets.get(attribute(attributes, '(?:\\w+:)?id')) ?? '';
    const xml = file(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    return xml?.includes('<sheetData') ? [{ name: attribute(attributes, 'name'), rows: readSheet(xml, { strings, isDate, from1904 }) }] : [];
  });
}

function readSheet(xml, { strings, isDate, from1904 }) {
  const rows = [];
  const shared = new Map();
  for (const row of elements(xml, 'row')) {
    const index = Number(attribute(row.attributes, 'r') ?? rows.length + 1) - 1;
    const cells = [];
    for (const { attributes, body } of elements(row.body, 'c')) {
      const at = attribute(attributes, 'r');
      const column = at ? columnIndex(at.replace(/\d+/, '')) : cells.length;
      const type = attribute(attributes, 't') ?? 'n';
      const [raw] = elements(body, 'v').map((v) => plainText(v.body));
      const [f] = elements(body, 'f');
      let info = null;
      if (f) {
        // Le formule trascinate scrivono il testo solo nella prima cella.
        const id = attribute(f.attributes, 't') === 'shared' ? attribute(f.attributes, 'si') : null;
        info = f.body || id === null ? formula(plainText(f.body)) : shared.get(id) ?? { calc: true };
        if (id !== null && f.body) shared.set(id, info);
      }
      cells[column] = cellValue({ type, raw, info, body, date: isDate[Number(attribute(attributes, 's') ?? 0)] });
    }
    while (rows.length < index) rows.push([]);
    rows[index] = Array.from(cells, (cell) => cell ?? null);
  }
  return rows;

  function cellValue({ type, raw, info, body, date }) {
    if (type === 'inlineStr') return joinText(body).trim() || null;
    if (type === 's') return strings[Number(raw)]?.trim() || null;
    if (type === 'str') return raw?.trim() || null;
    if (type === 'd') return raw ? { date: raw.slice(0, 10) } : null;
    if (type !== 'n') return null; // Vero/falso ed errori come #RIF!
    if (raw === undefined || raw === '') {
      if (info?.parts) return { value: info.parts.reduce((a, b) => a + b, 0), ...info };
      return info ? { missing: true } : null;
    }
    const value = Number(raw);
    if (date) { const day = serialToDate(value, from1904); return day ? { date: day } : null; }
    return info ? { value, ...info } : value;
  }
}
