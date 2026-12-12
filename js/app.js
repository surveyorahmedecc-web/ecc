// ECC — الواجهة والشاشات
import { CONFIG } from './config.js';
import { GoogleDrive } from './drive.js';
import { MockDrive } from './mockdrive.js';
import { Store, projectFolderName } from './store.js';
import { openSink, openFileSink } from './zip.js';
import { buildPackage, planPackage, packageFileName } from './package.js';
import { bio, savedEmail, saveEmail, sha256, isAllowedAccount, bioErrorMessage, RELOCK_AFTER_MS } from './auth.js';
import {
  SECTIONS, SECTION_KEYS, esc, fmtSize, fmtDate, fmtDateTime, ext, guessSection, debounce,
  toast, modal, confirmDialog, copyText, downloadBlob, isoDay,
} from './util.js';

export const APP_VERSION = '1.1.0';
const S = { drive: null, store: null, uploads: [], view: null, filters: {}, installPrompt: null };
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const isMobile = () => /Android|iPhone|iPad/i.test(navigator.userAgent);
const DURATIONS = [[1, 'يوم واحد'], [3, '3 أيام'], [7, 'أسبوع'], [14, 'أسبوعين'], [30, 'شهر'], [90, '3 شهور'], [0, 'بدون انتهاء'], ['custom', 'تاريخ محدد…']];

// ============ التشغيل ============
async function main() {
  registerSW();
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installPrompt = e; });
  window.addEventListener('unhandledrejection', e => handleError(e.reason));
  const params = new URLSearchParams(location.search);
  if (params.has('demo')) localStorage.setItem('ecc_mode', 'demo');
  if (params.has('live')) localStorage.removeItem('ecc_mode');
  if (params.has('demo') || params.has('live')) history.replaceState(null, '', location.pathname + location.hash);
  const demo = localStorage.getItem('ecc_mode') === 'demo';
  document.body.classList.toggle('is-demo', demo);
  setupRelock();
  bio.supported().then(v => { S.bioOk = v; });
  if (bio.enabled() && !bio.unlocked()) await lockScreen({ auto: true });
  const configured = CONFIG.GOOGLE_CLIENT_ID && !CONFIG.GOOGLE_CLIENT_ID.startsWith('PUT_');
  if (!demo && !configured) return renderLogin({ needsSetup: true });
  S.drive = demo ? new MockDrive() : new GoogleDrive(CONFIG.GOOGLE_CLIENT_ID);
  try { await S.drive.init(); }
  catch (e) { return renderLogin({ error: e.message }); }
  if (!S.drive.isSignedIn()) return renderLogin({});
  await boot();
}

async function boot() {
  if (!await checkAccount()) return;
  document.body.classList.add('signed-in');
  renderShell();
  $('#view').innerHTML = `<div class="loading"><div class="spinner"></div><p>جاري تحميل بياناتك من Google Drive…</p></div>`;
  S.store = new Store(S.drive);
  try { await S.store.open(); }
  catch (e) {
    if (e.name === 'AuthError') { document.body.classList.remove('signed-in'); return renderLogin({ error: 'انتهت الجلسة، سجّل الدخول مرة أخرى' }); }
    $('#view').innerHTML = `<div class="empty"><h2>تعذّر فتح البيانات</h2><p>${esc(e.message)}</p><button class="btn primary" onclick="location.reload()">إعادة المحاولة</button></div>`;
    return;
  }
  const showUser = u => { $('#userName').textContent = u?.displayName || u?.emailAddress || ''; };
  if (S.drive.user) showUser(S.drive.user); else S.drive.about().then(showUser).catch(() => {});
  S.store.addEventListener('change', () => { updateStatus(); S.view?.update ? S.view.update() : route(); });
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !S.store.offline) S.store.refresh().catch(() => {});
  });
  window.addEventListener('beforeunload', e => { if (S.uploads.some(u => u.status === 'uploading' || u.status === 'queued')) { e.preventDefault(); e.returnValue = ''; } });
  setInterval(() => S.store.enforceExpiry().catch(() => {}), 5 * 60_000);
  S.store.enforceExpiry().then(n => n && toast(`تم إلغاء ${n} مشاركة انتهت مدتها`, 'ok')).catch(() => {});
  updateStatus();
  route();
}

function registerSW() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

function handleError(e) {
  if (!e) return;
  console.error(e);
  if (e.name === 'AbortError') return;
  if (e.name === 'AuthError') return showReconnect();
  toast(e.message || String(e), 'error', 7000);
}

function showReconnect() {
  if ($('#reconnect')) return;
  const bar = document.createElement('div');
  bar.id = 'reconnect';
  bar.className = 'banner warn';
  bar.innerHTML = `<span>انتهت جلسة Google (كل ساعة تقريبًا).</span><button class="btn primary sm">إعادة الاتصال</button>`;
  bar.querySelector('button').onclick = async () => {
    try { await S.drive.signIn(); bar.remove(); await S.store.refresh(true); toast('تم الاتصال ✔', 'ok'); }
    catch (err) { toast(err.message, 'error'); }
  };
  document.body.prepend(bar);
}

// ============ الشعار والأيقونات ============
const MARK_SVG = `<svg viewBox="0 0 64 64" aria-hidden="true"><circle class="ring" cx="32" cy="32" r="29" fill="none" stroke-width="3"/>
  <path class="t1" d="M32 32V6a26 26 0 0 1 26 26z"/><path class="t1" d="M32 32v26A26 26 0 0 1 6 32z"/>
  <path class="t2" d="M32 32H6A26 26 0 0 1 32 6z"/><path class="t2" d="M32 32h26a26 26 0 0 1-26 26z"/>
  <circle cx="32" cy="32" r="3.5" fill="#fff"/></svg>`;
