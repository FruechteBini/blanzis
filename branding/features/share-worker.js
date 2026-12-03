async function receiveBlanzisShare(request) {
  const destination = new URL('/notes', request.url);
  try {
    const source = await request.formData();
    const data = new FormData();
    for (const [field, length] of [['title', 100], ['text', 10000], ['url', 2048]]) {
      const value = source.get(field);
      if (typeof value === 'string') data.set(field, value.slice(0, length));
    }
    const images = source.getAll('images').filter(file => file instanceof File && file.size > 0
      && file.size <= 20 * 1024 * 1024 && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type));
    for (const file of images.slice(0, 6)) data.append('images', file);
    if (!data.get('text') && !data.get('url') && !images.length && data.get('title')) data.set('text', data.get('title'));
    if (![...data.values()].some(Boolean)) return Response.redirect(destination, 303);
    const cache = await caches.open('blanzis-share-inbox');
    const now = Date.now();
    const keys = await cache.keys();
    await Promise.all(keys.filter(key => now - Number(new URL(key.url).pathname.split('/').pop().slice(0, 13)) > 30 * 60_000)
      .map(key => cache.delete(key)));
    const handle = `${now}-${crypto.randomUUID()}`;
    await cache.put(`/blanzis-share-inbox/${handle}`, new Response(data));
    destination.searchParams.set('shared', handle);
  } catch (error) {
    console.warn('Blanzis share could not be received:', error.name);
  }
  return Response.redirect(destination, 303);
}
