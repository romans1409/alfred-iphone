import { existsSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

const hasData = (folder) => existsSync(join(folder, 'finanze.db'));

/** Nomi precedenti dell'app, dal più recente. */
export const OLD_NAMES = ['Ambrogio', 'App Finance'];

/**
 * Cartella dei dati da usare. Se l'app aveva un altro nome, al primo avvio la sua cartella prende quello nuovo.
 * Se non si può spostare si continua a usare quella vecchia, così l'app non si apre mai vuota per sbaglio.
 */
export function dataFolder(current, ...previous) {
  const old = previous.find(hasData);
  if (hasData(current) || !old) return current;
  try {
    if (existsSync(current)) rmdirSync(current); // Riesce solo se è vuota.
    renameSync(old, current);
    return current;
  } catch {
    return old;
  }
}
