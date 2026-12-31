// Integration test of the service worker with a mocked chrome API.
import test from 'node:test';
import assert from 'node:assert/strict';
const store = {}, navs = []; let onMsg, onStartup;
globalThis.chrome = {
  storage: { local: {
    get: async (keys) => { const ks = Array.isArray(keys) ? keys : keys == null ? Object.keys(store) : [keys]; const o = {}; for (const k of ks) if (k in store) o[k] = structuredClone(store[k]); return o; },
    set: async (o) => { for (const [k, v] of Object.entries(o)) store[k] = structuredClone(v); },
    clear: async () => { for (const k of Object.keys(store)) delete store[k]; } } },
  tabs: { query: async () => [{ id: 7, url: 'https://voice.google.com/u/0/calls', active: true }], get: async (id) => ({ id, url: 'https://voice.google.com/u/0/calls' }),
    update: async (id, p) => { navs.push(p.url); return {}; }, sendMessage: async (_tabId, msg) => {
      if (msg?.type === 'collect') return { callUiPresent: false, dialInputValue: '' };
      if (msg?.type === 'prepareDial') return { ok: true, method: 'input' };
      if (msg?.type === 'executeDial') return { ok: true, method: 'call_button' };
      return { ok: false };
    }, onRemoved: { addListener() {} } },
  alarms: { get: async () => null, create() {}, onAlarm: { addListener() {} } },
  runtime: { onMessage: { addListener: (f) => (onMsg = f) }, onInstalled: { addListener() {} }, onStartup: { addListener: (f) => (onStartup = f) } },
  sidePanel: { setPanelBehavior: async () => {} }, scripting: { executeScript: async () => {} },
};
await import('../background/service-worker.js');
const send = (msg, tab) => new Promise(res => onMsg(msg, { tab: tab ? { id: tab } : undefined }, res));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sess = () => store.session;
const sig = (s) => send({ type: 'signals', s }, 7);

test('full workflow', async () => {
  const csv = 'name,phone,company\nA One,212-555-0101,ACo\nB Two,(212) 555-0102,BCo\nA dup,+1 212 555 0101,X\nBad,555-0123,Y\nC Three,2125550103,CCo\n';
  const r = await send({ type: 'import', text: csv });
  assert.deepEqual([r.result.added, r.result.dupInFile, r.result.invalid.length], [3, 1, 1]);
  assert.equal((await send({ type: 'import', text: csv })).result.dupExisting, 3);
  await send({ type: 'setSettings', settings: { cooldownSec: 0, maxAttempts: 2 } });
  const s = await send({ type: 'start' }); assert.ok(s.ok, s.error);
  assert.equal(sess().currentId, '+12125550101'); assert.equal(store.contacts['+12125550101'].status, 'IN_PROGRESS');
  assert.ok(navs.at(-1).includes('%2B12125550101'));
  const d0 = await send({ type: 'disposition', contactId: '+12125550101', result: 'CONNECTED' }); assert.ok(d0.ok);
  assert.equal(store.contacts['+12125550101'].status, 'CONNECTED');
  await sleep(400);
  assert.equal(sess().currentId, '+12125550102', 'next contact prepared after disposition');
  // call lifecycle on contact B
  await sig({ callUiPresent: true, timerText: null }); assert.equal(sess().callState, 'CALLING');
  await sig({ callUiPresent: true, timerText: '0:01' }); assert.equal(sess().callState, 'IN_CALL');
  await sig({ callUiPresent: false }); assert.equal(sess().callState, 'IN_CALL');
  await sleep(1900); assert.equal(sess().callState, 'ENDED', 'ended after stable absence');
  await sig({ callUiPresent: false }); assert.equal(sess().callState, 'ENDED');
  const bad = await send({ type: 'disposition', contactId: '+12125550999', result: 'BUSY' }); assert.equal(bad.ok, false);
  await send({ type: 'disposition', contactId: '+12125550102', result: 'NO_ANSWER' });
  assert.equal(store.contacts['+12125550102'].status, 'QUEUED', 'requeued under max attempts');
  assert.equal(store.contacts['+12125550102'].order > store.contacts['+12125550103'].order, true);
  const dbl = await send({ type: 'disposition', contactId: '+12125550102', result: 'NO_ANSWER' });
  assert.equal(dbl.ok === false || sess().currentId !== '+12125550102', true, 'double click safe');
  await sleep(400);
  assert.equal(sess().currentId, '+12125550103');
});
test('pause, second tab ignored, stop', async () => {
  await send({ type: 'pause' }); assert.equal(sess().runState, 'PAUSED');
  await send({ type: 'signals', s: { callUiPresent: true } }, 99); assert.equal(sess().uiPresent, false, 'other tab ignored');
  await send({ type: 'resume' }); assert.equal(sess().runState, 'RUNNING');
  const st = await send({ type: 'stop' }); assert.ok(st.ok); assert.equal(sess().runState, 'STOPPED');
  assert.equal(store.contacts['+12125550103'].status, 'QUEUED', 'untouched contact returned to queue');
});
test('crash recovery marks NEEDS_REVIEW, never auto-redials', async () => {
  await send({ type: 'start' }); const id = sess().currentId; assert.ok(id);
  const before = navs.length; await onStartup(); await sleep(50);
  assert.equal(store.contacts[id].status, 'NEEDS_REVIEW'); assert.equal(sess().runState, 'PAUSED'); assert.equal(sess().currentId, id);
  await send({ type: 'tick' }); assert.equal(navs.length, before, 'no navigation after recovery');
  await send({ type: 'disposition', contactId: id, result: 'WRONG_NUMBER' }); assert.equal(store.contacts[id].status, 'WRONG_NUMBER');
});
test('DNC import blocks re-add, export & backup roundtrip', async () => {
  await send({ type: 'import', text: 'phone\n2125550103\n', mode: 'dnc' });
  assert.equal(store.contacts['+12125550103'].status, 'DNC');
  const csv = (await send({ type: 'exportCsv' })).result; assert.ok(csv.startsWith('name,phone,company,notes,status'));
  const bk = (await send({ type: 'exportBackup' })).result;
  await send({ type: 'deleteAll' }); assert.equal(Object.keys(store).length, 0);
  assert.equal((await send({ type: 'restore', text: bk })).result, 3);
  assert.equal((await send({ type: 'restore', text: '{"x":1}' })).ok, false);
});
