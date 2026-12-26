import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.js';
import { plannedByCategory, toCsv } from '../src/ui/calc.js';

const today = '2026-12-24';
const account = (db, name, openingCents = 0, openingDate = '2026-12-01') => db.saveAccount({ name, type: 'corrente', openingCents, openingDate });
const balances = (db) => db.accounts(today).map((a) => [a.name, a.balance]);
const total = (db) => db.accounts(today).reduce((sum, a) => sum + a.balance, 0);
/** Tutto ciò che le azioni di gruppo possono cambiare. */
const snapshot = (db) => JSON.stringify([db.accounts(today), db.transfers(), db.recurring(), db.year(2026), db.year(2027), db.history()]);
/** Esegue, restituisce il risultato della verifica e controlla che Annulla riporti tutto com'era. */
function undone(db, args, verify) {
  const before = snapshot(db);
  const count = db.group(...args);
  verify(count);
  assert.notEqual(snapshot(db), before);
  db.undo();
  assert.equal(snapshot(db), before);
  assert.equal(db.check(), true);
}

test('storico: copiare, spostare ed eliminare più movimenti', () => {
  const db = openDb(':memory:');
  account(db, 'Banca');
  account(db, 'Contanti');
  db.saveSubcategory({ categoryId: 4, name: 'Mercato' });
  db.add({ date: '2026-12-31', categoryId: 4, subcategoryId: 1, cents: 100, accountId: 1, note: 'pane' });
  db.add({ date: '2026-12-05', categoryId: 8, cents: 200, accountId: 2 });
  db.add({ date: '2026-12-06', categoryId: 16, cents: 300 }); // risparmio
  db.add({ date: '2026-12-07', categoryId: 1, cents: 400, accountId: 1 }); // entrata

  undone(db, ['copyMovements', [1, 2], { month: '2027-02' }], (n) => {
    assert.equal(n, 2);
    assert.deepEqual(db.month('2027-02').map((m) => [m.date, m.cents, m.subcategory, m.accountId, m.note]),
      [['2027-02-28', 100, 'Mercato', 1, 'pane'], ['2027-02-05', 200, null, 2, '']]);
    assert.equal(db.month('2026-12').length, 4);
  });
  // Chi è già a destinazione, e il risparmio che non ha un conto, non si duplicano.
  undone(db, ['copyMovements', [1, 2, 3], { accountId: 2 }], (n) => {
    assert.equal(n, 1);
    assert.equal(db.month('2026-12').length, 5);
  });
  undone(db, ['moveMovements', [1, 2], { categoryId: 5, date: '2026-11-03', accountId: null }], () =>
    assert.deepEqual(db.month('2026-11').map((m) => [m.id, m.categoryId, m.subcategoryId, m.accountId]), [[2, 5, null, null], [1, 5, null, null]]));
  undone(db, ['removeMovements', [1, 3]], () => assert.deepEqual(db.month('2026-12').map((m) => m.id), [4, 2]));

  const before = snapshot(db);
  assert.throws(() => db.group('moveMovements', [1, 4], { categoryId: 5 }), /stesso tipo/); // il primo riuscirebbe: deve tornare indietro
  assert.throws(() => db.group('moveMovements', [1], { accountId: 1 }), /già lì/);
  assert.throws(() => db.group('moveMovements', [1, 99], { date: '2026-12-01' }), /non trovato/);
  assert.throws(() => db.group('moveMovements', [1], { month: '2026-13' }), /Data/);
  assert.throws(() => db.group('constructor', [1]), /Scegli/);
  assert.equal(snapshot(db), before);
  db.close();
});

