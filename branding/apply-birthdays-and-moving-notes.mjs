import { readFileSync, writeFileSync } from 'node:fs';

function patch(path, before, after) {
  const source = readFileSync(path, 'utf8');
  const index = source.indexOf(before);
  if (index < 0 || source.indexOf(before, index + before.length) !== -1) {
    throw new Error(`Unexpected upstream source in ${path}: ${before.slice(0, 100)}`);
  }
  writeFileSync(path, source.slice(0, index) + after + source.slice(index + before.length));
}

patch('server/services/birthdays.js',
  `  // "Keine Benachrichtigung" → Geburtstag soll weder im Dashboard noch im
  // Kalender als Termin erscheinen. Vorhandenes Event löschen und null zurückgeben.
  if (!sourceDate || birthday.reminder_offset === '') {`,
  `  // A missing date removes the event. An empty reminder offset only disables
  // notifications; the birthday remains an annual calendar event.
  if (!sourceDate) {`);

patch('server/services/birthdays.js',
  `const BIRTHDAY_COLOR = '#E11D48';`,
  `const BIRTHDAY_COLOR = '#587DCE';`);

patch('public/utils/birthday-event.js',
  `  return {
    ...ev,
    title: t('birthdays.calendarEventTitle', { name }),`,
  `  return {
    ...ev,
    color: '#587DCE',
    title: t('birthdays.calendarEventTitle', { name }),`);

patch('server/routes/calendar/read.js',
  `import { birthdaysSwitchedOff, notBirthdayEventSql } from '../../services/household-modules.js';`,
  `import { birthdaysSwitchedOff, notBirthdayEventSql } from '../../services/household-modules.js';
import { syncBirthdayArtifacts } from '../../services/birthdays.js';`);
patch('server/routes/calendar/read.js',
  `    let sql = \``,
  `    // Restore existing birthdays whose calendar events were removed when
    // notifications were set to "none". The query becomes empty after repair.
    if (!birthdaysSwitchedOff(db.get())) {
      const database = db.get();
      const missing = database.prepare(\`SELECT * FROM birthdays
        WHERE reminder_offset = '' AND calendar_event_id IS NULL\`).all();
      if (missing.length) database.transaction(() => {
        for (const birthday of missing) syncBirthdayArtifacts(database, birthday);
      })();
    }

    let sql = \``);

patch('public/pages/notes.js',
  `  return state.notes.filter((n) => {
    if (state.filterCreator`,
  `  const movingRoomIds = new Set(state.categories
    .filter((category) => category.scope === 'household' && category.name.startsWith('Umzug · '))
    .map((category) => Number(category.id)));
  return state.notes.filter((n) => {
    if (n.categories?.some((category) => movingRoomIds.has(Number(category.id)))) return false;
    if (state.filterCreator`);
