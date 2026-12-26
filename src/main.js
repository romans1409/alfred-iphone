import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { basename, join } from 'node:path';
import { automaticDir, copyPhotos, listBackups, makeBackup, restoreBackup } from './backup.js';
import { dataFolder, OLD_NAMES } from './datadir.js';
import { DATA_API, openDb } from './db.js';
import { readPhoto } from './ocr.js';
import { createLock } from './pin.js';
import { createShare } from './share.js';
import { readSpreadsheet } from './spreadsheet.js';
import { isoDate } from './ui/calc.js';
import { DOWNLOAD_PAGE, findUpdate } from './update.js';

// Di suo Node rinuncia a ogni indirizzo dopo 250 ms: con una rete lenta, Dropbox sembrava irraggiungibile.
setDefaultAutoSelectFamilyAttemptTimeout(5000);

const THEMES = ['system', 'light', 'dark'];
let db;
let dataFile;
const lock = createLock(() => db);
const { exclusive, ...share } = createShare({
  archive: () => db,
  // Protette da Windows o dal Mac: da un altro computer o un altro utente il file dei dati non basta per leggerle.
  seal: (text) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Questo computer non può proteggere la chiave: il collegamento non è possibile.');
    return safeStorage.encryptString(text).toString('base64');
  },
  open: (text) => safeStorage.decryptString(Buffer.from(text, 'base64')),
  beforeReplace: () => db.copyTo(join(app.getPath('userData'), `finanze-prima-del-collegamento-${Date.now()}.db`)),
});
let backupError = '';
/** Versione più recente di questa, se c'è. Si cerca una volta sola, all'avvio. */
let update = '';
let photosDir;
/** Ultima foto letta, in attesa che l'utente salvi: { id, file, jpeg }. */
let pending = null;

// Su Mac il menù serve: senza, non funzionano Copia, Incolla ed Esci da tastiera. Su Windows non c'è.
const MAC_MENU = [
  { label: 'Alfred', submenu: [
    { role: 'about', label: 'Informazioni su Alfred' }, { type: 'separator' },
    { role: 'hide', label: 'Nascondi Alfred' }, { role: 'hideOthers', label: 'Nascondi altre' }, { type: 'separator' },
    { role: 'quit', label: 'Esci da Alfred' },
  ] },
  { label: 'Modifica', submenu: [
    { role: 'undo', label: 'Annulla' }, { role: 'redo', label: 'Ripristina' }, { type: 'separator' },
    { role: 'cut', label: 'Taglia' }, { role: 'copy', label: 'Copia' }, { role: 'paste', label: 'Incolla' }, { role: 'selectAll', label: 'Seleziona tutto' },
  ] },
  { label: 'Finestra', submenu: [
    { role: 'minimize', label: 'Contrai' }, { role: 'togglefullscreen', label: 'Schermo intero' }, { role: 'close', label: 'Chiudi' },
  ] },
];

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    icon: join(import.meta.dirname, 'icon.ico'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111513' : '#f5f7f5',
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs') },
  });
  window.once('ready-to-show', () => window.show());
  // L'app non deve mai aprire pagine esterne nella propria finestra.
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.loadFile(join(import.meta.dirname, 'ui', 'index.html'));
}

/** Accende le copie senza aspettare che l'utente scelga una cartella. Se non si può, la Home chiede dove tenerle. */
function startBackups() {
  // Una cartella dati scelta a mano è una prova: le sue copie non vanno tra i documenti veri.
  if (db.getSetting('backupDir') || app.commandLine.hasSwitch('user-data-dir')) return;
  const dir = automaticDir(app.getPath('documents'));
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    listBackups(dir);
  } catch {
    return; // Su Mac l'utente può negare l'accesso a Documenti, su Windows lo può fare l'antivirus.
  }
  db.setSetting('backupDir', dir);
  db.setSetting('backupAuto', '1');
}

const backupProblem = (error) => (error.code === 'ENOENT' ? 'la cartella non si trova. Se è su una chiavetta, collegala.' : error.message);

function backup() {
  const dir = db.getSetting('backupDir');
  if (!dir) return;
  try {
    listBackups(dir); // Cartella assente: errore chiaro prima di iniziare a scrivere.
    makeBackup(db, dir, isoDate(new Date()));
    copyPhotos(photosDir, join(dir, 'scontrini'));
    backupError = '';
  } catch (error) {
    backupError = backupProblem(error);
  }
}