const markHtml = (big = false) => `<span class="mark${big ? ' big' : ''}">${MARK_SVG}<b>ECC</b></span>`;
const FP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 11c0 3.5-1 6.5-2.6 8.6"/><path d="M8.4 7.2A5 5 0 0 1 17 11c0 1.4-.1 2.8-.4 4.1"/><path d="M5.5 9.5A7 7 0 0 1 7 6.4"/><path d="M5 13.5c.3-.8.4-1.6.4-2.5"/><path d="M14.6 21c.5-1.3.9-2.7 1.1-4.2"/><path d="M9.5 11a2.5 2.5 0 0 1 5 0c0 2.6-.5 5.1-1.5 7.3"/><path d="M19.4 15.5c.4-1.4.6-3 .6-4.5A8 8 0 0 0 7.3 4.6"/><path d="M6.5 17.8c.9-1.6 1.5-3.4 1.5-5.3"/></svg>`;
const MAIL_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>`;
const G_SVG = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

// ============ الثيم ============
const THEMES = [['auto', 'تلقائي'], ['light', 'فاتح'], ['dark', 'داكن']];
function setTheme(t) {
  localStorage.setItem('ecc_theme', t);
  document.documentElement.dataset.theme = t;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0b151a' : '#0d5961');
}

// ============ قفل البصمة ============
function lockScreen({ auto = false } = {}) {
  return new Promise(resolve => {
    $('#lock')?.remove();
    const el = document.createElement('div');
    el.id = 'lock';
    el.className = 'lock';
    const email = savedEmail();
    el.innerHTML = `
      <div class="lock-card">
        ${markHtml(true)}
        <h2>المنصة مقفولة 🔒</h2>
        ${email ? `<p class="muted small" dir="ltr" style="margin:0">${esc(email)}</p>` : ''}
        <button class="fp-btn" id="fpBtn" aria-label="افتح بالبصمة">${FP_SVG}</button>
        <p style="margin:0">المس الزر وحط صباعك على الحساس</p>
        <p class="err small" id="fpErr" style="margin:0;min-height:1.4em"></p>
        <button class="btn link sm" id="fpReset">مش قادر أفتح بالبصمة؟</button>
      </div>`;
    document.body.append(el);
    const btn = $('#fpBtn', el);
    const go = async (silent = false) => {
      btn.classList.add('busy'); $('#fpErr', el).textContent = '';
      try {
        await bio.verify();
        btn.classList.remove('busy'); btn.classList.add('ok');
        setTimeout(() => { el.remove(); resolve(); }, 250);
      } catch (e) {
        btn.classList.remove('busy');
        if (!silent) $('#fpErr', el).textContent = bioErrorMessage(e);
      }
    };
    btn.onclick = () => go(false);
    $('#fpReset', el).onclick = async () => {
      if (!await confirmDialog('إعادة ضبط الدخول', 'هيتم إلغاء البصمة وتسجيل الخروج من الجهاز ده، وتسجل الدخول تاني بحساب Google.\nبياناتك على Drive مش هتتأثر.', { okLabel: 'إعادة ضبط' })) return;
      bio.disable();
      try { S.drive?.signOut?.(); } catch { /* ignore */ }
      ['ecc_token', 'ecc_consented', 'ecc_cache'].forEach(k => localStorage.removeItem(k));
      location.reload();
    };
    if (auto) go(true);
  });
}

function setupRelock() {
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (bio.enabled() && hiddenAt && Date.now() - hiddenAt > RELOCK_AFTER_MS && !S.uploads.some(u => u.status === 'uploading')) {
      bio.lock(); lockScreen({ auto: true });
    }
  });
}

// ============ التحقق من الحساب (قبل ما المنصة تلمس Drive) ============
async function checkAccount() {
  if (S.drive.isDemo) return true;
  let email;
  try { email = ((await S.drive.about())?.emailAddress || '').toLowerCase(); }
  catch (e) {
    if (e.name === 'AuthError') { renderLogin({ error: 'انتهت الجلسة، سجّل الدخول مرة أخرى' }); return false; }
    if (savedEmail()) return true; // بدون نت: الحساب اتأكدنا منه قبل كده على الجهاز ده
    throw e;
  }
  if (!await isAllowedAccount(email, CONFIG.ALLOWED_ACCOUNTS_SHA256)) {
    const code = await sha256(email);
    S.drive.signOut();
    renderLogin({ error: `الحساب ${email} غير مسموح له بفتح المنصة. سجّل الدخول بالحساب المعتمد.`, rejectedCode: code });
    return false;
  }
  if (savedEmail() && savedEmail() !== email) localStorage.removeItem('ecc_cache'); // حساب مختلف: امسح كاش الحساب القديم
  saveEmail(email);
  return true;
}

// ============ شاشة الدخول ============
function renderLogin({ needsSetup = false, error = '', rejectedCode = '' }) {
  document.body.classList.remove('signed-in');
  const demo = localStorage.getItem('ecc_mode') === 'demo';
  const email = savedEmail();
  $('#app').innerHTML = `
  <div class="login">
    <div class="login-card">
      ${markHtml(true)}
      <h1>منصة أصل بيانات المساحة</h1>
      <p class="muted small lead">كل بياناتك على Google Drive الخاص بك — ولا شيء يُشارك إلا بقرارك.</p>
      <div class="features"><span>📐 DWG</span><span>📍 الثوابت</span><span>📄 تقارير الرفع</span><span>📊 الكميات</span></div>
      ${error ? `<div class="banner error small">${esc(error)}${rejectedCode ? `<br><span class="tiny">لو عايز تسمح للحساب ده: أضف الكود ده في <code>js/config.js</code>:<br><code style="user-select:all;word-break:break-all;white-space:normal">${rejectedCode}</code></span>` : ''}</div>` : ''}
      ${needsSetup && !demo ? `<div class="banner warn small">لم يتم ضبط <b>Google Client ID</b> بعد في ملف <code>js/config.js</code>.<br>اتبع الخطوة 2 في دليل التشغيل (README.md)، أو جرّب المنصة الآن بالوضع التجريبي.</div>` : ''}
      ${demo ? '' : `<label class="field"><span>${MAIL_SVG}</span><input type="email" id="loginEmail" dir="ltr" placeholder="الإيميل (Gmail)" autocomplete="email" value="${esc(email)}"></label>`}
      <button class="btn primary lg" id="loginBtn" ${needsSetup && !demo ? 'disabled' : ''}>
        ${demo ? '▶ دخول الوضع التجريبي' : `${G_SVG} ${email && S.drive?.everConsented?.() ? 'متابعة' : 'تسجيل الدخول'} بحساب Google`}
      </button>
      ${bio.enabled() ? `<p class="tiny muted" style="margin:0">🔒 البصمة مفعّلة على الجهاز ده</p>` : ''}
      <div class="divider">أو</div>
      <button class="btn link sm" id="demoBtn">${demo ? 'الرجوع لوضع Google Drive الحقيقي' : 'تجربة بدون حساب (وضع تجريبي — البيانات في المتصفح فقط)'}</button>
      <p class="tiny muted" style="margin:0">الصلاحية المطلوبة: <b>drive.file</b> — المنصة ترى فقط الملفات التي أنشأتها هي.</p>
    </div>
  </div>`;
  const go = async () => {
    const typed = ($('#loginEmail')?.value || '').trim().toLowerCase();
    if (typed && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(typed)) return toast('اكتب إيميل صحيح', 'warn');
    try {
      if (!S.drive) return location.reload();
      await S.drive.signIn({ hint: typed, select: !typed && !demo });
      await boot();
    } catch (e) { toast(e.message, 'error', 6000); }
  };
  $('#loginBtn').onclick = go;
  $('#loginEmail')?.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  $('#demoBtn').onclick = () => {
    if (demo) localStorage.removeItem('ecc_mode'); else localStorage.setItem('ecc_mode', 'demo');
    location.reload();
  };
}

// ============ الإطار العام ============
function renderShell() {
  $('#app').innerHTML = `
  <header class="topbar">
    <a href="#/" class="brand">${markHtml()}<span class="brand-text">أصل بيانات المساحة</span></a>
    <form class="top-search" id="topSearch" role="search">
      <input type="search" name="q" placeholder="ابحث في كل الملفات والمشاريع…" autocomplete="off">
    </form>
    <div class="top-right">
      <span id="status" class="status"></span>
      <button class="icon-btn theme-btn" id="themeBtn" title="تبديل الوضع الفاتح/الداكن">🌓</button>
      <a href="#/settings" class="user" id="userName" title="الإعدادات"></a>
    </div>
  </header>
  <nav class="nav" id="nav">
    <a href="#/" data-r="projects"><span>🗂️</span>المشاريع</a>
    <a href="#/search" data-r="search"><span>🔎</span>بحث</a>
    <a href="#/shares" data-r="shares"><span>🔗</span>المشاركات</a>
    <a href="#/settings" data-r="settings"><span>⚙️</span>الإعدادات</a>
  </nav>
  <main id="view" class="view"></main>
  <aside id="uploads" class="uploads hidden"></aside>`;
  $('#themeBtn').onclick = () => {
    const cur = document.documentElement.dataset.theme;
    const dark = cur === 'dark' || (cur === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    setTheme(dark ? 'light' : 'dark');
    if (location.hash === '#/settings') route();
  };
  $('#topSearch').onsubmit = e => {
    e.preventDefault();
    const q = new FormData(e.target).get('q');
    S.filters.search = { ...(S.filters.search || {}), text: q };
    if (location.hash === '#/search') route(); else location.hash = '#/search';
  };
}

function updateStatus() {
  const el = $('#status');
  if (!el || !S.store) return;
  if (S.drive.isDemo) { el.className = 'status demo'; el.textContent = 'وضع تجريبي'; return; }
  if (S.store.offline) { el.className = 'status off'; el.textContent = 'بدون اتصال — قراءة فقط'; return; }
  el.className = 'status ok';
  el.textContent = 'متزامن';
  el.title = S.store.data.updatedAt ? `آخر تعديل: ${fmtDateTime(S.store.data.updatedAt)} من ${S.store.data.updatedBy || ''}` : '';
}

// ============ التنقل ============
function route() {
  if (!S.store) return;
  const h = location.hash.replace(/^#\/?/, '');
  const [path] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  let name = 'projects';
  if (parts[0] === 'p' && parts[1]) { name = 'projects'; S.view = viewProject(parts[1], parts[2] || 'all'); }
  else if (parts[0] === 'search') { name = 'search'; S.view = viewSearch(); }
  else if (parts[0] === 'shares') { name = 'shares'; S.view = viewShares(); }
  else if (parts[0] === 'settings') { name = 'settings'; S.view = viewSettings(); }
  else S.view = viewProjects();
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.r === name));
  window.scrollTo({ top: 0 });
}

// ============ شاشة المشاريع ============
function viewProjects() {
  const f = S.filters.projects ||= { text: '', status: 'active', sort: 'updated' };
  const v = $('#view');
  v.innerHTML = `
    <div class="page-head">
      <h1>المشاريع</h1>
      <button class="btn primary" id="newProject">＋ مشروع جديد</button>
    </div>
    <div class="toolbar">
      <input type="search" id="pText" placeholder="ابحث بالاسم أو الكود أو الموقع…" value="${esc(f.text)}">
      <select id="pStatus">
        <option value="active">المشاريع الجارية</option><option value="archived">المؤرشفة</option><option value="all">الكل</option>
      </select>
      <select id="pSort"><option value="updated">الأحدث تحديثًا</option><option value="name">الاسم</option><option value="code">الكود</option></select>
    </div>
    <div class="grid" id="plist"></div>`;
  $('#pStatus').value = f.status; $('#pSort').value = f.sort;
  const list = () => {
    const t = f.text.trim().toLowerCase();
    const items = S.store.projects
      .filter(p => f.status === 'all' || p.status === f.status)
      .filter(p => !t || `${p.name} ${p.code} ${p.client} ${p.location}`.toLowerCase().includes(t))
      .map(p => ({ p, st: S.store.projectStats(p.id) }))
      .sort((a, b) => f.sort === 'name' ? a.p.name.localeCompare(b.p.name, 'ar')
        : f.sort === 'code' ? (a.p.code || '').localeCompare(b.p.code || '', 'ar', { numeric: true })
        : (b.st.last || b.p.updatedAt).localeCompare(a.st.last || a.p.updatedAt));
    $('#plist').innerHTML = items.length ? items.map(({ p, st }) => `
      <a class="pcard" href="#/p/${p.id}">
        <div class="pcard-top">${p.code ? `<span class="code">${esc(p.code)}</span>` : ''}${p.status === 'archived' ? '<span class="chip gray">مؤرشف</span>' : ''}${st.shares ? `<span class="chip warn" title="مشاركات فعّالة">🔗 ${st.shares}</span>` : ''}</div>
        <h3>${esc(p.name)}</h3>
        <div class="muted small">${esc([p.client, p.location].filter(Boolean).join(' • ') || '—')}</div>
        <div class="counts">${SECTION_KEYS.map(k => `<span data-k="${k}" title="${esc(SECTIONS[k].label)}">${SECTIONS[k].icon} ${st.counts[k]}</span>`).join('')}</div>
        <div class="pcard-foot muted small"><span>${st.total} ملف • ${fmtSize(st.size)}</span><span>${fmtDate(st.last || p.updatedAt)}</span></div>
      </a>`).join('')
      : `<div class="empty"><div class="big-icon">🗂️</div><h2>${S.store.projects.length ? 'لا توجد نتائج' : 'ابدأ بإنشاء أول مشروع'}</h2><p class="muted">كل مشروع بيتعمل له فولدر على Drive فيه 4 أقسام: DWG، الثوابت، تقارير الرفع، الكميات.</p></div>`;
  };
  $('#pText').oninput = debounce(e => { f.text = e.target.value; list(); }, 150);
  $('#pStatus').onchange = e => { f.status = e.target.value; list(); };
  $('#pSort').onchange = e => { f.sort = e.target.value; list(); };
  $('#newProject').onclick = () => projectForm();
  list();
  return { update: list };
}

function projectForm(p = null) {
  modal({
    title: p ? 'تعديل بيانات المشروع' : 'مشروع جديد',
    body: `
      <div class="row2">
        <label>كود المشروع<input name="code" value="${esc(p?.code || '')}" placeholder="مثال: PRJ-024"></label>
        <label>اسم المشروع *<input name="name" required value="${esc(p?.name || '')}" placeholder="مثال: مشروع حي النرجس"></label>
      </div>
      <div class="row2">
        <label>العميل / الجهة المالكة<input name="client" value="${esc(p?.client || '')}"></label>
        <label>الموقع<input name="location" value="${esc(p?.location || '')}" placeholder="الرياض - …"></label>
      </div>
      <label>ملاحظات المشروع<textarea name="notes" rows="2" placeholder="نظام الإحداثيات، الجهاز المستخدم، أي معلومة مهمة…">${esc(p?.notes || '')}</textarea></label>
      ${p ? `
      <label>ملاحظات التسليم (تظهر في حزمة التسليم)<textarea name="handoverNotes" rows="3" placeholder="أعمال معلّقة، نقاط تحتاج مراجعة، جهات الاتصال…">${esc(p.handoverNotes || '')}</textarea></label>
      <label>الحالة<select name="status"><option value="active" ${p.status === 'active' ? 'selected' : ''}>جاري</option><option value="archived" ${p.status === 'archived' ? 'selected' : ''}>مؤرشف</option></select></label>` : ''}
    `,
    actions: [
      { label: p ? 'حفظ' : 'إنشاء المشروع', kind: 'primary', onClick: async (close, form, btn) => {
        const d = Object.fromEntries(new FormData(form));
        if (!d.name.trim()) { toast('اسم المشروع مطلوب', 'error'); return false; }
        btn.textContent = 'جاري الحفظ…';
        if (p) { await S.store.updateProject(p.id, d); toast('تم الحفظ ✔', 'ok'); }
        else { const id = await S.store.createProject(d); toast('تم إنشاء المشروع وفولدراته على Drive ✔', 'ok'); location.hash = `#/p/${id}`; }
      } },
      { label: 'إلغاء' },
    ],
  });
}

