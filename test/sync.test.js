import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.js';
import { pack, synchronize, unpack } from '../src/sync.js';
import { sharedFile } from './shared-file.js';

const key = crypto.getRandomValues(new Uint8Array(32));
let time = 1_800_000_000_000;
const now = () => (time += 1);

const spend = (note, more) => ({ date: '2026-12-10', categoryId: 4, cents: 1000, note, ...more });
const notes = (db) => db.month('2026-12').map((m) => m.note).sort();
const named = (db, name) => db.accounts('2026-12-31').find((a) => a.name === name);
const data = (db) => db.sync.dump().data.tables;
const account = (name, openingCents = 0) => ({ name, type: 'corrente', openingCents, openingDate: '2026-12-01' });

/** PC e telefono già collegati, con un conto in comune. */
async function pair(t) {
  const remote = sharedFile();
  const pc = openDb(':memory:', { now });
  const phone = openDb(':memory:', { now });
  t.after(() => { pc.close(); phone.close(); });
  pc.saveAccount(account('Banca', 100000));
  const swap = (db, options) => synchronize(db, remote, key, options);
  for (const db of [pc, phone]) {
    db.sync.start();
    await swap(db);
  }
  return { remote, pc, phone, swap, bank: named(pc, 'Banca').id };
}

test('le modifiche dei due dispositivi si sommano, anche fatte senza rete', async (t) => {
  const { pc, phone, swap, bank } = await pair(t);
  assert.equal(named(phone, 'Banca').balance, 100000);
  pc.add(spend('pc 1', { accountId: bank }));
  phone.add(spend('telefono 1', { accountId: bank }));
  phone.add(spend('telefono 2', { accountId: bank }));
  pc.add(spend('pc 2', { accountId: bank }));
  assert.equal(await swap(pc), false, 'qui non è arrivato niente');
  assert.equal(await swap(phone), true);
  await swap(pc);
  for (const db of [pc, phone]) {
    assert.deepEqual(notes(db), ['pc 1', 'pc 2', 'telefono 1', 'telefono 2']);
    assert.equal(named(db, 'Banca').balance, 96000);
    assert.deepEqual(db.sync.state().pending, 0);
    assert.deepEqual(db.sync.notes(), []);
  }
  assert.deepEqual(data(pc), data(phone));
  assert.equal(await swap(pc), false, 'senza novità non si invia niente');
});

test('una voce nuova si può modificare prima di inviarla: i codici non si scontrano', async (t) => {
  const { pc, phone, swap } = await pair(t);
  pc.add(spend('pc'));
  phone.add(spend('telefono'));
  const [mine] = phone.recent();
  assert.notEqual(mine.id, pc.recent()[0].id);
  phone.update(mine.id, spend('corretta', { cents: 555 }));
  await swap(pc);
  await swap(phone);
  await swap(pc);
  assert.deepEqual(pc.recent().map((m) => [m.note, m.cents]).sort(), [['corretta', 555], ['pc', 1000]]);
});

test('conto eliminato altrove: la spesa resta, senza conto, e si viene avvisati', async (t) => {
  const { pc, phone, swap, bank } = await pair(t);
  pc.removeAccount(bank);
  phone.add(spend('mentre il conto spariva', { accountId: bank }));
  phone.addTransfer({ date: '2026-12-10', fromId: bank, toId: (phone.saveAccount(account('Contanti')), named(phone, 'Contanti').id), cents: 500 });
  await swap(pc);
  await swap(phone);
  assert.equal(phone.recent()[0].accountId, null);
  assert.deepEqual(phone.transfers(), []);
  const [kept, lost] = phone.sync.notes();
  assert.deepEqual([kept.name, kept.kept, kept.args[0].note], ['add', 1, 'mentre il conto spariva']);
  assert.deepEqual([lost.name, lost.kept, lost.args[0].cents], ['addTransfer', 0, 500], 'ciò che non si può rifare resta leggibile');
  assert.match(lost.reason, /eliminata/);
});