function backupState() {
  const dir = db.getSetting('backupDir');
  if (!dir) return { dir: '', days: [], error: '' };
  const auto = db.getSetting('backupAuto') === '1';
  try {
    return { dir, auto, days: listBackups(dir), error: backupError };
  } catch (error) {
    return { dir, auto, days: [], error: backupProblem(error) };
  }
}

const PHOTO = /\.(jpe?g|png|hei[cf]|webp|bmp|tiff?)$/i;
const photoKey = (name, size) => `${name}|${size}`;

/** Foto ancora da leggere nella cartella scelta, dalla più recente. I nomi con il punto davanti sono file nascosti del Mac. */
function receiptState() {
  const dir = db.getSetting('receiptsDir');
  if (!dir) return { dir: '', files: [], total: 0, error: '' };
  try {
    const seen = new Set(db.receiptFiles());
    const files = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && !entry.name.startsWith('.') && PHOTO.test(entry.name)).map(({ name }) => {
      const { size, mtimeMs } = statSync(join(dir, name));
      return { name, key: photoKey(name, size), time: mtimeMs };
    }).filter((file) => !seen.has(file.key)).sort((a, b) => b.time - a.time);
    return { dir, files: files.slice(0, 50), total: files.length, error: '' };
  } catch (error) {
    return { dir, files: [], total: 0, error: error.code === 'ENOENT' ? 'La cartella non si trova più.' : error.message };
  }
}

/** Toglie le foto rimaste senza movimenti. Solo alla chiusura: prima, l'eliminazione si può ancora annullare. */
function cleanPhotos() {
  const used = new Set(db.photos());
  if (existsSync(photosDir)) for (const name of readdirSync(photosDir)) if (!used.has(name)) rmSync(join(photosDir, name), { force: true });
}

/** Scrive la foto in attesa, se va conservata, e poi i dati. Se i dati falliscono la foto non resta. */
function storeReceipt(id, keep, store) {
  if (pending?.id !== id) throw new Error('Questa foto non è più aperta: leggila di nuovo.');
  const photo = keep ? `${id}.jpg` : null;
  if (photo) {
    mkdirSync(photosDir, { recursive: true });
    writeFileSync(join(photosDir, photo), pending.jpeg);
  }
  try {
    store({ file: pending.file, photo });
  } catch (error) {
    if (photo) rmSync(join(photosDir, photo), { force: true });
    throw error;
  }
  pending = null;
}

