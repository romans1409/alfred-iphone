import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { openDb } from '../src/db.js';
import { readSpreadsheet } from '../src/spreadsheet.js';
import { findDuplicates, groupRows, merchant, readFile, rulesFromHistory, storedCents } from '../src/ui/recognize.js';

/** Zip minimo: alterna file compressi e non, come fanno programmi diversi. */
function zip(files) {
  const locals = [];
  const central = [];
  let at = 0;
  Object.entries(files).forEach(([name, text], n) => {
    const raw = Buffer.from(text);
    const data = n % 2 ? raw : deflateRawSync(raw);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(n % 2 ? 0 : 8, 10); head.writeUInt32LE(crc32(raw), 16);
    head.writeUInt32LE(data.length, 20); head.writeUInt32LE(raw.length, 24); head.writeUInt16LE(name.length, 28); head.writeUInt32LE(at, 42);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26);
    locals.push(local, Buffer.from(name), data);
    central.push(head, Buffer.from(name));
    at += 30 + name.length + data.length;
  });
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
}

const xlsx = (cells) => zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Conti &amp; co" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Categoria</t></si><si><r><t>Caff</t></r><r><t xml:space="preserve">è </t></r></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="[$-410]mmmm\\ yyyy"/><numFmt numFmtId="171" formatCode="#,##0.00 &quot;dovuti&quot;"/></numFmts>'
    + '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${cells}</sheetData></worksheet>`,
});

test('xlsx: testi, date, formule e celle vuote', () => {
  const { sheets: [sheet] } = readSpreadsheet('x.xlsx', xlsx(`<row r="2"><c r="B2" t="s"><v>0</v></c><c r="D2" t="s"><v>1</v></c><c r="E2" t="inlineStr"><is><t>A &lt; B</t></is></c></row>
    <row r="3"><c r="A3" s="1"><v>46296</v></c><c r="B3" s="2"><v>46296</v></c><c r="C3" s="3"><v>46296</v></c><c r="D3"/>
    <c r="E3"><f>20+15.5</f><v>35.5</v></c><c r="F3"><f>SUM(F1:F2)</f><v>7</v></c><c r="G3"><f t="shared" ref="G3:G4" si="0">SUM(A3:C3)</f><v>9</v></c><c r="H3"><f>A1*2</f></c><c r="I3" t="e"><v>#REF!</v></c></row>
    <row r="4"><c r="G4"><f t="shared" si="0"/><v>8</v></c></row>`));
  assert.equal(sheet.name, 'Conti & co');
  assert.deepEqual(sheet.rows, [[], [null, 'Categoria', null, 'Caffè', 'A < B'],
    [{ date: '2026-10-01' }, { date: '2026-10-01' }, 46296, null, { value: 35.5, parts: [20, 15.5] }, { value: 7, calc: true, sum: 'v' }, { value: 9, calc: true, sum: 'h' }, { missing: true }, null],
    [null, null, null, null, null, null, { value: 8, calc: true, sum: 'h' }]]);
});

test('file che non si possono leggere: messaggi chiari', () => {
  assert.throws(() => readSpreadsheet('a.xls', Buffer.from('d0cf11e0a1b11ae1000000', 'hex')), /\.xls/);
  assert.throws(() => readSpreadsheet('a.csv', Buffer.alloc(0)), /vuoto/);
  assert.throws(() => readSpreadsheet('a.xls', Buffer.from('<html><table>')), /Formato non riconosciuto/);
  assert.throws(() => readSpreadsheet('a.zip', zip({ 'ciao.txt': 'ciao' })), /Non è un file Excel/);
  assert.throws(() => readSpreadsheet('a.xlsx', xlsx('').subarray(0, 200)), /danneggiato/);
});

const csv = (name, text, encoding = 'utf8') => readSpreadsheet(name, Buffer.from(text, encoding));
const sheet = (name, rows, file = 'finanze.xlsx') => ({ name: file, sheets: [{ name, rows }] });
const only = (file, wanted) => readFile(file, wanted)[0];
const brief = ({ rows }) => rows.map((r) => [r.date, r.cents, r.label || r.note]);

