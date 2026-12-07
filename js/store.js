// منطق البيانات: المشاريع، الملفات، الإصدارات، المشاركات، والمزامنة مع ecc-db.json على Drive
import { SECTIONS, SECTION_KEYS, uid, safeName, splitName, deviceLabel, ext } from './util.js';

const ROOT_NAME = 'ECC - أصل بيانات المساحة';
const PROJECTS_NAME = 'المشاريع';
const ARCHIVE_NAME = 'الأرشيف - إصدارات سابقة';
const DB_NAME = 'ecc-db.json';
const DAY = 86_400_000;

const emptyDb = () => ({ schema: 1, updatedAt: null, updatedBy: null, projects: {}, files: {}, shares: {}, log: [] });
const now = () => new Date().toISOString();

export const projectFolderName = p => safeName(p.code ? `${p.code} - ${p.name}` : p.name);

export class Store extends EventTarget {
  constructor(drive) {
    super();
    this.drive = drive;
    this.data = emptyDb();
    this.version = null;
    this.ids = null;
    this.offline = false;
    this._lock = Promise.resolve();
    this.cacheKey = drive.isDemo ? 'ecc_cache_demo' : 'ecc_cache';
  }

  emit() { this.dispatchEvent(new Event('change')); }

  // ---------- الكاش المحلي (فتح فوري + تصفح بدون نت) ----------
  loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(this.cacheKey) || 'null');
      if (c?.data) { this.data = c.data; this.version = c.version; this.ids = c.ids; return true; }
    } catch { /* ignore */ }
    return false;
  }
  saveCache() {
    try { localStorage.setItem(this.cacheKey, JSON.stringify({ data: this.data, version: this.version, ids: this.ids })); }
    catch (e) { console.warn('تعذر حفظ الكاش', e); }
  }
  clearCache() { localStorage.removeItem(this.cacheKey); }

  async open() {
    const hadCache = this.loadCache();
    try {
      if (this.ids) {
        let ok = true;
        try { const m = await this.drive.getMeta(this.ids.dbId, 'id,version,trashed'); ok = !m.trashed; }
        catch (e) { if (e.status === 404) ok = false; else throw e; }
        if (!ok) { this.ids = null; this.version = null; this.data = emptyDb(); }
      }
      if (!this.ids) this.ids = await this._discover();
      await this.refresh(true);
      this.offline = false;
    } catch (e) {
      if (e.name === 'NetError' && hadCache) { this.offline = true; this.emit(); return; }
      throw e;
    }
  }

  // البحث عن هيكل ECC على Drive أو إنشاؤه أول مرة
  async _discover() {
    const d = this.drive;
    let [root] = await d.findByAppProp('ecc', 'root');
    if (!root) root = await d.createFolder(ROOT_NAME, null, { ecc: 'root' });
    const sub = async (key, name) => (await d.findByAppProp('ecc', key, root.id))[0] || d.createFolder(name, root.id, { ecc: key });
    const projects = await sub('projects', PROJECTS_NAME);
    const archive = await sub('archive', ARCHIVE_NAME);
    let [db] = await d.findByAppProp('ecc', 'db', root.id);
    if (!db) db = await d.createJson(DB_NAME, root.id, emptyDb(), { ecc: 'db' });
    return { rootId: root.id, projectsId: projects.id, archiveId: archive.id, dbId: db.id };
  }

  // تحميل أحدث نسخة لو جهاز تاني عدّل
  async refresh(force = false) {
    const meta = await this.drive.getMeta(this.ids.dbId, 'id,version');
    if (force || String(meta.version) !== String(this.version)) {
      const data = await this.drive.readJson(this.ids.dbId);
      this.data = { ...emptyDb(), ...data };
      this.version = String(meta.version);
      this.saveCache();
      this.emit();
      return true;
    }
    return false;
  }

  // كل تعديل: اقرأ الأحدث ← طبّق ← احفظ. متسلسل بقفل داخلي.
  mutate(fn, log) {
    const run = async () => {
      if (this.offline) throw new Error('أنت غير متصل بالإنترنت — التعديل غير متاح الآن');
      await this.refresh(false);
      try {
        const result = await fn(this.data);
        if (log) this.data.log = [{ at: now(), ...log }, ...(this.data.log || [])].slice(0, 500);
        this.data.updatedAt = now();
        this.data.updatedBy = deviceLabel();
        const r = await this.drive.updateJson(this.ids.dbId, this.data);
        this.version = String(r.version);
        this.saveCache();
        this.emit();
        return result;
      } catch (e) {
        this.version = null; // أجبر إعادة التحميل في المرة القادمة
        throw e;
      }
    };
    const p = this._lock.then(run);
    this._lock = p.catch(() => {});
    return p;
  }

  // ---------- قراءة ----------
  get projects() { return Object.values(this.data.projects); }
  project(id) { return this.data.projects[id]; }
  file(id) { return this.data.files[id]; }
  filesOf(projectId) { return Object.values(this.data.files).filter(f => f.projectId === projectId); }

  projectStats(projectId) {
    const files = this.filesOf(projectId);
    const counts = Object.fromEntries(SECTION_KEYS.map(k => [k, 0]));
    let size = 0, last = null;
    for (const f of files) {
      counts[f.section] = (counts[f.section] || 0) + 1;
      size += f.versions.at(-1)?.size || 0;
      if (!last || f.updatedAt > last) last = f.updatedAt;
    }
    return { counts, total: files.length, size, last, shares: this.shares(projectId).filter(s => this.shareStatus(s) === 'active').length };
  }

  /** بحث وتصفية: {text, projectId, section, ext, from, to, sort, includeArchived} */
  query(f = {}) {
    const text = (f.text || '').trim().toLowerCase();
    const from = f.from ? new Date(f.from).getTime() : null;
    const to = f.to ? new Date(f.to).getTime() + DAY - 1 : null;
    let list = Object.values(this.data.files).filter(r => {
      const p = this.data.projects[r.projectId];
      if (!p) return false;
      if (f.projectId && r.projectId !== f.projectId) return false;
      if (!f.projectId && !f.includeArchived && p.status === 'archived') return false;
      if (f.section && r.section !== f.section) return false;
      if (f.ext && ext(r.name) !== f.ext) return false;
      const t = new Date(r.updatedAt).getTime();
      if (from && t < from) return false;
      if (to && t > to) return false;
      if (text) {
        const hay = `${r.name} ${r.notes || ''} ${(r.tags || []).join(' ')} ${r.versions.map(v => v.originalName + ' ' + (v.note || '')).join(' ')} ${p.name} ${p.code || ''}`.toLowerCase();
        if (!text.split(/\s+/).every(w => hay.includes(w))) return false;
      }
      return true;
    });
    const s = f.sort || 'updated_desc';
    const cmp = {
      updated_desc: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
      updated_asc: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
      name: (a, b) => a.name.localeCompare(b.name, 'ar'),
      size: (a, b) => (b.versions.at(-1)?.size || 0) - (a.versions.at(-1)?.size || 0),
    }[s];
    return list.sort(cmp);
  }

  extensions(projectId) {
    return [...new Set(Object.values(this.data.files).filter(f => !projectId || f.projectId === projectId).map(f => ext(f.name)).filter(Boolean))].sort();
  }

  findDuplicate(projectId, section, name) {
    const n = name.toLowerCase();
    return Object.values(this.data.files).find(f => f.projectId === projectId && f.section === section && f.name.toLowerCase() === n);
  }

  // ---------- المشاريع ----------
  async createProject({ code = '', name, client = '', location = '', notes = '' }) {
    if (!name?.trim()) throw new Error('اسم المشروع مطلوب');
    code = code.trim(); name = name.trim();
    if (code && this.projects.some(p => (p.code || '').toLowerCase() === code.toLowerCase())) throw new Error(`كود المشروع "${code}" مستخدم قبل كده`);
    const draft = { code, name };
    const folder = await this.drive.createFolder(projectFolderName(draft), this.ids.projectsId, { ecc: 'project' });
    const sections = {};
    for (const k of SECTION_KEYS) sections[k] = (await this.drive.createFolder(SECTIONS[k].folder, folder.id, { ecc: 'section', section: k })).id;
    const id = uid('p_');
    await this.mutate(d => {
      d.projects[id] = { id, code, name, client, location, notes, handoverNotes: '', status: 'active', createdAt: now(), updatedAt: now(), folderId: folder.id, sections, archive: null };
    }, { action: 'project', detail: `إنشاء مشروع: ${projectFolderName(draft)}` });
    return id;
  }

  async updateProject(id, fields) {
    const p = this.project(id);
    if (!p) throw new Error('المشروع غير موجود');
    if (fields.code !== undefined && fields.code && this.projects.some(x => x.id !== id && (x.code || '').toLowerCase() === fields.code.toLowerCase())) {
      throw new Error(`كود المشروع "${fields.code}" مستخدم في مشروع تاني`);
    }
    const next = { ...p, ...fields };
    const oldName = projectFolderName(p), newName = projectFolderName(next);
    if (oldName !== newName) {
      await this.drive.rename(p.folderId, newName);
      if (p.archive?.folderId) await this.drive.rename(p.archive.folderId, newName).catch(() => {});
    }
    await this.mutate(d => { Object.assign(d.projects[id], fields, { updatedAt: now() }); },
      { action: 'project', detail: `تعديل مشروع: ${newName}` });
  }

  // فولدر الأرشيف للإصدارات السابقة (يتنشئ عند الحاجة فقط)
  async _archiveFolder(projectId, section) {
    const p = this.project(projectId);
    let folderId = p.archive?.folderId;
    if (!folderId) folderId = (await this.drive.createFolder(projectFolderName(p), this.ids.archiveId, { ecc: 'archive-project' })).id;
    let secId = p.archive?.sections?.[section];
    if (!secId) secId = (await this.drive.createFolder(SECTIONS[section].folder, folderId, { ecc: 'archive-section', section })).id;
    if (p.archive?.folderId !== folderId || p.archive?.sections?.[section] !== secId) {
      await this.mutate(d => {
        const pp = d.projects[projectId];
        pp.archive = { folderId, sections: { ...(pp.archive?.sections || {}), [section]: secId } };
      });
    }
    return secId;
  }

  // ---------- الملفات والإصدارات ----------
  /**
   * رفع ملف. لو targetFileId موجود ← إصدار جديد لنفس السجل والإصدار القديم يتنقل للأرشيف.
   */
  async uploadFile({ projectId, section, file, targetFileId, note = '', onProgress, signal }) {
    const p = this.project(projectId);
    if (!p) throw new Error('المشروع غير موجود');
    const target = targetFileId ? this.file(targetFileId) : null;
    if (targetFileId && !target) throw new Error('الملف الأصلي للإصدار لم يعد موجودًا');
    if (target) section = target.section;
    const res = await this.drive.upload(file, { name: file.name, parentId: p.sections[section], onProgress, signal, appProperties: { ecc: 'file' } });
    const ver = {
      driveId: res.id, originalName: file.name, size: Number(res.size ?? file.size), mime: res.mimeType || file.type || '',
      md5: res.md5Checksum || null, uploadedAt: now(), note,
      lastModified: file.lastModified ? new Date(file.lastModified).toISOString() : null,
    };
    const label = projectFolderName(p);

    if (target) {
      const old = target.versions.at(-1);
      try {
        const arch = await this._archiveFolder(projectId, section);
        const [b, e] = splitName(old.originalName);
        await this.drive.move(old.driveId, arch, p.sections[section], `${b} (v${old.v})${e}`);
      } catch (e) { console.warn('تعذر نقل الإصدار القديم للأرشيف', e); }
      return this.mutate(d => {
        const r = d.files[targetFileId];
        if (!r) throw new Error('السجل اتمسح من جهاز تاني أثناء الرفع');
        ver.v = Math.max(...r.versions.map(v => v.v)) + 1;
        r.versions.push(ver); r.name = file.name; r.updatedAt = now();
        return r.id;
      }, { action: 'version', detail: `${file.name} (v${(target.versions.at(-1)?.v || 0) + 1}) — ${label}` });
    }
    const id = uid('f_');
    return this.mutate(d => {
      d.files[id] = { id, projectId, section, name: file.name, notes: note, tags: [], createdAt: now(), updatedAt: now(), versions: [{ v: 1, ...ver }] };
      return id;
    }, { action: 'upload', detail: `${file.name} — ${SECTIONS[section].label} — ${label}` });
  }

  async updateFile(id, { notes, tags, section }) {
    const f = this.file(id);
    if (!f) throw new Error('الملف غير موجود');
    const p = this.project(f.projectId);
    if (section && section !== f.section) {
      await this.drive.move(f.versions.at(-1).driveId, p.sections[section], p.sections[f.section]);
    }
    await this.mutate(d => {
      const r = d.files[id];
      if (notes !== undefined) r.notes = notes;
      if (tags !== undefined) r.tags = tags;
      if (section) r.section = section;
      r.updatedAt = now();
    }, { action: 'edit', detail: `تعديل بيانات: ${f.name}` });
  }

  // الحذف ينقل كل الإصدارات لسلة مهملات Drive (تقدر تسترجعها خلال 30 يوم)
  async deleteFile(id) {
    const f = this.file(id);
    if (!f) return;
    for (const v of f.versions) await this.drive.trash(v.driveId);
    await this.mutate(d => { delete d.files[id]; }, { action: 'delete', detail: `حذف: ${f.name} (${f.versions.length} إصدار) — ${projectFolderName(this.project(f.projectId) || {})}` });
  }

  // ---------- المشاركة ----------
  shares(projectId) {
    return Object.values(this.data.shares).filter(s => !projectId || s.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  shareStatus(s) {
    if (s.revokedAt) return 'revoked';
    if (s.expiresAt && new Date(s.expiresAt).getTime() <= Date.now()) return 'expired';
    return 'active';
  }

  async shareLink(projectId, days) {
    const p = this.project(projectId);
    const expiresAt = days ? new Date(Date.now() + days * DAY).toISOString() : null;
    const perm = await this.drive.addPermission(p.folderId, { type: 'anyone', role: 'reader', allowFileDiscovery: false });
    const url = this.drive.folderLink(p.folderId);
    const existing = this.shares(projectId).find(s => s.kind === 'link' && !s.revokedAt);
    return this.mutate(d => {
      if (existing && d.shares[existing.id]) {
        Object.assign(d.shares[existing.id], { permissionId: perm.id, expiresAt, url, updatedAt: now() });
        return d.shares[existing.id];
      }
      const id = uid('s_');
      d.shares[id] = { id, projectId, kind: 'link', email: null, role: 'reader', targetId: p.folderId, permissionId: perm.id, url, createdAt: now(), expiresAt, nativeExpiry: false, revokedAt: null, revokeReason: null };
      return d.shares[id];
    }, { action: 'share', detail: `رابط مشاركة — ${projectFolderName(p)} — ${days ? days + ' يوم' : 'بدون انتهاء'}` });
  }

  async shareEmail(projectId, email, days, { notify = true, message = '' } = {}) {
    email = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('الإيميل غير صحيح');
    const p = this.project(projectId);
    const expiresAt = days ? new Date(Date.now() + days * DAY).toISOString() : null;
    const body = { type: 'user', role: 'reader', emailAddress: email };
    let nativeExpiry = false;
    if (expiresAt) { body.expirationTime = expiresAt; nativeExpiry = true; }
    let perm;
    try { perm = await this.drive.addPermission(p.folderId, body, { notify, message }); }
    catch (e) {
      // بعض الحسابات/الفولدرات لا تدعم الانتهاء التلقائي من Google ← نكمل والمنصة تلغيها بنفسها
      if (expiresAt && (e.status === 400 || e.status === 403)) {
        delete body.expirationTime; nativeExpiry = false;
        try { perm = await this.drive.addPermission(p.folderId, body, { notify, message }); }
        catch (e2) { throw hintShareError(e2); }
      } else throw hintShareError(e);
    }
    return this.mutate(d => {
      const id = uid('s_');
      d.shares[id] = { id, projectId, kind: 'email', email, role: 'reader', targetId: p.folderId, permissionId: perm.id, url: this.drive.folderLink(p.folderId), createdAt: now(), expiresAt, nativeExpiry, revokedAt: null, revokeReason: null };
      return d.shares[id];
    }, { action: 'share', detail: `مشاركة مع ${email} — ${projectFolderName(p)} — ${days ? days + ' يوم' : 'بدون انتهاء'}` });
  }

  async revokeShare(id, reason = 'manual') {
    const s = this.data.shares[id];
    if (!s || s.revokedAt) return;
    await this.drive.deletePermission(s.targetId, s.permissionId);
    await this.mutate(d => { Object.assign(d.shares[id], { revokedAt: now(), revokeReason: reason }); },
      { action: 'revoke', detail: `${reason === 'expired' ? 'انتهاء' : 'إلغاء'} مشاركة ${s.kind === 'link' ? 'رابط' : s.email} — ${projectFolderName(this.project(s.projectId) || {})}` });
  }

  // إلغاء المشاركات المنتهية (عند فتح المنصة وكل بضع دقائق)
  async enforceExpiry() {
    if (this.offline) return 0;
    const expired = Object.values(this.data.shares).filter(s => !s.revokedAt && this.shareStatus(s) === 'expired');
    for (const s of expired) {
      try { await this.revokeShare(s.id, 'expired'); } catch (e) { console.warn('تعذر إلغاء مشاركة منتهية', e); }
    }
    return expired.length;
  }

  // الصلاحيات الفعلية على فولدر المشروع في Drive (للتأكد إن مفيش مشاركة من برة المنصة)
  async livePermissions(projectId) {
    const p = this.project(projectId);
    const perms = await this.drive.listPermissions(p.folderId);
    const known = new Map(this.shares(projectId).filter(s => !s.revokedAt).map(s => [s.permissionId, s]));
    return perms.filter(x => x.role !== 'owner').map(x => ({ ...x, share: known.get(x.id) || null }));
  }

  async removeRawPermission(projectId, permId) {
    const p = this.project(projectId);
    await this.drive.deletePermission(p.folderId, permId);
    const s = this.shares(projectId).find(x => x.permissionId === permId && !x.revokedAt);
    if (s) await this.mutate(d => { Object.assign(d.shares[s.id], { revokedAt: now(), revokeReason: 'manual' }); });
    await this.mutate(() => {}, { action: 'revoke', detail: `إزالة صلاحية من Drive مباشرة — ${projectFolderName(p)}` });
  }

  async logEvent(action, detail) { await this.mutate(() => {}, { action, detail }); }
}

function hintShareError(e) {
  if (/notif|sendNotificationEmail|not.*Google account/i.test(e.message)) {
    return new Error('الإيميل ده غالبًا مش حساب Google. فعّل "إرسال إشعار بالإيميل" أو استخدم رابط مشاركة بدلًا منه.');
  }
  return e;
}
