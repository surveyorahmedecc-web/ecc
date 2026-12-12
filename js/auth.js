// قفل المنصة بالبصمة (WebAuthn — بصمة الموبايل أو Windows Hello على اللابتوب) + التحقق من الحساب المعتمد.
// ملاحظة أمان: البصمة هنا "قفل للجهاز" يمنع أي حد ماسك الموبايل/اللابتوب من فتح المنصة.
// البصمة نفسها لا تخرج من الجهاز أبدًا — المتصفح بيقول "نعم/لا" بس.
// الحماية الأساسية للبيانات تظل حساب Google نفسه (فعّل التحقق بخطوتين).

const BIO_KEY = 'ecc_bio';
const UNLOCK_KEY = 'ecc_unlocked';
const EMAIL_KEY = 'ecc_email';
export const RELOCK_AFTER_MS = 5 * 60_000; // يقفل تاني لو المنصة فضلت في الخلفية 5 دقايق

const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const rand = n => crypto.getRandomValues(new Uint8Array(n));

export const bio = {
  async supported() {
    try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); }
    catch { return false; }
  },
  enabled() { return !!localStorage.getItem(BIO_KEY); },
  unlocked() { return sessionStorage.getItem(UNLOCK_KEY) === '1'; },
  markUnlocked() { sessionStorage.setItem(UNLOCK_KEY, '1'); },
  lock() { sessionStorage.removeItem(UNLOCK_KEY); },

  async enroll(label = 'ECC') {
    const cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'ECC — أصل بيانات المساحة' },
        user: { id: rand(16), name: label, displayName: label },
        challenge: rand(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        timeout: 60_000,
        attestation: 'none',
      },
    });
    localStorage.setItem(BIO_KEY, JSON.stringify({ id: b64(cred.rawId), at: new Date().toISOString() }));
    this.markUnlocked();
  },

  async verify() {
    const saved = JSON.parse(localStorage.getItem(BIO_KEY) || 'null');
    if (!saved) return true;
    const res = await navigator.credentials.get({
      publicKey: {
        challenge: rand(32),
        allowCredentials: [{ type: 'public-key', id: unb64(saved.id), transports: ['internal', 'hybrid'] }],
        userVerification: 'required',
        timeout: 60_000,
      },
    });
    // المتصفح ما بيرجعش نتيجة إلا بعد ما الجهاز يتأكد من البصمة/رمز الجهاز
    if (!res || !res.response?.authenticatorData) throw new Error('لم يتم التحقق');
    const flags = new Uint8Array(res.response.authenticatorData)[32];
    if (!(flags & 0x04)) throw new Error('الجهاز لم يتحقق من هويتك');
    this.markUnlocked();
    return true;
  },

  disable() { localStorage.removeItem(BIO_KEY); },
};

export const savedEmail = () => localStorage.getItem(EMAIL_KEY) || '';
export const saveEmail = e => localStorage.setItem(EMAIL_KEY, (e || '').trim().toLowerCase());

export async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text.trim().toLowerCase()));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// هل الحساب ده مسموح له يفتح المنصة؟ (لو مفيش قائمة في config.js — أي حساب مسموح)
export async function isAllowedAccount(email, allowedHashes) {
  if (!allowedHashes?.length) return true;
  if (!email) return false;
  return allowedHashes.includes(await sha256(email));
}

export function bioErrorMessage(e) {
  if (e?.name === 'NotAllowedError') return 'تم إلغاء التحقق أو انتهى الوقت — حاول تاني';
  if (e?.name === 'InvalidStateError') return 'البصمة مسجلة بالفعل على الجهاز ده';
  if (e?.name === 'NotSupportedError' || e?.name === 'SecurityError') return 'الجهاز أو المتصفح ده لا يدعم الدخول بالبصمة';
  return e?.message || String(e);
}
