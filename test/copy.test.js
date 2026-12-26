import assert from 'node:assert/strict';
import test from 'node:test';
import { createCopies, readCopy } from '../src/copy.js';
import { openDb } from '../src/db.js';

function device(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  return { db, copies: createCopies(() => db) };
}
function fillWithData(db) {
  db.saveAccount({ name: 'Banca', type: 'corrente', openingCents: -5, openingDate: '2026-12-01' });
  db.saveRecurring({ name: 'Affitto 🏠', categoryId: 2, accountId: 1, cents: 100, every: 1, nextDate: '2026-12-31', endDate: null });
  db.add({ date: '2026-12-10', categoryId: 4, accountId: 1, cents: -999, note: 'Caffè, perché?' });
  db.setSetting('pin', 'impronta-segreta');
}

for (const password of ['', 'perché no 🙂']) {
  test(`copia ${password ? 'con' : 'senza'} password: su un altro telefono tornano tutti i dati, non le impostazioni`, async (t) => {
    const old = device(t);
    const fresh = device(t);
    fillWithData(old.db);
    fresh.db.add({ date: '2026-12-20', categoryId: 4, cents: 1, note: 'da sostituire' });
    const bytes = await old.copies.make(password);
    assert.equal(old.copies.state().last, null, 'la copia vale solo quando è uscita dall\'app');
    old.copies.saved();
    assert.ok(old.copies.state().last);

    let found = await fresh.copies.open(bytes);
    if (password) {
      assert.equal(found, null);
      assert.ok(!Buffer.from(bytes).includes(Buffer.from([0x1f, 0x8b, 8])), 'niente di leggibile');
      await assert.rejects(fresh.copies.unlock('sbagliata'), /Password sbagliata/);
      found = await fresh.copies.unlock(password.normalize('NFD'));
    }
    assert.deepEqual([found.copy, found.here], [{ movements: 1, last: '2026-12-10' }, { movements: 1, last: '2026-12-20' }]);
    assert.equal(fresh.db.recent()[0].note, 'da sostituire', 'prima della conferma non cambia niente');
    fresh.copies.restore();
    assert.deepEqual(fresh.db.contents(), old.db.contents());
    assert.equal(fresh.db.getSetting('pin'), undefined);
    assert.equal(fresh.db.lastOperation(), null);
    assert.throws(() => fresh.copies.restore(), /Scegli di nuovo/);
  });
}

test('copia: password corta, file estranei, rovinati o di una versione futura non toccano i dati', async (t) => {
  const { db, copies } = device(t);
  fillWithData(db);
  const before = db.contents();
  await assert.rejects(copies.make('corta'), /almeno 8/);
  const good = await copies.make('');
  for (const bytes of [new Uint8Array(), new TextEncoder().encode('una foto'), good.subarray(0, good.length - 20)]) await assert.rejects(copies.open(bytes), /non è una copia/);
  await assert.rejects(readCopy(new TextEncoder().encode('ALFRED1'), 'qualunque'), /Password sbagliata/);

  const data = await readCopy(good);
  assert.throws(() => db.replace({ ...data, version: data.version + 1 }), /più recente/);
  assert.throws(() => db.replace({ ...data, tables: { ...data.tables, accounts: [] } }), /FOREIGN KEY/);
  assert.deepEqual(db.contents(), before);
});
