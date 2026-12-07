// تجهيز حزمة مشروع (ZIP) وحزمة "تسليم مشروع" لزميل جديد
import { SECTIONS, SECTION_KEYS, esc, fmtSize, fmtDate, fmtDateTime, splitName, isoDay, safeName } from './util.js';
import { ZipWriter } from './zip.js';
import { projectFolderName } from './store.js';

const ARCH_DIR = '05 - إصدارات سابقة';

export function packageFileName(project, handover) {
  return `${projectFolderName(project)} - ${handover ? 'حزمة تسليم' : 'بيانات المساحة'} - ${isoDay()}.zip`;
}

/** قائمة الملفات التي ستدخل الحزمة + الحجم الكلي */
export function planPackage(store, projectId, { includeVersions = false } = {}) {
  const files = store.filesOf(projectId).sort((a, b) => SECTION_KEYS.indexOf(a.section) - SECTION_KEYS.indexOf(b.section) || a.name.localeCompare(b.name, 'ar'));
  const items = [];
  for (const f of files) {
    const cur = f.versions.at(-1);
    items.push({ path: `${SECTIONS[f.section].folder}/${safeName(cur.originalName)}`, driveId: cur.driveId, size: cur.size || 0, date: cur.uploadedAt, file: f, v: cur });
    if (includeVersions) {
      for (const v of f.versions.slice(0, -1)) {
        const [b, e] = splitName(v.originalName);
        items.push({ path: `${ARCH_DIR}/${SECTIONS[f.section].folder}/${safeName(`${b} (v${v.v})${e}`)}`, driveId: v.driveId, size: v.size || 0, date: v.uploadedAt, file: f, v, old: true });
      }
    }
  }
  return { files, items, total: items.reduce((s, i) => s + i.size, 0) };
}

/**
 * يبني الحزمة ويكتبها في sink.
 * opts: { includeVersions, handover: {from, to, notes} | null, onProgress(done,total,label), signal }
 */
export async function buildPackage(store, projectId, sink, opts = {}) {
  const p = store.project(projectId);
  const plan = planPackage(store, projectId, opts);
  const zip = new ZipWriter(sink);
  let done = 0;
  const tick = (n, label) => { done += n; opts.onProgress?.(done, plan.total, label); };
  const errors = [];
  try {
    await zip.add('00 - اقرأني أولاً.html', indexHtml(store, p, plan, opts));
    await zip.add('فهرس الملفات.csv', '﻿' + indexCsv(p, plan));
    for (const it of plan.items) {
      if (opts.signal?.aborted) throw new DOMException('أُلغي', 'AbortError');
      opts.onProgress?.(done, plan.total, it.path);
      try {
        const { stream } = await store.drive.downloadStream(it.driveId);
        await zip.add(it.path, stream, { date: new Date(it.date), onBytes: n => tick(n, it.path) });
      } catch (e) {
        if (e.name === 'AbortError' || e.name === 'AuthError') throw e;
        console.error(e);
        errors.push(`${it.path}: ${e.message}`);
      }
    }
    if (errors.length) await zip.add('!! ملفات تعذر تنزيلها.txt', '﻿' + errors.join('\r\n'));
    await zip.close();
  } catch (e) { await zip.abort(); throw e; }
  return { count: plan.items.length, total: plan.total, errors };
}

function indexCsv(p, plan) {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['المسار داخل الحزمة', 'القسم', 'الاسم الأصلي', 'الإصدار', 'الحالة', 'الحجم (بايت)', 'تاريخ الرفع', 'ملاحظات الإصدار', 'ملاحظات الملف']];
  for (const it of plan.items) {
    rows.push([it.path, SECTIONS[it.file.section].label, it.v.originalName, `v${it.v.v}`, it.old ? 'إصدار سابق' : 'الإصدار الحالي', it.size, fmtDateTime(it.date), it.v.note, it.file.notes]);
  }
  return rows.map(r => r.map(q).join(',')).join('\r\n');
}