test('modifica ed eliminazione della stessa voce: vince l\'eliminazione, con un avviso', async (t) => {
  const { pc, phone, swap, bank } = await pair(t);
  pc.add(spend('contesa'));
  await swap(pc);
  await swap(phone);
  const [{ id }] = phone.recent();
  pc.remove(id);
  phone.update(id, spend('contesa, corretta'));
  phone.saveAccount({ ...account('Banca nuova'), id: bank });
  await swap(pc);
  await swap(phone);
  assert.deepEqual(notes(phone), []);
  assert.deepEqual(phone.sync.notes().map((n) => [n.name, n.kept, n.reason]), [['update', 0, 'Questa voce è stata eliminata sull\'altro dispositivo.']]);
  assert.ok(named(phone, 'Banca nuova'), 'le altre modifiche passano');
});

test('la stessa scadenza registrata su due dispositivi conta una volta sola', async (t) => {
  const { pc, phone, swap, bank } = await pair(t);
  const rent = { name: 'Affitto', categoryId: 2, accountId: bank, cents: 50000, every: 1, nextDate: '2026-12-05' };
  pc.saveRecurring(rent);
  await swap(pc);
  await swap(phone);
  const [{ id }] = pc.recurring();
  pc.registerRecurring({ id, date: '2026-12-05', cents: 50000 });
  phone.group('registerRecurring', [id], {});
  phone.saveRecurring({ ...rent, id, nextDate: '2027-01-05', cents: 60000 });
  await swap(pc);
  await swap(phone);
  assert.deepEqual(notes(phone), ['Affitto']);
  assert.deepEqual(phone.recurring().map((r) => [r.nextDate, r.cents]), [['2027-01-05', 60000]]);
  assert.match(phone.sync.notes()[0].reason, /già stata registrata/);
});

test('stesso nome per due conti nuovi: restano entrambi, con le loro spese', async (t) => {
  const { pc, phone, swap } = await pair(t);
  for (const db of [pc, phone]) {
    db.saveAccount(account('PayPal'));
    db.add(spend(db === pc ? 'pc' : 'telefono', { accountId: named(db, 'PayPal').id }));
  }
  await swap(pc);
  await swap(phone);
  await swap(pc);
  assert.deepEqual(pc.month('2026-12').map((m) => [m.note, m.account]).sort(), [['pc', 'PayPal'], ['telefono', 'PayPal (2)']]);
  assert.match(phone.sync.notes()[0].reason, /ora si chiama "PayPal \(2\)"/);
});

test('invio interrotto prima o dopo la scrittura: niente perso, niente doppio', async (t) => {
  const { remote, pc, phone, swap } = await pair(t);
  for (const fail of ['prima', 'dopo']) {
    pc.add(spend(`interrotta ${fail}`));
    remote.fail = fail;
    await assert.rejects(swap(pc));
    phone.add(spend(`intanto ${fail}`));
    await swap(phone);
    await swap(pc);
    await swap(phone);
    assert.deepEqual(data(pc), data(phone));
  }
  assert.deepEqual(notes(pc), ['intanto dopo', 'intanto prima', 'interrotta dopo', 'interrotta prima']);
  assert.deepEqual([...pc.sync.notes(), ...phone.sync.notes()], []);
});

test('l\'altro scrive durante l\'invio, o l\'utente continua a lavorare', async (t) => {
  const { remote, pc, phone, swap } = await pair(t);
  pc.add(spend('pc'));
  phone.add(spend('telefono'));
  remote.beforeUpload = async () => {
    remote.beforeUpload = null;
    assert.equal(pc.lastOperation(), null, 'durante l\'invio non si annulla');
    pc.add(spend('durante'));
    await swap(phone);
  };
  await swap(pc);
  await swap(phone);
  assert.deepEqual(notes(phone), ['durante', 'pc', 'telefono']);
  assert.deepEqual(data(pc), data(phone));
});

test('annullare toglie la modifica anche da quelle da inviare', async (t) => {
  const { pc, phone, swap } = await pair(t);
  pc.add(spend('resta'));
  pc.add(spend('ripensamento'));
  pc.undo();
  assert.equal(pc.sync.state().pending, 1);
  await swap(pc);
  assert.throws(() => pc.undo(), /niente da annullare/);
  await swap(phone);
  assert.deepEqual(notes(phone), ['resta']);
});