// ============ شاشة المشروع ============
function viewProject(id, section) {
  const p = S.store.project(id);
  const v = $('#view');
  if (!p) { v.innerHTML = `<div class="empty"><h2>المشروع غير موجود</h2><a class="btn" href="#/">رجوع للمشاريع</a></div>`; return null; }
  if (section !== 'all' && !SECTIONS[section]) section = 'all';
  const fk = `p:${id}`;
  const f = S.filters[fk] ||= { text: '', ext: '', from: '', to: '', sort: 'updated_desc' };

  v.innerHTML = `
    <div class="crumbs"><a href="#/">المشاريع</a> › <span>${esc(p.name)}</span></div>
    <div class="page-head project-head">
      <div>
        <h1>${esc(p.name)} ${p.code ? `<span class="code">${esc(p.code)}</span>` : ''} ${p.status === 'archived' ? '<span class="chip gray">مؤرشف</span>' : ''}</h1>
        <div class="muted small">${esc([p.client, p.location].filter(Boolean).join(' • '))}</div>
        ${p.notes ? `<div class="pnotes small">${esc(p.notes)}</div>` : ''}
      </div>
      <div class="actions">
        <button class="btn" data-a="share">🔗 مشاركة</button>
        <button class="btn" data-a="zip">⬇️ ZIP</button>
        <button class="btn accent" data-a="handover">🤝 تسليم مشروع</button>
        <button class="btn" data-a="edit">✏️ تعديل</button>
        <button class="btn ghost" data-a="drive" title="فتح فولدر المشروع في Google Drive">Drive ↗</button>
      </div>
    </div>
    <div class="tabs" id="tabs"></div>
    <label class="dropzone" id="dz">
      <input type="file" multiple id="fileInput" hidden>
      <div><b>اسحب الملفات وأفلتها هنا</b> أو اضغط للاختيار</div>
      <div class="muted small" id="dzHint"></div>
    </label>
    <div class="toolbar">
      <input type="search" id="fText" placeholder="ابحث في ملفات المشروع…" value="${esc(f.text)}">
      <select id="fExt"></select>
      <label class="inline">من <input type="date" id="fFrom" value="${esc(f.from)}"></label>
      <label class="inline">إلى <input type="date" id="fTo" value="${esc(f.to)}"></label>
      <select id="fSort">
        <option value="updated_desc">الأحدث</option><option value="updated_asc">الأقدم</option><option value="name">الاسم</option><option value="size">الحجم</option>
      </select>
    </div>
    <div id="flist"></div>`;

  const renderTabs = () => {
    const st = S.store.projectStats(id);
    $('#tabs').innerHTML = [['all', '📁', 'الكل', st.total], ...SECTION_KEYS.map(k => [k, SECTIONS[k].icon, SECTIONS[k].label, st.counts[k]])]
      .map(([k, ic, l, n]) => `<a href="#/p/${id}${k === 'all' ? '' : '/' + k}" data-k="${k}" class="${k === section ? 'active' : ''}">${ic} ${esc(l)} <span class="n">${n}</span></a>`).join('');
    $('#dzHint').textContent = section === 'all' ? 'المنصة هتقترح القسم المناسب لكل ملف من امتداده واسمه' : `سيتم الرفع في قسم: ${SECTIONS[section].label}`;
    const exts = S.store.extensions(id);
    $('#fExt').innerHTML = `<option value="">كل الامتدادات</option>` + exts.map(e => `<option value="${esc(e)}">.${esc(e)}</option>`).join('');
    $('#fExt').value = exts.includes(f.ext) ? f.ext : '';
  };
  const renderList = () => {
    const files = S.store.query({ projectId: id, section: section === 'all' ? '' : section, ...f });
    $('#flist').innerHTML = fileTable(files, { showSection: section === 'all' });
  };
  const update = () => { if (!S.store.project(id)) return route(); renderTabs(); renderList(); };
  update();
  $('#fSort').value = f.sort;

  $('#fText').oninput = debounce(e => { f.text = e.target.value; renderList(); }, 150);
  $('#fExt').onchange = e => { f.ext = e.target.value; renderList(); };
  $('#fFrom').onchange = e => { f.from = e.target.value; renderList(); };
  $('#fTo').onchange = e => { f.to = e.target.value; renderList(); };
  $('#fSort').onchange = e => { f.sort = e.target.value; renderList(); };

  // رفع: اختيار أو سحب وإفلات (على الصفحة كلها)
  $('#fileInput').onchange = e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) uploadDialog(id, files, section); };
  const dz = $('#dz');
  let depth = 0;
  v.ondragenter = e => { if (!e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); depth++; dz.classList.add('over'); };
  v.ondragleave = () => { if (--depth <= 0) { depth = 0; dz.classList.remove('over'); } };
  v.ondragover = e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); };
  v.ondrop = e => {
    e.preventDefault(); depth = 0; dz.classList.remove('over');
    const files = [...(e.dataTransfer?.files || [])].filter(x => x.size > 0 || x.type);
    if (files.length) uploadDialog(id, files, section);
    else toast('أفلت ملفات وليس فولدرات (افتح الفولدر واختر الملفات)', 'warn');
  };

  $('.project-head .actions').onclick = async e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    try {
      if (a === 'edit') projectForm(S.store.project(id));
      if (a === 'drive') openDriveLink(S.store.project(id).folderId, true);
      if (a === 'share') shareDialog(id);
      if (a === 'zip' || a === 'handover') { await S.drive.ensureFresh(30 * 60_000); packageDialog(id, a === 'handover'); }
    } catch (err) { handleError(err); }
  };
  bindFileActions($('#flist'));
  return { update };
}

