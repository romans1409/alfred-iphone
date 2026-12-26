import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.js';

test('saldi: saldo iniziale, movimenti, trasferimenti e date', () => {
  const db = openDb(':memory:');
  db.saveAccount({ name: 'Banca', type: 'corrente', openingCents: 100000, openingDate: '2026-12-10' });
  db.saveAccount({ name: 'Carta', type: 'credito', openingCents: 0, openingDate: '2026-12-10' });
  const base = { date: '2026-12-10', accountId: 1 };
  db.add({ ...base, categoryId: 1, cents: 50000 });
  db.add({ ...base, categoryId: 4, cents: 2000 });
  db.add({ ...base, categoryId: 4, cents: -500 }); // rimborso
  db.add({ ...base, categoryId: 4, cents: 7777, date: '2026-12-09' }); // prima del saldo iniziale
  db.add({ ...base, categoryId: 4, cents: 8888, date: '2026-12-25' }); // futura
  db.add({ ...base, categoryId: 16, cents: 30000 }); // un risparmio non tocca il conto
  db.add({ date: '2026-12-10', categoryId: 4, cents: 999 }); // senza conto
  db.add({ ...base, categoryId: 8, cents: 6000, accountId: 2 }); // spesa con carta
  const balances = (day) => db.accounts(day).map((a) => a.balance);
  assert.deepEqual(balances('2026-12-24'), [148500, -6000]);

  // Il saldo della carta è un trasferimento: non diventa una seconda spesa.
  const before = db.month('2026-12').length;
  db.addTransfer({ date: '2026-12-20', fromId: 1, toId: 2, cents: 6000 });
  assert.deepEqual(balances('2026-12-24'), [142500, 0]);
  assert.equal(db.month('2026-12').length, before);
  db.removeTransfer(1);
  assert.deepEqual(balances('2026-12-24'), [148500, -6000]);
  assert.deepEqual(balances('2026-12-25'), [139612, -6000]);

  assert.throws(() => db.addTransfer({ date: '2026-12-20', fromId: 1, toId: 1, cents: 1 }), /diversi/);
  assert.throws(() => db.addTransfer({ date: '2026-12-20', fromId: 1, toId: 2, cents: -1 }), /Importo/);
  assert.throws(() => db.saveAccount({ name: ' Banca ', type: 'corrente', openingCents: 0, openingDate: '2026-12-10' }), /Esiste già/);
  db.close();
});

test('eliminare un conto conserva i movimenti e toglie i suoi trasferimenti', () => {
  const db = openDb(':memory:');
  for (const name of ['Banca', 'Errore', 'Contanti']) db.saveAccount({ name, type: 'corrente', openingCents: 10000, openingDate: '2026-12-01' });
  const recurring = { cents: 100, every: 1, nextDate: '2026-12-05' };
  db.saveRecurring({ ...recurring, name: 'Affitto', categoryId: 4, accountId: 2 });
  db.registerRecurring({ id: 1, date: '2026-12-05', cents: 100 });
  // Una voce già registrata come spesa e poi trasformata in trasferimento resta collegata al suo movimento.
  db.saveRecurring({ ...recurring, id: 1, name: 'Giro', accountId: 1, toAccountId: 2 });
  db.saveRecurring({ ...recurring, name: 'Palestra', categoryId: 4, accountId: 2 });
  db.saveRecurring({ ...recurring, name: 'Altro giro', accountId: 1, toAccountId: 3 });
  db.add({ date: '2026-12-06', categoryId: 4, cents: 700, accountId: 1 });
  db.addTransfer({ date: '2026-12-06', fromId: 1, toId: 2, cents: 3000 });
  db.addTransfer({ date: '2026-12-06', fromId: 1, toId: 3, cents: 500 });
  const wrong = db.accounts('2026-12-24')[1];
  assert.deepEqual([wrong.movements, wrong.transfers, wrong.recurringTransfers], [1, 1, 1]);

  db.removeAccount(2);
  assert.deepEqual(db.accounts('2026-12-24').map((a) => [a.name, a.balance]), [['Banca', 8800], ['Contanti', 10500]]);
  assert.deepEqual(db.month('2026-12').map((m) => [m.cents, m.accountId]), [[700, 1], [100, null]]);
  assert.deepEqual(db.recurring().map((r) => [r.name, r.accountId]).sort(), [['Altro giro', 1], ['Palestra', null]]);
  assert.equal(db.transfers().length, 1);
  db.close();
});

test('ricorrenti: il conto della voce vale più di quello scelto registrando', () => {
  const db = openDb(':memory:');
  for (const name of ['Banca', 'Carta']) db.saveAccount({ name, type: 'corrente', openingCents: 0, openingDate: '2026-12-01' });
  const recurring = { cents: 100, unit: 'month', every: 1, day: null, nextDate: '2026-12-05', endDate: null, weekend: '', categoryId: 4 };
  db.saveRecurring({ ...recurring, name: 'Senza conto' });
  db.saveRecurring({ ...recurring, name: 'Con conto', accountId: 1 });
  for (const id of [1, 2]) db.registerRecurring({ id, date: '2026-12-05', cents: 100, accountId: 2 });
  db.registerRecurring({ id: 1, date: '2026-12-06', cents: 100 });
  assert.deepEqual(db.month('2026-12').map((m) => m.accountId).sort(), [1, 2, null]);
  db.close();
});

