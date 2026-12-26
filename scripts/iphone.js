// Prepara in out/iphone i file della versione iPhone, pronti per il sito. Dentro non finisce nessun dato.
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
const target = join(root, 'out', 'iphone');
const library = join(root, 'node_modules', '@sqlite.org', 'sqlite-wasm', 'dist');

rmSync(target, { recursive: true, force: true });
cpSync(join(root, 'iphone'), target, { recursive: true });

/** Copia un file cambiando i nomi dei moduli che nel browser non esistono. */
function convert(from, to, names) {
  let text = readFileSync(from, 'utf8');
  for (const [old, replacement] of names) {
    if (!text.includes(`'${old}'`)) throw new Error(`${from} non usa più ${old}: aggiorna scripts/iphone.js.`);
    text = text.replaceAll(`'${old}'`, `'${replacement}'`);
  }
  if (/from '(node:|@)/.test(text)) throw new Error(`${from} usa un modulo che su iPhone non esiste.`);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, text);
}
const engine = readdirSync(library).find((name) => /^sqlite3-bundler-friendly.*\.mjs$/.test(name));
mkdirSync(join(target, 'sqlite'));
// .js e non .mjs: qualunque sito lo invia con il tipo giusto.
writeFileSync(join(target, 'sqlite', 'sqlite.js'), `${readFileSync(join(library, engine), 'utf8').replace('export { sqlite3_bundler_friendly_default as t };', 'export default sqlite3_bundler_friendly_default;')}`);
for (const name of ['sqlite3.wasm', 'LICENSE.md']) copyFileSync(join(library, name), join(target, 'sqlite', name));
convert(join(root, 'iphone', 'sqlite.js'), join(target, 'sqlite.js'), [['@sqlite.org/sqlite-wasm', './sqlite/sqlite.js']]);
convert(join(root, 'src', 'db.js'), join(target, 'db.js'), [['node:fs', './sqlite.js'], ['node:sqlite', './sqlite.js']]);
for (const name of ['pin.js', 'sync.js', 'cloud.js', 'share.js', 'copy.js']) convert(join(root, 'src', name), join(target, name), []); // pin.js usa iphone/secret.js, copiato sopra.
for (const name of readdirSync(join(root, 'src', 'ui'))) {
  if (name.endsWith('.js')) convert(join(root, 'src', 'ui', name), join(target, 'ui', name), []);
  else if (name.endsWith('.css')) copyFileSync(join(root, 'src', 'ui', name), join(target, 'ui', name));
}

// La versione cambia con il contenuto: è così che il telefono si accorge di un aggiornamento.
// scarica.html resta fuori: non serve all'app, e chi la apre deve vedere sempre quella di oggi.
const files = readdirSync(target, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !['sw.js', 'LICENSE.md', 'scarica.html'].includes(entry.name))
  .map((entry) => join(entry.parentPath, entry.name).slice(target.length + 1).replaceAll('\\', '/')).sort();
const hash = createHash('sha256');
for (const file of files) hash.update(file).update(readFileSync(join(target, file)));
writeFileSync(join(target, 'files.js'), `export const VERSION = 'alfred-${hash.digest('hex').slice(0, 16)}';\nexport const FILES = ${JSON.stringify(['./', ...files])};\n`);
writeFileSync(join(target, '.nojekyll'), '');
console.log(`Pronta in ${target}`);
