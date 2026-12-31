import { normalizePhone } from '../lib/phone.js';
import { parseCsv, rowsToContacts, toCsv } from '../lib/csv.js';
import { load, mutate, log, DEFAULT_SETTINGS, DEFAULT_SESSION } from '../lib/store.js';
import { applySignal, step, checkStale, resetCall } from '../lib/state.js';

const GV_MATCH = 'https://voice.google.com/*';
const DEEPLINK = n => 'https://voice.google.com/u/0/calls?a=nc,' + encodeURIComponent(n); // TODO-VERIFY
const RESULTS = ['CONNECTED', 'NO_ANSWER', 'VOICEMAIL', 'BUSY', 'WRONG_NUMBER', 'CALLBACK', 'DNC', 'SKIPPED'];
const REQUEUE = ['NO_ANSWER', 'BUSY', 'VOICEMAIL'];
const maxOrder = c => Object.values(c).reduce((m, x) => Math.max(m, x.order || 0), 0);
const isGv = u => typeof u === 'string' && u.startsWith('https://voice.google.com/');

// ---- registration (top level, once per wake) ----
try { chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {}); } catch {}
chrome.alarms.get('tick').then(a => { if (!a) chrome.alarms.create('tick', { periodInMinutes: 0.5 }); });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'tick') tick().catch(() => {}); });
chrome.runtime.onInstalled.addListener(async () => {
  chrome.alarms.create('tick', { periodInMinutes: 0.5 });
  await recover();
  try { // inject into already-open Google Voice tabs so no manual reload is needed
    for (const t of await chrome.tabs.query({ url: GV_MATCH }))
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content/gv-adapter.js'] }).catch(() => {});
  } catch {}
});
chrome.runtime.onStartup.addListener(() => recover());
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await mutate((d, touch) => {
    const se = d.session; if (se.tabId !== tabId) return;
    se.tabId = null; se.adapterHealth = 'NO_SIGNAL'; se.uiPresent = false;
    if (se.runState === 'RUNNING') { se.runState = 'PAUSED'; se.blocked = 'Google Voice tab was closed'; }
    if (se.callState === 'CALLING' || se.callState === 'IN_CALL') { se.prevState = se.callState; se.callState = 'UNKNOWN'; }
    touch('session');
  }, ['session']);
});

// Crash / reload recovery: ONLY on browser start or extension (re)load - never on a normal wake-up.
async function recover() {
  await mutate((d, touch) => {
    const se = d.session; let first = null;
    for (const c of Object.values(d.contacts)) if (c.status === 'IN_PROGRESS') {
      c.status = 'NEEDS_REVIEW'; first = first || c.id; log(d, touch, c.id, 'needs_review', 'restart');
    }
    if (first && !se.currentId) se.currentId = first;
    if (first || se.runState === 'RUNNING') {
      se.runState = 'PAUSED';
      se.blocked = first ? 'Restarted: save a result for the current contact, then press Resume.' : '';
    }
    resetCall(se); se.tabId = null; se.adapterHealth = 'NO_SIGNAL'; se.prepare = null; se.uiPresent = false;
    touch('contacts', 'session');
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try { sendResponse({ ok: true, result: await handle(msg, sender) }); }
    catch (e) { sendResponse({ ok: false, error: (e && e.message) || String(e) }); }
  })();
  return true; // keep the channel open for the async response
});

async function handle(msg, sender) {
  switch (msg.type) {
    case 'signals': return onSignals(msg.s, sender.tab && sender.tab.id);
    case 'tick': await tick(); return true;
    case 'start': case 'resume': return start();
    case 'pause': return pause();
    case 'stop': return stop();
    case 'disposition': return disposition(msg);
    case 'callFinished': return callFinished();
    case 'reprepare': return reprepare();
    case 'import': return importCsv(msg.text, msg.mode === 'dnc');
    case 'requeue': return requeue(msg.id, !!msg.force);
    case 'setSettings': return setSettings(msg.settings || {});
    case 'exportCsv': return exportCsv();
    case 'exportBackup': return exportBackup();
    case 'restore': return restore(msg.text);
    case 'deleteAll': await mutate(async () => { await chrome.storage.local.clear(); }); return true;
    default: throw new Error('Unknown command: ' + msg.type);
  }
}