test('categorie e sottocategorie', () => {
  const db = openDb(':memory:');
  db.saveSubcategory({ categoryId: 6, name: 'Assicurazione' });
  db.saveSubcategory({ categoryId: 2, name: 'Assicurazione' });
  assert.throws(() => db.saveSubcategory({ categoryId: 6, name: 'Assicurazione' }), /Esiste già/);
  db.add({ date: '2026-12-01', categoryId: 6, subcategoryId: 1, cents: 100 });
  assert.equal(db.recent()[0].subcategory, 'Assicurazione');
  assert.throws(() => db.add({ date: '2026-12-01', categoryId: 4, subcategoryId: 1, cents: 100 }), /non appartiene/);

  db.saveCategory({ name: 'Animali', kind: 'spesa', icon: '🐶', color: '#112233' });
  db.saveCategory({ id: 6, name: 'Auto', kind: 'entrata', icon: '🚙', color: '#445566' });
  const auto = db.categories().find((c) => c.id === 6);
  assert.deepEqual([auto.name, auto.kind, auto.subs.length], ['Auto', 'spesa', 1]);
  assert.throws(() => db.saveCategory({ name: 'X', kind: 'spesa', icon: '🐶', color: 'red;}' }), /Colore/);

  db.archiveCategory(6, true);
  assert.equal(db.categories().find((c) => c.id === 6).archived, 1);
  assert.equal(db.recent()[0].category, 'Auto');
  assert.throws(() => db.archiveCategory(1, true), /unica/);
  db.close();
});

test('ricorrenti: registrare crea il movimento e passa alla scadenza dopo', () => {
  const db = openDb(':memory:');
  db.saveAccount({ name: 'Banca', type: 'corrente', openingCents: 0, openingDate: '2026-01-01' });
  const rent = { name: 'Affitto', categoryId: 2, accountId: 1, cents: 50000, every: 1, nextDate: '2027-01-31' };
  db.saveRecurring(rent);
  db.registerRecurring({ id: 1, date: '2027-01-30', cents: 51000 });
  assert.deepEqual([db.recent()[0].note, db.recent()[0].cents, db.recent()[0].account], ['Affitto', 51000, 'Banca']);
  assert.deepEqual([db.history()[0].recurringId, db.recurring()[0].nextDate], [1, '2027-02-28']);
  db.saveRecurring({ ...rent, id: 1, nextDate: '2027-02-28', cents: 52000 });
  db.skipRecurring(1);
  assert.deepEqual([db.recurring()[0].nextDate, db.recurring()[0].cents, db.recent().length], ['2027-03-31', 52000, 1]);
  // Se la registrazione fallisce, la scadenza non avanza.
  assert.throws(() => db.registerRecurring({ id: 1, date: '2027-03-31', cents: 0 }), /Importo/);
  assert.equal(db.recurring()[0].nextDate, '2027-03-31');
  for (const bad of [{ categoryId: 16 }, { every: 5 }, { cents: -1 }, { name: ' ' }]) assert.throws(() => db.saveRecurring({ ...rent, ...bad }));
  // Un trasferimento ricorrente sposta soldi senza creare una spesa; dopo l'ultima scadenza la voce è conclusa.
  db.saveAccount({ name: 'PayPal', type: 'prepagata', openingCents: 0, openingDate: '2026-01-01' });
  const top = { name: 'Ricarica', accountId: 1, toAccountId: 2, cents: 3000, every: 1, unit: 'week', nextDate: '2027-01-30', endDate: '2027-02-01', weekend: 'after' };
  assert.throws(() => db.saveRecurring({ ...top, toAccountId: 1 }), /diversi/);
  assert.throws(() => db.saveRecurring({ ...top, endDate: '2027-01-01' }), /fine/);
  assert.throws(() => db.saveRecurring({ ...top, every: 6 }), /Frequenza/);
  db.saveRecurring(top);
  assert.deepEqual([db.recurring()[0].dueDate, db.recurring()[0].finished], ['2027-02-01', false]);
  db.registerRecurring({ id: 2, date: '2027-02-01', cents: 3000 });
  assert.deepEqual([db.recent().length, db.accounts('2027-02-01')[1].balance, db.recurring()[0].finished], [1, 3000, true]);
  // "Ultimo del mese" scelto a febbraio resta l'ultimo anche a marzo.
  db.saveRecurring({ ...rent, nextDate: '2027-02-28', day: 31 });
  db.skipRecurring(3);
  assert.equal(db.recurring().find((r) => r.id === 3).nextDate, '2027-03-31');
  db.removeRecurring(3);
  db.removeRecurring(2);

  db.removeRecurring(1);
  assert.deepEqual([db.recurring().length, db.recent().length, db.history()[0].recurringId], [0, 1, null], 'il movimento resta');
  db.close();
});

test('budget e obiettivi', () => {
  const db = openDb(':memory:');
  db.saveBudget({ id: 4, cents: 30000 });
  db.saveBudget({ id: 1, cents: 30000 });
  assert.deepEqual([4, 1].map((id) => db.categories().find((c) => c.id === id).budget), [30000, null], 'solo le spese');
  db.saveBudget({ id: 4, cents: null });
  assert.equal(db.categories().find((c) => c.id === 4).budget, null);
  assert.throws(() => db.saveBudget({ id: 4, cents: -1 }), /Importo/);

  db.saveGoal({ name: 'Vacanza', target: 100000, dueDate: '2027-06-30' });
  const saving = { date: '2026-12-01', categoryId: 16, goalId: 1 };
  db.add({ ...saving, cents: 30000 });
  db.add({ ...saving, cents: -5000 });
  db.add({ ...saving, categoryId: 4, cents: 999 });
  assert.equal(db.goals()[0].saved, 25000, 'una spesa non finisce in un obiettivo');
  assert.equal(db.recent()[1].goal, 'Vacanza');
  assert.equal(db.history().length, 1, 'i risparmi non sono entrate né spese');
  assert.throws(() => db.saveGoal({ name: 'X', target: 0, dueDate: '2027-06-30' }), /Importo/);
  db.close();
});
