/* Same-origin handoff for share launches that bypass the service worker. */
(async () => {
  const status = document.getElementById('status');
  try {
    const encoded = document.getElementById('blanzis-share-data')?.textContent || '';
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0))));
    const data = new FormData();
    for (const key of ['title', 'text', 'url']) if (payload[key]) data.set(key, payload[key]);
    for (const image of payload.images || []) {
      const binary = atob(image.data);
      const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      data.append('images', new File([bytes], image.name || 'Bild', { type: image.type }));
    }
    if (!data.get('text') && !data.get('url') && !payload.images?.length && data.get('title')) {
      data.set('text', data.get('title'));
    }
    const handle = `${Date.now()}-${crypto.randomUUID()}`;
    const cache = await caches.open('blanzis-share-inbox');
    await cache.put(`/blanzis-share-inbox/${handle}`, new Response(data));
    location.replace(`/notes?shared=${encodeURIComponent(handle)}`);
  } catch (error) {
    console.error('Blanzis share handoff failed:', error);
    status.textContent = 'Der geteilte Inhalt konnte nicht übernommen werden. Bitte versuche es erneut.';
  }
})();