// ---- signals / state ----
async function onSignals(s, tabId) {
  const r = await mutate((d, touch) => {
    const se = d.session, now = Date.now();
    if (se.tabId && tabId !== se.tabId) { // a different Google Voice tab: ignore it
      if (se.runState === 'RUNNING' && se.warning !== 'A second Google Voice tab is open - it is ignored.') {
        se.warning = 'A second Google Voice tab is open - it is ignored.'; touch('session');
      }
      return { recheck: false };
    }
    if (!se.tabId && tabId) se.tabId = tabId;
    const ev = applySignal(se, s || {}, now);
    ev.forEach(e => log(d, touch, se.currentId, 'state', e));
    touch('session');
    return { recheck: se.uiAbsentSince != null && (se.callState === 'CALLING' || se.callState === 'IN_CALL') };
  }, ['session', 'history']);
  if (r && r.recheck) setTimeout(() => tick().catch(() => {}), 1700);
  return true;
}

async function tick() {
  const r = await mutate((d, touch) => {
    const se = d.session, now = Date.now(), before = JSON.stringify(se);
    let ev = checkStale(se, now);
    if (!ev.length && se.callState !== 'UNKNOWN') ev = step(se, now, false);
    ev.forEach(e => log(d, touch, se.currentId, 'state', e));
    if (JSON.stringify(se) !== before) touch('session');
    return { recheck: se.uiAbsentSince != null && (se.callState === 'CALLING' || se.callState === 'IN_CALL') };
  }, ['session', 'history']);
  if (r && r.recheck) setTimeout(() => tick().catch(() => {}), 1700);
  await maybeAdvance();
}

