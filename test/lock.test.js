import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.js';
import { createLock } from '../src/pin.js';

test('blocco: il PIN parte solo con il codice salvato, e il codice fa rientrare', async (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const lock = createLock(() => db);
  lock.lock();
  assert.equal(lock.isLocked(), false, 'senza PIN non si blocca');

  const code = await lock.preparePin({ next: '1234' });
  assert.throws(() => lock.confirmPin('????'), /Non coincidono/);
  assert.equal(lock.state().hasPin, false);
  lock.confirmPin(code.slice(-4).toLowerCase());
  assert.deepEqual(lock.state(), { hasPin: true, needsPin: true });
  assert.ok(!JSON.stringify([db.getSetting('pin'), db.getSetting('recovery')]).includes('1234'));

  lock.lock();
  assert.equal(lock.isLocked(), true);
  await assert.rejects(lock.unlock('0000'), /PIN sbagliato/);
  assert.equal(lock.isLocked(), true);
  await lock.unlock('1234');
  assert.equal(lock.isLocked(), false);
  await assert.rejects(lock.preparePin({ current: '0000', next: '5678' }), /PIN sbagliato/);

  lock.lock();
  await assert.rejects(lock.recover('sbagliato'), /Codice sbagliato/);
  await lock.recover(code);
  assert.equal(lock.state().needsPin, false, 'dopo il recupero il PIN dimenticato non serve');
  lock.lock();
  assert.equal(lock.state().needsPin, true, 'ma se si blocca di nuovo torna a servire');
  await lock.unlock('1234');
  await lock.removePin('1234');
  assert.equal(lock.state().hasPin, false);
});
