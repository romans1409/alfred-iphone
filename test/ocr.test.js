import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readPhoto } from '../src/ocr.js';
import { iconPath } from '../src/ui/icons.js';
import { readReceipt } from '../src/ui/receipt.js';

const skip = !['win32', 'darwin'].includes(process.platform);

// Usa il riconoscimento vero del computer: la stessa prova vale su Windows e su Mac.
test('foto girata di uno scontrino finto: letta e raddrizzata', { skip }, async () => {
  const { words, jpeg } = await readPhoto('foto.jpg', readFileSync(join(import.meta.dirname, 'scontrino-finto.jpg')));
  assert.deepEqual(readReceipt(words, '2026-12-24'), { cents: 390, date: '2026-11-05', shop: 'Bar Centrale' }, JSON.stringify(words));
  assert.equal(jpeg.subarray(0, 2).toString('hex'), 'ffd8');
});

test('un file che non è una foto dà un errore chiaro', { skip }, async () => {
  await assert.rejects(readPhoto('rotta.jpg', Buffer.from('non sono una foto')), /non è una foto leggibile/);
});

test('ogni icona usata nelle pagine esiste', () => {
  const app = readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
  const used = [...app.matchAll(/icon(?:\(|: )'([^']+)'/g)].map((m) => m[1]);
  assert.ok(used.length > 20);
  for (const name of used) assert.ok(iconPath(name));
});
