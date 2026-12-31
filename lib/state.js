// Pure call-state machine. Adapter reports facts; this decides. UNKNOWN never ends a call.
export const ENDED_STABLE_MS = 1500, TIMER_FRESH_MS = 3500, STALE_MS = 15000, IDLE_STALE_MS = 90000;
const ACTIVE = s => s === 'CALLING' || s === 'IN_CALL';

export function resetCall(se) {
  se.callState = 'IDLE'; se.prevState = null; se.callSeen = false; se.callStartedAt = null;
  se.connectedAt = null; se.callEndedAt = null; se.uiAbsentSince = null;
}
export function applySignal(se, s, now) {
  se.lastSignalAt = now; se.adapterHealth = 'OK';
  se.uiPresent = !!s.callUiPresent;
  se.dialInputValue = s.dialInputValue || ''; se.banner = s.bannerText || '';
  if (s.timerText) { if (s.timerText !== se.lastTimer) { se.lastTimer = s.timerText; se.timerChangedAt = now; } }
  else se.lastTimer = null;
  return step(se, now, true);
}
export function step(se, now, fresh) {
  const ev = [];
  if (se.callState === 'UNKNOWN') {
    if (!fresh) return ev;
    se.callState = se.prevState || 'IDLE'; se.prevState = null;
    se.uiAbsentSince = ACTIVE(se.callState) && !se.uiPresent ? now : null; // needs a fresh stable absence
    ev.push('recovered:' + se.callState);
  }
  if (se.callState === 'ENDED') return ev; // wait for the agent's disposition
  const running = !!se.lastTimer && now - se.timerChangedAt < TIMER_FRESH_MS;
  const cand = !se.uiPresent ? 'IDLE' : running ? 'IN_CALL' : 'CALLING';
  const st = se.callState;
  if (cand === 'IDLE') {
    if (ACTIVE(st)) {
      if (se.uiAbsentSince == null) se.uiAbsentSince = now;
      if (now - se.uiAbsentSince >= ENDED_STABLE_MS) {
        se.uiAbsentSince = null;
        if (se.currentId) { se.callState = 'ENDED'; se.callEndedAt = now; ev.push('state:ENDED'); }
        else { se.callState = 'IDLE'; se.callStartedAt = null; se.connectedAt = null; ev.push('ended_without_contact'); }
      }
    }
  } else {
    se.uiAbsentSince = null;
    if (st === 'IDLE') {
      se.callState = cand; se.callSeen = true; se.callStartedAt = now; se.callEndedAt = null;
      se.connectedAt = cand === 'IN_CALL' ? now : null; ev.push('state:' + cand);
    } else if (st === 'CALLING' && cand === 'IN_CALL') {
      se.callState = 'IN_CALL'; se.connectedAt = now; ev.push('state:IN_CALL');
    } // IN_CALL -> CALLING is noise: ignored
  }
  return ev;
}
export function checkStale(se, now) {
  if (ACTIVE(se.callState) && now - se.lastSignalAt > STALE_MS) {
    se.prevState = se.callState; se.callState = 'UNKNOWN'; se.adapterHealth = 'STALE';
    return ['state:UNKNOWN'];
  }
  if (se.callState === 'IDLE' && se.lastSignalAt && now - se.lastSignalAt > IDLE_STALE_MS && se.adapterHealth !== 'STALE') {
    se.adapterHealth = 'STALE'; return ['adapter_stale'];
  }
  return [];
}
