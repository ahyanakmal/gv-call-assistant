// Stateless UI: renders from chrome.storage, sends commands to the service worker. textContent only (CSV is untrusted).
const $ = id => document.getElementById(id);
const DISPO = [['1', 'CONNECTED', 'Connected'], ['2', 'NO_ANSWER', 'No answer'], ['3', 'VOICEMAIL', 'Voicemail'], ['4', 'BUSY', 'Busy'],
  ['5', 'WRONG_NUMBER', 'Wrong #'], ['6', 'CALLBACK', 'Callback'], ['7', 'DNC', 'Do not call'], ['8', 'SKIPPED', 'Skip']];
const DONE = ['CONNECTED', 'WRONG_NUMBER', 'CALLBACK', 'DNC', 'SKIPPED', 'NO_ANSWER', 'BUSY', 'VOICEMAIL'];
let CUR = { contacts: {}, session: {}, settings: {}, history: [] };

function toast(msg, bad) { const t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : 'ok'; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 7000); }
async function cmd(type, payload) {
  try {
    const r = await chrome.runtime.sendMessage({ type, ...(payload || {}) });
    if (!r) { toast('No response from background', true); return null; }
    if (!r.ok) { toast(r.error || 'Error', true); return null; }
    return r.result === undefined || r.result === null ? true : r.result;
  } catch (e) { toast(String((e && e.message) || e), true); return null; }
}
function download(name, text, mime) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime || 'text/plain' })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const fmtPhone = p => { const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(p || ''); return m ? `+1 ${m[1]}-${m[2]}-${m[3]}` : (p || ''); };
const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const age = t => (t ? Math.round((Date.now() - t) / 1000) + 's ago' : 'never');