// ---- runner ----
async function pickTab(preferId) {
  if (preferId) { try { const t = await chrome.tabs.get(preferId); if (isGv(t.url)) return { id: t.id, multi: false }; } catch {} }
  const tabs = await chrome.tabs.query({ url: GV_MATCH });
  if (!tabs.length) return null;
  const t = tabs.find(x => x.active) || tabs[0];
  return { id: t.id, multi: tabs.length > 1 };
}
async function start() {
  const r = await mutate(async (d, touch) => {
    const se = d.session;
    if (se.runState === 'RUNNING') throw new Error('Already running');
    const hasWork = se.currentId || Object.values(d.contacts).some(c => c.status === 'QUEUED');
    if (!hasWork) throw new Error('Queue is empty - import a CSV first');
    const tab = await pickTab(se.tabId);
    if (!tab) throw new Error('Open voice.google.com in a Chrome tab first');
    se.tabId = tab.id; se.runState = 'RUNNING'; se.blocked = '';
    se.warning = tab.multi ? 'More than one Google Voice tab is open - using one, ignoring the rest.' : '';
    log(d, touch, se.currentId, 'run', 'start'); touch('session');
  });
  await maybeAdvance();
  return r;
}
async function pause() {
  await mutate((d, touch) => {
    if (d.session.runState !== 'RUNNING') throw new Error('Not running');
    d.session.runState = 'PAUSED'; log(d, touch, d.session.currentId, 'run', 'pause'); touch('session');
  }, ['session', 'history']);
  return true;
}
async function stop() {
  return mutate((d, touch) => {
    const se = d.session; let note = '';
    const c = se.currentId && d.contacts[se.currentId];
    if (c && c.status === 'IN_PROGRESS' && !se.callSeen && se.callState === 'IDLE') {
      c.status = 'QUEUED'; se.currentId = null; se.prepare = null; touch('contacts');
    } else if (c) note = 'The current contact still needs a result.';
    se.runState = 'STOPPED'; se.blocked = ''; log(d, touch, null, 'run', 'stop'); touch('session');
    return note;
  });
}
async function maybeAdvance() {
  const r = await mutate(async (d, touch) => {
    const se = d.session, now = Date.now();
    if (se.runState !== 'RUNNING' || se.currentId) return null;
    if (now < se.cooldownUntil) return { wait: se.cooldownUntil - now };
    if (se.callState !== 'IDLE' || se.uiPresent) {
      if (se.blocked !== 'Waiting for the call screen to close') { se.blocked = 'Waiting for the call screen to close'; touch('session'); }
      return null;
    }
    let next = null;
    for (const c of Object.values(d.contacts)) if (c.status === 'QUEUED' && (!next || c.order < next.order)) next = c;
    if (!next) { se.runState = 'STOPPED'; se.blocked = 'Queue finished'; log(d, touch, null, 'run', 'queue_finished'); touch('session'); return null; }
    const tab = await pickTab(se.tabId);
    if (!tab) { se.runState = 'PAUSED'; se.tabId = null; se.blocked = 'Google Voice tab not found - open voice.google.com, then Resume'; touch('session'); return null; }
    se.tabId = tab.id; se.blocked = '';
    next.status = 'IN_PROGRESS'; se.currentId = next.id; resetCall(se); se.prepare = null;
    log(d, touch, next.id, 'prepare', null); touch('contacts', 'session');
    return { prepare: next.id };
  });
  if (r && r.wait) setTimeout(() => maybeAdvance().catch(() => {}), r.wait + 50);
  if (r && r.prepare) await prepareDial(r.prepare);
}
async function sendToAdapter(tabId, message, timeoutMs = 9000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await chrome.tabs.sendMessage(tabId, message);
      if (last) return last;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  return last || { ok: false, error: 'Google Voice adapter is not ready' };
}

