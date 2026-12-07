import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

function patch(path, changes) {
  let source = readFileSync(path, 'utf8');
  for (const [before, after] of changes) {
    const index = source.indexOf(before);
    if (index < 0 || source.indexOf(before, index + before.length) >= 0) {
      throw new Error(`Unexpected source in ${path}: ${before.slice(0, 100)}`);
    }
    source = source.slice(0, index) + after + source.slice(index + before.length);
  }
  writeFileSync(path, source);
}

copyFileSync(new URL('./features/share-inbox.js', import.meta.url), 'public/utils/blanzis-share-inbox.js');
copyFileSync(new URL('./features/share-fallback.js', import.meta.url), 'public/utils/blanzis-share-fallback.js');

patch('public/sw.js', [
  ['&& key !== API_CACHE)', "&& key !== API_CACHE && key !== 'blanzis-share-inbox')"],
  ["self.addEventListener('fetch', (event) => {", `${readFileSync(new URL('./features/share-worker.js', import.meta.url), 'utf8')}
self.addEventListener('fetch', (event) => {`],
  ["  if (!url.protocol.startsWith('http')) return;", `  if (!url.protocol.startsWith('http')) return;
  if (request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/blanzis-share') {
    event.respondWith(receiveBlanzisShare(request));
    return;
  }`],
]);

patch('public/router.js', [
  ["import { isKitchenRoute, getLastKitchenRoute } from '/utils/kitchen-tabs.js';", `import { isKitchenRoute, getLastKitchenRoute } from '/utils/kitchen-tabs.js';
import { captureShareHandle, hasShareDraft } from '/utils/blanzis-share-inbox.js';`],
  ["    const startRoute = ROUTES.find((r) => r.path === location.pathname);", `    captureShareHandle();
    const startPath = location.pathname === '/' && history.state?.path !== '/' ? '/calendar' : location.pathname;
    if (startPath !== location.pathname) history.replaceState({ path: startPath }, '', startPath);
    const startRoute = ROUTES.find((r) => r.path === startPath);`],
  ["    if (item.module === 'dashboard' || item.module === 'settings') continue;", "    if (item.module === 'calendar' || item.module === 'settings') continue;"],
  ["  const dashboard = navItems().find((item) => item.module === 'dashboard');\n  return [\n    ...(dashboard ? [navItemEl({ ...dashboard, navId: 'dashboard' })] : []),", `  const calendar = navItems().find((item) => item.module === 'calendar');
  return [
    ...(calendar ? [navItemEl({ ...calendar, navId: 'calendar' })] : []),`],
  ['window.yuvomi = {\n  navigate,', "window.yuvomi = {\n  navigate,\n  startPage: () => hasShareDraft() ? '/notes' : '/calendar',"],
]);
for (const path of ['public/pages/login.js', 'public/pages/setup.js']) {
  const source = readFileSync(path, 'utf8');
  writeFileSync(path, source.replaceAll("window.yuvomi.navigate('/', result.user)", 'window.yuvomi.navigate(window.yuvomi.startPage(), result.user)'));
}

patch('public/settings/module-order.js', [
  ["Object.freeze(['calendar', 'tasks', 'kitchen'])", "Object.freeze(['dashboard', 'tasks', 'kitchen'])"],
  ["    && id !== 'dashboard'", "    && id !== 'calendar'"],
  ["  if (id === 'dashboard') return NAV_SECTION.overview;", "  if (id === 'calendar') return NAV_SECTION.overview;\n  if (id === 'dashboard') return NAV_SECTION.plan;"],
  ["      if (leftId === 'dashboard') return rightId === 'dashboard' ? left.index - right.index : -1;\n      if (rightId === 'dashboard') return 1;\n", ''],
]);
patch('public/settings/pages/modules-navigation.js', [
  ["      sortable: module.locked !== true,", "      sortable: module.id === 'dashboard' || (module.id !== 'calendar' && module.locked !== true),"],
  ['    && !row.locked\n    && row.sortable', '    && row.orderId !== \'calendar\'\n    && row.sortable'],
]);

