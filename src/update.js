// Cerca una versione più recente tra quelle da scaricare. È una lettura anonima: dei dati dell'utente non parte niente.
const LATEST = 'https://api.github.com/repos/romans1409/alfred-iphone/releases/latest';
export const DOWNLOAD_PAGE = 'https://romans1409.github.io/alfred-iphone/scarica.html';
const WAIT_MS = 10_000;

/** La versione nuova, per esempio "1.2.0". Vuota se non c'è o se non si riesce a saperlo: non è un errore da mostrare. */
export async function findUpdate(current) {
  try {
    const response = await fetch(LATEST, { signal: AbortSignal.timeout(WAIT_MS) });
    if (!response.ok) return '';
    const [, found] = /^v(\d+\.\d+\.\d+)$/.exec((await response.json()).tag_name) ?? [];
    return found && found.localeCompare(current, 'en', { numeric: true }) > 0 ? found : '';
  } catch {
    return '';
  }
}
