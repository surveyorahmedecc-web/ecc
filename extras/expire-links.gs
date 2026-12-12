/**
 * ECC — سكربت اختياري لإلغاء روابط المشاركة المنتهية تلقائيًا كل ساعة،
 * حتى لو المنصة نفسها مش مفتوحة على أي جهاز.
 *
 * التركيب (مرة واحدة):
 * 1) افتح https://script.google.com بنفس حساب Gmail ← New project.
 * 2) امسح المحتوى والصق الملف ده كله.
 * 3) من القائمة اليسار: Services (+) ← اختر "Drive API" ← Add.
 * 4) اختر الدالة installTrigger من القائمة فوق ← Run ← وافق على الصلاحيات.
 * خلاص — هتشتغل كل ساعة. لإيقافها: Triggers (أيقونة الساعة) ← احذف الـ trigger.
 *
 * السكربت بيقرأ ecc-db.json بس وبيشيل الصلاحية من Drive؛ مش بيعدّل القاعدة.
 * المنصة لما تتفتح بعدها بتسجّل المشاركة "منتهية" تلقائيًا.
 */

function expireEccLinks() {
  // ملاحظة: appProperties اللي المنصة بتكتبها خاصة بتطبيق المنصة ومش ظاهرة للسكربت،
  // فبنتعرف على قاعدة البيانات من محتواها (فيها projects و shares).
  const res = Drive.Files.list({
    q: "name = 'ecc-db.json' and trashed = false and 'me' in owners",
    fields: 'files(id,name,modifiedTime)',
    orderBy: 'modifiedTime desc',
    pageSize: 10,
  });
  let db = null;
  (res.files || []).some(f => {
    try {
      const j = JSON.parse(DriveApp.getFileById(f.id).getBlob().getDataAsString('UTF-8'));
      if (j && j.projects && j.shares) { db = j; return true; }
    } catch (e) { /* ملف تاني بنفس الاسم */ }
    return false;
  });
  if (!db) { console.log('لم يتم العثور على ecc-db.json'); return; }

  const now = Date.now();
  let removed = 0;
  Object.values(db.shares || {}).forEach(s => {
    if (s.revokedAt || !s.expiresAt || new Date(s.expiresAt).getTime() > now) return;
    try {
      Drive.Permissions.remove(s.targetId, s.permissionId);
      removed++;
      console.log('أُلغيت: ' + (s.kind === 'link' ? 'رابط' : s.email) + ' — ' + s.projectId);
    } catch (e) {
      // 404 = اتلغت قبل كده (من المنصة أو من Google نفسها)
      if (String(e).indexOf('404') === -1 && String(e).indexOf('not found') === -1) console.warn(String(e));
    }
  });
  console.log('تم إلغاء ' + removed + ' صلاحية منتهية');
}

function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === 'expireEccLinks') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('expireEccLinks').timeBased().everyHours(1).create();
  expireEccLinks();
}