test('annulla riporta indietro l\'ultima operazione, di qualunque tipo', () => {
  const db = openDb(':memory:');
  const all = () => JSON.stringify([snapshot(db), db.categories(), db.goals(), db.importContext(), db.receiptFiles()]);
  assert.throws(() => db.undo(), /annullare/);
  account(db, 'Banca', 1000);
  db.add({ date: today, categoryId: 4, cents: 100, accountId: 1 });
  db.saveGoal({ name: 'Vacanza', target: 1000, dueDate: '2027-06-01' });
  db.saveRecurring({ name: 'Affitto', categoryId: 2, cents: 500, every: 1, nextDate: today });
  const item = { date: today, categoryId: 4, cents: 5 };
  for (const [name, ...args] of [
    ['saveCategory', { id: 4, name: 'Cibo', icon: '🍞', color: '#000000' }], ['archiveCategory', 4, true], ['saveBudget', { id: 4, cents: 100 }],
    ['saveSubcategory', { categoryId: 4, name: 'Mercato' }], ['saveAccount', { name: 'Altro', type: 'contanti', openingCents: 0, openingDate: today }],
    ['removeAccount', 1], ['registerRecurring', { id: 1, date: today, cents: 500 }], ['skipRecurring', 1], ['removeRecurring', 1], ['archiveGoal', 1, true],
    ['importMovements', { file: 'x', date: today, accountId: null, created: [{ name: 'Nuova', kind: 'spesa' }], rows: [{ ...item, category: { created: 0 } }], rules: [{ key: 'k', category: 4 }] }],
    ['addReceipt', { file: 'f', photo: 'p.jpg', movements: [item] }], ['add', item], ['update', 1, item], ['remove', 1], ['group', 'removeMovements', [1], {}],
  ]) {
    const before = all();
    db[name](...args);
    assert.notEqual(all(), before, name);
    db.undo();
    assert.equal(all(), before, name);
    assert.equal(db.lastOperation(), null);
  }

  // Un tentativo fallito e un'impostazione non tolgono Annulla; un'operazione nuova prende il posto della precedente.
  db.remove(1);
  const last = db.lastOperation();
  assert.throws(() => db.group('moveMovements', [99], { categoryId: 5 }));
  assert.throws(() => db.add({ ...item, cents: 0 }));
  db.setSetting('theme', 'dark');
  assert.equal(db.lastOperation(), last);
  db.undo();
  assert.equal(db.month('2026-12').length, 1);
  db.remove(1);
  db.add(item);
  assert.ok(db.lastOperation() > last);
  db.undo();
  assert.equal(db.month('2026-12').length, 0);
  db.close();
});

test('obiettivi e risparmi: azzerare, eliminare, spostare, duplicare', () => {
  const db = openDb(':memory:');
  for (const name of ['Vacanza', 'Auto']) db.saveGoal({ name, target: 100000, dueDate: '2027-06-01' });
  for (const [goalId, cents] of [[1, 300], [1, -50], [2, 700], [null, 40]]) db.add({ date: today, categoryId: 16, goalId, cents });
  db.add({ date: today, categoryId: 4, cents: 999 });
  const saved = () => db.goals().map((g) => [g.name, g.saved]);
  const undoneGoals = (args, verify) => { const before = JSON.stringify([db.goals(), db.savings()]); db.group(...args); verify(); db.undo(); assert.equal(JSON.stringify([db.goals(), db.savings()]), before); };

  undoneGoals(['clearGoals', [1], {}], () => assert.deepEqual([saved(), db.savings().length], [[['Vacanza', 0], ['Auto', 700]], 2]));
  undoneGoals(['removeGoals', [1], { savings: false }], () => assert.deepEqual([saved(), db.savings().map((m) => m.goalId)], [[['Auto', 700]], [null, 2, null, null]]));
  undoneGoals(['removeGoals', [1, 2], { savings: true }], () => assert.deepEqual([db.goals(), db.savings().map((m) => m.cents), db.month('2026-12').length], [[], [40], 2]));
  undoneGoals(['moveSavings', [1, 4], { goalId: 2 }], () => assert.deepEqual(saved(), [['Vacanza', -50], ['Auto', 1040]]));
  undoneGoals(['moveSavings', [1, 2], { goalId: null }], () => assert.deepEqual(saved(), [['Vacanza', 0], ['Auto', 700]]));
  undoneGoals(['duplicateGoals', [1], {}], () => assert.deepEqual(saved()[2], ['Vacanza (copia)', 0]));
  undoneGoals(['archiveGoals', [1, 2], { archived: true }], () => assert.ok(db.goals().every((item) => item.archived)));
  db.close();
});

