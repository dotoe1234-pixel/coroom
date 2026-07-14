// coroom 서비스 워커: 오프라인에서도 마지막 화면(앱 셸)이 뜨도록 캐싱한다.
// Supabase API(REST/Auth/Realtime) 요청은 절대 캐시하지 않고 그대로 네트워크로 흘려보낸다 -
// 예약 데이터는 항상 최신이어야 하고, 오프라인일 때는 각 화면 로직이 이미 에러를 조용히 처리한다.

const CACHE_VERSION = 'coroom-shell-v3';
const RUNTIME_CACHE = 'coroom-runtime-v3';

const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/styles.css',
  '/js/config.js',
  '/js/supabaseClient.js',
  '/js/utils.js',
  '/js/auth.js',
  '/js/board.js',
  '/js/reservationForm.js',
  '/js/pwaInstall.js',
  '/js/main.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-192-maskable.png',
  '/icons/icon-512-maskable.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon-32.png',
];

// 별도 origin이라 실패해도 설치를 막지 않도록 개별 처리
const CROSS_ORIGIN_SHELL = ['https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      await cache.addAll(APP_SHELL);
      // 크로스 오리진 자산은 fetch 핸들러가 조회하는 RUNTIME_CACHE에 저장해야 한다
      // (여기서 CACHE_VERSION에 저장하면 캐시 이름 불일치로 오프라인에서 못 찾는다).
      const runtimeCache = await caches.open(RUNTIME_CACHE);
      await Promise.all(
        CROSS_ORIGIN_SHELL.map((url) =>
          fetch(url, { mode: 'no-cors' })
            .then((res) => runtimeCache.put(url, res))
            .catch(() => {})
        )
      );
      self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n !== CACHE_VERSION && n !== RUNTIME_CACHE)
          .map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

function isSupabaseApi(url) {
  return /\.supabase\.co$/.test(url.hostname);
}

function isRuntimeCacheable(url) {
  return (
    url.hostname === 'cdn.jsdelivr.net' ||
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Supabase 데이터 요청은 캐시 개입 없이 그대로 네트워크로
  if (isSupabaseApi(url)) return;

  // 페이지 내비게이션: 네트워크 우선, 실패 시 캐시된 앱 셸(index.html)로 대체 -> "마지막 화면"
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const cache = await caches.open(CACHE_VERSION);
          cache.put('/index.html', fresh.clone());
          return fresh;
        } catch {
          const cache = await caches.open(CACHE_VERSION);
          return (await cache.match('/index.html')) || Response.error();
        }
      })()
    );
    return;
  }

  // 동일 출처 정적 자산: 캐시 우선 + 백그라운드 갱신 (stale-while-revalidate)
  if (url.origin === self.location.origin || isRuntimeCacheable(url)) {
    event.respondWith(
      (async () => {
        const cacheName = url.origin === self.location.origin ? CACHE_VERSION : RUNTIME_CACHE;
        const cache = await caches.open(cacheName);
        const cached = await cache.match(req);
        const networkFetch = fetch(req, url.origin === self.location.origin ? {} : { mode: 'no-cors' })
          .then((res) => {
            cache.put(req, res.clone());
            return res;
          })
          .catch(() => null);
        return cached || (await networkFetch) || Response.error();
      })()
    );
  }
});
