import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.js';
import { createShare } from '../src/share.js';
import { fakeDropbox } from './fake-dropbox.js';

const spend = (note) => ({ date: '2026-12-10', categoryId: 4, cents: 1000, note });
const notes = (db) => db.month('2026-12').map((m) => m.note).sort();

function setup(t) {
  const box = fakeDropbox();
  const real = globalThis.fetch;
  globalThis.fetch = box.fetch;
  t.after(() => { globalThis.fetch = real; });
  const device = (options) => {
    const db = openDb(':memory:');
    t.after(() => db.close());
    return { db, share: createShare({ archive: () => db, ...options }) };
  };
  return { box, device };
}
async function first({ share }) {
  await share.link();
  assert.equal(await share.login(' buono '), 'nuovo');
  const code = share.begin();
  await share.confirm(code.slice(-4));
  return code;
}
async function enter({ share }) {
  await share.link();
  assert.equal(await share.login('buono'), 'codice');
}

test('collegamento: codice salvato, dati che passano, niente di leggibile su Dropbox', async (t) => {
  const { box, device } = setup(t);
  const sealed = [];
  const pc = device({ seal: (text) => { sealed.push(text); return Buffer.from(text).toString('base64'); }, open: (text) => Buffer.from(text, 'base64').toString() });
  const phone = device();
  pc.db.add(spend('dal computer'));
  assert.match(await pc.share.link(), /^https:\/\/www\.dropbox\.com\/oauth2\/authorize\?.*code_challenge=[\w-]{43}$/);
  await assert.rejects(pc.share.login('sbagliato'), /codice è scaduto/);
  assert.equal(await pc.share.login('buono'), 'nuovo');
  const code = pc.share.begin();
  assert.match(code, /^([2-9A-HJ-NP-Z]{4}-){4}[2-9A-HJ-NP-Z]{4}$/);
  await assert.rejects(pc.share.confirm('0000'), /Non coincidono/);
  assert.equal(pc.share.state().connected, false);
  assert.equal(box.file, null, 'senza conferma non parte niente');
  await pc.share.confirm(code.slice(-4).toLowerCase());
  assert.equal(pc.share.state().connected, true);
  assert.equal(await pc.share.code(), code);
  assert.ok(!pc.db.getSetting('sync.secret').includes(code) && sealed.length > 0, 'la chiave è protetta dal sistema');
  assert.ok(!Buffer.from(box.file.bytes).includes('dal computer'));

  await enter(phone);
  await assert.rejects(phone.share.unlock('troppo corto'), /20 caratteri/);
  await assert.rejects(phone.share.unlock('2222-2222-2222-2222-2222'), /Codice sbagliato/);
  assert.equal(await phone.share.unlock(code.toLowerCase().replaceAll('-', ' ')), null);
  assert.deepEqual(notes(phone.db), ['dal computer']);
  assert.equal(await phone.share.code(), code);

  phone.db.add(spend('dal telefono'));
  assert.equal(phone.share.state().pending, 1);
  assert.equal(await phone.share.run(), false);
  assert.equal(await pc.share.run(), true);
  assert.deepEqual(notes(pc.db), ['dal computer', 'dal telefono']);
  assert.equal(await pc.share.run(), false);
});

test('dati da entrambe le parti: sceglie l\'utente, e prima di sostituire si fa una copia', async (t) => {
  const { device } = setup(t);
  const pc = device();
  pc.db.add(spend('condiviso'));
  const code = await first(pc);
  for (const [keep, expected] of [['theirs', ['condiviso']], ['mine', ['di qui']]]) {
    let copies = 0;
    const other = device({ beforeReplace: () => { copies += 1; } });
    other.db.add(spend('di qui'));
    await enter(other);
    assert.deepEqual(await other.share.unlock(code), { shared: { movements: 1, last: '2026-12-10' }, here: { movements: 1, last: '2026-12-10' } });
    assert.deepEqual(notes(other.db), ['di qui'], 'finché non si sceglie non cambia niente');
    await assert.rejects(other.share.join(undefined), /Scegli quali dati/);
    await other.share.join(keep);
    assert.deepEqual(notes(other.db), expected);
    assert.equal(copies, keep === 'theirs' ? 1 : 0);
  }
  await pc.share.run();
  assert.deepEqual(notes(pc.db), ['di qui'], 'la scelta vale per tutti i dispositivi');
});

test('rete assente, accesso tolto, collegamento interrotto: niente si perde', async (t) => {
  const { box, device } = setup(t);
  const pc = device();
  pc.db.add(spend('uno'));
  await pc.share.link();
  box.fail(2); // Accesso riuscito, poi cade la rete: il codice è già usato.
  await assert.rejects(pc.share.login('buono'), /raggiungere Dropbox/);
  assert.equal(await pc.share.login('buono'), 'nuovo');
  const code = pc.share.begin();
  box.offline = true;
  await assert.rejects(pc.share.confirm(code.slice(-4)), /raggiungere Dropbox/);
  assert.equal(pc.db.sync.state().active, false, 'un collegamento non riuscito non resta a metà');
  box.offline = false;
  await pc.share.confirm(code.slice(-4));

  box.offline = true;
  pc.db.add(spend('due'));
  assert.equal(await pc.share.run(), false);
  assert.equal(pc.share.state().problem.kind, 'rete');
  box.offline = false;
  box.revoked = true;
  const again = createShare({ archive: () => pc.db }); // Come riaprendo l'app.
  await again.run();
  assert.equal(again.state().problem.kind, 'accesso');
  assert.equal(again.state().pending, 1);
  await again.link();
  assert.equal(await again.login('buono'), 'fatto');
  await again.run();
  assert.deepEqual([again.state().problem, again.state().pending], [null, 0]);
  assert.equal(await again.code(), code);
});

test('scollegare: i dati restano, le tracce no; insieme si possono togliere da Dropbox', async (t) => {
  const { box, device } = setup(t);
  const pc = device();
  pc.db.add(spend('resta'));
  await first(pc);
  await Promise.all([pc.share.run(), pc.share.run(), pc.share.stop({ erase: false })]);
  assert.ok(box.file);
  assert.deepEqual(notes(pc.db), ['resta']);
  assert.ok(!pc.db.settings().some(({ key }) => key.startsWith('sync.')));
  pc.db.add(spend('dopo'));
  assert.equal(pc.db.sync.state().pending, 0);
  assert.equal(await pc.share.run(), false);

  box.file = null;
  await first(pc);
  await pc.share.stop({ erase: true });
  assert.equal(box.file, null);
});

test('una copia ripristinata arriva a tutti i dispositivi, anche con modifiche in sospeso', async (t) => {
  const { device } = setup(t);
  const pc = device();
  const phone = device();
  pc.db.add(spend('vecchia'));
  const code = await first(pc);
  await enter(phone);
  await phone.share.unlock(code);
  const copy = phone.db.contents();
  pc.db.add(spend('dopo la copia'));
  await pc.share.run();
  phone.db.add(spend('in sospeso'));
  await phone.share.exclusive(() => phone.db.replace(copy));
  await phone.share.run();
  assert.equal(await pc.share.run(), true);
  for (const { db } of [pc, phone]) assert.deepEqual(notes(db), ['vecchia']);
  pc.db.add(spend('nuova'));
  await pc.share.run();
  await phone.share.run();
  assert.deepEqual(notes(phone.db), ['nuova', 'vecchia']);
});
