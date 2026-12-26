import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from './db.js';

const NAME = /^finanze-(\d{4}-\d{2}-\d{2})\.db$/;
const KEEP = 30;

/** Dove mettere le copie se l'utente non ha scelto. Dentro OneDrive niente: non sono cifrate, e spesso è quello di scuola o del lavoro. */
export const automaticDir = (documents) => (/[\\/]OneDrive/i.test(documents) ? null : join(documents, 'Alfred copie'));

/** Giorni con una copia disponibile, dal più recente. */
export function listBackups(dir) {
  return readdirSync(dir).map((file) => NAME.exec(file)?.[1]).filter(Boolean).sort().reverse();
}

/** Copia le foto degli scontrini che mancano. Non cancella mai: una copia vecchia può averne ancora bisogno. */
export function copyPhotos(from, to) {
  if (!existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  const present = new Set(readdirSync(to));
  for (const name of readdirSync(from)) if (name.endsWith('.jpg') && !present.has(name)) copyFileSync(join(from, name), join(to, name));
}

/** Una copia al giorno: la seconda dello stesso giorno sostituisce la prima. Restano le ultime 30. */
export function makeBackup(db, dir, day) {
  const temporary = join(dir, 'finanze-in-corso.tmp');
  rmSync(temporary, { force: true });
  db.copyTo(temporary);
  // PIN e chiavi non devono finire in una cartella che può essere sincronizzata online.
  const copy = openDb(temporary);
  copy.removePrivate();
  copy.close();
  renameSync(temporary, join(dir, `finanze-${day}.db`));
  for (const old of listBackups(dir).slice(KEEP)) rmSync(join(dir, `finanze-${old}.db`));
}

/** Sostituisce i dati con quelli della copia; PIN, tema, cartella e sincronizzazione restano quelli attuali. Restituisce il nuovo archivio. */
export function restoreBackup(db, dataFile, dir, day) {
  if (!NAME.test(`finanze-${day}.db`)) throw new Error('Copia non valida.');
  const incoming = dataFile.replace(/\.db$/, '-in-arrivo.db');
  const previous = dataFile.replace(/\.db$/, '-prima-del-ripristino.db');
  rmSync(incoming, { force: true });
  copyFileSync(join(dir, `finanze-${day}.db`), incoming);
  try {
    // Prima si controlla la copia, poi si tocca l'archivio attuale.
    const copy = openDb(incoming, { keepCopy: false });
    try {
      if (!copy.check()) throw new Error('La copia è danneggiata.');
      for (const { key, value } of db.settings()) copy.setSetting(key, value);
      copy.sync.restored();
    } finally {
      copy.close();
    }
    rmSync(previous, { force: true });
    db.copyTo(previous);
  } catch (error) {
    rmSync(incoming, { force: true });
    throw error;
  }
  db.close();
  try {
    renameSync(incoming, dataFile);
  } catch (error) {
    if (!existsSync(dataFile)) copyFileSync(previous, dataFile);
    return { db: openDb(dataFile), error };
  }
  return { db: openDb(dataFile) };
}
