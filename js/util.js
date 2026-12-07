// أدوات مساعدة عامة
export const SECTIONS = {
  dwg:     { key: 'dwg',     label: 'ملفات DWG',              folder: '01 - ملفات DWG',              icon: '📐' },
  control: { key: 'control', label: 'نقاط الثوابت',           folder: '02 - نقاط الثوابت',           icon: '📍' },
  survey:  { key: 'survey',  label: 'تقارير الرفع المساحي',   folder: '03 - تقارير الرفع المساحي',   icon: '📄' },
  qty:     { key: 'qty',     label: 'الكميات',                folder: '04 - تقارير وجداول الكميات',  icon: '📊' },
};
export const SECTION_KEYS = Object.keys(SECTIONS);

export function uid(prefix = '') {
  const r = crypto.getRandomValues(new Uint8Array(8));
  return prefix + Array.from(r, b => b.toString(16).padStart(2, '0')).join('');
}

export function ext(name = '') {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}
export function splitName(name = '') {
  const i = name.lastIndexOf('.');
  return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ''];
}

// تخمين القسم من اسم الملف وامتداده
export function guessSection(name, fallback = null) {
  const e = ext(name);
  const n = name.toLowerCase();
  if (['dwg', 'dxf', 'dwt', 'dws'].includes(e)) return 'dwg';
  if (/كمي|qty|quant|boq|حصر|مستخلص/.test(n)) return 'qty';
  if (/ثابت|ثوابت|control|bm|benchmark|cp[\s_-]?\d|روبير/.test(n)) return 'control';
  if (/رفع|survey|تقرير|report/.test(n)) return 'survey';
  if (['csv', 'txt', 'gsi', 'pnt', 'xyz', 'sdr', 'job', 'raw'].includes(e)) return 'control';
  if (['xls', 'xlsx', 'xlsm'].includes(e)) return 'qty';
  if (['pdf', 'doc', 'docx'].includes(e)) return 'survey';
  return fallback || 'survey';
}

export function fmtSize(bytes) {
  if (bytes == null || isNaN(bytes)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = Number(bytes);
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

const dateFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn-ca-gregory', { year: 'numeric', month: 'short', day: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn-ca-gregory', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const fmtDate = d => d ? dateFmt.format(new Date(d)) : '—';
export const fmtDateTime = d => d ? dateTimeFmt.format(new Date(d)) : '—';
export const isoDay = (d = new Date()) => new Date(d).toISOString().slice(0, 10);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// اسم صالح لفولدر Drive أو مسار داخل ZIP
export function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 150) || 'بدون اسم';
}

export function debounce(fn, ms = 250) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function deviceLabel() {
  const ua = navigator.userAgent;
  const dev = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac/i.test(ua) ? 'Mac' : 'Device';
  return `${dev}${matchMedia('(display-mode: standalone)').matches ? ' (App)' : ''}`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------- واجهة: رسائل ونوافذ ----------
export function toast(msg, type = 'info', ms = 3500) {
  const root = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
}

/**
 * نافذة عامة. actions: [{label, kind:'primary'|'danger'|'', onClick(close, form) → false لإبقائها مفتوحة}]
 */
export function modal({ title, body = '', actions = [{ label: 'إغلاق' }], onOpen, wide = false, dismissable = true }) {
  const root = document.getElementById('modals');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head"><h3>${esc(title)}</h3>${dismissable ? '<button class="icon-btn" data-x aria-label="إغلاق">✕</button>' : ''}</div>
      <form class="modal-body" novalidate>${body}</form>
      <div class="modal-foot"></div>
    </div>`;
  const form = wrap.querySelector('form');
  const foot = wrap.querySelector('.modal-foot');
  let closed = false;
  const close = () => { if (closed) return; closed = true; wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape' && dismissable) close(); };
  actions.forEach((a, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${a.kind || ''}`;
    b.textContent = a.label;
    b.addEventListener('click', async () => {
      if (!a.onClick) return close();
      b.disabled = true;
      try { const r = await a.onClick(close, form, b); if (r !== false) close(); }
      catch (err) { console.error(err); toast(err.message || String(err), 'error', 6000); }
      finally { b.disabled = false; }
    });
    if (i === 0) b.dataset.first = '1';
    foot.appendChild(b);
  });
  form.addEventListener('submit', e => { e.preventDefault(); foot.querySelector('.btn.primary')?.click(); });
  wrap.querySelector('[data-x]')?.addEventListener('click', close);
  wrap.addEventListener('mousedown', e => { if (e.target === wrap && dismissable) close(); });
  document.addEventListener('keydown', onKey);
  root.appendChild(wrap);
  onOpen?.(form, close, wrap);
  setTimeout(() => form.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]),textarea')?.focus(), 30);
  return { close, form, el: wrap };
}

export function confirmDialog(title, message, { okLabel = 'تأكيد', danger = false } = {}) {
  return new Promise(resolve => {
    let answered = false;
    const m = modal({
      title,
      body: `<p class="msg">${esc(message)}</p>`,
      actions: [
        { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => { answered = true; resolve(true); } },
        { label: 'إلغاء', onClick: () => { answered = true; resolve(false); } },
      ],
    });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); if (!answered) resolve(false); } });
    obs.observe(document.getElementById('modals'), { childList: true });
  });
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('تم النسخ ✔', 'ok'); }
  catch { prompt('انسخ الرابط:', text); }
}