function registerApi() {
  // Il blocco sta qui e non nella pagina: finché il PIN non è giusto, nessun dato esce dall'archivio.
  const handle = (name, action, { whenLocked = false } = {}) => ipcMain.handle(name, (_event, ...args) => {
    if (lock.isLocked() && !whenLocked) throw new Error('App bloccata: inserisci il PIN.');
    return action(...args);
  });

  for (const name of DATA_API) handle(name, (...args) => db[name](...args));

  handle('receipts', receiptState);
  handle('chooseReceiptsDir', async () => {
    const { canceled, filePaths: [dir] } = await dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], {
      title: 'Scegli la cartella con le foto degli scontrini', properties: ['openDirectory', 'createDirectory'],
    });
    if (!canceled) db.setSetting('receiptsDir', dir);
  });
  /** Con `bytes` legge la foto scelta a mano, altrimenti quella con quel nome nella cartella. */
  handle('readReceipt', async (name, bytes) => {
    if (basename(name) !== name) throw new Error('Nome del file non valido.');
    const data = Buffer.from(bytes ?? await readFile(join(db.getSetting('receiptsDir'), name)));
    const { words, jpeg } = await readPhoto(name, data);
    const image = nativeImage.createFromBuffer(jpeg);
    const { width, height } = image.getSize();
    const side = width > height ? { width: Math.min(width, 2000) } : { height: Math.min(height, 2000) };
    pending = { id: randomUUID(), file: photoKey(name, data.length), jpeg: image.resize({ ...side, quality: 'best' }).toJPEG(70) };
    return { id: pending.id, words, image: pending.jpeg.toString('base64') };
  });
  handle('saveReceipt', ({ id, keep, movements }) => {
    if (!movements.length) throw new Error('Non c\'è nessun movimento da salvare.');
    storeReceipt(id, keep, (receipt) => db.addReceipt({ ...receipt, movements }));
  });
  handle('linkReceipt', ({ id, movementId }) => storeReceipt(id, true, (receipt) => db.linkReceipt({ ...receipt, movementId })));
  handle('skipReceipt', (file) => db.addReceipt({ file: String(file) }));
  handle('photo', (id) => {
    const name = db.movement(id)?.photo;
    const file = name && join(photosDir, name);
    if (!file || !existsSync(file)) throw new Error('La foto non è su questo computer: se l\'hai aggiunta dal telefono, si vede lì.');
    return readFileSync(file).toString('base64');
  });

  handle('readSpreadsheet', readSpreadsheet);
  handle('importMovements', (data) => {
    db.copyTo(join(app.getPath('userData'), `finanze-prima-import-${Date.now()}.db`));
    db.importMovements(data);
  });

  for (const name of ['isLocked', 'unlock', 'recover']) handle(name, lock[name], { whenLocked: true });
  for (const name of ['preparePin', 'confirmPin', 'removePin']) handle(name, lock[name]);
  handle('resetCommand', () => `${process.platform === 'win32' ? '& ' : ''}"${process.execPath}" --azzera-pin`, { whenLocked: true });

  handle('share', (action, ...args) => {
    if (!Object.hasOwn(share, action)) throw new Error('Azione non valida.');
    return share[action](...args);
  });
  handle('openDropbox', async () => shell.openExternal(await share.link()));

  const search = findUpdate(app.getVersion()).then((version) => { update = version; });
  handle('newVersion', async () => { await search; return update; }, { whenLocked: true });
  handle('openDownload', () => shell.openExternal(DOWNLOAD_PAGE));

  handle('settings', () => ({
    version: app.getVersion(), update, theme: nativeTheme.themeSource, dataFile, ...lock.state(), sync: share.state(), backup: backupState(),
  }));
  handle('setTheme', (theme) => {
    if (!THEMES.includes(theme)) throw new Error('Tema non valido.');
    db.setSetting('theme', theme);
    nativeTheme.themeSource = theme;
  });

  handle('chooseBackupDir', async () => {
    const { canceled, filePaths: [dir] } = await dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], {
      title: 'Scegli la cartella per le copie di sicurezza',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled) return;
    db.setSetting('backupDir', dir);
    db.removeSetting('backupAuto');
    backupError = '';
    // Se la cartella ha già la copia di oggi, prima va lasciata la possibilità di ripristinarla.
    if (!backupState().days.includes(isoDate(new Date()))) backup();
  });
  /** La cartella scelta da sola va bene: l'avviso in Home sparisce. */
  handle('keepBackupDir', () => db.removeSetting('backupAuto'));
  handle('backupNow', () => {
    backup();
    if (backupError) throw new Error(backupError);
  });
  // Mai a metà di uno scambio: i dati ripristinati non arriverebbero agli altri dispositivi.
  handle('restore', (day) => exclusive(() => {
    const result = restoreBackup(db, dataFile, db.getSetting('backupDir'), day);
    db = result.db;
    if (result.error) throw result.error;
    copyPhotos(join(db.getSetting('backupDir'), 'scontrini'), photosDir);
  }));
}

function start() {
  dataFile = join(app.getPath('userData'), 'finanze.db');
  photosDir = join(app.getPath('userData'), 'scontrini');
  try {
    db = openDb(dataFile);
    if (process.argv.includes('--azzera-pin')) lock.clear();
    lock.lock();
    nativeTheme.themeSource = db.getSetting('theme') ?? 'system';
    startBackups();
    // Recupera la copia se l'ultima chiusura non l'ha fatta.
    if (!backupState().days.includes(isoDate(new Date()))) backup();
    registerApi();
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate(MAC_MENU) : null);
    createWindow();
  } catch (error) {
    dialog.showErrorBox('Impossibile aprire i dati', `${error.message}\n\nFile: ${dataFile}\n\nIl file non è stato cancellato.`);
    app.quit();
  }
}

// Prima di tutto il resto, che usa già questa cartella. Una cartella scelta a mano per le prove non si tocca.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', dataFolder(app.getPath('userData'), ...OLD_NAMES.map((name) => join(app.getPath('appData'), name))));
}

// Una sola copia dell'app aperta alla volta: la seconda porta in primo piano la prima.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  // Le ultime modifiche partono prima di chiudere; senza rete si chiude lo stesso e partono la volta dopo.
  let leaving = false;
  app.on('before-quit', (event) => {
    if (leaving || !db || !share.state().connected || !share.state().pending) return;
    event.preventDefault();
    leaving = true;
    Promise.race([share.run(), new Promise((resolve) => { setTimeout(resolve, 5000); })]).catch(() => {}).finally(() => app.quit());
  });
  app.on('will-quit', () => {
    if (!db) return;
    try { cleanPhotos(); } catch {} // Una foto occupata si toglie alla prossima chiusura.
    if (db.changes()) backup();
    db.close();
  });
  // Senza await: a questo livello bloccherebbe l'avvio di Electron.
  app.whenReady().then(start);
}