// ============ جدول الملفات (مشترك بين المشروع والبحث) ============
function fileTable(files, { showSection = false, showProject = false } = {}) {
  if (!files.length) return `<div class="empty small"><div class="big-icon">📂</div><p>لا توجد ملفات${showProject ? ' مطابقة' : ' هنا بعد — اسحب الملفات للرفع'}.</p></div>`;
  return `<div class="ftable">
    <div class="fhead"><span>الملف</span>${showProject ? '<span>المشروع</span>' : ''}${showSection || showProject ? '<span>القسم</span>' : ''}<span>الإصدار</span><span>الحجم</span><span>آخر تحديث</span><span></span></div>
    ${files.map(r => {
      const cur = r.versions.at(-1);
      const p = S.store.project(r.projectId);
      return `<div class="frow" data-id="${r.id}">
        <span class="fname"><span class="ext ext-${esc(ext(r.name))}">${esc(ext(r.name) || '؟')}</span>
          <span><b title="${esc(r.name)}">${esc(r.name)}</b>${r.notes || cur.note ? `<small class="muted">${esc(r.notes || cur.note)}</small>` : ''}${(r.tags || []).length ? `<small>${r.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</small>` : ''}</span></span>
        ${showProject ? `<span class="fproj"><a href="#/p/${r.projectId}">${esc(p?.code || p?.name || '')}</a></span>` : ''}
        ${showSection || showProject ? `<span class="fsec">${SECTIONS[r.section].icon} ${esc(SECTIONS[r.section].label)}</span>` : ''}
        <span class="fver"><button class="vbadge" data-act="versions" title="سجل الإصدارات">v${cur.v}${r.versions.length > 1 ? ` <small>(${r.versions.length})</small>` : ''}</button></span>
        <span class="fsize">${fmtSize(cur.size)}</span>
        <span class="fdate" title="${esc(fmtDateTime(r.updatedAt))}">${fmtDate(r.updatedAt)}</span>
        <span class="factions">
          <button class="icon-btn" data-act="download" title="تنزيل">⬇️</button>
          <button class="icon-btn" data-act="open" title="فتح في Drive">↗</button>
          <button class="icon-btn" data-act="newver" title="رفع إصدار جديد">⟳</button>
          <button class="icon-btn" data-act="edit" title="تعديل البيانات">✏️</button>
          <button class="icon-btn danger" data-act="delete" title="حذف">🗑️</button>
        </span>
      </div>`;
    }).join('')}
  </div><div class="muted small count-line">${files.length} ملف</div>`;
}

function bindFileActions(container) {
  container.onclick = async e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const r = S.store.file(btn.closest('[data-id]').dataset.id);
    if (!r) return;
    const cur = r.versions.at(-1);
    try {
      switch (btn.dataset.act) {
        case 'download': await downloadFile(cur.driveId, cur.originalName, cur.size); break;
        case 'open': openDriveLink(cur.driveId, false, cur.originalName); break;
        case 'versions': versionsDialog(r); break;
        case 'edit': editFileDialog(r); break;
        case 'newver': pickFile(files => uploadDialog(r.projectId, files, r.section, r.id)); break;
        case 'delete':
          if (await confirmDialog('حذف ملف', `هيتم نقل "${r.name}" وكل إصداراته (${r.versions.length}) لسلة مهملات Google Drive (تقدر تسترجعها من Drive خلال 30 يوم). متأكد؟`, { okLabel: 'حذف', danger: true })) {
            await S.store.deleteFile(r.id); toast('تم الحذف', 'ok');
          }
          break;
      }
    } catch (err) { handleError(err); }
  };
}

function pickFile(cb, multiple = false) {
  const i = document.createElement('input');
  i.type = 'file'; i.multiple = multiple;
  i.onchange = () => { if (i.files.length) cb([...i.files]); };
  i.click();
}

async function downloadFile(driveId, name, size) {
  if (S.drive.isDemo) { downloadBlob(await S.drive.downloadBlob(driveId), name); return; }
  const w = await openFileSink(name); // اللابتوب: حفظ بالبث مباشرة على الديسك
  if (w) {
    toast(`جاري تنزيل ${name}…`);
    const { stream } = await S.drive.downloadStream(driveId);
    await stream.pipeTo(w);
    toast(`تم تنزيل ${name} ✔`, 'ok');
    return;
  }
  if (isMobile() && size > 300 * 1024 * 1024) {
    if (await confirmDialog('ملف كبير', `حجم الملف ${fmtSize(size)}. على الموبايل الأفضل فتحه في تطبيق Google Drive وتنزيله من هناك. تفتحه في Drive؟`, { okLabel: 'فتح في Drive' })) {
      return openDriveLink(driveId, false, name);
    }
  }
  toast(`جاري تنزيل ${name}…`);
  downloadBlob(await S.drive.downloadBlob(driveId), name);
}

async function openDriveLink(id, folder, name) {
  if (S.drive.isDemo) {
    if (folder) return toast('في الوضع التجريبي لا يوجد Drive حقيقي', 'warn');
    return downloadBlob(await S.drive.downloadBlob(id), name || 'file');
  }
  window.open(folder ? S.drive.folderLink(id) : S.drive.fileLink(id), '_blank', 'noopener');
}

// ============ الرفع ============
function uploadDialog(projectId, files, defaultSection = 'all', targetFileId = null) {
  const p = S.store.project(projectId);
  const target = targetFileId ? S.store.file(targetFileId) : null;
  const rows = files.map((file, i) => ({ i, file, section: target ? target.section : (defaultSection !== 'all' ? defaultSection : guessSection(file.name)), mode: 'auto' }));
  const big = files.reduce((s, f) => s + f.size, 0);

  const rowHtml = r => {
    const dup = target ? target : S.store.findDuplicate(projectId, r.section, r.file.name);
    return `<div class="urow" data-i="${r.i}">
      <div class="uname"><b>${esc(r.file.name)}</b><small class="muted">${fmtSize(r.file.size)}</small></div>
      ${target ? `<div class="small">إصدار جديد لـ <b>${esc(target.name)}</b> (v${target.versions.at(-1).v + 1})</div>` : `
      <select name="sec_${r.i}">${SECTION_KEYS.map(k => `<option value="${k}" ${k === r.section ? 'selected' : ''}>${SECTIONS[k].icon} ${esc(SECTIONS[k].label)}</option>`).join('')}</select>
      ${dup ? `<select name="mode_${r.i}" class="dup"><option value="version">⚠️ موجود — ارفعه كإصدار جديد (v${dup.versions.at(-1).v + 1})</option><option value="separate">ارفعه كملف منفصل</option></select>` : '<span class="chip ok">ملف جديد</span>'}`}
    </div>`;
  };

  modal({
    title: target ? 'رفع إصدار جديد' : `رفع ${files.length} ملف — ${p.name}`,
    wide: true,
    body: `<div id="urows">${rows.map(rowHtml).join('')}</div>
      <label>ملاحظة على ${files.length > 1 ? 'الملفات' : 'الملف'} (اختياري)<input name="note" placeholder="${target ? 'مثال: تعديل المناسيب بعد الرفع الثاني' : 'مثال: رفع مبدئي – شهر 12'}"></label>
      <p class="muted small">الإجمالي ${fmtSize(big)} — الرفع على أجزاء ويكمل لوحده لو النت قطع لحظيًا. تقدر تكمل شغلك أثناء الرفع.</p>`,
    onOpen: form => {
      form.addEventListener('change', e => {
        const m = e.target.name?.match(/^sec_(\d+)$/);
        if (!m) return;
        const r = rows[Number(m[1])]; r.section = e.target.value;
        const el = form.querySelector(`.urow[data-i="${r.i}"]`);
        el.outerHTML = rowHtml(r);
      });
    },
    actions: [
      { label: 'ابدأ الرفع', kind: 'primary', onClick: async (close, form) => {
        await S.drive.ensureFresh(20 * 60_000);
        const fd = new FormData(form);
        const note = (fd.get('note') || '').trim();
        const items = rows.map(r => {
          if (target) return { file: r.file, projectId, section: target.section, targetFileId: target.id, note };
          const section = fd.get(`sec_${r.i}`) || r.section;
          const dup = S.store.findDuplicate(projectId, section, r.file.name);
          const mode = fd.get(`mode_${r.i}`) || 'separate';
          return { file: r.file, projectId, section, targetFileId: dup && mode === 'version' ? dup.id : null, note };
        });
        enqueueUploads(items);
      } },
      { label: 'إلغاء' },
    ],
  });
}

