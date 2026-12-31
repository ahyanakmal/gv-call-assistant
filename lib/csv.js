// RFC-4180 style CSV parser + helpers. No dependencies.
export function parseCsv(text, maxRows = 50000) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const delim = guessDelimiter(text);
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += ch;
    } else if (ch === '"' && f === '') q = true;
    else if (ch === delim) { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = ''; rows.push(row); row = [];
      if (rows.length > maxRows + 1) throw new Error('CSV has too many rows (limit ' + maxRows + ')');
    } else f += ch;
  }
  if (q) throw new Error('CSV has an unterminated quote - file looks damaged');
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}
function guessDelimiter(text) {
  let q = false; const c = { ',': 0, ';': 0, '\t': 0 };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') q = !q;
    else if (!q && (ch === '\n' || ch === '\r')) break;
    else if (!q && ch in c) c[ch]++;
  }
  return c[';'] > c[','] && c[';'] >= c['\t'] ? ';' : c['\t'] > c[','] ? '\t' : ',';
}
const ALIASES = {
  phone: ['phone', 'phone number', 'phone no', 'number', 'mobile', 'mobile number', 'cell', 'cell phone', 'tel', 'telephone', 'contact number', 'phone1'],
  name: ['name', 'full name', 'contact name', 'contact', 'driver', 'driver name', 'owner'],
  company: ['company', 'company name', 'business', 'organization', 'carrier', 'carrier name'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks'],
};
export function rowsToContacts(rows) {
  if (!rows.length) return { error: 'CSV is empty' };
  const raw = rows[0].map(h => h.trim());
  const norm = raw.map(h => h.toLowerCase().replace(/[\s_-]+/g, ' '));
  const col = {}; const used = new Set();
  for (const key of ['phone', 'name', 'company', 'notes']) {
    const i = norm.findIndex((h, idx) => !used.has(idx) && ALIASES[key].includes(h));
    if (i >= 0) { col[key] = i; used.add(i); }
  }
  if (col.phone === undefined) return { error: 'No phone column found. First row must be a header containing "phone" (e.g. name,phone,company,notes).' };
  const items = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r], g = k => (col[k] !== undefined ? (row[col[k]] || '').trim() : '');
    const extra = {};
    raw.forEach((h, i) => { if (!used.has(i) && h && (row[i] || '').trim()) extra[h] = row[i].trim(); });
    items.push({ rowNum: r + 1, name: g('name'), phone: g('phone'), company: g('company'), notes: g('notes'), extra });
  }
  return { items };
}
export function toCsv(headers, rows, rawCols = []) {
  const cell = (v, guard) => {
    let s = String(v ?? '');
    if (guard && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [headers.map(h => cell(h, false)).join(',')];
  for (const r of rows) lines.push(headers.map(h => cell(r[h], !rawCols.includes(h))).join(','));
  return lines.join('\r\n') + '\r\n';
}
