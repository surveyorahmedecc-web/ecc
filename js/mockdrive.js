// Drive وهمي داخل المتصفح (IndexedDB) — للوضع التجريبي واختبار الواجهة بدون حساب Google.
// نفس واجهة GoogleDrive تمامًا.
import { FOLDER_MIME } from './drive.js';

const DB_NAME = 'ecc-demo-drive';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class MockDrive {
  constructor() { this.isDemo = true; this.user = { displayName: 'مستخدم تجريبي', emailAddress: 'demo@example.com' }; }

  async init() { this.db = await idb(); }
  isSignedIn() { return localStorage.getItem('ecc_demo_signed') === '1'; }
  async signIn() { localStorage.setItem('ecc_demo_signed', '1'); }
  async ensureFresh() {}
  signOut() { localStorage.removeItem('ecc_demo_signed'); }
  async about() { return this.user; }

  _tx(mode = 'readonly') { return this.db.transaction('files', mode).objectStore('files'); }
  _get(id) { return new Promise((res, rej) => { const r = this._tx().get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  _put(obj) { return new Promise((res, rej) => { const r = this._tx('readwrite').put(obj); r.onsuccess = () => res(obj); r.onerror = () => rej(r.error); }); }
  _all() { return new Promise((res, rej) => { const r = this._tx().getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  async _must(id) { const f = await this._get(id); if (!f || f.trashed) throw Object.assign(new Error('الملف غير موجود'), { status: 404 }); return f; }
  _new(fields) {
    const now = new Date().toISOString();
    return { id: 'm' + crypto.randomUUID().replace(/-/g, '').slice(0, 20), version: 1, createdTime: now, modifiedTime: now, permissions: [], trashed: false, ...fields };
  }

  async findByAppProp(key, value, parentId) {
    return (await this._all()).filter(f => !f.trashed && f.appProperties?.[key] === value && (!parentId || f.parents?.includes(parentId)));
  }
  async createFolder(name, parentId, appProperties) {
    return this._put(this._new({ name, mimeType: FOLDER_MIME, parents: parentId ? [parentId] : [], appProperties }));
  }
  async getMeta(id) { const f = await this._must(id); const { blob, ...m } = f; return m; }
  async readJson(id) { const f = await this._must(id); return JSON.parse(await f.blob.text()); }
  async createJson(name, parentId, obj, appProperties) {
    return this._put(this._new({ name, parents: [parentId], mimeType: 'application/json', appProperties, blob: new Blob([JSON.stringify(obj)]) }));
  }
  async updateJson(id, obj) {
    const f = await this._must(id);
    f.blob = new Blob([JSON.stringify(obj)]); f.version++; f.modifiedTime = new Date().toISOString();
    await this._put(f); return { id, version: f.version };
  }
  async rename(id, name) { const f = await this._must(id); f.name = name; return this._put(f); }
  async move(id, newParent, oldParent, newName) {
    const f = await this._must(id);
    f.parents = (f.parents || []).filter(p => p !== oldParent).concat(newParent);
    if (newName) f.name = newName;
    return this._put(f);
  }
  async trash(id) { const f = await this._get(id); if (f) { f.trashed = true; await this._put(f); } }

  async upload(file, { name, parentId, onProgress, signal, appProperties }) {
    // محاكاة رفع تدريجي لعرض شريط التقدم
    const steps = Math.min(20, Math.max(3, Math.ceil(file.size / (2 * 1024 * 1024))));
    for (let i = 1; i <= steps; i++) {
      if (signal?.aborted) throw new DOMException('أُلغي الرفع', 'AbortError');
      await sleep(60);
      onProgress?.(Math.round(file.size * i / steps), file.size);
    }
    const f = await this._put(this._new({ name: name || file.name, parents: [parentId], mimeType: file.type || 'application/octet-stream', size: String(file.size), appProperties, blob: file.slice(0, file.size, file.type) }));
    return { id: f.id, name: f.name, size: f.size, mimeType: f.mimeType, md5Checksum: null };
  }

  async downloadStream(id) { const f = await this._must(id); return { stream: f.blob.stream(), size: f.blob.size }; }
  async downloadBlob(id) { return (await this._must(id)).blob; }

  fileLink(id) { return `#demo-file/${id}`; }
  folderLink(id) { return `#demo-folder/${id}`; }

  async addPermission(fileId, perm) {
    const f = await this._must(fileId);
    if (perm.type === 'anyone') { const ex = f.permissions.find(p => p.type === 'anyone'); if (ex) return ex; }
    const p = { id: 'perm' + Math.random().toString(16).slice(2, 10), ...perm };
    f.permissions.push(p); await this._put(f); return p;
  }
  async updatePermission(fileId, permId, patch) {
    const f = await this._must(fileId); const p = f.permissions.find(x => x.id === permId);
    if (!p) throw Object.assign(new Error('not found'), { status: 404 });
    Object.assign(p, patch); await this._put(f); return p;
  }
  async deletePermission(fileId, permId) {
    const f = await this._get(fileId); if (!f) return false;
    const n = f.permissions.length; f.permissions = f.permissions.filter(p => p.id !== permId);
    await this._put(f); return f.permissions.length !== n;
  }
  async listPermissions(fileId) {
    const f = await this._must(fileId);
    return [{ id: 'owner', type: 'user', role: 'owner', emailAddress: this.user.emailAddress, displayName: this.user.displayName }, ...f.permissions];
  }

  // للتجربة: مسح كل البيانات التجريبية
  async wipe() { await new Promise(r => { const q = this._tx('readwrite').clear(); q.onsuccess = r; }); localStorage.removeItem('ecc_cache_demo'); }
}
