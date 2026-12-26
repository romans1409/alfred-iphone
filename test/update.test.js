import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findUpdate } from '../src/update.js';

test('avviso di versione nuova: solo se è più recente, e mai un errore', async (t) => {
  let reply;
  t.mock.method(globalThis, 'fetch', async () => reply());
  const latest = (tag) => { reply = () => Response.json({ tag_name: tag }); };
  for (const [tag, current, expected] of [
    ['v1.0.1', '1.0.0', '1.0.1'], ['v1.10.0', '1.9.0', '1.10.0'], ['v2.0.0', '1.9.9', '2.0.0'],
    ['v1.0.0', '1.0.0', ''], ['v1.9.0', '1.10.0', ''], ['prova', '1.0.0', ''], [undefined, '1.0.0', ''],
  ]) {
    latest(tag);
    assert.equal(await findUpdate(current), expected, `${tag} su ${current}`);
  }
  reply = () => new Response('', { status: 404 }); // Nessuna versione pubblicata.
  assert.equal(await findUpdate('1.0.0'), '');
  reply = () => { throw new TypeError('fetch failed'); };
  assert.equal(await findUpdate('1.0.0'), '');
});