function enqueueUploads(items) {
  for (const it of items) S.uploads.push({ id: crypto.randomUUID(), status: 'queued', loaded: 0, ...it });
  renderUploads(); pumpUploads();
}

function pumpUploads() {
  const active = S.uploads.filter(u => u.status === 'uploading').length;
  const next = S.uploads.filter(u => u.status === 'queued').slice(0, Math.max(0, 2 - active));
  next.forEach(startUpload);
}

async function startUpload(u) {
  u.status = 'uploading'; u.ctrl = new AbortController(); u.error = null; u.t0 = Date.now();
  renderUploads();
  const throttled = throttle(renderUploads, 250);
  try {
    await S.store.uploadFile({ ...u, signal: u.ctrl.signal, onProgress: l => { u.loaded = l; throttled(); } });
    u.status = 'done'; u.loaded = u.file.size;
  } catch (e) {
    if (e.name === 'AbortError') u.status = 'canceled';
    else { u.status = 'error'; u.error = e.message; if (e.name === 'AuthError') showReconnect(); }
  }
  renderUploads(); pumpUploads();
  if (!S.uploads.some(x => x.status === 'uploading' || x.status === 'queued')) {
    const ok = S.uploads.filter(x => x.status === 'done').length, bad = S.uploads.filter(x => x.status === 'error').length;
    toast(bad ? `اكتمل الرفع: ${ok} نجح، ${bad} فشل` : `تم رفع ${ok} ملف ✔`, bad ? 'warn' : 'ok');
    // إخفاء الناجح تلقائيًا بعد ثواني (الفاشل يفضل ظاهر لإعادة المحاولة)
    setTimeout(() => {
      if (S.uploads.some(x => x.status === 'uploading' || x.status === 'queued')) return;
      S.uploads = S.uploads.filter(x => x.status === 'error');
      renderUploads();
    }, 5000);
  }
}

function throttle(fn, ms) { let last = 0, t; return () => { const n = Date.now(); clearTimeout(t); if (n - last > ms) { last = n; fn(); } else t = setTimeout(fn, ms); }; }

function renderUploads() {
  const el = $('#uploads');
  if (!el) return;
  if (!S.uploads.length) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const running = S.uploads.filter(u => u.status === 'uploading' || u.status === 'queued').length;
  const label = { queued: 'في الانتظار', uploading: 'جاري الرفع', done: 'تم ✔', error: 'فشل', canceled: 'أُلغي' };
  el.innerHTML = `
    <div class="uhead"><b>${running ? `جاري رفع ${running} ملف…` : 'اكتمل الرفع'}</b>
      <span><button class="btn sm ghost" data-u="clear">مسح المكتمل</button><button class="icon-btn" data-u="min">${el.classList.contains('min') ? '▴' : '▾'}</button></span></div>
    <div class="ulist">${S.uploads.map(u => {
      const pct = u.file.size ? Math.round(100 * u.loaded / u.file.size) : 100;
      const speed = u.status === 'uploading' && u.loaded > 0 ? ` • ${fmtSize(u.loaded / ((Date.now() - u.t0) / 1000))}/ث` : '';
      return `<div class="uitem ${u.status}" data-id="${u.id}">
        <div class="urow1"><span class="uname" title="${esc(u.file.name)}">${esc(u.file.name)}</span>
          <span class="small">${label[u.status]}${u.status === 'uploading' ? ` ${pct}%${speed}` : ''}</span>
          ${u.status === 'uploading' || u.status === 'queued' ? `<button class="icon-btn" data-u="cancel" title="إلغاء">✕</button>` : ''}
          ${u.status === 'error' || u.status === 'canceled' ? `<button class="icon-btn" data-u="retry" title="إعادة المحاولة">↻</button>` : ''}</div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        ${u.error ? `<div class="small err">${esc(u.error)}</div>` : ''}
      </div>`;
    }).join('')}</div>`;
  el.onclick = async e => {
    const a = e.target.closest('[data-u]')?.dataset.u;
    if (!a) return;
    if (a === 'min') { el.classList.toggle('min'); renderUploads(); return; }
    if (a === 'clear') { S.uploads = S.uploads.filter(u => u.status === 'uploading' || u.status === 'queued'); renderUploads(); return; }
    const u = S.uploads.find(x => x.id === e.target.closest('[data-id]')?.dataset.id);
    if (!u) return;
    if (a === 'cancel') { if (u.status === 'queued') u.status = 'canceled'; else u.ctrl?.abort(); renderUploads(); }
    if (a === 'retry') {
      try { await S.drive.ensureFresh(20 * 60_000); } catch (err) { return handleError(err); }
      u.status = 'queued'; u.loaded = 0; renderUploads(); pumpUploads();
    }
  };
}

// ============ الإصدارات وتعديل الملف ============
function versionsDialog(r) {
  modal({
    title: `سجل إصدارات: ${r.name}`, wide: true,
    body: `<table class="tbl"><thead><tr><th>الإصدار</th><th>الاسم الأصلي</th><th>تاريخ الرفع</th><th>الحجم</th><th>ملاحظة</th><th></th></tr></thead><tbody>
      ${r.versions.slice().reverse().map((v, i) => `<tr><td><b>v${v.v}</b>${i === 0 ? ' <span class="chip ok">الحالي</span>' : ''}</td><td>${esc(v.originalName)}</td><td>${esc(fmtDateTime(v.uploadedAt))}</td><td>${fmtSize(v.size)}</td><td>${esc(v.note || '')}</td>
        <td><button type="button" class="btn sm" data-dl="${esc(v.driveId)}" data-n="${esc(v.originalName)}" data-s="${v.size}">تنزيل</button></td></tr>`).join('')}
    </tbody></table>
    <p class="muted small">الإصدارات السابقة محفوظة في فولدر "الأرشيف - إصدارات سابقة" على Drive، وخارج فولدر المشروع؛ فمش بتظهر لمن تشاركه المشروع.</p>`,
    onOpen: form => form.addEventListener('click', e => {
      const b = e.target.closest('[data-dl]');
      if (b) downloadFile(b.dataset.dl, b.dataset.n, Number(b.dataset.s)).catch(handleError);
    }),
  });
}

function editFileDialog(r) {
  modal({
    title: 'تعديل بيانات الملف',
    body: `<p><b>${esc(r.name)}</b></p>
      <label>القسم<select name="section">${SECTION_KEYS.map(k => `<option value="${k}" ${k === r.section ? 'selected' : ''}>${SECTIONS[k].icon} ${esc(SECTIONS[k].label)}</option>`).join('')}</select></label>
      <label>ملاحظات<textarea name="notes" rows="3">${esc(r.notes || '')}</textarea></label>
      <label>وسوم (افصل بينها بفاصلة)<input name="tags" value="${esc((r.tags || []).join('، '))}" placeholder="معتمد، مرحلة أولى، بلدية"></label>`,
    actions: [
      { label: 'حفظ', kind: 'primary', onClick: async (c, form) => {
        const d = Object.fromEntries(new FormData(form));
        await S.store.updateFile(r.id, { section: d.section, notes: d.notes.trim(), tags: d.tags.split(/[,،]/).map(t => t.trim()).filter(Boolean) });
        toast('تم الحفظ ✔', 'ok');
      } },
      { label: 'إلغاء' },
    ],
  });
}

