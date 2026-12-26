import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDb } from '../src/db.js';

test('salva, legge per mese, modifica ed elimina', () => {
  const db = openDb(':memory:');
  assert.equal(db.categories().length, 16);
  db.add({ date: '2026-10-31', categoryId: 4, cents: 849, note: ' pane ' });
  db.add({ date: '2026-11-01', categoryId: 1, cents: 170000 });

  const [october] = db.month('2026-10');
  assert.equal(db.month('2026-10').length, 1);
  assert.equal(october.note, 'pane');
  assert.equal(october.category, 'Spesa alimentare');

  db.update(october.id, { date: '2026-11-02', categoryId: 4, cents: -620 });
  assert.equal(db.month('2026-10').length, 0);
  assert.equal(db.movement(october.id).cents, -620);

  db.remove(october.id);
  assert.equal(db.month('2026-11').length, 1);
  db.close();
});

test('rifiuta dati non validi', () => {
  const db = openDb(':memory:');
  const ok = { date: '2026-10-01', categoryId: 4, cents: 100 };
  for (const bad of [{ date: '2026-02-31' }, { date: '01/10/2026' }, { cents: 0 }, { cents: 1.5 }, { categoryId: null }, { categoryId: 999 }]) {
    assert.throws(() => db.add({ ...ok, ...bad }), undefined, JSON.stringify(bad));
  }
  assert.throws(() => db.update(999, ok));
  assert.equal(db.recent().length, 0);
  db.close();
});

test('i dati restano dopo la chiusura', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alfred-'));
  try {
    const file = join(dir, 'prova.db');
    let db = openDb(file);
    db.add({ date: '2026-12-24', categoryId: 14, cents: 2000 });
    db.setSetting('theme', 'dark');
    db.close();
    db = openDb(file);
    assert.equal(db.recent()[0].cents, 2000);
    assert.equal(db.getSetting('theme'), 'dark');
    assert.equal(db.categories().length, 16);
    db.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