function indexHtml(store, p, plan, opts) {
  const h = opts.handover;
  const bySection = SECTION_KEYS.map(k => {
    const list = plan.files.filter(f => f.section === k);
    const rows = list.map(f => {
      const cur = f.versions.at(-1);
      const hist = f.versions.length > 1
        ? `<details><summary>${f.versions.length} إصدار</summary><ul>${f.versions.slice().reverse().map(v => `<li>v${v.v} — ${esc(fmtDateTime(v.uploadedAt))} — ${esc(fmtSize(v.size))}${v.note ? ' — ' + esc(v.note) : ''}</li>`).join('')}</ul></details>`
        : 'v1';
      return `<tr><td><a href="${encodeURI(`${SECTIONS[k].folder}/${safeName(cur.originalName)}`)}">${esc(cur.originalName)}</a></td><td>${hist}</td><td>${esc(fmtSize(cur.size))}</td><td>${esc(fmtDate(cur.uploadedAt))}</td><td>${esc(f.notes || cur.note || '')}</td></tr>`;
    }).join('');
    return `<h2>${SECTIONS[k].icon} ${esc(SECTIONS[k].label)} <small>(${list.length})</small></h2>
      ${list.length ? `<table><thead><tr><th>الملف</th><th>الإصدار</th><th>الحجم</th><th>آخر تحديث</th><th>ملاحظات</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted">لا توجد ملفات في هذا القسم.</p>'}`;
  }).join('');

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(projectFolderName(p))} — ${h ? 'حزمة تسليم' : 'بيانات المساحة'}</title>
<style>
body{font-family:"Segoe UI",Tahoma,"Noto Sans Arabic",sans-serif;max-width:1000px;margin:24px auto;padding:0 16px;color:#1d2b36;line-height:1.7}
h1{color:#0f5c63;margin-bottom:4px}h2{border-bottom:2px solid #0f5c63;padding-bottom:4px;margin-top:32px}small,.muted{color:#6b7c88}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{border:1px solid #d5dde3;padding:6px 8px;text-align:right;vertical-align:top}th{background:#eef4f5}
.card{background:#f6f9fa;border:1px solid #d5dde3;border-radius:10px;padding:12px 16px;margin:12px 0}.k{color:#6b7c88;min-width:120px;display:inline-block}
pre{white-space:pre-wrap;font-family:inherit;margin:0}a{color:#0f5c63}
</style></head><body>
<h1>${esc(p.name)}</h1>
<div class="muted">${esc(p.code || '')} ${h ? '— حزمة تسليم مشروع' : '— بيانات المساحة'} — تم التجهيز ${esc(fmtDateTime(new Date()))} من منصة ECC</div>
<div class="card">
  <div><span class="k">كود المشروع:</span> ${esc(p.code || '—')}</div>
  <div><span class="k">العميل / الجهة:</span> ${esc(p.client || '—')}</div>
  <div><span class="k">الموقع:</span> ${esc(p.location || '—')}</div>
  <div><span class="k">عدد الملفات:</span> ${plan.files.length} — الحجم ${esc(fmtSize(plan.total))}</div>
  ${p.notes ? `<div><span class="k">ملاحظات المشروع:</span><pre>${esc(p.notes)}</pre></div>` : ''}
</div>
${h ? `<h2>🤝 بيانات التسليم</h2><div class="card">
  <div><span class="k">من:</span> ${esc(h.from || '—')}</div>
  <div><span class="k">إلى:</span> ${esc(h.to || '—')}</div>
  <div><span class="k">التاريخ:</span> ${esc(fmtDate(new Date()))}</div>
  ${h.notes ? `<div style="margin-top:8px"><b>ملاحظات التسليم والأعمال المعلّقة:</b><pre>${esc(h.notes)}</pre></div>` : ''}
</div>` : ''}
<h2>📁 طريقة تنظيم الحزمة</h2>
<ul>${SECTION_KEYS.map(k => `<li><b>${esc(SECTIONS[k].folder)}</b></li>`).join('')}
${opts.includeVersions ? `<li><b>${ARCH_DIR}</b> — الإصدارات القديمة للملفات (للمرجعية فقط، المعتمد هو الموجود في الأقسام)</li>` : ''}
<li><b>فهرس الملفات.csv</b> — يفتح في Excel</li></ul>
${bySection}
</body></html>`;
}
