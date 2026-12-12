// طبقة Google Drive: تسجيل الدخول (OAuth عبر Google Identity Services) + Drive REST v3
// الصلاحية drive.file فقط: التطبيق يرى الملفات التي أنشأها هو فقط.

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN_KEY = 'ecc_token';
const CHUNK = 8 * 1024 * 1024; // 8MB — يجب أن يكون من مضاعفات 256KB
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class AuthError extends Error {
  constructor(msg = 'انتهت جلسة Google — اضغط "إعادة الاتصال"') { super(msg); this.name = 'AuthError'; }
}
export class NetError extends Error {
  constructor(msg = 'تعذّر الاتصال بالإنترنت') { super(msg); this.name = 'NetError'; }
}

function waitForGis(timeout = 15000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function check() {
      if (window.google?.accounts?.oauth2) return resolve();
      if (Date.now() - t0 > timeout) return reject(new NetError('تعذّر تحميل خدمة تسجيل الدخول من Google. تأكد من الإنترنت.'));
      setTimeout(check, 100);
    })();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class GoogleDrive {
  constructor(clientId) {
    this.clientId = clientId;
    this.isDemo = false;
    this.token = null;
    this.expiresAt = 0;
    this.user = null;
  }

  async init() {
    try {
      const saved = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
      if (saved && saved.expiresAt > Date.now() + 60_000) { this.token = saved.token; this.expiresAt = saved.expiresAt; }
    } catch { /* ignore */ }
    await waitForGis();
    this.tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: this.clientId,
      scope: SCOPE,
      callback: () => {},
    });
  }

  isSignedIn() { return !!this.token && this.expiresAt > Date.now() + 30_000; }
  everConsented() { return localStorage.getItem('ecc_consented') === '1'; }

  // يجب أن تُستدعى من ضغطة زر (النافذة المنبثقة)
  // hint: الإيميل اللي هيتسجل بيه (Google بتختاره تلقائيًا) — select: إظهار اختيار الحساب
  signIn({ hint = localStorage.getItem('ecc_email') || '', select = false } = {}) {
    return new Promise((resolve, reject) => {
      this.tokenClient.callback = resp => {
        if (resp.error) return reject(new AuthError('لم يتم تسجيل الدخول: ' + resp.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) {
          return reject(new AuthError('لازم توافق على صلاحية الوصول لملفات ECC على Drive'));
        }
        this.token = resp.access_token;
        this.expiresAt = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
        localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: this.token, expiresAt: this.expiresAt }));
        localStorage.setItem('ecc_consented', '1');
        resolve();
      };
      this.tokenClient.error_callback = err => reject(new AuthError('أُغلقت نافذة تسجيل الدخول: ' + (err?.type || '')));
      const opts = { prompt: select ? 'select_account' : (this.everConsented() ? '' : 'consent') };
      if (hint) opts.login_hint = hint;
      this.tokenClient.requestAccessToken(opts);
    });
  }

  // تجديد التوكن إذا قاربت صلاحيته على الانتهاء (يُستدعى من ضغطة زر قبل العمليات الطويلة)
  async ensureFresh(minMs = 15 * 60_000) {
    if (!this.token || this.expiresAt - Date.now() < minMs) await this.signIn();
  }

  signOut() {
    if (this.token) { try { google.accounts.oauth2.revoke(this.token, () => {}); } catch { /* ignore */ } }
    this.token = null; this.expiresAt = 0;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem('ecc_consented');
  }

  async req(path, { method = 'GET', query, body, headers = {}, base = API, raw = false, retries = 3 } = {}) {
    if (!this.isSignedIn()) throw new AuthError();
    const url = new URL(base + path);
    Object.entries(query || {}).forEach(([k, v]) => v !== undefined && url.searchParams.set(k, v));
    const h = { Authorization: `Bearer ${this.token}`, ...headers };
    let payload = body;
    if (body && !(body instanceof Blob) && typeof body !== 'string') { payload = JSON.stringify(body); h['Content-Type'] = 'application/json; charset=UTF-8'; }
    for (let attempt = 0; ; attempt++) {
      let res;
      try { res = await fetch(url, { method, headers: h, body: payload }); }
      catch (e) { if (attempt < retries) { await sleep(1000 * 2 ** attempt); continue; } throw new NetError(); }
      if (res.status === 401) { this.token = null; localStorage.removeItem(TOKEN_KEY); throw new AuthError(); }
      if ((res.status === 429 || res.status >= 500 || (res.status === 403 && /rateLimit/i.test(await res.clone().text()))) && attempt < retries) {
        await sleep(1000 * 2 ** attempt + Math.random() * 500); continue;
      }
      if (!res.ok) {
        let msg = `${res.status}`;
        try { const j = await res.json(); msg = j.error?.message || msg; } catch { /* ignore */ }
        const err = new Error(`خطأ من Google Drive: ${msg}`); err.status = res.status; throw err;
      }
      if (raw) return res;
      if (res.status === 204) return null;
      return res.json();
    }
  }

  async about() {
    const r = await this.req('/about', { query: { fields: 'user(displayName,emailAddress)' } });
    this.user = r.user; return r.user;
  }

  async findByAppProp(key, value, parentId) {
    let q = `appProperties has { key='${key}' and value='${value}' } and trashed=false`;
    if (parentId) q += ` and '${parentId}' in parents`;
    const r = await this.req('/files', { query: { q, fields: 'files(id,name,parents,version,modifiedTime)', spaces: 'drive', pageSize: 10 } });
    return r.files || [];
  }

  async createFolder(name, parentId, appProperties) {
    return this.req('/files', { method: 'POST', query: { fields: 'id,name' }, body: { name, mimeType: FOLDER_MIME, parents: parentId ? [parentId] : undefined, appProperties } });
  }

  async getMeta(id, fields = 'id,name,version,modifiedTime,size,md5Checksum,mimeType,parents,trashed') {
    return this.req(`/files/${id}`, { query: { fields } });
  }

  async readJson(id) {
    const res = await this.req(`/files/${id}`, { query: { alt: 'media' }, raw: true });
    return res.json();
  }

  async createJson(name, parentId, obj, appProperties) {
    const boundary = 'ecc' + Math.random().toString(16).slice(2);
    const meta = { name, parents: [parentId], mimeType: 'application/json', appProperties };
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(obj)}\r\n--${boundary}--`;
    return this.req('/files', { base: UPLOAD, method: 'POST', query: { uploadType: 'multipart', fields: 'id,version' }, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  }

  async updateJson(id, obj) {
    return this.req(`/files/${id}`, { base: UPLOAD, method: 'PATCH', query: { uploadType: 'media', fields: 'id,version' }, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
  }

  async rename(id, name) { return this.req(`/files/${id}`, { method: 'PATCH', query: { fields: 'id,name' }, body: { name } }); }

  async move(id, newParent, oldParent, newName) {
    return this.req(`/files/${id}`, { method: 'PATCH', query: { addParents: newParent, removeParents: oldParent, fields: 'id,parents' }, body: newName ? { name: newName } : {} });
  }

  async trash(id) {
    try { await this.req(`/files/${id}`, { method: 'PATCH', query: { fields: 'id' }, body: { trashed: true } }); }
    catch (e) { if (e.status !== 404) throw e; }
  }

  /**
   * رفع على أجزاء (Resumable) — مناسب للملفات الكبيرة، مع استكمال تلقائي عند انقطاع الشبكة.
   */
  async upload(file, { name, parentId, onProgress, signal, appProperties }) {
    const type = file.type || 'application/octet-stream';
    const init = await this.req('/files', {
      base: UPLOAD, method: 'POST', raw: true,
      query: { uploadType: 'resumable', fields: 'id,name,size,md5Checksum,mimeType' },
      headers: { 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(file.size) },
      body: { name: name || file.name, parents: [parentId], appProperties },
    });
    const session = init.headers.get('Location');
    if (!session) throw new Error('لم يُرجع Google رابط جلسة الرفع (Location). جرّب متصفح Chrome.');

    let offset = 0;
    let failures = 0;
    if (file.size === 0) {
      const r = await fetch(session, { method: 'PUT', headers: { 'Content-Range': 'bytes */0' } });
      return r.json();
    }
    while (offset < file.size) {
      if (signal?.aborted) { fetch(session, { method: 'DELETE' }).catch(() => {}); throw new DOMException('أُلغي الرفع', 'AbortError'); }
      const end = Math.min(offset + CHUNK, file.size);
      try {
        const res = await this._putChunk(session, file.slice(offset, end), offset, end, file.size, (loaded) => onProgress?.(offset + loaded, file.size), signal);
        if (res.status === 200 || res.status === 201) { onProgress?.(file.size, file.size); return JSON.parse(res.body); }
        if (res.status === 308) {
          const range = res.range; // مثال: bytes=0-8388607
          offset = range ? Number(range.split('-')[1]) + 1 : 0;
          failures = 0; continue;
        }
        if (res.status === 404 || res.status === 410) throw Object.assign(new Error('انتهت صلاحية جلسة الرفع، أعد المحاولة'), { fatal: true });
        const retryable = res.status >= 500 || res.status === 429 || res.status === 0;
        throw Object.assign(new Error(`فشل رفع جزء من الملف (status ${res.status})`), { fatal: !retryable });
      } catch (e) {
        if (e.name === 'AbortError' || e.fatal) throw e;
        if (++failures > 8) throw e;
        await sleep(Math.min(30000, 1000 * 2 ** failures));
        // اسأل Google عن آخر بايت وصله
        try {
          const q = await this._putChunk(session, null, 0, 0, file.size, null, signal, true);
          if (q.status === 200 || q.status === 201) return JSON.parse(q.body);
          if (q.status === 308) offset = q.range ? Number(q.range.split('-')[1]) + 1 : 0;
        } catch { /* سيُعاد المحاولة */ }
      }
    }
    throw new Error('لم يكتمل الرفع');
  }

  _putChunk(session, blob, start, end, total, onProgress, signal, statusOnly = false) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', session);
      if (this.token) xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);
      xhr.setRequestHeader('Content-Range', statusOnly ? `bytes */${total}` : `bytes ${start}-${end - 1}/${total}`);
      if (onProgress) xhr.upload.onprogress = e => onProgress(e.loaded);
      xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText, range: xhr.getResponseHeader('Range') });
      xhr.onerror = () => reject(new NetError('انقطع الاتصال أثناء الرفع'));
      const onAbort = () => { xhr.abort(); reject(new DOMException('أُلغي الرفع', 'AbortError')); };
      signal?.addEventListener('abort', onAbort, { once: true });
      xhr.send(statusOnly ? null : blob);
    });
  }

  // تنزيل بالبث (ReadableStream) — لا يحمّل الملف كله في الذاكرة
  async downloadStream(id) {
    const res = await this.req(`/files/${id}`, { query: { alt: 'media' }, raw: true });
    return { stream: res.body, size: Number(res.headers.get('Content-Length')) || null };
  }

  async downloadBlob(id) {
    const res = await this.req(`/files/${id}`, { query: { alt: 'media' }, raw: true });
    return res.blob();
  }

  fileLink(id) { return `https://drive.google.com/file/d/${id}/view`; }
  folderLink(id) { return `https://drive.google.com/drive/folders/${id}`; }

  // ---------- الصلاحيات ----------
  async addPermission(fileId, perm, { notify = false, message } = {}) {
    const query = { fields: 'id,type,role,emailAddress,expirationTime', sendNotificationEmail: perm.type === 'user' ? String(notify) : undefined };
    if (message && notify) query.emailMessage = message;
    return this.req(`/files/${fileId}/permissions`, { method: 'POST', query, body: perm });
  }

  async updatePermission(fileId, permId, patch) {
    return this.req(`/files/${fileId}/permissions/${permId}`, { method: 'PATCH', query: { fields: 'id,expirationTime' }, body: patch });
  }

  async deletePermission(fileId, permId) {
    try { await this.req(`/files/${fileId}/permissions/${permId}`, { method: 'DELETE' }); return true; }
    catch (e) { if (e.status === 404) return false; throw e; }
  }

  async listPermissions(fileId) {
    const r = await this.req(`/files/${fileId}/permissions`, { query: { fields: 'permissions(id,type,role,emailAddress,displayName,expirationTime)' } });
    return r.permissions || [];
  }
}