// ============ المشاركة ============
function durationField(name = 'days', def = 7) {
  return `<label>مدة الصلاحية<select name="${name}" data-dur>${DURATIONS.map(([v, l]) => `<option value="${v}" ${v === def ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="custom-date hidden">ينتهي في<input type="date" name="${name}_date" min="${isoDay(Date.now() + 86_400_000)}"></label>`;
}
function readDays(fd, name = 'days') {
  const v = fd.get(name);
  if (v === 'custom') {
    const d = fd.get(`${name}_date`);
    if (!d) throw new Error('اختر تاريخ الانتهاء');
    const days = (new Date(d + 'T23:59:00').getTime() - Date.now()) / 86_400_000;
    if (days <= 0) throw new Error('التاريخ لازم يكون في المستقبل');
    return days;
  }
  return Number(v) || 0;
}
function bindDuration(form) {
  form.addEventListener('change', e => {
    if (e.target.matches('[data-dur]')) e.target.closest('label').nextElementSibling.classList.toggle('hidden', e.target.value !== 'custom');
  });
}

function shareStatusChip(s) {
  const st = S.store.shareStatus(s);
  return { active: '<span class="chip ok">فعّالة</span>', expired: '<span class="chip warn">منتهية</span>', revoked: '<span class="chip gray">ملغاة</span>' }[st];
}

function shareDialog(projectId) {
  const p = S.store.project(projectId);
  modal({
    title: `مشاركة: ${p.name}`, wide: true,
    body: `
      <div class="banner info small">🔒 المشاركة على فولدر <b>هذا المشروع فقط</b> — المستلم لن يرى أي مشروع آخر ولا الإصدارات القديمة. الصلاحية <b>عرض وتنزيل فقط</b>.</div>
      <h4>المشاركات الحالية</h4><div id="curShares"></div>
      <h4>الصلاحيات الفعلية على Google Drive <button type="button" class="btn sm ghost" id="chkLive">فحص</button></h4><div id="live" class="muted small">اضغط "فحص" للتأكد من الصلاحيات الموجودة فعليًا على الفولدر.</div>
      <h4>مشاركة جديدة</h4>
      <div class="seg"><label><input type="radio" name="kind" value="link" checked> رابط (لأي حد معاه الرابط)</label><label><input type="radio" name="kind" value="email"> بالإيميل (حساب Google)</label></div>
      <div class="email-only hidden">
        <label>إيميل المستلم<input type="email" name="email" placeholder="name@gmail.com" dir="ltr"></label>
        <label class="check"><input type="checkbox" name="notify" checked> إرسال إشعار بالإيميل من Google</label>
        <label>رسالة مع الإشعار (اختياري)<input name="message" placeholder="بيانات المساحة لمشروع ${esc(p.name)}"></label>
      </div>
      ${durationField('days', 7)}
      <div id="newLink"></div>`,
    onOpen: form => {
      bindDuration(form);
      form.addEventListener('change', e => {
        if (e.target.name === 'kind') form.querySelector('.email-only').classList.toggle('hidden', e.target.value !== 'email');
      });
      const renderCur = () => {
        const list = S.store.shares(projectId).filter(s => !s.revokedAt);
        form.querySelector('#curShares').innerHTML = list.length ? `<div class="slist">${list.map(s => `
          <div class="sitem"><span>${s.kind === 'link' ? '🔗 رابط عام' : '✉️ ' + esc(s.email)}</span>
            <span class="small muted">${s.expiresAt ? 'ينتهي ' + esc(fmtDateTime(s.expiresAt)) : 'بدون انتهاء'}${s.kind === 'email' && s.expiresAt ? (s.nativeExpiry ? ' (تلغيه Google تلقائيًا)' : ' (تلغيه المنصة)') : ''}</span>
            ${shareStatusChip(s)}
            <span>${s.kind === 'link' ? `<button type="button" class="btn sm" data-copy="${esc(s.url)}">نسخ</button>` : ''}<button type="button" class="btn sm danger" data-revoke="${s.id}">إلغاء</button></span>
          </div>`).join('')}</div>` : '<p class="muted small">المشروع غير مُشارك مع أحد ✔</p>';
      };
      renderCur();
      form._renderCur = renderCur;
      form.addEventListener('click', async e => {
        const t = e.target;
        try {
          if (t.dataset.copy) copyText(t.dataset.copy);
          if (t.dataset.revoke) {
            if (!(await confirmDialog('إلغاء المشاركة', 'الرابط/الصلاحية هتتلغي فورًا من Google Drive. متأكد؟', { okLabel: 'إلغاء المشاركة', danger: true }))) return;
            await S.store.revokeShare(t.dataset.revoke); toast('تم إلغاء المشاركة ✔', 'ok'); renderCur();
          }
          if (t.dataset.rawrevoke) {
            if (!(await confirmDialog('إزالة صلاحية', 'هتتشال الصلاحية دي من فولدر المشروع على Drive فورًا. متأكد؟', { okLabel: 'إزالة', danger: true }))) return;
            await S.store.removeRawPermission(projectId, t.dataset.rawrevoke); toast('تمت الإزالة ✔', 'ok'); renderCur(); form.querySelector('#chkLive').click();
          }
          if (t.dataset.wa) window.open(`https://wa.me/?text=${encodeURIComponent(t.dataset.wa)}`, '_blank', 'noopener');
          if (t.dataset.nshare) navigator.share?.({ title: p.name, url: t.dataset.nshare }).catch(() => {});
          if (t.id === 'chkLive') {
            const live = form.querySelector('#live');
            live.textContent = 'جاري الفحص…';
            const perms = await S.store.livePermissions(projectId);
            live.innerHTML = perms.length ? `<div class="slist">${perms.map(x => `<div class="sitem"><span>${x.type === 'anyone' ? '🌐 أي حد معاه الرابط' : '👤 ' + esc(x.emailAddress || x.displayName || x.type)}</span>
                <span class="small muted">${esc(x.role)}${x.expirationTime ? ' • ينتهي ' + esc(fmtDateTime(x.expirationTime)) : ''}</span>
                ${x.share ? '<span class="chip ok">مسجّلة في المنصة</span>' : '<span class="chip warn">من خارج المنصة!</span>'}
                <button type="button" class="btn sm danger" data-rawrevoke="${esc(x.id)}">إزالة</button></div>`).join('')}</div>`
              : '<span class="chip ok">لا توجد أي صلاحيات غيرك على هذا الفولدر ✔</span>';
          }
        } catch (err) { handleError(err); }
      });
    },
    actions: [
      { label: 'إنشاء المشاركة', kind: 'primary', onClick: async (close, form) => {
        const fd = new FormData(form);
        const days = readDays(fd);
        let s;
        if (fd.get('kind') === 'email') {
          s = await S.store.shareEmail(projectId, fd.get('email') || '', days, { notify: !!fd.get('notify'), message: fd.get('message') });
          toast(`تمت المشاركة مع ${s.email} ✔`, 'ok');
        } else {
          s = await S.store.shareLink(projectId, days);
        }
        const msg = `بيانات المساحة — ${p.name}${s.expiresAt ? ` (متاح حتى ${fmtDate(s.expiresAt)})` : ''}\n${s.url}`;
        form.querySelector('#newLink').innerHTML = `<div class="linkbox"><input readonly value="${esc(s.url)}" dir="ltr">
          <button type="button" class="btn sm primary" data-copy="${esc(s.url)}">نسخ</button>
          <button type="button" class="btn sm" data-wa="${esc(msg)}">واتساب</button>
          ${navigator.share ? `<button type="button" class="btn sm" data-nshare="${esc(s.url)}">مشاركة…</button>` : ''}</div>`;
        form._renderCur();
        return false;
      } },
      { label: 'إغلاق' },
    ],
  });
}