test('storico: rendere ricorrente parte dopo oggi e collega il movimento', () => {
  const db = openDb(':memory:');
  db.add({ date: '2026-08-31', categoryId: 2, cents: 50000, note: 'Affitto' });
  db.add({ date: today, categoryId: 7, cents: 999 });
  db.add({ date: today, categoryId: 4, cents: -100 });
  undone(db, ['repeatMovements', [1, 2], { today }], () => {
    assert.deepEqual(db.recurring().map((r) => [r.name, r.cents, r.unit, r.every, r.day, r.nextDate]),
      [['Affitto', 50000, 'month', 1, 31, '2026-12-31'], ['Telefono e abbonamenti', 999, 'month', 1, 24, '2027-01-24']]);
    assert.deepEqual(db.history().map((m) => m.recurringId), [1, 2, null]);
    assert.throws(() => db.group('repeatMovements', [1], { today }), /fa già parte/);
  });
  assert.throws(() => db.group('repeatMovements', [3], { today }), /rimborsi/);
  db.close();
});

test('ricorrenti: registrare, saltare, cambiare, duplicare, mettere in pausa ed eliminare', () => {
  const db = openDb(':memory:');
  account(db, 'Banca', 100000);
  account(db, 'PayPal');
  const base = { every: 1, nextDate: '2026-10-10' };
  db.saveRecurring({ ...base, name: 'Affitto', categoryId: 2, cents: 500, accountId: 1 });
  db.saveRecurring({ ...base, name: 'Palestra', categoryId: 11, cents: 30 });
  db.saveRecurring({ ...base, name: 'Ricarica', cents: 20, accountId: 1, toAccountId: 2 });
  db.saveRecurring({ ...base, name: 'Finita', categoryId: 2, cents: 1, endDate: '2026-10-10' });
  db.skipRecurring(4);
  const item = (id) => db.recurring().find((r) => r.id === id);

  undone(db, ['registerRecurring', [1, 2, 3], { accountId: 2 }], () => {
    assert.deepEqual(db.month('2026-10').map((m) => [m.date, m.note, m.accountId]).sort(), [['2026-10-10', 'Affitto', 1], ['2026-10-10', 'Palestra', 2]]);
    assert.equal(db.transfers().length, 1);
    assert.deepEqual([1, 2, 3].map((id) => item(id).nextDate), Array(3).fill('2026-11-10'));
  });
  undone(db, ['skipRecurring', [1, 2]], () => assert.equal(item(2).nextDate, '2026-11-10'));
  assert.throws(() => db.group('skipRecurring', [1, 4]), /"Finita"/);
  undone(db, ['changeRecurring', [1, 2], { accountId: 2, categoryId: 3 }], () =>
    assert.deepEqual([1, 2].map((id) => [item(id).accountId, item(id).categoryId, item(id).nextDate]), Array(2).fill([2, 3, '2026-10-10'])));
  assert.throws(() => db.group('changeRecurring', [1, 3], { accountId: 2 }), /trasferimenti/);
  undone(db, ['duplicateRecurring', [3, 4]], () => assert.deepEqual([item(5).name, item(5).toAccountId, item(6).finished], ['Ricarica (copia)', 2, true]));
  undone(db, ['removeRecurring', [1, 3]], () => assert.equal(db.recurring().length, 2));

  assert.equal(plannedByCategory(db.recurring(), '2026-12', '2026-12').get('2026-12', 11), 90);
  db.group('pauseRecurring', [2], { paused: true, today });
  assert.equal(plannedByCategory(db.recurring(), '2026-12', '2026-12').get('2026-12', 11), 0);
  assert.throws(() => db.group('registerRecurring', [2], {}), /in pausa/);
  db.group('pauseRecurring', [2], { paused: false, today });
  assert.deepEqual([item(2).paused, item(2).nextDate], [0, '2027-01-10']); // niente arretrati
  db.close();
});