async function render() {
  const d = await chrome.storage.local.get(['contacts', 'session', 'history', 'settings']);
  const contacts = d.contacts || {}, se = Object.assign({ runState: 'STOPPED', callState: 'IDLE', adapterHealth: 'NO_SIGNAL' }, d.session);
  const st = Object.assign({ cooldownSec: 5, maxAttempts: 2, shortCallHintSec: 10, prepareMethod: 'deeplink' }, d.settings);
  CUR = { contacts, session: se, settings: st, history: d.history || [] };
  const list = Object.values(contacts);
  $('sTotal').textContent = list.length;
  $('sQueued').textContent = list.filter(c => c.status === 'QUEUED').length;
  $('sDone').textContent = list.filter(c => DONE.includes(c.status)).length;
  $('sReview').textContent = list.filter(c => c.status === 'NEEDS_REVIEW').length;

  const h = $('health'); h.textContent = se.adapterHealth === 'OK' ? 'GV CONNECTED' : se.adapterHealth === 'STALE' ? 'GV STALE' : 'GV NO SIGNAL';
  h.className = 'badge ' + (se.adapterHealth === 'OK' ? 'ok' : 'bad');
  const rs = $('runState'); rs.textContent = se.runState; rs.className = 'badge ' + (se.runState === 'RUNNING' ? 'run' : '');

  const c = se.currentId && contacts[se.currentId];
  $('cName').textContent = c ? (c.name || '(no name)') + (c.company ? ' - ' + c.company : '') : 'No active contact';
  $('cPhone').textContent = c ? fmtPhone(c.phone) + (c.intl ? '  (international)' : '') : '';
  $('cMeta').textContent = c ? `Attempt ${(c.attempts || 0) + 1} of ${st.maxAttempts}` + (c.status === 'NEEDS_REVIEW' ? ' - NEEDS REVIEW' : '') + (c.notes ? ' - ' + c.notes : '') : '';
  const bl = $('cBlocked'); const msg = [se.blocked, se.warning].filter(Boolean).join(' | '); bl.textContent = msg; bl.hidden = !msg;
  const cs = $('callState'); cs.textContent = se.callState; cs.className = 'badge ' + (se.callState === 'IN_CALL' ? 'ok' : se.callState === 'UNKNOWN' ? 'bad' : se.callState === 'IDLE' ? '' : 'run');
  $('callTimer').textContent = se.lastTimer && se.uiPresent ? se.lastTimer : '';
  let hint = '';
  if (c && se.callState === 'ENDED') {
    if (se.connectedAt && se.callEndedAt) {
      const dur = Math.round((se.callEndedAt - se.connectedAt) / 1000);
      hint = 'Call lasted ' + mmss(dur) + (dur < st.shortCallHintSec ? ' - very short, likely voicemail / no answer' : '') + '. Pick the result.';
    } else hint = 'No call timer was seen - likely no answer or failed (or detection missed it). Pick the result.';
  } else if (se.callState === 'UNKNOWN') hint = 'Lost contact with Google Voice. Check the tab; nothing advances until it recovers.';
  $('callHint').textContent = hint;
  const want = c ? c.phone.replace(/\D/g, '') : '';
  const got = (se.dialInputValue || '').replace(/\D/g, '');
  $('dialBox').textContent = c ? 'Dial box shows: ' + (se.dialInputValue || '(empty / not found)') + (got && want && got.endsWith(want.slice(-10)) ? '  OK' : '') : '';
  const p = se.prepare; $('prepInfo').textContent = c && p && p.id === c.id ? 'Prepared via ' + (p.method || 'n/a') + (p.ok ? '' : ' - FAILED: ' + p.error) + '. Press Call in Google Voice.' : '';

  $('bCopy').disabled = !c; $('bPrep').disabled = !c; $('bFinished').disabled = !c || se.callState === 'ENDED';
  document.querySelectorAll('#dispo button').forEach(b => (b.disabled = !c));
  $('bStart').disabled = se.runState !== 'STOPPED'; $('bPause').disabled = se.runState !== 'RUNNING';
  $('bResume').disabled = se.runState !== 'PAUSED'; $('bStop').disabled = se.runState === 'STOPPED';

  const nxt = list.filter(x => x.status === 'QUEUED').sort((a, b) => a.order - b.order).slice(0, 5);
  const ol = $('next'); ol.textContent = '';
  nxt.forEach(x => { const li = document.createElement('li'); li.textContent = (x.name || '(no name)') + ' - ' + fmtPhone(x.phone); ol.appendChild(li); });
  if (document.activeElement !== $('stCool') && document.activeElement !== $('stMax') && document.activeElement !== $('stShort')) {
    $('stCool').value = st.cooldownSec; $('stMax').value = st.maxAttempts; $('stShort').value = st.shortCallHintSec; $('stMethod').value = st.prepareMethod;
  }
  renderSearch();
  const recent = CUR.history.slice(-12).map(e => new Date(e.ts).toLocaleTimeString() + ' ' + e.event + ' ' + (typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail))).join('\n');
  $('diag').textContent = ['adapter: ' + se.adapterHealth + ' (last signal ' + age(se.lastSignalAt) + ')', 'callUiPresent: ' + !!se.uiPresent, 'timer: ' + (se.lastTimer || '-'),
    'dialBox: ' + (se.dialInputValue || '-'), 'banner: ' + (se.banner || '-'), 'state: ' + se.callState, 'tabId: ' + se.tabId, '--- recent events ---', recent].join('\n');
}
function renderSearch() {
  const q = $('search').value.trim().toLowerCase(), box = $('results'); box.textContent = '';
  if (!q) return;
  Object.values(CUR.contacts).filter(c => (c.name + ' ' + c.phone + ' ' + c.company).toLowerCase().includes(q)).slice(0, 30).forEach(c => {
    const r = document.createElement('div'); r.className = 'res';
    const t = document.createElement('span'); t.textContent = (c.name || '(no name)') + ' ' + fmtPhone(c.phone) + ' [' + c.status + ']'; r.appendChild(t);
    if (c.status !== 'QUEUED' && c.status !== 'IN_PROGRESS') {
      const b = document.createElement('button'); b.textContent = 'Re-queue';
      b.onclick = async () => { const force = c.status === 'DNC' ? confirm('This number is marked Do Not Call. Re-queue anyway?') : false; if (c.status === 'DNC' && !force) return; if (await cmd('requeue', { id: c.id, force })) toast('Re-queued'); };
      r.appendChild(b);
    }
    box.appendChild(r);
  });
}
async function doDispo(result) {
  const c = CUR.session.currentId && CUR.contacts[CUR.session.currentId]; if (!c) return;
  if (await cmd('disposition', { contactId: c.id, result, note: $('note').value })) { $('note').value = ''; toast('Saved: ' + result); }
}
DISPO.forEach(([k, res, label]) => {
  const b = document.createElement('button'); b.className = 'dbtn';
  const kb = document.createElement('kbd'); kb.textContent = k; b.appendChild(kb); b.appendChild(document.createTextNode(label));
  b.onclick = () => doDispo(res); $('dispo').appendChild(b);
});
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target && e.target.tagName; if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
  const m = DISPO.find(x => x[0] === e.key); if (m && !document.querySelector('#dispo button').disabled) doDispo(m[1]);
});
$('bStart').onclick = () => cmd('start'); $('bPause').onclick = () => cmd('pause'); $('bResume').onclick = () => cmd('resume');
$('bStop').onclick = async () => { const r = await cmd('stop'); if (typeof r === 'string' && r) toast(r); };
$('bFinished').onclick = () => cmd('callFinished'); $('bPrep').onclick = () => cmd('reprepare');
$('bCopy').onclick = async () => { const c = CUR.contacts[CUR.session.currentId]; if (c) { try { await navigator.clipboard.writeText(c.phone); toast('Copied ' + c.phone); } catch { toast('Copy failed', true); } } };
$('search').addEventListener('input', renderSearch);
$('bSave').onclick = async () => { if (await cmd('setSettings', { settings: { cooldownSec: $('stCool').value, maxAttempts: $('stMax').value, shortCallHintSec: $('stShort').value, prepareMethod: $('stMethod').value } })) toast('Settings saved'); };
$('bDelete').onclick = async () => { if (confirm('Delete ALL contacts, history and settings?') && confirm('This cannot be undone. Export a backup first if unsure. Delete now?')) { if (await cmd('deleteAll')) toast('All data deleted'); } };
$('bExport').onclick = async () => { const t = await cmd('exportCsv'); if (typeof t === 'string') download('gv-results-' + new Date().toISOString().slice(0, 10) + '.csv', t, 'text/csv'); };
$('bBackup').onclick = async () => { const t = await cmd('exportBackup'); if (typeof t === 'string') download('gv-backup-' + new Date().toISOString().slice(0, 10) + '.json', t, 'application/json'); };
$('fBackup').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (!confirm('Restore replaces ALL current data with the backup. Continue?')) return;
  const n = await cmd('restore', { text: await f.text() }); if (n) toast('Restored ' + n + ' contacts');
};
$('fCsv').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const rep = await cmd('import', { text: await f.text(), mode: $('chkDnc').checked ? 'dnc' : 'normal' });
  if (!rep || typeof rep !== 'object') return;
  const r = $('report'); r.textContent = '';
  const line = document.createElement('div');
  line.textContent = `Rows ${rep.total}: added ${rep.added}, duplicates in file ${rep.dupInFile}, already in queue ${rep.dupExisting}` + (rep.dncMarked ? `, marked DNC ${rep.dncMarked}` : '') + `, invalid ${rep.invalid.length}.`;
  r.appendChild(line);
  if (rep.invalid.length) {
    const reasons = {}; rep.invalid.forEach(i => (reasons[i.reason] = (reasons[i.reason] || 0) + 1));
    const rl = document.createElement('div'); rl.textContent = 'Invalid reasons: ' + Object.entries(reasons).map(([k, v]) => k + ' x' + v).join(', '); r.appendChild(rl);
    const b = document.createElement('button'); b.textContent = 'Download rejected rows';
    b.onclick = () => download('rejected-rows.csv', ['row,name,phone,reason'].concat(rep.invalid.map(i => [i.row, i.name, i.phone, i.reason].map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(','))).join('\r\n'), 'text/csv');
    r.appendChild(b);
  }
};
chrome.storage.onChanged.addListener(() => render());
render(); setInterval(() => { cmd('tick'); render(); }, 3000);