// ============ ZIP وتسليم المشروع ============
function packageDialog(projectId, handover) {
  const p = S.store.project(projectId);
  const base = planPackage(S.store, projectId, { includeVersions: false });
  const withV = planPackage(S.store, projectId, { includeVersions: true });
  const user = S.drive.user?.displayName || S.drive.user?.emailAddress || '';
  let ctrl = null;
  modal({
    title: handover ? `🤝 تسليم مشروع: ${p.name}` : `تنزيل ZIP: ${p.name}`,
    wide: handover,
    dismissable: true,
    body: `
      <p>${base.files.length} ملف — <b>${fmtSize(base.total)}</b> (الإصدارات الحالية فقط)</p>
      ${!base.files.length ? '<div class="banner warn">المشروع لا يحتوي ملفات بعد.</div>' : ''}
      <label class="check"><input type="checkbox" name="versions"> إضافة الإصدارات السابقة (${withV.items.length - base.items.length} إصدار — الإجمالي ${fmtSize(withV.total)})</label>
      ${handover ? `
      <div class="row2"><label>المُسلِّم<input name="from" value="${esc(user)}"></label><label>المُستلِم (اسم الزميل)<input name="to" placeholder="م. …"></label></div>
      <label>ملاحظات التسليم والأعمال المعلّقة<textarea name="notes" rows="5" placeholder="- نقاط ثوابت تحتاج إعادة رصد&#10;- آخر رفع تم بتاريخ…&#10;- جهة الاتصال في الموقع…">${esc(p.handoverNotes || '')}</textarea></label>
      <label class="check"><input type="checkbox" name="share"> شارك فولدر المشروع (قراءة فقط) مع إيميل الزميل كمان</label>
      <div class="share-only hidden"><label>إيميل الزميل<input type="email" name="email" dir="ltr" placeholder="name@gmail.com"></label>${durationField('days', 30)}</div>` : ''}
      <p class="muted small">الحزمة فيها: الأقسام الأربعة مرتبة + صفحة "اقرأني أولاً" + فهرس CSV يفتح في Excel.
      ${isMobile() ? '<br>⚠️ على الموبايل الحزمة بتتجهز في الذاكرة؛ للحزم الأكبر من 1GB استخدم اللابتوب.' : '<br>على اللابتوب هيسألك مكان الحفظ، والملفات بتتكتب على الديسك مباشرة (مناسب للحزم الكبيرة).'}</p>
      <div class="progress hidden" id="pkgProg"><div class="bar"><i></i></div><div class="small muted" id="pkgLbl"></div></div>`,
    onOpen: form => {
      bindDuration(form);
      form.addEventListener('change', e => { if (e.target.name === 'share') form.querySelector('.share-only').classList.toggle('hidden', !e.target.checked); });
    },
    actions: [
      { label: handover ? 'تجهيز حزمة التسليم' : 'تجهيز وتنزيل', kind: 'primary', onClick: async (close, form, btn) => {
        if (!base.files.length) { toast('لا توجد ملفات', 'warn'); return false; }
        const fd = new FormData(form);
        const includeVersions = !!fd.get('versions');
        const ho = handover ? { from: fd.get('from'), to: fd.get('to'), notes: fd.get('notes') } : null;
        let shareEmail = null, shareDays = 0;
        if (handover && fd.get('share')) { shareEmail = (fd.get('email') || '').trim(); shareDays = readDays(fd); if (!shareEmail) throw new Error('اكتب إيميل الزميل'); }
        const sink = await openSink(packageFileName(p, handover)); // أول خطوة (تحتاج ضغطة المستخدم)
        ctrl = new AbortController();
        btn.disabled = true;
        $('#pkgProg', form).classList.remove('hidden');
        const bar = $('#pkgProg i', form), lbl = $('#pkgLbl', form);
        const t0 = Date.now();
        const res = await buildPackage(S.store, projectId, sink, {
          includeVersions, handover: ho, signal: ctrl.signal,
          onProgress: (done, total, label) => {
            const pct = total ? Math.round(100 * done / total) : 100;
            bar.style.width = pct + '%';
            lbl.textContent = `${pct}% — ${fmtSize(done)} من ${fmtSize(total)} • ${fmtSize(done / Math.max(1, (Date.now() - t0) / 1000))}/ث — ${label.split('/').pop()}`;
          },
        });
        if (handover && ho.notes !== (p.handoverNotes || '')) await S.store.updateProject(projectId, { handoverNotes: ho.notes }).catch(() => {});
        await S.store.logEvent(handover ? 'handover' : 'zip', `${handover ? 'حزمة تسليم' : 'ZIP'} — ${projectFolderName(p)} — ${res.count} ملف (${fmtSize(res.total)})${ho?.to ? ' — إلى ' + ho.to : ''}`).catch(() => {});
        if (shareEmail) { await S.store.shareEmail(projectId, shareEmail, shareDays, { notify: true, message: `تسليم بيانات المساحة لمشروع ${p.name}` }); toast(`تمت مشاركة المشروع مع ${shareEmail}`, 'ok'); }
        toast(res.errors.length ? `اكتملت الحزمة مع ${res.errors.length} ملف تعذر تنزيله (مذكورين داخل الحزمة)` : 'الحزمة جاهزة ✔', res.errors.length ? 'warn' : 'ok', 6000);
      } },
      { label: 'إلغاء', onClick: () => { ctrl?.abort(); } },
    ],
  });
}

// ============ البحث الشامل ============
function viewSearch() {
  const f = S.filters.search ||= {};
  Object.assign(f, { text: f.text || '', projectId: f.projectId || '', section: f.section || '', ext: f.ext || '', from: f.from || '', to: f.to || '', sort: f.sort || 'updated_desc', includeArchived: !!f.includeArchived });
  const v = $('#view');
  v.innerHTML = `
    <div class="page-head"><h1>البحث في كل المشاريع</h1></div>
    <div class="toolbar wrap">
      <input type="search" id="sText" class="grow" placeholder="اسم الملف، ملاحظة، وسم، اسم مشروع…" value="${esc(f.text)}">
      <select id="sProj"><option value="">كل المشاريع</option>${S.store.projects.sort((a, b) => a.name.localeCompare(b.name, 'ar')).map(p => `<option value="${p.id}">${esc((p.code ? p.code + ' — ' : '') + p.name)}</option>`).join('')}</select>
      <select id="sSec"><option value="">كل الأنواع</option>${SECTION_KEYS.map(k => `<option value="${k}">${SECTIONS[k].icon} ${esc(SECTIONS[k].label)}</option>`).join('')}</select>
      <select id="sExt"><option value="">كل الامتدادات</option>${S.store.extensions().map(e => `<option value="${esc(e)}">.${esc(e)}</option>`).join('')}</select>
      <label class="inline">من <input type="date" id="sFrom" value="${esc(f.from)}"></label>
      <label class="inline">إلى <input type="date" id="sTo" value="${esc(f.to)}"></label>
      <select id="sSort"><option value="updated_desc">الأحدث</option><option value="updated_asc">الأقدم</option><option value="name">الاسم</option><option value="size">الحجم</option></select>
      <label class="check inline"><input type="checkbox" id="sArch" ${f.includeArchived ? 'checked' : ''}> يشمل المؤرشفة</label>
    </div>
    <div id="slist"></div>`;
  $('#sProj').value = f.projectId; $('#sSec').value = f.section; $('#sExt').value = f.ext; $('#sSort').value = f.sort;
  const list = () => { $('#slist').innerHTML = fileTable(S.store.query(f), { showProject: true }); };
  $('#sText').oninput = debounce(e => { f.text = e.target.value; list(); }, 150);
  const bind = (sel, key, prop = 'value') => { $(sel).onchange = e => { f[key] = e.target[prop]; list(); }; };
  bind('#sProj', 'projectId'); bind('#sSec', 'section'); bind('#sExt', 'ext'); bind('#sFrom', 'from'); bind('#sTo', 'to'); bind('#sSort', 'sort'); bind('#sArch', 'includeArchived', 'checked');
  bindFileActions($('#slist'));
  list();
  setTimeout(() => $('#sText')?.focus(), 50);
  return { update: list };
}