const calendarPath = 'public/pages/calendar.js';
const calendar = readFileSync(calendarPath, 'utf8');
const colorStart = calendar.indexOf('    <div class="form-group">\n      <label class="form-label" id="event-color-label">');
const colorEnd = calendar.indexOf('    <div class="form-group event-icon-picker">', colorStart);
if (colorStart < 0 || colorEnd < 0) throw new Error('Calendar color picker not found');
const colorFields = calendar.slice(colorStart, colorEnd);
patch(calendarPath, [
  [colorFields, ''],
  ['    ${renderRRuleFields(\'event\', isEdit ? event.recurrence_rule : null, {', `${colorFields}    \${renderRRuleFields('event', isEdit ? event.recurrence_rule : null, {`],
  ['  const weeks = Math.ceil((startOffset + daysInMonth) / 7);', '  const weeks = Math.max(5, Math.ceil((startOffset + daysInMonth) / 7));'],
  ["function defaultCalendarViewFromState({ savedView = null, isMobile = false } = {}) {\n  return normalizeCalendarView(savedView, isMobile ? 'agenda' : 'month');", "function defaultCalendarViewFromState({ savedView = null } = {}) {\n  return normalizeCalendarView(savedView, 'month');"],
  ["    const isMobile = window.matchMedia?.('(max-width: 767px)').matches ?? false;\n    return defaultCalendarViewFromState({ savedView: saved, isMobile });", "    return defaultCalendarViewFromState({ savedView: saved });"],
  ["    t('dashboard.countdownTitle'),\n    t('calendar.colorLabel'),\n    t('calendar.iconLabel'),", "    t('dashboard.countdownTitle'),\n    t('calendar.iconLabel'),"],
]);
patch('public/utils/event-color.js', [
  ["export const EVENT_FALLBACK_COLOR = '#8E8E93';", "export const EVENT_FALLBACK_COLOR = '#FFCC00';"],
  ['  return ev.cal_color || ev.local_calendar_color || null;', '  return EVENT_FALLBACK_COLOR;'],
]);

patch('public/pages/notes.js', [
  ["import { esc, renderMarkdownLight } from '/utils/html.js';", `import { esc, renderMarkdownLight } from '/utils/html.js';
import { takeShareDraft } from '/utils/blanzis-share-inbox.js';`],
  ['  openNoteFromQuery();', `  openNoteFromQuery();
  if (!readOnly()) takeShareDraft().then(async draft => {
    if (!draft || signal?.aborted) return;
    const link = sharedLinkUrl(draft);
    if (link) {
      try {
        const preview = await api.get('/notes/link-metadata?url=' + encodeURIComponent(link));
        draft.title = preview.data?.title?.trim().slice(0, 100) || draft.title || new URL(link).hostname;
        draft.preview = preview.data;
      } catch { draft.title ||= new URL(link).hostname; }
    }
    if (!signal?.aborted) openNoteModal({ mode: 'create', draft });
  }).catch(() => window.yuvomi?.showToast(t('common.errorGeneric'), 'danger'));`],
  ['function openNoteModal({ mode, note = null, projectCategoryId = null }) {', 'function openNoteModal({ mode, note = null, projectCategoryId = null, draft = null }) {'],
  ['    <div class="form-group note-editor__title">', '    ${draft ? shareDestinationMarkup(state.categories, draft) : \'\'}\n    <div class="form-group note-editor__title">'],
  ["value=\"${esc(isEdit && note.title ? note.title : '')}\"", "value=\"${esc(isEdit ? note.title || '' : draft?.title || '')}\""],
  ["${esc(isEdit ? note.content : '')}</textarea>", "${esc(isEdit ? note.content : draft?.content || '')}</textarea>"],
  ['      const imageEditor = wireNoteImageEditor(panel, note);', `      const imageEditor = wireNoteImageEditor(panel, note);
      if (draft?.images.length) imageEditor.addFiles(draft.images);
      if (draft) wireShareDestination(panel);`],
  ["        const title   = panel.querySelector('#note-title').value.trim() || null;", "        let title   = panel.querySelector('#note-title').value.trim() || null;"],
  ["        const cnt     = panel.querySelector('#note-content').value.trim();", "        let cnt     = panel.querySelector('#note-content').value.trim();"],
  [`        const category_ids = [...panel.querySelectorAll('input[name="note-category"]:checked')]
          .map((input) => Number(input.value));`, `        const category_ids = [...panel.querySelectorAll('input[name="note-category"]:checked')]
          .map((input) => Number(input.value));
        const selected = draft ? shareSelection(panel) : null;
        const linkUrl = draft ? sharedLinkUrl(draft) : null;
        if (selected) {
          category_ids.splice(0, category_ids.length, ...(selected.categoryId ? [selected.categoryId] : []));
          if (selected.target === 'moving' && !selected.categoryId) {
            panel.querySelector('#blanzis-share-room')?.focus();
            return;
          }
          if (selected.target === 'moving' && selected.kind === 'links') {
            if (!linkUrl) { reportFieldError(panel.querySelector('#note-content'), 'Bitte einen Link teilen oder Idee auswählen.'); return; }
            if (!cnt.endsWith(linkUrl)) cnt = [cnt, linkUrl].filter(Boolean).join('\\n\\n');
          }
          if (selected.target === 'moving' && selected.kind === 'ideas') title = '✦ ' + (title || 'Idee');
        }`],
  ["            const res = await api.post('/notes', { title, content: cnt, color, pinned, category_ids, ...readAccessFields(panel), ...imageEditor.payload() });", `            const shareAccess = selected?.target === 'moving' ? { visibility: 'all' }
              : selected?.categoryId && state.categories.find(item => item.id === selected.categoryId)?.scope === 'personal' ? { visibility: 'private' } : {};
            const res = await api.post('/notes', { title, content: cnt, color, pinned, category_ids,
              ...readAccessFields(panel), ...shareAccess, ...imageEditor.payload() });`],
]);