test('conti: unire, separare, azzerare e duplicare lasciano giusti i saldi di oggi', () => {
  const db = openDb(':memory:');
  account(db, 'Banca', 100000);
  account(db, 'Vecchia', 50000, '2026-12-10');
  account(db, 'Carta', 0);
  for (const [accountId, date, categoryId, cents] of [[1, '2026-12-05', 4, 1000], [1, '2026-12-20', 1, 7000], [2, '2026-12-05', 4, 9999] /* prima del suo saldo */,
    [2, '2026-12-15', 4, 2000], [2, '2026-12-30', 4, 500] /* futura */, [3, today, 8, 300]]) db.add({ accountId, date, categoryId, cents });
  db.addTransfer({ date: '2026-12-05', fromId: 1, toId: 2, cents: 4000 }); // conta solo per Banca
  db.addTransfer({ date: '2026-12-16', fromId: 2, toId: 3, cents: 100 });
  const base = { cents: 10, every: 1, nextDate: '2027-01-01' };
  db.saveRecurring({ ...base, name: 'Giro', accountId: 1, toAccountId: 2 });
  db.saveRecurring({ ...base, name: 'Carta', accountId: 2, toAccountId: 3 });
  db.saveRecurring({ ...base, name: 'Spesa', categoryId: 4, accountId: 2 });
  const before = total(db);
  const later = () => db.accounts('2026-12-31').reduce((sum, a) => sum + a.balance, 0);
  const laterBefore = later();

  undone(db, ['mergeAccounts', [1, 2], { keep: 1, today }], () => {
    assert.deepEqual(db.accounts(today).map((a) => a.name), ['Banca', 'Carta']);
    assert.deepEqual([total(db), later()], [before, laterBefore]);
    assert.equal(db.year(2026).filter((m) => m.accountId === 1).length, 5);
    assert.deepEqual(db.transfers().map((t) => [t.source, t.target]), [['Banca', 'Carta']]);
    assert.deepEqual(db.recurring().map((r) => [r.name, r.accountId]), [['Carta', 1], ['Spesa', 1]]);
  });
  undone(db, ['mergeAccounts', [1, 2, 3], { keep: 3, today }], () => {
    assert.deepEqual(balances(db), [['Carta', before]]);
    assert.equal(db.transfers().length, 0);
  });
  assert.throws(() => db.group('mergeAccounts', [1], { keep: 1, today }), /due conti/);

  undone(db, ['splitAccount', [2], { name: 'Contanti', type: 'contanti', cents: 12345, categoryIds: [4], today }], () => {
    const [, old, , fresh] = db.accounts(today);
    assert.deepEqual([fresh.name, fresh.balance, fresh.movements, old.movements], ['Contanti', 12345, 3, 0]);
    assert.deepEqual([total(db), later()], [before, laterBefore]);
    assert.equal(db.recurring().find((r) => r.name === 'Spesa').accountId, fresh.id);
  });
  assert.throws(() => db.group('splitAccount', [2], { name: 'Banca', type: 'contanti', cents: 1, categoryIds: [], today }), /Esiste già/);

  undone(db, ['resetAccounts', [1, 3], { balances: { 1: 5000, 3: 0 }, today }], () => {
    assert.deepEqual(balances(db).filter(([name]) => name !== 'Vecchia'), [['Banca', 5000], ['Carta', 0]]); // la spesa di oggi è già compresa
    assert.equal(db.year(2026).length, 6);
  });
  assert.throws(() => db.group('resetAccounts', [1], { balances: {}, today }), /Saldo/);

  undone(db, ['duplicateAccounts', [1, 2], { today }], () => {
    assert.deepEqual(db.accounts(today).slice(3).map((a) => [a.name, a.balance, a.openingDate]), [['Banca (copia)', 0, today], ['Vecchia (copia)', 0, today]]);
    assert.equal(total(db), before);
  });
  undone(db, ['removeAccounts', [1, 2]], () => assert.deepEqual([db.accounts(today).length, db.transfers().length, db.year(2026).length], [1, 0, 6]));

  for (let i = 0; i < 2; i++) db.group('duplicateAccounts', [1], { today });
  assert.equal(db.accounts(today).at(-1).name, 'Banca (copia 2)');
  db.group('resetAccounts', [1], { balances: { 1: 5000 }, today });
  db.add({ accountId: 1, date: today, categoryId: 4, cents: 1000 });
  assert.equal(db.accounts(today)[0].balance, 4000); // ciò che si aggiunge dopo conta
  db.close();
});

test('CSV per Excel: virgole, virgolette e niente formule', () => {
  assert.equal(toCsv([['Data', 'Importo'], ['a;"b"', -1250], ['=1+1', 5], [null, 0]]), '\ufeffData;Importo\r\n"a;""b""";-12,50\r\n\'=1+1;0,05\r\n;0,00');
});
