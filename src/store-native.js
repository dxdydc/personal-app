/* Entry para el APK: se empaqueta con esbuild a public/store.js.
 * Usa el wrapper oficial de @capacitor-community/sqlite.
 * La agenda ya no se siembra desde un archivo: app.js la descifra y
 * la entrega con setAgenda().
 */
import { Capacitor } from '@capacitor/core';
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';

const native = Capacitor.isNativePlatform();
const sqlite = new SQLiteConnection(CapacitorSQLite);
let connPromise = null;

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function conn() {
  if (!connPromise) {
    connPromise = (async () => {
      const db = await sqlite.createConnection('afull', false, 'no-encryption', 1, false);
      await db.open();
      await db.execute('CREATE TABLE IF NOT EXISTS agenda (id TEXT PRIMARY KEY, day INTEGER NOT NULL, start TEXT NOT NULL, end TEXT, title TEXT NOT NULL, note TEXT)');
      await db.execute('CREATE TABLE IF NOT EXISTS agenda_overrides (id TEXT PRIMARY KEY, date TEXT NOT NULL, start TEXT NOT NULL, end TEXT, title TEXT NOT NULL, note TEXT)');
      await db.execute('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
      await db.execute('CREATE TABLE IF NOT EXISTS workout_logs (date TEXT PRIMARY KEY, state TEXT NOT NULL)');
      return db;
    })();
  }
  return connPromise;
}

function mapItem(row, day) {
  return {
    id: row.id,
    day: day || row.day || null,
    start: row.start,
    end: row.end,
    title: row.title,
    note: row.note,
    done: false
  };
}

/* Reemplaza la agenda completa. No toca workout_logs ni meta. */
async function setAgenda(data) {
  const db = await conn();
  const agenda = (data && data.agenda) || [];
  const overrides = (data && data.overrides) || [];
  await db.execute('DELETE FROM agenda');
  await db.execute('DELETE FROM agenda_overrides');
  for (const a of agenda) {
    await db.run(
      'INSERT OR IGNORE INTO agenda(id, day, start, end, title, note) VALUES(?,?,?,?,?,?)',
      [uid(), a.day, a.start, a.end || null, a.title, a.note || null]
    );
  }
  for (const o of overrides) {
    await db.run(
      'INSERT OR IGNORE INTO agenda_overrides(id, date, start, end, title, note) VALUES(?,?,?,?,?,?)',
      [uid(), o.date, o.start, o.end || null, o.title, o.note || null]
    );
  }
}

async function getAgenda(day, date) {
  const db = await conn();

  if (date) {
    const ov = await db.query(
      'SELECT id, start, end, title, note FROM agenda_overrides WHERE date = ? ORDER BY start ASC',
      [date]
    );
    if (ov.values && ov.values.length) {
      return ov.values.map((r) => mapItem(r, day));
    }
  }

  const res = await db.query(
    'SELECT id, day, start, end, title, note FROM agenda WHERE day = ? ORDER BY start ASC',
    [day]
  );
  return (res.values || []).map((r) => mapItem(r));
}

async function getWorkoutLogs() {
  const db = await conn();
  const res = await db.query('SELECT date, state FROM workout_logs');
  const out = {};
  (res.values || []).forEach((r) => {
    try { out[r.date] = JSON.parse(r.state); } catch (e) {}
  });
  return out;
}

async function setWorkoutLog(date, state) {
  const db = await conn();
  await db.run(
    'INSERT OR REPLACE INTO workout_logs(date, state) VALUES(?,?)',
    [date, JSON.stringify(state || {})]
  );
}

window.AFullStore = { isNative: native, getAgenda, setAgenda, getWorkoutLogs, setWorkoutLog };
