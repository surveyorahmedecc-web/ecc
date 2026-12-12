/**
 * ECC — سكربت اختياري لإلغاء روابط المشاركة المنتهية تلقائيًا كل ساعة،
 * حتى لو المنصة نفسها مش مفتوحة على أي جهاز.
 *
 * التركيب (مرة واحدة):
 * 1) افتح https://script.google.com بنفس حساب Gmail اللي عليه البيانات ← New project.
 * 2) امسح المحتوى والصق الملف ده كله ← حفظ.
 * 3) اختر الدالة installTrigger من القائمة فوق ← Run (تشغيل) ← وافق على الصلاحيات
 *    (لو ظهر "Google hasn't verified this app": Advanced ← Go to … ← Allow — لأنه سكربتك أنت).
 * خلاص — هتشتغل كل ساعة. لإيقافها: Triggers (أيقونة الساعة) ← احذف الـ trigger.
 *
 * السكربت بيقرأ ecc-db.json بس وبيشيل الصلاحية من Drive؛ مش بيعدّل القاعدة.
 * المنصة لما تتفتح بعدها بتسجّل المشاركة "منتهية" تلقائيًا.
 */

function findEccDb_() {
  // appProperties اللي المنصة بتكتبها خاصة بيها ومش ظاهرة للسكربت،
  // فبنتعرف على قاعدة البيانات من محتواها (فيها projects و shares).
  const files = [];
  const it = DriveApp.getFilesByName('ecc-db.json');
  while (it.hasNext()) { const f = it.next(); if (!f.isTrashed()) files.push(f); }
  files.sort(function (a, b) { return b.getLastUpdated() - a.getLastUpdated(); });
  for (var i = 0; i < files.length; i++) {
    try {
      const j = JSON.parse(files[i].getBlob().getDataAsString('UTF-8'));
      if (j && j.projects && j.shares) return j;
    } catch (e) { /* ملف تاني بنفس الاسم */ }
  }
  return null;
}

function expireEccLinks() {
  const db = findEccDb_();
  if (!db) { console.log('لم يتم العثور على ecc-db.json'); return; }

  const now = Date.now();
  let removed = 0;
  Object.keys(db.shares || {}).forEach(function (k) {
    const s = db.shares[k];
    if (s.revokedAt || !s.expiresAt || new Date(s.expiresAt).getTime() > now) return;
    try {
      const folder = DriveApp.getFolderById(s.targetId);
      if (s.kind === 'link') {
        if (folder.getSharingAccess() === DriveApp.Access.PRIVATE) return; // اتلغى قبل كده
        folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
      } else {
        const has = folder.getViewers().concat(folder.getEditors()).some(function (u) { return (u.getEmail() || '').toLowerCase() === String(s.email).toLowerCase(); });
        if (!has) return; // Google لغتها في ميعادها أو المنصة لغتها
        folder.removeViewer(s.email);
      }
      removed++;
      const p = (db.projects || {})[s.projectId];
      console.log('أُلغيت: ' + (s.kind === 'link' ? 'رابط عام' : s.email) + ' — ' + (p ? p.name : s.projectId));
    } catch (e) {
      console.warn('تعذّر إلغاء مشاركة ' + k + ': ' + e);
    }
  });
  console.log('تم إلغاء ' + removed + ' صلاحية منتهية');
}

function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'expireEccLinks') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('expireEccLinks').timeBased().everyHours(1).create();
  expireEccLinks();
}
