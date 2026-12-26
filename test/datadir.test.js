import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dataFolder } from '../src/datadir.js';

test('nuovo nome: i dati vecchi si spostano una volta sola e non si perdono mai', () => {
  const root = mkdtempSync(join(tmpdir(), 'alfred-'));
  const [current, old, oldest] = ['Alfred', 'Ambrogio', 'App Finance'].map((name) => join(root, name));
  const fill = (folder, text) => { mkdirSync(join(folder, 'scontrini'), { recursive: true }); writeFileSync(join(folder, 'finanze.db'), text); writeFileSync(join(folder, 'scontrini', 'a.jpg'), 'foto'); };
  try {
    assert.equal(dataFolder(current, old), current, 'prima installazione');

    fill(old, 'vecchi');
    mkdirSync(current); // Electron può averla già creata.
    assert.equal(dataFolder(current, old), current);
    assert.equal(readFileSync(join(current, 'finanze.db'), 'utf8'), 'vecchi');
    assert.ok(existsSync(join(current, 'scontrini', 'a.jpg')) && !existsSync(old));

    fill(old, 'altri');
    assert.equal(dataFolder(current, old), current, 'i dati nuovi non si sovrascrivono');
    assert.equal(readFileSync(join(current, 'finanze.db'), 'utf8'), 'vecchi');

    rmSync(join(current, 'finanze.db')); // Cartella occupata da altro: non si può spostare.
    assert.equal(dataFolder(current, old), old);
    assert.equal(readFileSync(join(old, 'finanze.db'), 'utf8'), 'altri');

    rmSync(current, { recursive: true });
    fill(oldest, 'primi');
    assert.equal(dataFolder(current, old, oldest), current, 'con due nomi vecchi vale il più recente');
    assert.equal(readFileSync(join(current, 'finanze.db'), 'utf8'), 'altri');
    assert.ok(existsSync(join(oldest, 'finanze.db')));
    rmSync(current, { recursive: true });
    assert.equal(dataFolder(current, old, oldest), current, 'chi non ha mai aperto Ambrogio');
    assert.equal(readFileSync(join(current, 'finanze.db'), 'utf8'), 'primi');
  } finally {
    rmSync(root, { recursive: true });
  }
});
