// Service Worker — يخزّن واجهة التطبيق فقط (لا يخزّن أي ملفات أو بيانات من Drive)
const CACHE = 'ecc-shell-v1.1.0';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/auth.js', 'js/config.js', 'js/drive.js', 'js/mockdrive.js', 'js/store.js', 'js/util.js', 'js/zip.js', 'js/package.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/contours.svg',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Google APIs تمر مباشرة
  // الشبكة أولًا (عشان التحديثات توصل فورًا)، والكاش لو مفيش نت
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