// ============ كل المشاركات ============
function viewShares() {
  const f = S.filters.shares ||= { onlyActive: true };
  const v = $('#view');
  v.innerHTML = `
    <div class="page-head"><h1>المشاركات</h1><button class="btn" id="enforce">إلغاء المنتهية الآن</button></div>
    <div class="banner info small">كل مشروع خاص افتراضيًا. هنا كل مشاركة عملتها من المنصة — تقدر تلغي أي واحدة فورًا.</div>
    <div class="toolbar"><label class="check inline"><input type="checkbox" id="onlyActive" ${f.onlyActive ? 'checked' : ''}> الفعّالة فقط</label></div>
    <div id="shlist"></div>`;
  const list = () => {
    const items = S.store.shares().filter(s => !f.onlyActive || S.store.shareStatus(s) === 'active');
    $('#shlist').innerHTML = items.length ? `<table class="tbl"><thead><tr><th>المشروع</th><th>النوع</th><th>أُنشئت</th><th>تنتهي</th><th>الحالة</th><th></th></tr></thead><tbody>
      ${items.map(s => { const p = S.store.project(s.projectId); return `<tr>
        <td><a href="#/p/${s.projectId}">${esc(p ? projectFolderName(p) : '—')}</a></td>
        <td>${s.kind === 'link' ? '🔗 رابط عام' : '✉️ ' + esc(s.email)}</td>
        <td>${esc(fmtDateTime(s.createdAt))}</td>
        <td>${s.expiresAt ? esc(fmtDateTime(s.expiresAt)) : 'بدون انتهاء'}</td>
        <td>${shareStatusChip(s)}${s.revokedAt ? `<div class="tiny muted">${s.revokeReason === 'expired' ? 'انتهت المدة' : 'يدويًا'} ${esc(fmtDate(s.revokedAt))}</div>` : ''}</td>
        <td>${!s.revokedAt ? `${s.kind === 'link' ? `<button class="btn sm" data-copy="${esc(s.url)}">نسخ</button>` : ''}<button class="btn sm danger" data-revoke="${s.id}">إلغاء</button>` : ''}</td></tr>`; }).join('')}
      </tbody></table>` : `<div class="empty small"><div class="big-icon">🔒</div><p>${f.onlyActive ? 'لا توجد مشاركات فعّالة — كل مشاريعك خاصة.' : 'لم تُنشئ أي مشاركة بعد.'}</p></div>`;
  };
  $('#onlyActive').onchange = e => { f.onlyActive = e.target.checked; list(); };
  $('#enforce').onclick = async () => { try { const n = await S.store.enforceExpiry(); toast(n ? `تم إلغاء ${n} مشاركة منتهية` : 'لا توجد مشاركات منتهية', 'ok'); } catch (e) { handleError(e); } };
  $('#shlist').onclick = async e => {
    const t = e.target;
    try {
      if (t.dataset.copy) copyText(t.dataset.copy);
      if (t.dataset.revoke && await confirmDialog('إلغاء المشاركة', 'هتتلغي الصلاحية فورًا من Google Drive. متأكد؟', { okLabel: 'إلغاء المشاركة', danger: true })) {
        await S.store.revokeShare(t.dataset.revoke); toast('تم الإلغاء ✔', 'ok');
      }
    } catch (err) { handleError(err); }
  };
  list();
  return { update: list };
}

// ============ الإعدادات ============
function viewSettings() {
  const v = $('#view');
  const render = () => {
    const d = S.store.data;
    const u = S.drive.user;
    v.innerHTML = `
    <div class="page-head"><h1>الإعدادات</h1></div>
    <div class="cards">
      <section class="card">
        <h3>الحساب والتخزين</h3>
        <p>${S.drive.isDemo ? '<span class="chip warn">وضع تجريبي</span> البيانات محفوظة في هذا المتصفح فقط.' : `👤 ${esc(u?.displayName || '')} <span class="muted" dir="ltr">${esc(u?.emailAddress || '')}</span>`}</p>
        <p class="small muted">آخر تعديل: ${esc(fmtDateTime(d.updatedAt))} من ${esc(d.updatedBy || '—')}</p>
        <p class="small muted">${S.store.projects.length} مشروع • ${Object.keys(d.files).length} ملف</p>
        <div class="btns">
          ${S.drive.isDemo ? '' : '<button class="btn" data-s="root">فتح فولدر ECC في Drive ↗</button>'}
          <button class="btn" data-s="sync">مزامنة الآن</button>
          <button class="btn" data-s="logout">تسجيل الخروج</button>
        </div>
      </section>
      <section class="card">
        <h3>🔐 الأمان والمظهر</h3>
        <p class="small" style="margin-top:0"><b>الدخول بالبصمة:</b> ${bio.enabled() ? '<span class="chip ok">مفعّل على الجهاز ده</span>' : '<span class="chip gray">غير مفعّل</span>'}</p>
        <p class="tiny muted">المنصة هتطلب بصمتك (أو رمز الجهاز) كل ما تفتحها، أو لو فضلت في الخلفية أكتر من 5 دقايق. كل جهاز بيتفعّل لوحده.</p>
        <div class="btns">
          ${bio.enabled() ? '<button class="btn" data-s="bio-test">جرّب البصمة</button><button class="btn danger" data-s="bio-off">إلغاء البصمة</button>'
            : `<button class="btn primary" data-s="bio-on" ${S.bioOk === false ? 'disabled' : ''}>☝️ تفعيل الدخول بالبصمة</button>`}
        </div>
        ${!bio.enabled() && S.bioOk === false ? '<p class="tiny muted">الجهاز أو المتصفح ده مفيهوش بصمة/Windows Hello مفعّل.</p>' : ''}
        <p class="small" style="margin:14px 0 6px"><b>المظهر:</b></p>
        <div class="seg-ctl">${THEMES.map(([k, l]) => `<button data-theme-set="${k}" class="${(localStorage.getItem('ecc_theme') || 'auto') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      </section>
      <section class="card">
        <h3>التطبيق</h3>
        <p class="small">ثبّت المنصة كتطبيق على اللابتوب أو الموبايل عشان تفتح بضغطة من غير المتصفح.</p>
        <div class="btns">
          <button class="btn primary" data-s="install" ${S.installPrompt ? '' : 'disabled'}>تثبيت كتطبيق</button>
          ${S.drive.isDemo ? '<button class="btn" data-s="live">التحويل لـ Google Drive الحقيقي</button><button class="btn danger" data-s="wipe">مسح بيانات التجربة</button>' : '<button class="btn" data-s="demo">فتح الوضع التجريبي</button>'}
        </div>
        ${S.installPrompt ? '' : '<p class="tiny muted">لو الزر معطّل: من قائمة Chrome ⋮ اختر "تثبيت التطبيق" أو "إضافة إلى الشاشة الرئيسية".</p>'}
        <p class="tiny muted">الإصدار ${APP_VERSION}</p>
      </section>
      <section class="card">
        <h3>نسخة احتياطية</h3>
        <p class="small">قاعدة البيانات (ecc-db.json) محفوظة على Drive أصلًا. تقدر تنزّل نسخة منها كمان للاحتياط.</p>
        <button class="btn" data-s="backup">تنزيل نسخة احتياطية (JSON)</button>
      </section>
    </div>
    <section class="card">
      <h3>سجل النشاط</h3>
      ${(d.log || []).length ? `<table class="tbl"><tbody>${d.log.slice(0, 100).map(l => `<tr><td class="nowrap small muted">${esc(fmtDateTime(l.at))}</td><td>${esc(logLabel(l.action))}</td><td>${esc(l.detail)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">لا يوجد نشاط بعد.</p>'}
    </section>`;
  };
  render();
  v.onclick = async e => {
    const th = e.target.closest('[data-theme-set]')?.dataset.themeSet;
    if (th) { setTheme(th); render(); return; }
    const a = e.target.closest('[data-s]')?.dataset.s;
    if (!a) return;
    try {
      if (a === 'root') window.open(S.drive.folderLink(S.store.ids.rootId), '_blank', 'noopener');
      if (a === 'bio-on') {
        try { await bio.enroll(S.drive.user?.emailAddress || savedEmail() || 'ECC'); toast('تم تفعيل الدخول بالبصمة ✔', 'ok'); render(); }
        catch (err) { toast(bioErrorMessage(err), 'error', 6000); }
      }
      if (a === 'bio-test') {
        try { await bio.verify(); toast('البصمة شغالة ✔', 'ok'); } catch (err) { toast(bioErrorMessage(err), 'error'); }
      }
      if (a === 'bio-off' && await confirmDialog('إلغاء البصمة', 'المنصة مش هتطلب البصمة تاني على الجهاز ده.', { okLabel: 'إلغاء البصمة' })) { bio.disable(); render(); }
      if (a === 'sync') { await S.store.refresh(true); toast('تمت المزامنة ✔', 'ok'); }
      if (a === 'logout' && await confirmDialog('تسجيل الخروج', 'هتحتاج تسجل الدخول تاني على الجهاز ده. بياناتك على Drive مش هتتأثر.')) {
        S.drive.signOut(); S.store.clearCache(); location.hash = ''; location.reload();
      }
      if (a === 'install' && S.installPrompt) { S.installPrompt.prompt(); await S.installPrompt.userChoice; S.installPrompt = null; render(); }
      if (a === 'live') { localStorage.removeItem('ecc_mode'); location.reload(); }
      if (a === 'demo') { localStorage.setItem('ecc_mode', 'demo'); location.reload(); }
      if (a === 'wipe' && await confirmDialog('مسح بيانات التجربة', 'هيتمسح كل اللي في الوضع التجريبي من المتصفح ده.', { danger: true, okLabel: 'مسح' })) {
        await S.drive.wipe(); location.reload();
      }
      if (a === 'backup') downloadBlob(new Blob([JSON.stringify(S.store.data, null, 2)], { type: 'application/json' }), `ecc-backup-${isoDay()}.json`);
    } catch (err) { handleError(err); }
  };
  return { update: render };
}

function logLabel(a) {
  return { project: 'مشروع', upload: 'رفع', version: 'إصدار جديد', edit: 'تعديل', delete: 'حذف', share: 'مشاركة', revoke: 'إلغاء مشاركة', zip: 'ZIP', handover: 'تسليم' }[a] || a;
}

main();