test('banca: entrate e uscite separate, righe iniziali, saldo e codifica Windows', () => {
  const s = only(csv('movimenti.csv', 'Conto corrente;;;;;\r\nPeriodo;dal 01/10/2026;;;;\r\n\r\nData contabile;Data operazione;Entrate;Uscite;Descrizione;Saldo\r\n'
    + '03/10/2026;01/10/2026;;1.234,56;"PAGAMENTO POS; ESSELUNGA";5.000,00\r\n05/10/2026;05/10/2026;1.700,00;;Stipendio perché sì;6.700,00\r\n;;;;Saldo finale;6.700,00\r\n', 'latin1'));
  assert.equal(s.kind, 'list');
  assert.deepEqual(brief(s), [['2026-10-01', -123456, 'PAGAMENTO POS; ESSELUNGA'], ['2026-10-05', 170000, 'Stipendio perché sì']]);
  assert.equal(s.skipped, 0);
  assert.ok(s.rows.every((r) => r.signed));
});

test('elenco: importo con segno, date americane e virgole inglesi', () => {
  const s = only(csv('export.csv', 'Date,Description,Amount,Balance\n10/01/2026,Coffee,-1.50,100.00\n10/25/2026,Salary,"1,700.00",1800.00\n'));
  assert.deepEqual(brief(s), [['2026-10-01', -150, 'Coffee'], ['2026-10-25', 170000, 'Salary']]);
  // Una carta di credito spesso segna le spese in positivo: l'utente può invertire.
  assert.equal(only(csv('export.csv', 'Date,Description,Amount\n10/25/2026,Coffee,1.50\n10/26/2026,Refund,-1.50\n'), { export: { sign: 'positive' } }).rows[0].cents, -150);
});

test('elenco a mano: data scritta una volta per giorno, totali e righe illeggibili', () => {
  const s = only(sheet('Spese', [['Data', 'Voce', 'Quanto', 'Note'], [{ date: '2026-03-01' }, 'Supermercato', 20.5, null], [null, 'Bar', 1.2, 'caffè'],
    ['boh', 'Bar', 3, null], ['5 mar 2026', 'Affitto', { value: 450, calc: true }, null], [null, 'Totale', { value: 474.7, calc: true, sum: 'v' }, null]]));
  assert.deepEqual(brief(s), [['2026-03-01', 2050, 'Supermercato'], ['2026-03-01', 120, 'Bar'], ['2026-03-05', 45000, 'Affitto']]);
  assert.deepEqual([s.skipped, s.skippedRows, s.sign, s.rows[0].signed], [1, [4], 'category', false]);
});

test('elenco con colonna Entrata/Uscita e un foglio per mese', () => {
  const s = only(sheet('Ottobre', [['Giorno', 'Tipo', 'Descrizione', 'Importo'], [1, 'Entrata', 'Stipendio', 1700], [31, 'Uscita', 'Affitto', 450]], 'Spese 2026.xlsx'));
  assert.deepEqual(brief(s), [['2026-10-01', 170000, 'Stipendio'], ['2026-10-31', -45000, 'Affitto']]);
});

test('griglia: mesi impilati, somme nelle celle, totali e classifica esclusi', () => {
  const days = Array.from({ length: 31 }, (_, i) => i + 1);
  const row = (label, first, total) => [label, first, ...Array(29).fill(null), null, { value: total, calc: true, sum: 'h' }];
  const block = (date, first) => [[{ date }, ...Array(31).fill('L')], ['Categoria', ...days, 'Totale'], row('Entrate', 1700, 1700), row('Bar', first, 3),
    ['Fondo', { value: 1, calc: true, sum: 'v' }], ['SALDO', 1697]];
  const s = only(sheet('Foglio1', [['FINANZE'], ...block('2026-10-01', { value: 3, parts: [5, -2] }), [], ...block('2026-11-01', 3), [], ['Categoria', 'Importo', 'Posto'], ['Bar', 6, 1]]));
  assert.equal(s.kind, 'grid');
  assert.deepEqual(brief(s), [['2026-10-01', 170000, 'Entrate'], ['2026-10-01', 500, 'Bar'], ['2026-10-01', -200, 'Bar'], ['2026-11-01', 170000, 'Entrate'], ['2026-11-01', 300, 'Bar']]);
  assert.deepEqual(s.excluded, ['Fondo', 'SALDO']);
});

