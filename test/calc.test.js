import assert from 'node:assert/strict';
import test from 'node:test';
import { avoidWeekend, byCategoryAndDay, daysInMonth, formatPlain, formatTyping, goalOutlook, matchRecurring, nextDate, parseAmount, plannedByCategory, project, parseBalance, shiftMonth, totals, yearSummary } from '../src/ui/calc.js';

test('legge gli importi scritti all\'italiana', () => {
  const cases = {
    '12,5': 1250, '12.50': 1250, '1.234,56': 123456, '1.234': 123400, '1234,56': 123456,
    '-6,20': -620, ' 8 € ': 800, '0,99': 99, '4,35': 435,
    '': null, 'abc': null, '0': null, '1,234': null, '0.125': null, '1,2,3': null, '8+2': null,
  };
  for (const [text, cents] of Object.entries(cases)) assert.equal(parseAmount(text), cents, text);
});

test('il saldo iniziale può essere zero', () => {
  for (const [text, cents] of [['0', 0], ['0,00', 0], ['-150,5', -15050], ['', null], ['x', null]]) assert.equal(parseBalance(text), cents, text);
});

test('i risparmi non sono spese e riducono solo il disponibile', () => {
  const t = totals([
    { kind: 'entrata', cents: 200000 }, { kind: 'spesa', cents: 50000 },
    { kind: 'spesa', cents: -10000 }, { kind: 'risparmio', cents: 30000 },
  ]);
  assert.deepEqual(t, { income: 200000, expenses: 40000, savings: 30000, balance: 160000, available: 130000, rate: 0.8 });
  assert.equal(totals([]).rate, null);
});

test('raggruppa per categoria e giorno', () => {
  const row = byCategoryAndDay([
    { categoryId: 4, date: '2026-10-10', cents: 849 }, { categoryId: 4, date: '2026-10-10', cents: 13500 },
    { categoryId: 4, date: '2026-10-11', cents: 100 },
  ]).get(4);
  assert.equal(row.total, 14449);
  assert.equal(row.days.get(10), 14349);
});

test('mesi', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
  assert.equal(daysInMonth('2028-02'), 29);
});

const flow = (date, kind, cents, extra = {}) => ({ id: Math.random(), date, kind, cents, categoryId: kind === 'entrata' ? 1 : 4, ...extra });

test('proiezione: ultimi mesi, stesso mese dell\'anno prima e mese in corso', () => {
  const base = { recurring: [], start: 0 };
  assert.equal(project({ ...base, history: [flow('2026-12-01', 'entrata', 1000)], today: '2026-12-24' }), null, 'senza mesi chiusi non si stima');

  const history = [
    flow('2026-08-01', 'entrata', 999999),
    ...[['09', 1000, 400], ['10', 2000, 600], ['11', 3000, 800]].flatMap(([m, income, expense]) => [flow(`2026-${m}-01`, 'entrata', income), flow(`2026-${m}-02`, 'spesa', expense)]),
    flow('2026-12-01', 'spesa', 2900), flow('2026-12-31', 'spesa', 100), flow('2027-03-10', 'spesa', 50),
  ];
  const { rows, recent, closed } = project({ ...base, history, today: '2026-12-31', start: 10000 });
  assert.deepEqual([recent, closed], [['2026-09', '2026-10', '2026-11'], 4]);
  assert.deepEqual([rows.length, rows[0].month, rows.at(-1).month], [13, '2026-12', '2027-12']);
  // Ultimo giorno del mese: niente da stimare, e ciò che è già successo sta nel saldo di partenza.
  assert.deepEqual([rows[0].expenses, rows[0].saved, rows[0].balance], [3000, -3000, 10000]);
  // Gennaio 2026 non esiste: solo media recente.
  assert.deepEqual([rows[1].income, rows[1].expenses, rows[1].lastYear, rows[1].balance], [2000, 600, null, 11400]);
  assert.equal(rows[3].expenses, 650, 'un movimento già scritto nel futuro si aggiunge');
  // Dicembre 2027: 70% di 2000 + 30% di 0; 70% di 600 + 30% di 3000.
  assert.deepEqual([rows[12].income, rows[12].expenses, rows[12].lastYear], [1400, 1320, '2026-12']);

  // A metà mese si aggiunge metà della stima a ciò che c'è già; un movimento futuro del mese pesa sul saldo.
  const half = project({ ...base, history: [flow('2026-10-01', 'entrata', 3100), flow('2026-11-01', 'entrata', 500), flow('2026-11-20', 'spesa', 70)], today: '2026-11-15' }).rows[0];
  assert.deepEqual([half.income, half.balance], [2050, 1480]);
});

