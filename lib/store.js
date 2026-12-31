// All persistence. Only the service worker writes. Writes are serialized by a promise chain.
export const ALL = ['contacts', 'session', 'history', 'settings', 'meta'];
export const DEFAULT_SETTINGS = { cooldownSec: 5, maxAttempts: 2, prepareMethod: 'deeplink', shortCallHintSec: 10 };
export const DEFAULT_SESSION = {
  runState: 'STOPPED', currentId: null, callState: 'IDLE', prevState: null, callSeen: false,
  callStartedAt: null, connectedAt: null, callEndedAt: null, lastSignalAt: 0, uiPresent: false,
  lastTimer: null, timerChangedAt: 0, uiAbsentSince: null, tabId: null, cooldownUntil: 0,
  adapterHealth: 'NO_SIGNAL', dialInputValue: '', banner: '', prepare: null, warning: '', blocked: '',
};
export async function load(keys = ALL) {
  const d = await chrome.storage.local.get(keys);
  return {
    contacts: d.contacts || {}, history: d.history || [],
    session: { ...DEFAULT_SESSION, ...(d.session || {}) },
    settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) },
    meta: d.meta || { schemaVersion: 1 },
  };
}
let chain = Promise.resolve();
export function mutate(fn, keys = ALL) {
  const run = chain.then(async () => {
    const data = await load(keys);
    const changed = new Set();
    const result = await fn(data, (...k) => k.forEach(x => changed.add(x)));
    if (changed.size) {
      const p = {};
      for (const k of changed) p[k] = data[k];
      if (changed.has('contacts')) p.meta = data.meta;
      await chrome.storage.local.set(p); // one atomic write
    }
    return result;
  });
  chain = run.catch(() => {}); // a failure must not block later writes
  return run;
}
export function log(d, touch, contactId, event, detail) {
  d.history.push({ ts: Date.now(), contactId: contactId || null, event, detail: detail ?? null });
  if (d.history.length > 5000) d.history.splice(0, d.history.length - 5000);
  touch('history');
}
