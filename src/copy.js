// La copia dei dati in un file, per chi usa solo il telefono: si salva dove si vuole e si ripristina su qualunque telefono.
// Senza password il file è JSON compresso; con la password ha davanti MARK e un valore casuale, poi i dati cifrati come in sync.js.
import { summary } from './share.js';
import { derive, pack, unpack, unzip, zip } from './sync.js';

const MARK = new TextEncoder().encode('ALFRED1');
const SALT_BYTES = 16;
const ROUNDS = 600_000;
const MIN_PASSWORD = 8;

// La stessa lettera accentata può arrivare scritta in due modi da tastiere diverse.
const keyOf = (password, salt) => derive(password.normalize('NFC'), salt, ROUNDS);

export async function writeCopy(data, password) {
  if (!password) return new Uint8Array(await zip(data));
  if (password.length < MIN_PASSWORD) throw new Error(`La password deve avere almeno ${MIN_PASSWORD} caratteri.`);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  return new Uint8Array(await new Blob([MARK, salt, await pack(data, await keyOf(password, salt))]).arrayBuffer());
}

export const isEncrypted = (bytes) => MARK.every((byte, i) => bytes[i] === byte);

export async function readCopy(bytes, password) {
  let data;
  if (isEncrypted(bytes)) {
    const start = MARK.length + SALT_BYTES;
    const key = await keyOf(password, bytes.subarray(MARK.length, start));
    try { data = await unpack(bytes.subarray(start), key); } catch { throw new Error('Password sbagliata, oppure il file è rovinato.'); }
  } else {
    try { data = await unzip(bytes); } catch { /* Un file qualunque: lo dice il controllo qui sotto. */ }
  }
  if (data?.app !== 'Alfred' || !Array.isArray(data.tables?.movements)) throw new Error('Questo file non è una copia di Alfred, oppure è rovinato.');
  return data;
}

/** `archive` restituisce l'archivio aperto. Il ripristino avviene in due tempi: `open` controlla il file, `restore` sostituisce i dati. */
export function createCopies(archive) {
  /** File scelto e ancora chiuso dalla password, poi i suoi dati. */
  let file = null;
  let found = null;

  async function read(password) {
    found = await readCopy(file, password);
    file = null;
    const dates = (movements) => summary(movements.map((m) => m.date));
    return { saved: found.saved, copy: dates(found.tables.movements), here: dates(archive().importContext().movements) };
  }

  return {
    state: () => ({ last: archive().getSetting('copy.last') ?? null }),
    make: (password) => writeCopy({ app: 'Alfred', saved: new Date().toISOString(), ...archive().contents() }, password),
    /** Il file è uscito dall'app: da qui parte il conto per il promemoria. */
    saved: () => archive().setSetting('copy.last', new Date().toISOString()),
    /** Restituisce null se serve la password. */
    open: (bytes) => {
      file = bytes;
      found = null;
      return isEncrypted(bytes) ? null : read();
    },
    unlock: (password) => {
      if (!file) throw new Error('Scegli di nuovo il file della copia.');
      return read(password);
    },
    restore: () => {
      if (!found) throw new Error('Scegli di nuovo il file della copia.');
      archive().replace(found);
      found = null;
    },
  };
}