test('proiezione: una voce ricorrente non si conta due volte', () => {
  const rent = { id: 9, categoryId: 2, kind: 'spesa', cents: 50000, every: 1, day: 5, nextDate: '2026-12-05' };
  const history = ['09', '10', '11'].flatMap((m) => [
    flow(`2026-${m}-05`, 'spesa', 51000, { categoryId: 2 }), flow(`2026-${m}-07`, 'spesa', 9000, { categoryId: 2 }), flow(`2026-${m}-01`, 'entrata', 100000)]);
  assert.equal(matchRecurring(history, [rent]).size, 3);
  const before = project({ history, recurring: [], today: '2026-11-30', start: 0 }).rows[1].expenses;
  const plan = (item) => project({ history, recurring: [item], today: '2026-11-30', start: 0 }).rows;
  assert.deepEqual([before, plan(rent)[1].expenses], [60000, 59000]);
  // Una voce nuova, mai vista prima, si aggiunge; quella annuale cade solo nel suo mese.
  const insurance = { ...rent, id: 10, categoryId: 6, cents: 40000, every: 12, nextDate: '2027-03-31', day: 31 };
  assert.deepEqual(plan(insurance).slice(1, 6).map((r) => r.expenses), [60000, 60000, 60000, 100000, 60000]);
  // Una scadenza passata e non registrata pesa sul mese in corso.
  assert.equal(plan({ ...insurance, nextDate: '2026-10-31' })[0].expenses, 100000);
  // Con un tetto, la categoria si ferma lì.
  const capped = project({ history, recurring: [rent], today: '2026-11-30', start: 0, budgets: new Map([[2, 30000]]) }).rows;
  assert.deepEqual([capped[0].expenses, capped[1].expenses], [60000, 30000], 'ciò che è già speso resta');
});

test('riepilogo dell\'anno: totali, classifica e confronto alla pari', () => {
  const m = (date, kind, cents, categoryId = 4) => ({ date, kind, cents, categoryId });
  const year = [m('2027-10-05', 'entrata', 10000, 1), m('2027-10-10', 'spesa', 3000), m('2027-10-11', 'spesa', 1000, 9), m('2027-11-10', 'spesa', 5000), m('2027-11-28', 'spesa', 700),
    m('2027-11-02', 'spesa', -200, 7), m('2027-03-01', 'risparmio', 500, 16)];
  const last = [m('2026-10-31', 'spesa', 2000), m('2026-11-10', 'spesa', 4000), m('2026-11-25', 'spesa', 9999), m('2026-12-01', 'spesa', 9999)];
  const s = yearSummary(year, last, '2027-11-20');
  assert.deepEqual(s.months.map((x) => [x.month, x.income, x.expenses, x.savings]), [['03', 0, 0, 500], ['10', 10000, 4000, 0], ['11', 0, 5500, 0]]);
  assert.deepEqual([s.sum.expenses, s.sum.balance], [9500, 500]);
  assert.deepEqual(s.ranking.map((r) => [r.categoryId, r.total, r.average]), [[4, 8700, 2900], [9, 1000, 333]], 'un rimborso netto non entra in classifica');
  // Fino al 20 novembre: 3000 + 5000 contro 2000 + 4000. Dicembre manca quest'anno, quindi non conta.
  assert.deepEqual([s.common, s.now.expenses, s.then.expenses, s.ranking[0].change], [['10', '11'], 8800, 6000, 2000]);
  assert.deepEqual([yearSummary(year, last, '2028-05-01').then.expenses, yearSummary(year, [], '2028-05-01').ranking[0].change], [15999, null]);
  assert.deepEqual(yearSummary([], last, '2027-11-20').ranking, []);
});

