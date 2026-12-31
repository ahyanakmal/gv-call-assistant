// Google Voice DOM adapter.
// This is the only file that touches the Google Voice page. It reports facts and
// performs the explicit dial action requested by the background worker.
(() => {
  if (window.__gvAssistantLoaded) return;
  window.__gvAssistantLoaded = true;

  const HEARTBEAT_MS = 3000, POLL_MS = 500, DEBOUNCE_MS = 120;
  let dead = false, lastKey = '', lastSent = 0, pending = null, observer = null, poll = null;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const vis = el => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  const labelOf = el => [
    el.getAttribute('aria-label'),
    el.getAttribute('data-tooltip'),
    el.getAttribute('title'),
    el.getAttribute('data-label')
  ].filter(Boolean).join(' ').trim();

  const norm = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  const HANGUP = /^(end(\s+the)?\s+call|hang\s*up|call[_\s-]*end)$/i;
  function buttonName(el) {
    return norm(labelOf(el) || (el.innerText || el.textContent || ''));
  }
  function isButton(el) {
    return el && (el.matches('button') || el.getAttribute('role') === 'button');
  }
  function enabled(el) {
    return vis(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  }

  function findHangup() {
    for (const el of document.querySelectorAll('button,[role="button"]')) {
      if (!enabled(el)) continue;
      const n = buttonName(el);
      if (HANGUP.test(n) || /\b(end\s+call|hang\s*up)\b/i.test(n)) return el;
    }
    // Material icons sometimes expose only the icon name in text.
    for (const el of document.querySelectorAll('button,[role="button"]')) {
      if (!enabled(el)) continue;
      const n = norm(el.textContent);
      if (n === 'call_end' || n === 'phone_disabled') return el;
    }
    return null;
  }

  const TIMER = /^\d{1,2}:\d{2}(:\d{2})?$/;
  function findTimer(h) {
    let node = h;
    for (let i = 0; i < 8; i++) {
      node = node && node.parentElement;
      if (!node) break;
      const all = node.querySelectorAll('*');
      if (all.length > 800) break;
      for (const el of all) {
        if (el.childElementCount === 0) {
          const t = (el.textContent || '').trim();
          if (TIMER.test(t) && vis(el)) return t;
        }
      }
    }
    return null;
  }

  function findDialInput() {
    const inputs = [...document.querySelectorAll('input')].filter(vis);
    for (const el of inputs) {
      const type = (el.type || 'text').toLowerCase();
      if (!['tel', 'text', 'search'].includes(type)) continue;
      const l = norm([
        el.getAttribute('aria-label'),
        el.getAttribute('placeholder'),
        el.getAttribute('name'),
        el.getAttribute('data-placeholder')
      ].filter(Boolean).join(' '));
      if (type === 'tel' || /phone|number|enter\s+(a\s+)?number|dial/.test(l)) return el;
    }
    return null;
  }

  const CALL = /^(call|place\s+call|make\s+call|start\s+call|dial)$/i;
  function callName(el) {
    return norm([
      labelOf(el),
      el.innerText,
      el.textContent
    ].filter(Boolean).join(' '));
  }

  function callButtonScore(el, input) {
    if (!enabled(el)) return -Infinity;
    const n = callName(el);
    if (HANGUP.test(n) || /\b(end\s+call|hang\s*up)\b/i.test(n)) return -Infinity;
    if (!CALL.test(n) && !/\b(place|make|start)\s+call\b/i.test(n)) return -Infinity;

    let score = 0;
    if (CALL.test(n)) score += 20;
    if (/aria-label|data-tooltip|title/i.test(
      [...el.attributes].map(x => x.name).join(' ')
    )) score += 5;

    // Prefer a Call button in the same form/panel as the dial input.
    if (input) {
      const parent = input.closest('form,[role="dialog"],[role="main"],section,main,div');
      if (parent && parent.contains(el)) score += 30;
      const p = el.parentElement;
      if (p && input.parentElement && (p === input.parentElement || p.contains(input) || input.parentElement.contains(el))) score += 15;
    }
    return score;
  }

  function findCallButton(input) {
    const candidates = [...document.querySelectorAll('button,[role="button"]')];
    let best = null, bestScore = -Infinity;
    for (const el of candidates) {
      const score = callButtonScore(el, input);
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return best;
  }

  function banner() {
    return [...document.querySelectorAll('[role="alert"],[role="status"],[aria-live="assertive"]')]
      .map(e => (e.textContent || '').trim()).filter(Boolean).join(' | ').slice(0, 300);
  }

  function collect() {
    const h = findHangup(), inp = findDialInput();
    return {
      callUiPresent: !!h,
      timerText: h ? findTimer(h) : null,
      bannerText: banner(),
      dialInputValue: inp ? inp.value : '',
      path: location.pathname
    };
  }

  function shutdown() {
    if (dead) return;
    dead = true;
    try { observer && observer.disconnect(); } catch {}
    clearInterval(poll); clearTimeout(pending);
    console.warn('[GV Assistant] extension context ended; reload Google Voice to reconnect.');
  }
  function onErr(e) {
    if (/context invalidated|extension context/i.test(String(e && e.message || e))) shutdown();
  }
  function send(msg) {
    if (dead) return;
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && p.catch) p.catch(onErr);
    } catch (e) { onErr(e); }
  }
  function evaluate(force) {
    if (dead) return;
    pending = null;
    if (!chrome.runtime || !chrome.runtime.id) { shutdown(); return; }
    const s = collect(), key = JSON.stringify(s), now = Date.now();
    if (force || key !== lastKey || now - lastSent >= HEARTBEAT_MS) {
      lastKey = key; lastSent = now; send({ type: 'signals', s });
    }
  }

  function setNative(el, value) {
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value') ||
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (!desc || !desc.set) throw new Error('Cannot set Google Voice dial input');
    desc.set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  async function prepareDial(number) {
    if (findHangup()) return { ok: false, error: 'A Google Voice call is already active' };
    const el = findDialInput();
    if (!el) return { ok: false, error: 'Google Voice dial input not found' };
    el.focus();
    setNative(el, number);
    await sleep(150);
    const want = String(number).replace(/\D/g, '');
    const got = String(el.value || '').replace(/\D/g, '');
    if (!got || !want || !got.endsWith(want.slice(-10))) {
      return { ok: false, error: 'Google Voice dial input did not accept the number' };
    }
    return { ok: true, method: 'input' };
  }

  async function executeDial(number) {
    if (findHangup()) return { ok: false, error: 'A Google Voice call is already active' };

    let input = findDialInput();
    if (!input) return { ok: false, error: 'Google Voice dial input not found' };

    const want = String(number).replace(/\D/g, '');
    const current = String(input.value || '').replace(/\D/g, '');
    if (!current || !want || !current.endsWith(want.slice(-10))) {
      const p = await prepareDial(number);
      if (!p.ok) return p;
      input = findDialInput();
    }

    // Google Voice renders the button asynchronously after the number is accepted.
    // Retry briefly rather than reporting success before the actual click occurred.
    for (let attempt = 0; attempt < 24; attempt++) {
      if (findHangup()) return { ok: false, error: 'A Google Voice call started before the dial click completed' };
      const btn = findCallButton(input);
      if (btn) {
        btn.focus();
        btn.click();
        await sleep(250);
        // A successful click normally creates the in-call/end-call control.
        if (findHangup()) return { ok: true, method: 'call_button', attempts: attempt + 1 };
        // Some GV builds briefly transition before exposing the hangup control.
        const after = collect();
        if (after.bannerText && /calling|connecting|ringing/i.test(after.bannerText)) {
          return { ok: true, method: 'call_button', attempts: attempt + 1 };
        }
      }
      await sleep(125);
      input = findDialInput() || input;
    }
    return { ok: false, error: 'Google Voice Call button was not found or did not start the call' };
  }

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (dead) return;
    if (msg && msg.type === 'prepareDial') {
      prepareDial(msg.number).then(reply, e => reply({ ok: false, error: String(e && e.message || e) }));
      return true;
    }
    if (msg && msg.type === 'executeDial') {
      executeDial(msg.number).then(reply, e => reply({ ok: false, error: String(e && e.message || e) }));
      return true;
    }
    if (msg && msg.type === 'collect') { reply(collect()); }
  });

  observer = new MutationObserver(() => {
    if (!pending) pending = setTimeout(() => evaluate(false), DEBOUNCE_MS);
  });
  if (document.body) observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  poll = setInterval(() => evaluate(false), POLL_MS);
  evaluate(true);
})();
