// ⚙️ الإعداد الوحيد المطلوب: ضع هنا الـ Client ID من Google Cloud Console
// (الخطوة 2 في README.md). شكله: 1234567890-abcdefg.apps.googleusercontent.com
// ملاحظة: الـ Client ID ليس سرًا — عادي يكون ظاهر في كود الواجهة. الأمان بيعتمد على
// "Authorized JavaScript origins" اللي بتحددها في Google Cloud.
export const CONFIG = {
  GOOGLE_CLIENT_ID: '817198859870-ju87i831p5cgnbrd8d31kplps1glar4p.apps.googleusercontent.com',

  // الحسابات المسموح لها تفتح المنصة (البيانات بتتخزن على Drive بتاعها).
  // مكتوبة كـ SHA-256 للإيميل (بحروف صغيرة) عشان الإيميل نفسه ما يظهرش في الكود المنشور.
  // لإضافة حساب: سجّل بيه — رسالة الرفض بتعرض "كود الحساب" اللي تضيفه هنا.
  // لو سبت القائمة فاضية [] أي حساب مضاف كـ Test user يقدر يدخل.
  ALLOWED_ACCOUNTS_SHA256: [
    '6ee63425e20e128bdd8ce9b69fe92f3338c10595c8f3656f6a2f2edae8d89eac', // الحساب الأساسي
  ],
};
