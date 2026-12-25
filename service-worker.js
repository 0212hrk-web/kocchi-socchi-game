// こっちとそっちのドキドキMake outゲーム Service Worker
//
// 目的：ホーム画面に追加したウェブアプリ（PWA）でも、修正を公開したら
// 次回起動時・画面復帰時に新しい版が反映されるようにすること。
//
// 方針：
// - HTML（画面遷移）と manifest はネットワーク優先。オンライン時は
//   HTTPキャッシュを再検証（no-cache）して常に最新版を取りに行く。
//   失敗したとき（オフライン等）だけキャッシュを使う。
// - 画像・音声などの静的ファイルはキャッシュ優先＋裏で再検証
//   （stale-while-revalidate）。表示は速いまま、更新されたファイルは
//   裏で取り直して次回から新しいものになる。手作業のバージョン上げは不要。
// - キャッシュ名にバージョンを持ち、古いバージョンのキャッシュは
//   有効化時に削除する。
// - 新しいService Workerはインストール後すぐ有効化する（skipWaiting）。
//   ただしページ側はプレイ中に突然リロードしないよう、リロードは
//   起動直後（操作前）か画面復帰時に1回だけ行う（index.html側の登録コード）。
// - セーブデータ（localStorage）には一切触れない。

const VERSION = 'v1';
const CACHE_NAME = 'kocchi-socchi-' + VERSION;

// オフラインでも最低限開けるための最小限の事前キャッシュ。
// 顔画像（各約1MB×21枚）やBGMは大きいので事前には入れず、
// 使われたときに実行時キャッシュへ入れる。
const CORE_ASSETS = [
  './',
  './index.html',
  './test.html',
  './test2b.html',
  './manifest.json',
  './manifest-test.json',
  './manifest-test2b.json',
  './kocchi.png',
  './socchi.png',
  './icon-192.png',
  './icon-512.png',
  './icon-180.png',
  './favicon-32.png',
  './favicon-16.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(
        CORE_ASSETS.map((url) => new Request(url, { cache: 'reload' }))
      ))
      // 事前キャッシュに失敗してもインストール自体は止めない
      // （実行時キャッシュで補えるため）。
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// ネットワーク優先：最新版を取りに行き、成功したらキャッシュも更新する。
// 失敗したらキャッシュ、それも無ければ index.html にフォールバックする。
async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request.url, {
      cache: 'no-cache',
      credentials: 'same-origin',
    });
    if (response && response.status === 200) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    const fallback = await cache.match('./index.html');
    if (fallback) return fallback;
    throw err;
  }
}

// キャッシュ優先＋裏で再検証：キャッシュがあればすぐ返し、
// 裏でネットワークに再検証して新しい版があればキャッシュを差し替える。
async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const network = fetch(request.url, {
    cache: 'no-cache',
    credentials: 'same-origin',
  }).then((response) => {
    if (response && response.status === 200) {
      return cache.put(request, response.clone())
        .catch(() => {})
        .then(() => response);
    }
    return response;
  });
  if (cached) {
    // 裏の再検証が終わるまでService Workerを生かしておく
    event.waitUntil(network.catch(() => {}));
    return cached;
  }
  return network;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 音声などの Range リクエストは素通しする
  // （206 Partial Content はキャッシュに入れられないため）。
  if (request.headers.has('range')) return;

  const isHTML =
    request.mode === 'navigate' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.html');
  const isManifest = url.pathname.endsWith('.json');

  if (isHTML || isManifest) {
    event.respondWith(networkFirst(request));
  } else {
    event.respondWith(staleWhileRevalidate(request, event));
  }
});
