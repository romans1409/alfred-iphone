import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { automaticDir, copyPhotos, listBackups, makeBackup, restoreBackup } from '../src/backup.js';
import { openDb } from '../src/db.js';
import { hashPin, newRecoveryCode, pinChecker, plainCode } from '../src/pin.js';
import { synchronize } from '../src/sync.js';
import { sharedFile } from './shared-file.js';

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'copie'));
  return { file: join(dir, 'finanze.db'), copies: join(dir, 'copie'), dir };
}
const spend = (cents) => ({ date: '2026-12-01', categoryId: 4, cents });

test('copia e ripristino: tornano i dati, restano PIN e impostazioni', (t) => {
  const { file, copies } = folder(t);
  let db = openDb(file);
  db.add(spend(100));
  db.setSetting('pin', 'vecchio');
  db.setSetting('recovery', 'codice');
  makeBackup(db, copies, '2026-12-01');
  const copy = openDb(join(copies, 'finanze-2026-12-01.db'));
  assert.equal(copy.getSetting('pin'), undefined, 'il PIN non va nella copia');
  assert.equal(copy.getSetting('recovery'), undefined, 'nemmeno il codice di recupero');
  copy.close();

  db.add(spend(200));
  db.setSetting('pin', 'nuovo');
  ({ db } = restoreBackup(db, file, copies, '2026-12-01'));
  assert.deepEqual(db.recent().map((m) => m.cents), [100]);
  assert.equal(db.getSetting('pin'), 'nuovo');
  assert.equal(db.getSetting('recovery'), 'codice', 'resta anche il codice di recupero');
  const previous = openDb(file.replace('.db', '-prima-del-ripristino.db'));
  assert.equal(previous.recent().length, 2, 'i dati sostituiti restano recuperabili');
  previous.close();
  db.close();
});

test('una copia danneggiata non tocca i dati', (t) => {
  const { file, copies } = folder(t);
  const db = openDb(file);
  db.add(spend(100));
  writeFileSync(join(copies, 'finanze-2026-12-01.db'), 'non sono un archivio');
  assert.throws(() => restoreBackup(db, file, copies, '2026-12-01'));
  assert.throws(() => restoreBackup(db, file, copies, '../../altro'), /non valida/);
  assert.throws(() => restoreBackup(db, file, copies, '2020-01-01'));
  assert.equal(db.recent().length, 1);
  db.close();
});

test('tiene le ultime 30 copie e ignora gli altri file', (t) => {
  const { file, copies } = folder(t);
  const db = openDb(file);
  writeFileSync(join(copies, 'finanze-mie.db'), 'x');
  for (let d = 1; d <= 30; d++) writeFileSync(join(copies, `finanze-2026-11-${String(d).padStart(2, '0')}.db`), 'x');
  makeBackup(db, copies, '2026-12-01');
  const days = listBackups(copies);
  assert.deepEqual([days.length, days[0], days.at(-1)], [30, '2026-12-01', '2026-11-02']);
  assert.ok(existsSync(join(copies, 'finanze-mie.db')));
  assert.ok(!readdirSync(copies).some((name) => name.endsWith('.tmp')));
  db.close();
});

