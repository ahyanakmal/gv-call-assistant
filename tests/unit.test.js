import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone } from '../lib/phone.js';
import { parseCsv, rowsToContacts, toCsv } from '../lib/csv.js';
import { applySignal, step, checkStale } from '../lib/state.js';
import { DEFAULT_SESSION } from '../lib/store.js';

test('phone: equivalent formats collapse to one E.164', () => {
  for (const v of ['+1 212-555-0100', '12125550100', '(212) 555-0100', '212.555.0100', '1-212-555-0100'])
    assert.equal(normalizePhone(v).e164, '+12125550100', v);
});
test('phone: invalid inputs', () => {
  const r = (v) => normalizePhone(v).reason;
  assert.equal(r('555-0123'), 'too_short');
  assert.equal(r('1.21255501E+10'), 'excel_scientific');
  assert.equal(r('(212) 055-0100'), 'nanp_exchange');
  assert.equal(r('(112) 555-0100'), 'nanp_area');
  assert.equal(r(''), 'empty');
  assert.equal(r('CALL ME'), 'has_letters');
  assert.equal(r('923001234567'), 'too_long_or_missing_plus');
});
test('phone: intl and extension', () => {
  const a = normalizePhone('+92 300 1234567'); assert.deepEqual([a.ok, a.e164, a.intl], [true, '+923001234567', true]);
  const b = normalizePhone('212-555-0100 x22'); assert.deepEqual([b.e164, b.ext], ['+12125550100', '22']);
});
test('csv: quotes, BOM, CRLF, semicolons', () => {
  const rows = parseCsv('\uFEFFname,phone,notes\r\n"Doe, John","+1 212-555-0100","said ""call"" later"\r\nJane,2125550101,\r\n');
  assert.equal(rows.length, 3); assert.equal(rows[1][0], 'Doe, John'); assert.equal(rows[1][2], 'said "call" later');
  assert.equal(parseCsv('a;b\n1;2').length, 2); assert.deepEqual(parseCsv('a;b\n1;2')[1], ['1', '2']);
  assert.throws(() => parseCsv('a,b\n"oops,1'));
});
test('csv: header aliases + extra columns', () => {
  const { items } = rowsToContacts(parseCsv('Carrier Name,Mobile,State,Comments\nABC Trucking,2125550100,TX,hi'));
  assert.equal(items[0].company, 'ABC Trucking'); assert.equal(items[0].phone, '2125550100'); assert.deepEqual(items[0].extra, { State: 'TX' }); assert.equal(items[0].notes, 'hi');
  assert.ok(rowsToContacts(parseCsv('a,b\n1,2')).error);
});
test('csv: export guards formulas, quotes', () => {
  const t = toCsv(['name', 'phone'], [{ name: '=cmd()', phone: '12125550100' }, { name: 'a,"b"', phone: '1' }], ['phone']);
  assert.ok(t.includes("'=cmd()")); assert.ok(t.includes('"a,""b"""'));
});
const fresh = () => ({ ...DEFAULT_SESSION, currentId: 'x' });
test('state: full call lifecycle with debounce', () => {
  const se = fresh(); let t = 1000;
  applySignal(se, { callUiPresent: true, timerText: null }, t); assert.equal(se.callState, 'CALLING');
  t += 2000; applySignal(se, { callUiPresent: true, timerText: '0:01' }, t); assert.equal(se.callState, 'IN_CALL');
  t += 1000; applySignal(se, { callUiPresent: true, timerText: '0:02' }, t);
  t += 5000; step(se, t, false); assert.equal(se.callState, 'IN_CALL', 'stalled timer must not downgrade');
  applySignal(se, { callUiPresent: false }, t); assert.equal(se.callState, 'IN_CALL', 'single missing frame must not end call');
  t += 1000; step(se, t, false); assert.equal(se.callState, 'IN_CALL');
  t += 600; step(se, t, false); assert.equal(se.callState, 'ENDED');
});
test('state: flicker of UI does not end call', () => {
  const se = fresh(); let t = 0;
  applySignal(se, { callUiPresent: true, timerText: '0:01' }, t);
  t += 800; applySignal(se, { callUiPresent: false }, t); t += 400; applySignal(se, { callUiPresent: true, timerText: '0:03' }, t);
  t += 3000; step(se, t, false); assert.equal(se.callState, 'IN_CALL');
});
test('state: UNKNOWN never ends a call and recovers', () => {
  const se = fresh(); let t = 0;
  applySignal(se, { callUiPresent: true, timerText: '0:05' }, t);
  t += 20000; assert.deepEqual(checkStale(se, t), ['state:UNKNOWN']); assert.equal(se.callState, 'UNKNOWN');
  step(se, t + 5000, false); assert.equal(se.callState, 'UNKNOWN');
  applySignal(se, { callUiPresent: true, timerText: '0:25' }, t + 6000); assert.equal(se.callState, 'IN_CALL');
});
test('state: unknown then UI gone needs a stable absence', () => {
  const se = fresh(); let t = 0;
  applySignal(se, { callUiPresent: true, timerText: '0:05' }, t); t += 20000; checkStale(se, t);
  applySignal(se, { callUiPresent: false }, t); assert.equal(se.callState, 'IN_CALL');
  step(se, t + 1600, false); assert.equal(se.callState, 'ENDED');
});
test('state: ENDED waits for disposition; no contact -> IDLE', () => {
  const se = fresh(); let t = 0;
  applySignal(se, { callUiPresent: true }, t); t += 100; applySignal(se, { callUiPresent: false }, t); t += 1600; step(se, t, false);
  assert.equal(se.callState, 'ENDED'); applySignal(se, { callUiPresent: true }, t + 10); assert.equal(se.callState, 'ENDED');
  const s2 = { ...DEFAULT_SESSION }; applySignal(s2, { callUiPresent: true }, 0); applySignal(s2, { callUiPresent: false }, 100); step(s2, 1700, false);
  assert.equal(s2.callState, 'IDLE');
});