test('collegare un dispositivo con dati, file condiviso sparito, versione più recente', async (t) => {
  const { remote, pc, phone, swap } = await pair(t);
  const other = openDb(':memory:', { now });
  t.after(() => other.close());
  other.add(spend('di un altro archivio'));
  other.sync.start();
  await assert.rejects(swap(other), /ci sono già dei dati/);
  assert.deepEqual(notes(other), ['di un altro archivio']);
  await swap(other, { replace: true });
  assert.deepEqual(data(other), data(pc));

  remote.remove();
  await swap(phone);
  assert.deepEqual((await unpack(remote.content(), key)).tables, JSON.parse(JSON.stringify(data(phone))), 'chi arriva per primo lo ricrea');

  pc.add(spend('da non perdere'));
  const { data: newer } = phone.sync.dump();
  assert.throws(() => pc.sync.load({ ...newer, version: newer.version + 1 }, 'x'), /più recente/);
  assert.throws(() => pc.sync.load({ ...newer, tables: { ...newer.tables, movements: [{ id: 1, date: 'x', category_id: 999, cents: 1, note: '' }] } }, 'x'));
  assert.deepEqual(notes(pc), ['da non perdere'], 'dati non validi non cambiano niente');
});

test('nel file condiviso non si legge niente e la chiave sbagliata non lo apre', async (t) => {
  const { remote, pc, swap } = await pair(t);
  pc.setSetting('pin', 'impronta-del-pin');
  pc.add(spend('segretissimo'));
  await swap(pc);
  const bytes = remote.content();
  assert.ok(!Buffer.from(bytes).includes('segretissimo'));
  assert.ok(!JSON.stringify(await unpack(bytes, key)).includes('impronta-del-pin'), 'il PIN non si condivide');
  await assert.rejects(unpack(bytes, crypto.getRandomValues(new Uint8Array(32))), /non si aprono/);
  const broken = await pack({ a: 1 }, key);
  broken[20] ^= 1;
  await assert.rejects(unpack(broken, key), /non si aprono/);
});

test('300 azioni a caso su tre dispositivi, con interruzioni: alla fine tutti uguali e nessuna spesa persa', async (t) => {
  let seed = Number(process.env.SEME ?? 7);
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const { remote, pc, phone, swap } = await pair(t);
  const third = openDb(':memory:', { now });
  t.after(() => third.close());
  third.sync.start();
  await swap(third);
  const devices = [pc, phone, third];
  const added = new Set();
  const removed = new Set();
  for (let i = 0; i < 300; i += 1) {
    const db = devices[random(3)];
    const list = db.month('2026-12');
    const any = list[random(list.length || 1)];
    const accounts = db.accounts('2026-12-31');
    const anyAccount = accounts[random(accounts.length || 1)]?.id ?? null;
    const action = random(12);
    if (action < 4) { db.add(spend(`n${i}`, { accountId: anyAccount })); added.add(`n${i}`); }
    else if (action === 4 && any) { removed.add(any.note); db.remove(any.id); }
    else if (action === 5 && any) db.update(any.id, spend(any.note, { cents: 1 + random(9999), accountId: anyAccount }));
    else if (action === 6) {
      const name = `Conto ${random(8)}`; // Pochi nomi: due dispositivi scelgono spesso lo stesso.
      if (!named(db, name)) db.saveAccount(account(name));
    }
    else if (action === 7 && accounts.length > 2) db.removeAccount(anyAccount);
    else if (action === 8) { db.add(spend('annullata')); db.undo(); }
    else {
      remote.fail = ['', '', 'prima', 'dopo'][random(4)];
      await swap(db).catch((error) => assert.match(error.message, /rete assente|risposta persa/));
      remote.fail = '';
    }
  }
  for (const db of [...devices, ...devices]) await swap(db);
  assert.deepEqual(data(pc), data(phone));
  assert.deepEqual(data(pc), data(third));
  assert.deepEqual(notes(pc), [...added].filter((note) => !removed.has(note)).sort());
  assert.ok(added.size > 60 && removed.size > 10, `${added.size} aggiunte, ${removed.size} tolte`);
});