test('griglia di mesi: chiede l\'anno se manca e toglie i negativi delle spese', () => {
  const rows = [['', 'Gen', 'Feb', 'Totale'], ['Stipendio', '1.700', '1.700', '3.400'], ['Affitto', '-450,00', '-450,00', '-900,00'], ['Totale', '1.250', '1.250', '2.500']];
  assert.deepEqual([only(sheet('Foglio1', rows)).problem, only(sheet('Foglio1', rows)).rows.length], ['year', 0]);
  const s = only(sheet('Foglio1', rows), { Foglio1: { year: 2025 } });
  assert.deepEqual(brief(s), [['2025-01-01', 170000, 'Stipendio'], ['2025-02-01', 170000, 'Stipendio'], ['2025-01-01', 45000, 'Affitto'], ['2025-02-01', 45000, 'Affitto']]);
  assert.ok(s.rows.every((r) => r.monthly));
  assert.equal(only(sheet('Bilancio 2025', rows)).rows[0].date, '2025-01-01');
});

test('griglia girata: date o giorni in verticale e categorie in orizzontale', () => {
  const dates = only(sheet('Foglio1', [['Data', 'Spesa', 'Benzina', 'Totale'], ['01/10/2026', 20, null, 20], ['02/10/2026', null, 50, 50], ['04/10/2026', 5, null, 5]]));
  assert.deepEqual(brief(dates), [['2026-10-01', 2000, 'Spesa'], ['2026-10-04', 500, 'Spesa'], ['2026-10-02', 5000, 'Benzina']]);
  const days = only(sheet('Ottobre 2026', [['Giorno', 'Spesa', 'Benzina'], ...Array.from({ length: 31 }, (_, i) => [i + 1, i === 30 ? 12 : null, i ? null : 40])]));
  assert.deepEqual(brief(days), [['2026-10-31', 1200, 'Spesa'], ['2026-10-01', 4000, 'Benzina']]);
  const noMonth = only(sheet('Foglio1', [['Giorno', 'Spesa', 'Benzina'], ...Array.from({ length: 31 }, (_, i) => [i + 1, 5, 40])]));
  assert.deepEqual([noMonth.rows.length, noMonth.problem], [0, 'month']);
});

test('riepiloghi: non si contano due volte', () => {
  const calc = (value) => ({ value, calc: true });
  const file = { name: 'x 2026.xlsx', sheets: [
    { name: 'Riepilogo', rows: [['Categoria', 'Ott', 'Nov'], ['Bar', calc(5), calc(6)]] },
    { name: 'Mesi', rows: [['Categoria', 'Ott', 'Nov'], ['Bar', 5, 6]] },
    { name: 'Dettaglio', rows: [['Data', 'Categoria', 'Importo'], [{ date: '2026-10-03' }, 'Bar', 5], [{ date: '2026-11-03' }, 'Bar', 6]] },
    { name: 'Appunti', rows: [['Ricordati di pagare', 12], [null, 'ciao']] },
  ] };
  const read = readFile(file);
  assert.deepEqual(read.map((s) => [s.include, s.rows.length]), [[false, 2], [false, 2], [true, 2], [false, 0]]);
  assert.equal(readFile(file, { Mesi: { include: true } })[1].include, true);
});

const categories = [
  { id: 1, name: 'Entrate', kind: 'entrata' }, { id: 4, name: 'Spesa alimentare', kind: 'spesa' }, { id: 6, name: 'Auto o moto', kind: 'spesa' }, { id: 9, name: 'Uscite e ristoranti', kind: 'spesa' },
];
const bank = (note, cents = -1000, date = '2026-10-05') => ({ date, cents, signed: true, label: '', note, monthly: false });
const named = (label, cents = 1000, date = '2026-10-05') => ({ date, cents, signed: false, label, note: '', monthly: false });

test('categorie: nomi simili, scelte ricordate e negozi in altre città', () => {
  const choices = (rows, rules = new Map()) => Object.fromEntries(groupRows(rows, categories, rules).map((g) => [g.name, [g.choice, Boolean(g.sure)]]));
  assert.deepEqual(choices([named('SPESA ALIMENTARE'), named('Supermercato'), named('Benzina'), named('Boh')]),
    { 'SPESA ALIMENTARE': [4, true], Supermercato: [4, false], Benzina: [6, false], Boh: [null, false] });
  assert.equal(merchant('PAGAMENTO POS 12/10 ESSELUNGA MILANO CARTA *1234'), 'esselunga milano');
  const rules = new Map([['spesa:esselunga milano', 4], ['nome:boh', null]]);
  assert.deepEqual(choices([bank('POS ESSELUNGA MILANO'), bank('POS ESSELUNGA BOLOGNA'), bank('BONIFICO DA ROSSI', 5000), named('Boh')], rules),
    { 'esselunga milano': [4, true], 'esselunga bologna': [4, false], rossi: [1, false], Boh: ['ignora', true] });
  assert.deepEqual([...rulesFromHistory([{ date: '2026-10-02', note: 'Esselunga', kind: 'spesa', categoryId: 4 }, { date: '2026-10-01', note: 'esselunga', kind: 'spesa', categoryId: 9 }])], [['spesa:esselunga', 4]]);
});