async function prepareDial(id) {
  const d = await load(['session', 'contacts', 'settings']);
  const c = d.contacts[id], tabId = d.session.tabId; let res;
  try {
    if (!c || !tabId) throw new Error('No contact or Google Voice tab');

    // Never navigate or click while an existing call is visible.
    try {
      const live = await chrome.tabs.sendMessage(tabId, { type: 'collect' });
      if (live && live.callUiPresent) throw new Error('A Google Voice call is already active');
    } catch (e) {
      if (/already active/i.test(String(e.message || e))) throw e;
    }

    if (d.settings.prepareMethod === 'input') {
      res = await sendToAdapter(tabId, { type: 'prepareDial', number: c.phone }, 4000);
      if (!res || !res.ok) throw new Error(res?.error || 'Could not enter number');
    } else {
      // Open the native Google Voice dial route, then wait for the content script
      // to be ready before touching the DOM.
      await chrome.tabs.update(tabId, { url: DEEPLINK(c.phone) });
      res = await sendToAdapter(tabId, { type: 'prepareDial', number: c.phone }, 10000);
      if (!res || !res.ok) throw new Error(res?.error || 'Could not enter number');
      res = { ...res, method: 'deeplink+' + (res.method || 'input') };
    }

    // This is the missing piece in the original extension: actually activate
    // Google's Call button and verify that the call UI begins to appear.
    const dial = await sendToAdapter(tabId, { type: 'executeDial', number: c.phone }, 6000);
    if (!dial || !dial.ok) throw new Error(dial?.error || 'Google Voice Call button did not start the call');
    res = { ...res, dial, ok: true };
  } catch (e) {
    res = { ok: false, error: String(e && e.message || e) };
  }

  await mutate((dd, touch) => {
    if (dd.session.currentId !== id) return;
    dd.session.prepare = { id, ...res, at: Date.now() };
    log(dd, touch, id, 'prepare_result', res);
    if (!res.ok) dd.session.blocked = res.error || 'Dial failed';
    touch('session');
  }, ['session', 'history']);
}
async function reprepare() {
  const d = await load(['session']);
  if (!d.session.currentId) throw new Error('No current contact');
  if (d.session.uiPresent) throw new Error('A call screen is open - finish the call first');
  await prepareDial(d.session.currentId); return true;
}
async function callFinished() {
  await mutate((d, touch) => {
    const se = d.session;
    if (!se.currentId) throw new Error('No current contact');
    if (se.callState === 'ENDED') return;
    se.callState = 'ENDED'; se.callEndedAt = Date.now(); se.callSeen = true; se.uiAbsentSince = null;
    log(d, touch, se.currentId, 'state', 'ENDED(manual)'); touch('session');
  }, ['session', 'history']);
  return true;
}
async function disposition(msg) {
  const r = await mutate((d, touch) => {
    const se = d.session, c = se.currentId && d.contacts[se.currentId];
    if (!c || (msg.contactId && msg.contactId !== c.id)) throw new Error('No active contact (already saved?)');
    if (!RESULTS.includes(msg.result)) throw new Error('Invalid result');
    const now = Date.now();
    const dur = se.connectedAt && se.callEndedAt ? Math.round((se.callEndedAt - se.connectedAt) / 1000) : null;
    if (msg.result !== 'SKIPPED') c.attempts = (c.attempts || 0) + 1;
    c.lastAttemptAt = now; c.lastResult = msg.result;
    const note = String(msg.note || '').trim().slice(0, 500);
    if (note) c.callNotes = (c.callNotes ? c.callNotes + ' | ' : '') + new Date(now).toISOString().slice(0, 10) + ': ' + note;
    if (REQUEUE.includes(msg.result) && c.attempts < d.settings.maxAttempts) { c.status = 'QUEUED'; c.order = maxOrder(d.contacts) + 1; }
    else c.status = msg.result;
    log(d, touch, c.id, 'disposition', { result: msg.result, durationSec: dur, status: c.status });
    se.currentId = null; resetCall(se); se.prepare = null; se.blocked = '';
    se.cooldownUntil = now + d.settings.cooldownSec * 1000;
    touch('contacts', 'session');
    return { running: se.runState === 'RUNNING', wait: d.settings.cooldownSec * 1000 };
  });
  if (r.running) setTimeout(() => maybeAdvance().catch(() => {}), r.wait + 100);
  return true;
}
async function requeue(id, force) {
  await mutate((d, touch) => {
    const c = d.contacts[id];
    if (!c) throw new Error('Contact not found');
    if (d.session.currentId === id) throw new Error('This is the current contact - use the result buttons');
    if (c.status === 'DNC' && !force) throw new Error('Contact is marked Do Not Call');
    c.status = 'QUEUED'; c.order = maxOrder(d.contacts) + 1; log(d, touch, id, 'requeue', null); touch('contacts', 'history');
  });
  return true;
}
async function setSettings(s) {
  const n = (v, lo, hi, def) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def; };
  await mutate((d, touch) => {
    d.settings = {
      cooldownSec: n(s.cooldownSec, 0, 300, DEFAULT_SETTINGS.cooldownSec),
      maxAttempts: n(s.maxAttempts, 1, 10, DEFAULT_SETTINGS.maxAttempts),
      shortCallHintSec: n(s.shortCallHintSec, 1, 120, DEFAULT_SETTINGS.shortCallHintSec),
      prepareMethod: s.prepareMethod === 'input' ? 'input' : 'deeplink',
    };
    touch('settings');
  }, ['settings']);
  return true;
}

