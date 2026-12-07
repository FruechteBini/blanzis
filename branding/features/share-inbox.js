const cacheName = 'blanzis-share-inbox';
const storageKey = 'blanzis:share-inbox';
const handlePattern = /^\d{13}-[\da-f-]{36}$/i;

export function captureShareHandle() {
  if (location.pathname !== '/notes') return;
  const url = new URL(location.href);
  const handle = url.searchParams.get('shared');
  if (!handle || !handlePattern.test(handle)) return;
  sessionStorage.setItem(storageKey, handle);
  url.searchParams.delete('shared');
  history.replaceState(history.state, '', url);
}

export function hasShareDraft() {
  const handle = sessionStorage.getItem(storageKey);
  return !!handle && handlePattern.test(handle) && Date.now() - Number(handle.slice(0, 13)) < 30 * 60_000;
}

export async function takeShareDraft() {
  const handle = sessionStorage.getItem(storageKey);
  if (!hasShareDraft()) return null;
  sessionStorage.removeItem(storageKey);
  const cache = await caches.open(cacheName);
  const key = `/blanzis-share-inbox/${handle}`;
  const response = await cache.match(key);
  if (!response) return null;
  const data = await response.formData();
  await cache.delete(key);
  const text = String(data.get('text') || '').trim();
  const url = String(data.get('url') || '').trim();
  return {
    title: String(data.get('title') || '').trim().slice(0, 100),
    content: [text, url && !text.includes(url) ? url : ''].filter(Boolean).join('\n\n').slice(0, 10000),
    url,
    images: data.getAll('images').filter(item => item instanceof File && item.size > 0),
  };
}
