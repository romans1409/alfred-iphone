// Apre l'app installata con dati finti, la usa e salva le schermate. Si lancia a mano:
// node scripts/prova-app.mjs <programma> <cartella delle schermate>
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [,, program, out] = process.argv;
const PORT = 9377;
const MAC = process.platform === 'darwin';
const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'alfred-prova-'))); // Su Mac /var è un altro nome di /private/var.
const photo = join(import.meta.dirname, '..', 'test', 'scontrino-finto.jpg');
const app = spawn(program, [`--user-data-dir=${data}`, `--remote-debugging-port=${PORT}`], { stdio: 'inherit' });
let failed = 0;
const check = (name, ok, extra = '') => { console.log(ok ? 'PASS' : 'FAIL', name, extra); if (!ok) failed += 1; };

try {
  let target;
  for (let i = 0; i < 80 && !target; i += 1) {
    await sleep(250);
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* Non ancora pronta. */ }
  }
  if (!target) throw new Error('L\'app non si è aperta.');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => { socket.onopen = resolve; });
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data: text }) => {
    const message = JSON.parse(text);
    if (message.id) waiting.get(message.id)(message);
    else if (message.method === 'Runtime.exceptionThrown') check('errore nella pagina', false, text.slice(0, 400));
  };
  const send = (method, params = {}) => new Promise((resolve) => { waiting.set(id += 1, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const js = async (code) => {
    const { result } = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) return { error: result.exceptionDetails.exception?.description };
    return result.result.value;
  };
  const shot = async (name) => writeFileSync(join(out, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
  await send('Runtime.enable');
  await sleep(1000);

  const { dataFile } = await js('return await api.settings()');
  check('si apre con i dati di prova', dataFile?.startsWith(data), dataFile);
  const added = await js(`
    const day = new Date().toLocaleDateString('sv').slice(0, 8) + '01';
    const all = await api.categories();
    const spese = all.filter((c) => c.kind === 'spesa');
    await api.add({ date: day, categoryId: all.find((c) => c.kind === 'entrata').id, cents: 170000, note: 'Stipendio finto' });
    for (const [i, c] of spese.entries()) await api.add({ date: day, categoryId: c.id, cents: 1500 * (i + 1), note: 'Prova' });
    return (await api.recent()).length`);
  check('salva movimenti', added > 0, JSON.stringify(added));

  for (const theme of ['light', 'dark']) {
    await js(`await api.setTheme('${theme}')`);
    for (const route of ['home', 'aggiungi', 'storico', 'scontrini', 'budget', 'ricorrenti', 'obiettivi', 'conti', 'analisi', 'impostazioni']) {
      if (theme === 'dark' && !['home', 'storico'].includes(route)) continue;
      await js(`location.hash = '#/${route}'`);
      await sleep(500);
      const fits = await js(`const m = document.querySelector('main'); return m.innerText.length > 20 && m.scrollWidth <= m.clientWidth`);
      check(`pagina ${route} ${theme}`, fits === true, JSON.stringify(fits));
      await shot(`${route}-${theme}`);
    }
  }

  const photos = [['foto.jpg', photo]];
  if (MAC) {
    photos.push(['iphone.heic', join(data, 'iphone.heic')]);
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', photo, '--out', photos[1][1]], { stdio: 'ignore' });
    // Di traverso, capovolta, dritta e leggermente storta.
    for (const turn of [90, 180, 270, 86, 94]) {
      const file = join(data, `girata-${turn}.jpg`);
      execFileSync('/usr/bin/sips', ['--rotate', String(turn), photo, '--out', file], { stdio: 'ignore' });
      photos.push([`girata-${turn}.jpg`, file]);
    }
  }
  for (const [name, file] of photos) {
    const read = await js(`
      const { words, image } = await api.readReceipt('${name}', Uint8Array.from(atob('${readFileSync(file).toString('base64')}'), (c) => c.charCodeAt(0)));
      const { readReceipt } = await import('./receipt.js');
      return { ...readReceipt(words, '2026-12-24'), image, words }`);
    const { image = '', ...found } = read;
    writeFileSync(join(out, `letta-${name}.jpg`), Buffer.from(image, 'base64'));
    check(`scontrino ${name}`, read.cents === 390 && read.date === '2026-11-05' && read.shop === 'Bar Centrale' && image.length > 1000, JSON.stringify(found));
  }

  if (MAC) {
    let refused = '';
    try { execFileSync('npm', ['run', 'installa'], { stdio: 'pipe' }); } catch (error) { refused = String(error.stderr); }
    check('non si aggiorna mentre è aperta', /aperta/.test(refused), refused.trim());
  }

  const closed = new Promise((resolve) => { app.on('exit', resolve); });
  js('window.close()');
  check('si chiude da sola', await Promise.race([closed.then(() => true), sleep(8000, false)]));
} catch (error) {
  check('prova interrotta', false, error.stack);
} finally {
  app.kill();
  await sleep(500);
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

if (MAC && !failed) {
  const bundle = program.split('/Contents/')[0];
  execFileSync('npm', ['run', 'installa'], { stdio: 'inherit' });
  execFileSync('/usr/bin/open', [bundle]); // Come un doppio clic.
  await sleep(4000);
  let running = true;
  try { execFileSync('/usr/bin/pgrep', ['-f', join(bundle, 'Contents', 'MacOS')]); } catch { running = false; }
  check('dopo l\'aggiornamento si apre con un doppio clic', running);
  try { execFileSync('/usr/sbin/screencapture', ['-x', join(out, 'schermo.png')]); } catch { console.log('Schermo intero non catturabile.'); }
  if (running) execFileSync('/usr/bin/pkill', ['-f', join(bundle, 'Contents', 'MacOS')]);
}
console.log(failed ? `${failed} controlli falliti` : 'Tutto a posto');
process.exit(failed ? 1 : 0);
