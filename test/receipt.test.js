import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { amountsIn, readReceipt, splitReceipt, toRows } from '../src/ui/receipt.js';
import { findDuplicates, findReceiptTwin } from '../src/ui/recognize.js';

const TODAY = '2026-12-24';
/** Una riga per testo, con le parole distanziate come su uno scontrino. */
const paper = (...lines) => lines.flatMap((line, i) => line.split(' ').map((word, n) => [word, n * 100, i * 40, 90, 24]));
const read = (...lines) => readReceipt(paper(...lines), TODAY);

test('scontrino letto davvero da una foto, con gli zeri presi per lettere', () => {
  const words = [["BAR", 480, 233, 48, 21], ["CENTRALE", 547, 233, 133, 21], ["di", 462, 272, 31, 22], ["Rossi", 514, 272, 81, 22], ["Mario", 614, 272, 84, 22], ["Piazza", 377, 312, 99, 22], ["Grande", 495, 312, 101, 22], ["1", 616, 313, 13, 21], ["-", 651, 323, 10, 4], ["Modena", 682, 312, 100, 22], ["2", 241, 353, 14, 21], ["x", 275, 357, 15, 17], ["CAFFE", 309, 353, 82, 21], ["2,40", 853, 353, 66, 26], ["BRIOCHE", 242, 393, 115, 21], ["1,", 854, 393, 26, 25], ["5a", 888, 393, 31, 21], ["TOTALE", 241, 433, 99, 21], ["EURO", 361, 433, 65, 21], ["3,", 854, 433, 26, 26], ["90", 887, 433, 32, 21], ["CONTANTI", 241, 473, 133, 21], ["1a,", 837, 473, 43, 26], ["ea", 887, 473, 32, 21], ["RESTO", 242, 513, 82, 21], ["6,10", 853, 513, 66, 26], ["05/11/26", 462, 552, 134, 24], ["08:12", 615, 553, 82, 21], ["GRAZIE", 410, 593, 100, 21], ["E", 531, 593, 13, 21], ["ARRIVEDERCI", 563, 593, 185, 21]];
  assert.deepEqual(readReceipt(words, TODAY), { cents: 390, date: '2026-11-05', shop: 'Bar Centrale' });
});

test('le parole lette in ordine sparso tornano in riga', () => {
  assert.deepEqual(toRows([['9,73', 800, 103, 60, 24], ['PANE', 40, 60, 60, 24], ['TOTALE', 40, 100, 90, 24], ['2,30', 800, 58, 60, 24]]), ['PANE 2,30', 'TOTALE 9,73']);
});

test('importi: lettere al posto di cifre, migliaia, niente date o quantità', () => {
  assert.deepEqual(amountsIn('PANE 2, 3a'), [230]);
  assert.deepEqual(amountsIn('SCONTO -l,5a'), [-150]);
  assert.deepEqual(amountsIn('TV 1.049,00 € 1068,99'), [104900, 106899]);
  assert.deepEqual(amountsIn('20.11.2026 IVA 22% KG 1,234 alle 17:05'), []);
});

test('totale: non sconti, IVA, subtotale, contante o resto', () => {
  assert.equal(read('COOP', 'SUBTOTALE 30,00', 'TOTALE SCONTI 5,00', 'TOTALE COMPLESSIVO 25,00', 'DI CUI IVA 2,00', 'CONTANTI 50,00', 'RESTO 25,00').cents, 2500);
  assert.equal(read('COOP', 'T0TA1E', '12,50', 'CONTANTI 20,00').cents, 1250);
  assert.equal(read('COOP', 'Pane 2,00', 'Carne 9,00', 'CONTANTI 20,00', 'Pagamento elettronico 11,00').cents, 1100);
  assert.equal(read('COOP', 'Pane 2,00', 'CONTANTI 20,00').cents, 200);
  assert.equal(read('COOP', 'grazie').cents, null);
});

test('data: scarta quelle future e impossibili', () => {
  assert.equal(read('COOP', '31/02/2026', '12-10-26 18:42', 'Buono valido fino al 31/12/2027').date, '2026-10-12');
  assert.equal(read('COOP', 'P.IVA 01.02.12345').date, null);
});

test('negozio: salta le intestazioni di legge e la forma societaria', () => {
  assert.equal(read('DOCUMENTO COMMERCIALE', 'di vendita o prestazione', "L'ERBOLARIO S.r.l.", 'Via Roma 1').shop, "L'Erbolario");
  assert.equal(read('12345', '---').shop, '');
});