test('scadenze: giorno 31, settimane e fine settimana', () => {
  const monthly = { every: 1, day: 31 };
  assert.equal(nextDate(monthly, '2027-01-31'), '2027-02-28');
  assert.equal(nextDate(monthly, '2027-02-28'), '2027-03-31');
  assert.equal(nextDate(monthly, '2027-03-31', -1), '2027-02-28');
  assert.equal(nextDate({ every: 3, day: 5 }, '2026-12-05'), '2027-03-05');
  assert.equal(nextDate({ unit: 'week', every: 2, day: 0 }, '2026-12-24'), '2027-01-07');
  assert.equal(nextDate({ unit: 'week', every: 1, day: 0 }, '2027-03-25'), '2027-04-01', 'l\'ora legale non sposta il giorno');
  // 30 gennaio 2027 è sabato, 31 domenica, 29 venerdì.
  const moved = (weekend) => ['2027-01-29', '2027-01-30', '2027-01-31'].map((date) => avoidWeekend(date, weekend));
  assert.deepEqual(moved('before'), ['2027-01-29', '2027-01-29', '2027-01-29']);
  assert.deepEqual(moved('after'), ['2027-01-29', '2027-02-01', '2027-02-01']);
  assert.deepEqual(moved(''), ['2027-01-29', '2027-01-30', '2027-01-31']);
});

test('voci settimanali, a termine, spostate e trasferimenti nelle proiezioni', () => {
  const planned = (item, month) => plannedByCategory([{ id: 1, categoryId: 4, cents: 1000, unit: 'month', every: 1, day: 31, ...item }], '2026-12', '2027-12').get(month, 4);
  const weekly = { unit: 'week', nextDate: '2027-01-01' };
  assert.deepEqual([planned(weekly, '2027-01'), planned(weekly, '2027-02')], [5000, 4000]);
  const ending = { nextDate: '2026-12-31', endDate: '2027-02-28' };
  assert.deepEqual(['2027-01', '2027-02', '2027-03'].map((m) => planned(ending, m)), [1000, 1000, 0], 'l\'ultima scadenza è compresa');
  assert.equal(planned({ nextDate: '2027-03-31', endDate: '2027-02-28' }, '2027-03'), 0, 'una voce conclusa non pesa');
  // 31 gennaio 2027 è domenica: con "lunedì dopo" l'addebito passa a febbraio.
  const after = { nextDate: '2027-01-31', weekend: 'after' };
  assert.deepEqual([planned(after, '2027-01'), planned(after, '2027-02')], [0, 1000]);
  const transfer = { id: 3, categoryId: null, toAccountId: 2, kind: 'trasferimento', cents: 5000, every: 1, day: 1, nextDate: '2026-12-01' };
  const history = [flow('2026-11-01', 'entrata', 100)];
  const plan = (recurring) => project({ history, recurring, today: '2026-12-24', start: 0 }).rows;
  assert.deepEqual(plan([transfer]), plan([]));
});

test('una voce settimanale riconosce una spesa per settimana', () => {
  const lesson = { id: 1, categoryId: 4, kind: 'spesa', cents: 2000, unit: 'week', every: 1, day: 0, nextDate: '2026-12-01' };
  const history = ['2026-11-03', '2026-11-10', '2026-11-11', '2026-11-18', '2026-11-24'].map((date) => flow(date, 'spesa', 2000));
  const matched = matchRecurring(history, [lesson]);
  assert.equal(matched.size, 4, 'il doppione dell\'11 novembre resta fuori');
});

test('obiettivi: rata mensile e confronto con le proiezioni', () => {
  const rows = [{ month: '2026-12', balance: 1100 }, { month: '2027-01', balance: 1500 }];
  const goal = (dueDate, target, saved = 0) => ({ dueDate, target, saved });
  const [a, b, c, d] = goalOutlook([goal('2026-11-01', 100, 100), goal('2026-12-31', 300, 200), goal('2027-01-31', 500), goal('2030-01-01', 10)], rows, '2026-12-24', 1000);
  assert.deepEqual([a.late, a.monthly, a.short], [true, null, null]);
  assert.deepEqual([b.monthly, b.short], [100, 0]);
  assert.deepEqual([c.monthly, c.short], [250, 100], 'prima si copre l\'obiettivo che scade prima');
  assert.equal(d.short, null, 'oltre le proiezioni non si giudica');
});

test('caselle di denaro: ciò che si vede si rilegge con lo stesso valore', () => {
  assert.equal(formatTyping(0), '');
  assert.equal(formatPlain(parseBalance('123456789')), '123.456.789,00');
  for (const cents of [0, 5, 50, 1250, -620, 170000, -123456789, 12345678900]) {
    assert.equal(parseBalance(formatPlain(cents)), cents);
    if (cents) assert.equal(parseBalance(formatTyping(cents)), cents);
  }
});
