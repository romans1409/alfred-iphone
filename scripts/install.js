// Installa Alfred sul computer. Rilanciarlo dopo una modifica aggiorna l'app installata.
// Windows: cartella in %LOCALAPPDATA% e icona sul desktop. Mac: app nella cartella Applicazioni.
// I dati non vengono toccati: stanno in un'altra cartella (vedi README).
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OLD_NAMES } from '../src/datadir.js';

const root = join(import.meta.dirname, '..');
const MAC = process.platform === 'darwin';
const EXE = 'Alfred.exe';
const RESOURCES = MAC ? join('Contents', 'Resources') : 'resources';

/** Vero solo per una cartella creata da questo programma: è l'unica che si può sostituire. */
function isOurs(folder) {
  try {
    return ['alfred', 'ambrogio', 'app-finance'].includes(JSON.parse(readFileSync(join(folder, RESOURCES, 'app', 'package.json'), 'utf8')).name);
  } catch {
    return false;
  }
}

/** Il Mac lascia sostituire un'app aperta, che poi si blocca: va controllato prima. */
function isOpenOnMac(target) {
  try {
    execFileSync('/usr/bin/pgrep', ['-f', join(target, 'Contents', 'MacOS')]);
    return true;
  } catch (error) {
    if (error.status === 1) return false; // Nessun programma trovato.
    throw error;
  }
}

/** Nome, icona e firma locale: senza una firma coerente macOS può rifiutare l'app. */
function finishMac(bundle) {
  const plist = join(bundle, 'Contents', 'Info.plist');
  for (const [key, value] of [['CFBundleName', 'Alfred'], ['CFBundleDisplayName', 'Alfred'], ['CFBundleIdentifier', 'it.alfred']]) {
    execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist]);
  }
  copyFileSync(join(root, 'src', 'icon.icns'), join(bundle, RESOURCES, 'electron.icns'));
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' });
}

function createShortcut(target, desktop) {
  // I percorsi passano come variabili: così spazi e accenti non danno problemi.
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'
    $desktop = if ($env:AF_DESKTOP) { $env:AF_DESKTOP } else { [Environment]::GetFolderPath('Desktop') }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut((Join-Path $desktop 'Alfred.lnk'))
    $link.TargetPath = Join-Path $env:AF_TARGET '${EXE}'
    $link.WorkingDirectory = $env:AF_TARGET
    $link.IconLocation = (Join-Path $env:AF_TARGET 'resources\\app\\src\\icon.ico') + ',0'
    $link.Description = 'Gestione delle finanze personali'
    $link.Save()
    foreach ($name in $env:AF_OLD -split ';') {
      $old = Join-Path $desktop "$name.lnk"
      $program = Join-Path (Split-Path $env:AF_TARGET) "$name\\$name.exe"
      if ((Test-Path -LiteralPath $old) -and $shell.CreateShortcut($old).TargetPath -eq $program) { Remove-Item -LiteralPath $old }
    }`], { env: { ...process.env, AF_TARGET: target, AF_OLD: OLD_NAMES.join(';'), AF_DESKTOP: desktop ?? '' }, windowsHide: true });
}

/** Mette insieme in `fresh` l'app completa, pronta da installare o da distribuire. */
export function build(fresh) {
  if (existsSync(fresh)) rmSync(fresh, { recursive: true });
  const electron = join(root, 'node_modules', 'electron');
  const dist = join(electron, 'dist');
  // npm install non scarica Electron: lo fa questo programma, che non fa niente se è già a posto.
  execFileSync(process.execPath, [join(electron, 'install.js')], { stdio: 'inherit' });
  // Su Mac l'app contiene collegamenti interni, da copiare così come sono.
  cpSync(MAC ? join(dist, 'Electron.app') : dist, fresh, { recursive: true, verbatimSymlinks: true });
  rmSync(join(fresh, RESOURCES, 'default_app.asar'));
  for (const item of ['package.json', 'src']) cpSync(join(root, item), join(fresh, RESOURCES, 'app', item), { recursive: true });
  if (MAC) finishMac(fresh);
  else renameSync(join(fresh, 'electron.exe'), join(fresh, EXE));
}

export function install(target, desktop) {
  if (existsSync(target) && !isOurs(target)) throw new Error(`Esiste già un'altra cartella con questo nome: ${target}`);
  // Chi ha l'app con un nome precedente passa a quello nuovo.
  const legacy = OLD_NAMES.map((name) => join(dirname(target), MAC ? `${name}.app` : name)).find(isOurs);
  const installed = !existsSync(target) && legacy ? legacy : target;
  if (MAC && isOpenOnMac(installed)) throw new Error('L\'app è aperta: chiudila e riprova.');
  const [fresh, old] = ['nuova', 'vecchia'].map((name) => (MAC ? target.replace(/\.app$/, `.${name}.app`) : `${target}.${name}`));
  if (existsSync(old)) rmSync(old, { recursive: true });
  build(fresh);

  if (existsSync(installed)) {
    try {
      renameSync(installed, old);
    } catch (error) {
      rmSync(fresh, { recursive: true });
      throw new Error(MAC ? `Il Mac non permette di sostituire l'app: ${error.message}` : 'L\'app è aperta: chiudila e riprova.');
    }
  }
  renameSync(fresh, target);
  if (existsSync(old)) rmSync(old, { recursive: true });
  if (!MAC) createShortcut(target, desktop);
}

if (import.meta.main) {
  try {
    console.log('Installo Alfred...');
    install(MAC ? '/Applications/Alfred.app' : join(process.env.LOCALAPPDATA, 'Programs', 'Alfred'));
    console.log(MAC ? 'Fatto: trovi "Alfred" nella cartella Applicazioni.' : 'Fatto: trovi l\'icona "Alfred" sul desktop.');
  } catch (error) {
    console.error(`Non installata. ${error.message}`);
    process.exitCode = 1;
  }
}
