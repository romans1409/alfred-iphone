// Ripete le prove dell'archivio e del blocco con lo SQLite e le impronte usati su iPhone al posto di quelli di Node.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { openDb as openOnPc } from '../src/db.js?pc';
import { pack, unpack } from '../src/sync.js';

const phoneFiles = { 'node:sqlite': '../iphone/sqlite.js', './secret.js': '../iphone/secret.js',
  './ui/receipt.js': '../src/ui/receipt.js' };
registerHooks({
  resolve: (specifier, context, next) => (phoneFiles[specifier] ? { url: new URL(phoneFiles[specifier], import.meta.url).href, shortCircuit: true } : next(specifier, context)),
});
for (const name of ['accounts', 'group', 'import', 'lock', 'receipt', 'share', 'sync']) await import(`./${name}.test.js`);

const { openDb: openOnPhone } = await import('../src/db.js');
test('archivio del PC e archivio dell\'iPhone si scambiano i dati nei due versi', async (t) => {
  const pc = openOnPc(':memory:');
  const phone = openOnPhone(':memory:');
  t.after(() => { pc.close(); phone.close(); });
  assert.notEqual(openOnPc, openOnPhone);
  pc.setSetting('tema', 'scuro');
  pc.saveAccount({ name: 'Banca', type: 'corrente', openingCents: -5, openingDate: '2026-12-01' });
  pc.saveRecurring({ name: 'Affitto 🏠', categoryId: 2, accountId: 1, cents: 100, every: 1, nextDate: '2026-12-31', endDate: null });
  pc.add({ date: '2026-12-10', categoryId: 4, cents: -999, note: 'Caffè, perché?' });
  for (const db of [pc, phone]) db.sync.start();
  const key = crypto.getRandomValues(new Uint8Array(32));
  const send = async (from, to, rev) => to.sync.load(await unpack(await pack(from.sync.dump().data, key), key), rev);
  await send(pc, phone, 'a');
  assert.deepEqual(phone.recurring(), pc.recurring().map((r) => ({ ...r })));
  phone.add({ date: '2026-12-11', categoryId: 4, cents: 1, note: 'dal telefono' });
  await send(phone, pc, 'b');
  assert.deepEqual(pc.recent().map((m) => m.note), ['dal telefono', 'Caffè, perché?']);
});

const { readPhoto, straighten } = await import('../iphone/reader.js');
/** Finto Tesseract: ogni lettura è un elenco di righe [testo a sinistra, prezzo a destra], con la foto inclinata di `slope`. */
const engine = (readings, slope = 0) => {
  let turn = -1;
  const box = (text, left, top, flags) => ({ text, flags, rect: { left, top: top + left * slope, right: left + 100, bottom: top + 20 + left * slope } });
  return { loadImage: async () => { turn += 1; }, getTextBoxes: async () => readings[turn].flatMap(([label, price], i) => [box(label, 50, i * 30, 1), ...(price ? [box(price, 900, i * 30, 2)] : [])]) };
};
const draw = () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(200) });
const total = async (readings, slope) => (await readPhoto(engine(readings, slope), draw, '2026-12-26')).cents;

test('lettore iPhone: una foto inclinata non scambia i prezzi tra le righe', async () => {
  const rows = [['PANE', '1,20'], ['LATTE', '1,50'], ['TOTALE', '2,70'], ['IVA', '0,27'], ['PAGATO', '2,70']];
  assert.equal(await total([rows], 0.05), 270);
  assert.equal(await total([rows], -0.05), 270);
  assert.deepEqual(straighten([]), []);
});

test('lettore iPhone: un totale dubbio resta vuoto', async () => {
  const one = [['PANE', '9,05'], ['TOTALE', '9,08']];
  const none = [['PANE', '9,05'], ['TOTALE']];
  assert.equal(await total([one, one, none]), 908, 'due letture uguali');
  assert.equal(await total([one, none, none]), null, 'una sola lettura');
  assert.equal(await total([none, none, none]), null, 'il più alto non è il totale');
  const tie = [['SUBTOTALE', '73,92'], ['TOTALE', '13,92'], ['BANCOMAT', '73,92'], ['PAGATO', '13,92']];
  const good = [['SUBTOTALE', '73,92'], ['TOTALE', '73,92'], ['BANCOMAT', '73,92']];
  assert.equal(await total([tie, good]), 7392, 'a pari merito si rilegge');
});