test('segno salvato: rimborsi negativi nelle spese', () => {
  assert.deepEqual([storedCents(bank('x', -500), 'spesa'), storedCents(bank('x', 500), 'spesa'), storedCents(bank('x', 500), 'entrata'), storedCents(named('x', 500), 'spesa')], [500, -500, 500, 500]);
});

test('doppioni: uno per movimento, date vicine, mesi già compilati', () => {
  const movement = (id, date, cents, categoryId = 4, kind = 'spesa') => ({ id, date, cents, categoryId, kind, category: 'Spesa alimentare' });
  const row = (r, categoryId = 4, kind = 'spesa') => ({ ...r, categoryId, kind });
  const coffee = [row(named('Bar', 120)), row(named('Bar', 120))];
  assert.equal(findDuplicates(coffee, [movement(1, '2026-10-05', 120)]).size, 1);
  const pos = row(bank('POS', -1000, '2026-10-07'));
  assert.match(findDuplicates([pos], [movement(1, '2026-10-05', 1000)]).get(pos), /05\/10\/2026/);
  assert.equal(findDuplicates([pos], [movement(1, '2026-10-02', 1000)]).size, 0);
  assert.equal(findDuplicates([pos], [movement(1, '2026-10-07', 1000, 1, 'entrata')]).size, 0, 'un\'entrata non è il doppione di una spesa');
  const other = row(named('Bar', 1000, '2026-10-07'), 9);
  assert.equal(findDuplicates([other], [movement(1, '2026-10-05', 1000)]).size, 0, 'categoria diversa e giorno diverso: due spese');
  const month = { ...row(named('Bar', 9999, '2026-10-01')), monthly: true };
  assert.match(findDuplicates([month], [movement(1, '2026-10-20', 5)]).get(month), /Mese/);
});

test('importare: tutto o niente, scelte ricordate, annullabile', () => {
  const db = openDb(':memory:');
  db.add({ date: '2026-10-01', categoryId: 4, cents: 100, note: '' });
  const data = { file: 'storico.xlsx', date: '2026-12-24', accountId: null, created: [{ name: 'Gatto', kind: 'spesa' }],
    rows: [{ date: '2026-10-02', cents: 500, note: 'Crocchette', category: { created: 0 } }, { date: '2026-10-03', cents: -200, note: '', category: 4 }],
    rules: [{ key: 'nome:gatto', category: { created: 0 } }, { key: 'nome:giroconto', category: null }] };
  const count = () => [db.importContext().movements.length, db.categories().length];
  const before = count();
  assert.throws(() => db.importMovements({ ...data, rows: [...data.rows, { date: '2026-02-31', cents: 1, category: 4 }] }), /Data/);
  assert.throws(() => db.importMovements({ ...data, rows: [] }), /nessun movimento/);
  assert.throws(() => db.importMovements({ ...data, created: [{ name: 'Entrate', kind: 'entrata' }] }), /esiste già/);
  assert.deepEqual([count(), db.importContext().imports, db.importContext().rules], [before, [], []]);
  db.importMovements(data);
  const { movements, imports, rules } = db.importContext();
  const cat = db.categories().find((c) => c.name === 'Gatto').id;
  assert.deepEqual(movements.slice(1).map((m) => [m.cents, m.categoryId]), [[500, cat], [-200, 4]]);
  assert.deepEqual(imports.map((i) => ({ ...i })), [{ id: 1, file: 'storico.xlsx', date: '2026-12-24', count: 2 }]);
  assert.deepEqual(rules.map((r) => ({ ...r })), [{ key: 'nome:gatto', categoryId: cat }, { key: 'nome:giroconto', categoryId: null }]);
  db.undoImport(1);
  assert.deepEqual([db.importContext().movements.length, db.importContext().imports.length], [1, 0]);
  db.close();
});