test('dividere: il resto alla prima categoria, mai zero o negativo', () => {
  assert.deepEqual(splitReceipt(5000, 4, [{ categoryId: 8, cents: 2000 }]), [{ categoryId: 4, cents: 3000 }, { categoryId: 8, cents: 2000 }]);
  assert.deepEqual(splitReceipt(-500, 4, []), [{ categoryId: 4, cents: -500 }], 'un reso intero va bene');
  assert.throws(() => splitReceipt(5000, 4, [{ categoryId: 8, cents: 5000 }]), /superano/);
  assert.throws(() => splitReceipt(5000, 4, [{ categoryId: 8, cents: -100 }]), /superano/);
});

test('archivio: scontrino diviso, foto in uso e doppione dalla banca', () => {
  const db = openDb(':memory:');
  const part = (categoryId, cents) => ({ date: '2026-10-12', categoryId, cents, note: 'Coop' });
  assert.throws(() => db.addReceipt({ file: 'a.jpg|1', photo: 'x.jpg', movements: [part(4, 3000), part(99, 1)] }), /categoria/);
  assert.deepEqual([db.receiptFiles(), db.recent()], [[], []], 'o tutto o niente');
  db.addReceipt({ file: 'a.jpg|1', photo: 'x.jpg', movements: [part(4, 3000), part(8, 2000)] });
  db.addReceipt({ file: 'b.jpg|2' });
  assert.deepEqual([db.receiptFiles(), db.photos(), db.recent().map((m) => m.photo)], [['a.jpg|1', 'b.jpg|2'], ['x.jpg'], ['x.jpg', 'x.jpg']]);

  const row = { date: '2026-10-14', cents: -5000, signed: true, label: '', note: 'POS COOP', monthly: false, categoryId: 4, kind: 'spesa' };
  assert.match(findDuplicates([row], db.importContext().movements).get(row), /Simile/);
  db.remove(1);
  assert.deepEqual(db.photos(), ['x.jpg'], 'resta finché un movimento la usa');
  db.remove(2);
  assert.deepEqual(db.photos(), []);
  db.close();
});

test('scontrino già aggiunto: azienda, importo e data', () => {
  const db = openDb(':memory:');
  const add = (date, cents, note, categoryId = 4) => db.add({ date, cents, note, categoryId });
  add('2026-12-10', 2350, 'Coop Alleanza 3.0');
  add('2026-12-12', 900, '');
  add('2026-12-20', 1500, 'Farmacia Rossi');
  add('2026-12-10', 7700, 'Coop', 1); // entrata
  db.addReceipt({ file: 'a', photo: 'a.jpg', movements: [{ date: '2026-12-15', cents: 1000, note: 'Esselunga', categoryId: 4 }, { date: '2026-12-15', cents: 500, note: 'Esselunga', categoryId: 10 }] });
  const find = (cents, date, shop) => {
    const found = findReceiptTwin({ cents, date, shop }, db.importContext().movements);
    return found && [found.sure, found.twin.ids ?? found.twin.id, found.reason.split(/[,;]/).at(-1).trim()];
  };
  assert.deepEqual(find(2350, '2026-12-10', 'C0OP'), [true, 1, 'stesso importo e stessa data.']);
  assert.deepEqual(find(2350, '2026-12-10', 'Lidl'), [false, 1, 'ma il nome è diverso o manca.']);
  assert.deepEqual(find(900, '2026-12-12', 'Lidl'), [false, 2, 'ma il nome è diverso o manca.']);
  assert.deepEqual(find(2350, '2026-12-13', 'COOP'), [false, 1, 'ma la data è diversa di pochi giorni.']);
  assert.deepEqual(find(2350, null, 'COOP'), [false, 1, 'sullo scontrino non ho trovato la data.']);
  assert.deepEqual(find(1500, '2026-12-15', 'ESSELUNGA'), [true, [5, 6], 'stesso importo e stessa data.']); // diviso
  assert.equal(find(2350, '2026-12-14', 'COOP'), null); // 4 giorni: un'altra spesa
  assert.equal(find(2351, '2026-12-10', 'COOP'), null);
  assert.equal(find(2350, null, ''), null);
  assert.equal(find(7700, '2026-12-10', 'Coop'), null);
  assert.equal(find(1500, '2026-12-21', 'Farmacia Verdi'), null); // "farmacia" non basta

  // Collegare la foto non crea doppioni, e vale per tutte le parti.
  db.linkReceipt({ file: 'b', photo: 'b.jpg', movementId: 1 });
  db.linkReceipt({ file: 'c', photo: 'c.jpg', movementId: 5 });
  assert.deepEqual(db.month('2026-12').map((m) => [m.id, m.photo]).sort(), [[1, 'b.jpg'], [2, null], [3, null], [4, null], [5, 'c.jpg'], [6, 'c.jpg']]);
  db.undo();
  assert.equal(db.movement(6).photo, 'a.jpg');
  assert.throws(() => db.linkReceipt({ file: 'd', photo: 'd.jpg', movementId: 99 }), /non trovato/);
  db.close();
});
