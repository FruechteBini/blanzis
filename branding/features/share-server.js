// Android may start a share target before a service worker controls the new window.
// Render a same-origin handoff page so the browser can put the draft in Cache Storage.
app.post('/blanzis-share', async (req, res) => {
  try {
    const length = Number(req.headers['content-length'] || 0);
    if (length > 25 * 1024 * 1024) return res.sendStatus(413);
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 25 * 1024 * 1024) return res.sendStatus(413);
      chunks.push(chunk);
    }
    const request = new Request('http://localhost/blanzis-share', {
      method: 'POST',
      headers: { 'content-type': req.headers['content-type'] || '' },
      body: Buffer.concat(chunks),
    });
    const form = await request.formData();
    const images = [];
    for (const file of form.getAll('images').slice(0, 6)) {
      if (!file || typeof file === 'string' || !file.size || file.size > 20 * 1024 * 1024
        || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) continue;
      images.push({ name: file.name, type: file.type, data: Buffer.from(await file.arrayBuffer()).toString('base64') });
    }
    const field = (name, max) => typeof form.get(name) === 'string' ? form.get(name).slice(0, max) : '';
    const payload = Buffer.from(JSON.stringify({ title: field('title', 100), text: field('text', 10000),
      url: field('url', 2048), images })).toString('base64');
    res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html><html lang="de"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1"><title>In Blanzis übernehmen</title>
      <body><main><h1>In Blanzis übernehmen</h1><p id="status">Geteilten Inhalt vorbereiten …</p>
      <a href="/notes">Zu den Notizen</a></main><script type="application/json" id="blanzis-share-data">${payload}</script>
      <script src="/utils/blanzis-share-fallback.js" defer></script></body></html>`);
  } catch (error) {
    log.warn?.('Share target handoff failed', { error: error?.message });
    res.status(400).type('text/plain').send('Geteilter Inhalt konnte nicht gelesen werden.');
  }
});