// ---- import / export ----
async function importCsv(text, asDnc) {
  const parsed = rowsToContacts(parseCsv(String(text || '')));
  if (parsed.error) throw new Error(parsed.error);
  return mutate((d, touch) => {
    const rep = { total: parsed.items.length, added: 0, dupInFile: 0, dupExisting: 0, dncMarked: 0, invalid: [] };
    const seen = new Set(); let order = maxOrder(d.contacts); const now = Date.now();
    for (const it of parsed.items) {
      const n = normalizePhone(it.phone);
      if (!n.ok) { rep.invalid.push({ row: it.rowNum, name: it.name, phone: it.phone, reason: n.reason }); continue; }
      if (seen.has(n.e164)) { rep.dupInFile++; continue; }
      seen.add(n.e164);
      const ex = d.contacts[n.e164];
      if (asDnc) {
        if (ex) { if (ex.status !== 'DNC' && ex.id !== d.session.currentId) { ex.status = 'DNC'; rep.dncMarked++; } else rep.dupExisting++; }
        else { d.contacts[n.e164] = mk(it, n, 'DNC', 0, now); rep.added++; }
        continue;
      }
      if (ex) { rep.dupExisting++; continue; }
      d.contacts[n.e164] = mk(it, n, 'QUEUED', ++order, now); rep.added++;
    }
    log(d, touch, null, 'import', { ...rep, invalid: rep.invalid.length, dnc: asDnc });
    touch('contacts', 'history');
    return rep;
  }, ['contacts', 'session', 'history', 'meta']);
}
function mk(it, n, status, order, now) {
  return {
    id: n.e164, name: it.name, phone: n.e164, phoneRaw: it.phone, company: it.company,
    notes: [it.notes, n.ext ? 'ext ' + n.ext : ''].filter(Boolean).join(' | '), extra: it.extra || {}, intl: !!n.intl,
    status, attempts: 0, lastAttemptAt: null, lastResult: null, callNotes: '', order, createdAt: now,
  };
}
async function exportCsv() {
  const d = await load(['contacts']);
  const list = Object.values(d.contacts).sort((a, b) => (a.order || 0) - (b.order || 0));
  const extraKeys = [...new Set(list.flatMap(c => Object.keys(c.extra || {})))];
  const base = ['name', 'phone', 'company', 'notes', 'status', 'attempts', 'last_result', 'last_attempt_at', 'call_notes'];
  const rows = list.map(c => ({
    name: c.name, phone: String(c.phone).replace(/\D/g, ''), company: c.company, notes: c.notes, status: c.status,
    attempts: c.attempts, last_result: c.lastResult || '', last_attempt_at: c.lastAttemptAt ? new Date(c.lastAttemptAt).toISOString() : '',
    call_notes: c.callNotes || '', ...Object.fromEntries(extraKeys.map(k => [k, (c.extra || {})[k] || ''])),
  }));
  return toCsv([...base, ...extraKeys], rows, ['phone']);
}
async function exportBackup() {
  const d = await load(['contacts', 'history', 'settings', 'meta']);
  return JSON.stringify({ app: 'gv-assistant', meta: d.meta, settings: d.settings, contacts: d.contacts, history: d.history });
}
async function restore(text) {
  let j; try { j = JSON.parse(text); } catch { throw new Error('Backup file is not valid JSON'); }
  if (!j || j.app !== 'gv-assistant' || !j.meta || j.meta.schemaVersion !== 1 || typeof j.contacts !== 'object') throw new Error('Not a GV Assistant backup (or unsupported version)');
  await mutate(async (d, touch) => {
    d.contacts = j.contacts; d.history = Array.isArray(j.history) ? j.history : []; d.settings = { ...DEFAULT_SETTINGS, ...(j.settings || {}) };
    d.session = { ...DEFAULT_SESSION }; d.meta = { schemaVersion: 1 };
    for (const c of Object.values(d.contacts)) if (c.status === 'IN_PROGRESS') c.status = 'NEEDS_REVIEW';
    touch('contacts', 'history', 'settings', 'session');
  });
  return Object.keys(j.contacts).length;
}
