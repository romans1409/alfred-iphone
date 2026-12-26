import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
// Il programma arriva come testo: così funziona anche dove Windows blocca i file .ps1.
const COMMAND = '& ([scriptblock]::Create([IO.File]::ReadAllText($env:OCR_SCRIPT)))';
// Ogni sistema usa il proprio riconoscimento: Windows.Media.Ocr oppure Vision.
const MAC = process.platform === 'darwin';
const SCRIPT = join(import.meta.dirname, MAC ? 'ocr.mac.js' : 'ocr.ps1');
const [PROGRAM, ARGS] = MAC ? ['/usr/bin/osascript', ['-l', 'JavaScript', SCRIPT]] : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', COMMAND]];
const MAX_BYTES = 40_000_000;

/** Testo e JPEG raddrizzato di una foto. La foto passa da una cartella temporanea, tolta subito dopo. */
export async function readPhoto(name, bytes) {
  if (!bytes.length) throw new Error('La foto è vuota.');
  if (bytes.length > MAX_BYTES) throw new Error('La foto è troppo grande: il limite è 40 MB.');
  const folder = await mkdtemp(join(tmpdir(), 'alfred-'));
  try {
    const [input, output] = [join(folder, `foto${extname(name).replace(/[^.\w]/g, '')}`), join(folder, 'letta.jpg')];
    await writeFile(input, bytes);
    const { stdout } = await run(PROGRAM, ARGS, {
      windowsHide: true, timeout: 60_000, maxBuffer: 20_000_000,
      env: { ...process.env, OCR_SCRIPT: SCRIPT, OCR_IN: input, OCR_OUT: output },
    });
    return { ...JSON.parse(stdout), jpeg: await readFile(output) };
  } catch (error) {
    if (/BAD_IMAGE/.test(error.stderr)) {
      throw new Error(!MAC && /\.hei[cf]$/i.test(name) ? 'Windows non riesce ad aprire questa foto HEIC: installa "Estensioni per immagini HEIF" dal Microsoft Store.' : 'Questo file non è una foto leggibile.');
    }
    if (/NO_LANGUAGE/.test(error.stderr)) throw new Error('Manca il riconoscimento del testo di Windows: aggiungi la lingua Italiano in Impostazioni, Data/ora e lingua.');
    if (error.killed) throw new Error('La lettura ha impiegato troppo tempo. Riprova.');
    throw error.stderr === undefined ? error : new Error('Lettura della foto non riuscita. Riprova.', { cause: error });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
