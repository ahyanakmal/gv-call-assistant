// Strict phone normalization -> E.164. One function, fully unit-tested.
export function normalizePhone(raw) {
  let s = String(raw ?? '').trim();
  const bad = (reason) => ({ ok: false, reason });
  if (!s) return bad('empty');
  if (/^[\d.,\s]+e[+-]?\d+$/i.test(s)) return bad('excel_scientific');
  let ext = null;
  const m = s.match(/\s*(?:x|ext\.?|extension)\s*(\d{1,6})\s*$/i);
  if (m) { ext = m[1]; s = s.slice(0, m.index); }
  if (/[A-Za-z]/.test(s)) return bad('has_letters');
  if (/^\s*00\d/.test(s)) s = s.replace(/^\s*00/, '+');
  const hasPlus = /^\s*\+/.test(s);
  let d = s.replace(/\D/g, '');
  if (!d) return bad('no_digits');
  let e164, intl = false;
  if (hasPlus) {
    if (d[0] === '1') { if (d.length !== 11) return bad('nanp_length'); e164 = '+' + d; }
    else if (d.length >= 8 && d.length <= 15) { e164 = '+' + d; intl = true; }
    else return bad('bad_length');
  } else {
    if (d.length === 10) d = '1' + d;
    else if (d.length === 11 && d[0] === '1') { /* ok */ }
    else if (d.length < 10) return bad('too_short');
    else return bad('too_long_or_missing_plus');
    e164 = '+' + d;
  }
  if (!intl) {
    const n = e164.slice(2);
    if (!/^[2-9]/.test(n)) return bad('nanp_area');
    if (!/^[2-9]/.test(n.slice(3))) return bad('nanp_exchange');
  }
  return { ok: true, e164, intl, ext };
}
export function formatPhone(e164) {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164 || '');
  return m ? `+1 ${m[1]}-${m[2]}-${m[3]}` : (e164 || '');
}