test('un archivio della versione 1 si aggiorna senza perdere dati e ne resta una copia', (t) => {
  const { file, copies, dir } = folder(t);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, icon TEXT NOT NULL) STRICT;
    CREATE TABLE movements (id INTEGER PRIMARY KEY, date TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id), cents INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '') STRICT;
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    INSERT INTO categories VALUES (4, 'Spesa alimentare', 'spesa', '🛒');
    INSERT INTO movements VALUES (7, '2026-10-01', 4, 849, 'pane');
    PRAGMA user_version = 1;`);
  old.close();
  const db = openDb(file);
  const m = db.movement(7);
  assert.deepEqual([m.cents, m.note, m.account, m.subcategory], [849, 'pane', null, null]);
  db.close();
  assert.ok(existsSync(file.replace('.db', '-versione-1.db')));

  // Ripristinare una copia di una versione precedente la aggiorna, senza lasciare file di passaggio.
  copyFileSync(file.replace('.db', '-versione-1.db'), join(copies, 'finanze-2026-10-02.db'));
  const restored = restoreBackup(openDb(file), file, copies, '2026-10-02').db;
  assert.equal(restored.movement(7).note, 'pane');
  restored.close();
  assert.ok(!readdirSync(dir).some((name) => name.includes('in-arrivo')));
});

test('PIN: verifica, formato e attesa dopo 5 errori', async () => {
  let now = 0;
  const check = pinChecker(() => now);
  const stored = await hashPin('1234');
  assert.ok(!stored.includes('1234'));
  for (let i = 0; i < 4; i++) await assert.rejects(check('0000', stored), /sbagliato/);
  await check('1234', stored); // Il quinto tentativo, giusto, azzera il conto.
  for (let i = 0; i < 5; i++) await assert.rejects(check('0000', stored), /sbagliato/);
  await assert.rejects(check('1234', stored), /Troppi tentativi/);
  now = 30_001;
  await check('1234', stored);
  const together = await Promise.allSettled(Array.from({ length: 9 }, () => check('0000', stored)));
  assert.equal(together.filter((r) => /Troppi/.test(r.reason.message)).length, 4, 'nemmeno insieme si supera il limite');
  for (const bad of ['123', '123456789', 'abcd', '']) await assert.rejects(hashPin(bad), /4 a 8/);
});

test('dalla versione 3: le ricorrenti e i movimenti collegati restano', (t) => {
  const { file } = folder(t);
  openDb(file).close();
  const old = new DatabaseSync(file);
  old.exec(`PRAGMA foreign_keys = OFF; DROP TABLE recurring; DROP TABLE sync_pending; DROP TABLE sync_notes;
    ALTER TABLE movements DROP COLUMN import_id; DROP TABLE imports; DROP TABLE import_rules;
    ALTER TABLE movements DROP COLUMN receipt_id; DROP TABLE receipts;
    CREATE TABLE recurring (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id),
      subcategory_id INTEGER REFERENCES subcategories(id), account_id INTEGER REFERENCES accounts(id), cents INTEGER NOT NULL CHECK (cents > 0),
      every INTEGER NOT NULL CHECK (every IN (1, 2, 3, 6, 12)), day INTEGER NOT NULL, next_date TEXT NOT NULL) STRICT;
    INSERT INTO recurring VALUES (5, 'Affitto', 2, NULL, NULL, 50000, 1, 31, '2027-02-28');
    INSERT INTO movements (date, category_id, cents, recurring_id) VALUES ('2027-01-31', 2, 50000, 5);
    PRAGMA user_version = 3;`);
  old.close();
  const db = openDb(file);
  const [r] = db.recurring();
  assert.deepEqual([r.id, r.name, r.unit, r.every, r.day, r.endDate, r.weekend, r.finished], [5, 'Affitto', 'month', 1, 31, null, '', false]);
  assert.equal(db.history()[0].recurringId, 5);
  db.removeRecurring(5);
  assert.throws(() => db.saveRecurring({ name: 'X', accountId: 98, toAccountId: 99, cents: 1, every: 1, nextDate: '2027-01-01' }), /FOREIGN KEY/, 'i collegamenti sono di nuovo controllati');
  db.close();
});

test('le foto degli scontrini seguono le copie, senza cancellare né sovrascrivere', (t) => {
  const { dir, copies } = folder(t);
  const [photos, saved] = [join(dir, 'scontrini'), join(copies, 'scontrini')];
  copyPhotos(photos, saved);
  assert.ok(!existsSync(saved), 'nessuna foto, nessuna cartella');
  mkdirSync(photos);
  writeFileSync(join(photos, 'a.jpg'), 'a');
  copyPhotos(photos, saved);
  rmSync(join(photos, 'a.jpg'));
  writeFileSync(join(photos, 'b.jpg'), 'b');
  copyPhotos(photos, saved);
  assert.deepEqual(readdirSync(saved).sort(), ['a.jpg', 'b.jpg']);
  copyPhotos(saved, photos);
  assert.deepEqual(readdirSync(photos).sort(), ['a.jpg', 'b.jpg']);
});

test('codice di recupero: casuale, leggibile, accettato anche in minuscolo e senza trattini', async () => {
  const { code, stored } = await newRecoveryCode();
  assert.match(code, /^([2-9A-HJ-NP-Z]{4}-){3}[2-9A-HJ-NP-Z]{4}$/);
  assert.notEqual(code, (await newRecoveryCode()).code);
  assert.ok(!stored.includes(plainCode(code)));
  const check = pinChecker(() => 0, 'Codice sbagliato.');
  await check(plainCode(` ${code.toLowerCase().replaceAll('-', ' ')} `), stored);
  await assert.rejects(check(plainCode(code.slice(0, -1)), stored), /Codice sbagliato/);
});

test('copie e sincronizzazione: niente chiavi nella copia, e dopo un ripristino valgono i dati ripristinati ovunque', async (t) => {
  const { file, copies } = folder(t);
  const key = crypto.getRandomValues(new Uint8Array(32));
  const remote = sharedFile();
  const phone = openDb(':memory:');
  let db = openDb(file);
  db.setSetting('sync.chiave', 'segreto-da-non-copiare');
  db.setSetting('pin', 'impronta-da-non-copiare');
  for (const archive of [db, phone]) {
    archive.sync.start();
    await synchronize(archive, remote, key);
  }
  db.add(spend(100));
  makeBackup(db, copies, '2026-12-01');
  assert.ok(!readFileSync(join(copies, 'finanze-2026-12-01.db')).includes('da-non-copiare'), 'nemmeno nello spazio libero del file');
  assert.equal(db.sync.state().pending, 1, 'la copia non tocca le modifiche da inviare');

  db.add(spend(200));
  await synchronize(db, remote, key);
  phone.add(spend(300));
  await synchronize(phone, remote, key);
  phone.add(spend(400));
  ({ db } = restoreBackup(db, file, copies, '2026-12-01'));
  assert.equal(db.getSetting('sync.chiave'), 'segreto-da-non-copiare');
  await synchronize(db, remote, key);
  await synchronize(phone, remote, key);
  await synchronize(db, remote, key);
  for (const archive of [db, phone]) assert.deepEqual(archive.recent().map((m) => m.cents).sort(), [100, 400], 'tornano i dati della copia, più ciò che il telefono non aveva ancora inviato');
  db.close();
  phone.close();
});

test('copie accese da sole: in Documenti, ma non se è dentro OneDrive', () => {
  assert.equal(automaticDir(join('C:', 'Users', 'anna', 'Documents')), join('C:', 'Users', 'anna', 'Documents', 'Alfred copie'));
  for (const folder of ['C:\\Users\\anna\\OneDrive - Scuola\\Documenti', 'C:\\Users\\anna\\OneDrive\\Documenti', '/Users/anna/Library/CloudStorage/OneDrive-Personale/Documenti']) assert.equal(automaticDir(folder), null, folder);
});
