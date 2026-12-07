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
  const res = Drive.Files.list({
    q: "name = 'ecc-db.json' and trashed = false",
    fields: 'files(id,name,appProperties)',
    pageSize: 10,
  });
  const files = (res.files || []).filter(f => f.appProperties && f.appProperties.ecc === 'db');
  if (!files.length) { console.log('لم يتم العثور على ecc-db.json'); return; }

  const db = JSON.parse(DriveApp.getFileById(files[0].id).getBlob().getDataAsString('UTF-8'));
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
