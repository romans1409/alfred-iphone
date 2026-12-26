// Prepara in out/ il file da dare agli altri: Alfred-Windows.exe su Windows, Alfred-Mac.dmg su Mac.
// Su Windows serve Inno Setup (iscc). Di solito lo lancia GitHub: vedi .github/workflows/file.yml.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { build } from './install.js';

const root = join(import.meta.dirname, '..');
const out = join(root, 'out');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

if (process.platform === 'darwin') {
  const disk = join(out, 'disco');
  rmSync(disk, { recursive: true, force: true });
  mkdirSync(disk, { recursive: true });
  build(join(disk, 'Alfred.app'));
  symlinkSync('/Applications', join(disk, 'Applicazioni')); // Si trascina l'app qui sopra.
  execFileSync('/usr/bin/hdiutil', ['create', '-volname', 'Alfred', '-srcfolder', disk, '-format', 'UDZO', '-ov', join(out, 'Alfred-Mac.dmg')], { stdio: 'inherit' });
} else {
  build(join(out, 'windows'));
  execFileSync('iscc', ['/Q', `/DVersione=${version}`, join(root, 'scripts', 'windows.iss')], { stdio: 'inherit' });
}