patch('server/index.js', [
  ['app.use(express.static(STATIC_DIR, {', `${readFileSync(new URL('./features/share-server.js', import.meta.url), 'utf8')}

app.use(express.static(STATIC_DIR, {`],
]);

patch('server/routes/notes.js', [
  ["router.get('/:id/link-previews', async (req, res) => {", `router.get('/link-metadata', async (req, res) => {
  const raw = typeof req.query.url === 'string' ? req.query.url : '';
  let url;
  try { url = new URL(raw); } catch { return res.status(400).json({ error: 'Invalid URL.', code: 400 }); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return res.status(400).json({ error: 'Invalid URL.', code: 400 });
  }
  const data = await noteLinkPreviews(url.href, true);
  res.set('Cache-Control', 'private, no-store');
  res.json({ data: data.find(item => item.url === url.href) || null });
});

router.get('/:id/link-previews', async (req, res) => {`],
]);

patch('server/routes/tasks.js', [
  ['    if (inUse > 0) {\n      return res.status(409).json({ error: `Category is in use by ${inUse} task${inUse === 1 ? \'\' : \'s\'}.`, code: 409, count: inUse, reason: \'category_in_use\' });\n    }', `    if (inUse > 0 && !isAdminRequest(req)) {
      return res.status(403).json({ error: 'Deleting a category with tasks requires an administrator.', code: 403 });
    }`],
  ["    db.get().prepare('DELETE FROM task_categories WHERE key = ?').run(cat.key);", `    const database = db.get();
    database.transaction(() => {
      if (inUse > 0) {
        const target = database.prepare('SELECT key FROM task_categories WHERE key != ? ORDER BY (key = ?) DESC, sort_order, key LIMIT 1').get(cat.key, FALLBACK_CATEGORY);
        database.prepare("UPDATE tasks SET category = ?, updated_at = datetime('now') WHERE category = ?").run(target.key, cat.key);
      }
      database.prepare('DELETE FROM task_categories WHERE key = ?').run(cat.key);
    })();
    if (inUse > 0) pushToCalDAV('Aufgabenkategorie entfernt');`],
]);
patch('public/pages/tasks.js', [
  ["        deleteDetailKey: 'category.deleteConfirmDetail',", "        deleteDetailKey: 'tasks.blanzisCategoryDeleteDetail',"],
]);

for (const [locale, navHint, detail] of [
  ['de', 'Wähle die drei Ziele zwischen Kalender und Mehr. Du kannst auch Übersicht auswählen und verschieben.', 'Beim Löschen werden vorhandene Aufgaben in die Standardkategorie oder in die erste übrige Kategorie verschoben. Kategorien mit Aufgaben kann ein Admin löschen.'],
  ['en', 'Choose the three destinations between Calendar and More. Overview can be selected and reordered as well.', 'Deleting moves existing tasks to the default category or the first remaining category. An administrator can delete categories that contain tasks.'],
]) {
  const path = `public/locales/${locale}.json`;
  const messages = JSON.parse(readFileSync(path, 'utf8'));
  messages.settings.mobileNavigationHint = navHint;
  messages.tasks.blanzisCategoryDeleteDetail = detail;
  messages.calendar.colorInherit = locale === 'de' ? 'Automatische Farbe' : 'Automatic color';
  messages.calendar.colorInheritHint = locale === 'de'
    ? 'Die Farbe der zugewiesenen Person oder Gelb ohne Zuweisung.'
    : 'The assigned person’s color, or yellow if nobody is assigned.';
  writeFileSync(path, `${JSON.stringify(messages, null, 2)}\n`);
}
