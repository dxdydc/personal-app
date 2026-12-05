/* Base de datos SQLite del servidor. Vive en el teléfono como base.db.
 * Usa node:sqlite (incluido en Node >= 22.5), sin dependencias nativas.
 */
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'base.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS habits (
    id        TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    time      TEXT,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS logs (
    id       TEXT PRIMARY KEY,
    habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
    date     TEXT NOT NULL,
    at       TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS i_logs_habit_date ON logs(habit_id, date);

  CREATE TABLE IF NOT EXISTS workouts (
    id       TEXT PRIMARY KEY,
    date     TEXT NOT NULL,
    ts       INTEGER NOT NULL,
    exercise TEXT NOT NULL,
    sets     INTEGER NOT NULL,
    reps     INTEGER NOT NULL,
    kg       REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS i_workouts_date ON workouts(date);

  CREATE TABLE IF NOT EXISTS agenda (
    id    TEXT PRIMARY KEY,
    day   INTEGER NOT NULL,
    start TEXT NOT NULL,
    end   TEXT,
    title TEXT NOT NULL,
    note  TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS i_agenda_unique ON agenda(day, start, title);
  CREATE INDEX IF NOT EXISTS i_agenda_day ON agenda(day, start);

  CREATE TABLE IF NOT EXISTS agenda_logs (
    id        TEXT PRIMARY KEY,
    agenda_id TEXT NOT NULL REFERENCES agenda(id) ON DELETE CASCADE,
    date      TEXT NOT NULL,
    at        TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS i_agenda_logs_unique ON agenda_logs(agenda_id, date);

  CREATE TABLE IF NOT EXISTS agenda_overrides (
    id    TEXT PRIMARY KEY,
    date  TEXT NOT NULL,
    start TEXT NOT NULL,
    end   TEXT,
    title TEXT NOT NULL,
    note  TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS i_agenda_overrides_unique ON agenda_overrides(date, start, title);
  CREATE INDEX IF NOT EXISTS i_agenda_overrides_date ON agenda_overrides(date, start);
`);

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function pad(n) { return (n < 10 ? '0' : '') + n; }
function dateStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function timeStr(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

/* Estado completo en el formato que espera public/app.js. */
function getState() {
  const habits = db.prepare(
    'SELECT id, name, time, createdAt FROM habits ORDER BY createdAt ASC, rowid ASC'
  ).all();
  const logs = db.prepare('SELECT habit_id, date FROM logs').all();
  const workouts = db.prepare(
    'SELECT id, date, ts, exercise, sets, reps, kg FROM workouts ORDER BY ts ASC'
  ).all();

  const byHabit = new Map();
  for (const l of logs) {
    if (!byHabit.has(l.habit_id)) byHabit.set(l.habit_id, {});
    byHabit.get(l.habit_id)[l.date] = true;
  }

  return {
    habits: habits.map((h) => ({
      id: h.id,
      name: h.name,
      time: h.time,
      createdAt: h.createdAt,
      log: byHabit.get(h.id) || {}
    })),
    workouts
  };
}

function addHabit(name, time) {
  const habit = {
    id: uid(),
    name,
    time: time || null,
    createdAt: dateStr(new Date())
  };
  db.prepare('INSERT INTO habits(id, name, time, createdAt) VALUES(?,?,?,?)')
    .run(habit.id, habit.name, habit.time, habit.createdAt);
  return { ...habit, log: {} };
}

function updateHabitTime(id, time) {
  const r = db.prepare('UPDATE habits SET time = ? WHERE id = ?').run(time || null, id);
  return r.changes > 0;
}

function deleteHabit(id) {
  const r = db.prepare('DELETE FROM habits WHERE id = ?').run(id);
  return r.changes > 0;
}

/* Marca o desmarca un hábito para una fecha ISO (YYYY-MM-DD). */
function toggleHabit(id, date) {
  const habit = db.prepare('SELECT id FROM habits WHERE id = ?').get(id);
  if (!habit) return null;

  const existing = db.prepare(
    'SELECT id FROM logs WHERE habit_id = ? AND date = ?'
  ).get(id, date);

  if (existing) {
    db.prepare('DELETE FROM logs WHERE id = ?').run(existing.id);
    return { done: false };
  }

  const now = new Date();
  db.prepare('INSERT INTO logs(id, habit_id, date, at) VALUES(?,?,?,?)')
    .run(uid(), id, date, timeStr(now));
  return { done: true };
}

function addWorkout({ exercise, sets, reps, kg, date }) {
  const now = new Date();
  const workout = {
    id: uid(),
    date: date || dateStr(now),
    ts: now.getTime(),
    exercise,
    sets,
    reps,
    kg
  };
  db.prepare(
    'INSERT INTO workouts(id, date, ts, exercise, sets, reps, kg) VALUES(?,?,?,?,?,?,?)'
  ).run(workout.id, workout.date, workout.ts, workout.exercise, workout.sets, workout.reps, workout.kg);
  return workout;
}

function deleteWorkout(id) {
  const r = db.prepare('DELETE FROM workouts WHERE id = ?').run(id);
  return r.changes > 0;
}

/* ---------- agenda semanal ---------- */

/* Actividades de un día (1=lunes ... 7=domingo), opcionalmente con el
 * estado hecho/pendiente para una fecha concreta (YYYY-MM-DD).
 * Si hay excepciones para esa fecha, reemplazan la rutina semanal. */
function getAgenda(day, date) {
  if (date) {
    const overrides = db.prepare(
      'SELECT id, start, end, title, note FROM agenda_overrides WHERE date = ? ORDER BY start ASC, id ASC'
    ).all(date);
    if (overrides.length) {
      return overrides.map((r) => ({ ...r, day: day || null, done: false }));
    }
  }

  const rows = day
    ? db.prepare('SELECT id, day, start, end, title, note FROM agenda WHERE day = ? ORDER BY start ASC, id ASC').all(day)
    : db.prepare('SELECT id, day, start, end, title, note FROM agenda ORDER BY day ASC, start ASC, id ASC').all();

  const done = new Set();
  if (date) {
    const logs = db.prepare('SELECT agenda_id FROM agenda_logs WHERE date = ?').all(date);
    for (const l of logs) done.add(l.agenda_id);
  }

  return rows.map((r) => ({ ...r, done: done.has(r.id) }));
}

function addAgendaItem({ day, start, end, title, note }) {
  const r = db.prepare(
    'INSERT OR IGNORE INTO agenda(id, day, start, end, title, note) VALUES(?,?,?,?,?,?)'
  ).run(uid(), day, start, end || null, title, note || null);
  return r.changes > 0;
}

/* Excepción de agenda para una fecha concreta (YYYY-MM-DD). */
function addAgendaOverride({ date, start, end, title, note }) {
  const r = db.prepare(
    'INSERT OR IGNORE INTO agenda_overrides(id, date, start, end, title, note) VALUES(?,?,?,?,?,?)'
  ).run(uid(), date, start, end || null, title, note || null);
  return r.changes > 0;
}

function deleteAgendaItem(id) {
  const r = db.prepare('DELETE FROM agenda WHERE id = ?').run(id);
  return r.changes > 0;
}

/* Marca o desmarca una actividad de la agenda para una fecha. */
function toggleAgenda(id, date) {
  const item = db.prepare('SELECT id FROM agenda WHERE id = ?').get(id);
  if (!item) return null;

  const existing = db.prepare(
    'SELECT id FROM agenda_logs WHERE agenda_id = ? AND date = ?'
  ).get(id, date);

  if (existing) {
    db.prepare('DELETE FROM agenda_logs WHERE id = ?').run(existing.id);
    return { done: false };
  }

  db.prepare('INSERT INTO agenda_logs(id, agenda_id, date, at) VALUES(?,?,?,?)')
    .run(uid(), id, date, timeStr(new Date()));
  return { done: true };
}

/* Importa el estado que la app tenía en localStorage (migración única). */
function importState(state) {
  const habits = Array.isArray(state && state.habits) ? state.habits : [];
  const workouts = Array.isArray(state && state.workouts) ? state.workouts : [];
  let inserted = 0;

  db.exec('BEGIN');
  try {
    const insHabit = db.prepare(
      'INSERT OR IGNORE INTO habits(id, name, time, createdAt) VALUES(?,?,?,?)'
    );
    const insLog = db.prepare(
      'INSERT OR IGNORE INTO logs(id, habit_id, date, at) VALUES(?,?,?,?)'
    );
    const insWorkout = db.prepare(
      'INSERT OR IGNORE INTO workouts(id, date, ts, exercise, sets, reps, kg) VALUES(?,?,?,?,?,?,?)'
    );

    for (const h of habits) {
      if (!h || !h.id || !h.name) continue;
      insHabit.run(String(h.id), String(h.name), h.time || null, h.createdAt || dateStr(new Date()));
      const log = h.log && typeof h.log === 'object' ? h.log : {};
      for (const date of Object.keys(log)) {
        if (!log[date] || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        insLog.run(uid(), String(h.id), date, '00:00');
      }
      inserted++;
    }

    for (const w of workouts) {
      if (!w || !w.id || !w.exercise) continue;
      insWorkout.run(
        String(w.id), w.date, Number(w.ts) || Date.now(), String(w.exercise),
        Number(w.sets) || 0, Number(w.reps) || 0, Number(w.kg) || 0
      );
      inserted++;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { imported: inserted };
}

module.exports = {
  DB_PATH,
  getState,
  addHabit,
  updateHabitTime,
  deleteHabit,
  toggleHabit,
  addWorkout,
  deleteWorkout,
  getAgenda,
  addAgendaItem,
  addAgendaOverride,
  deleteAgendaItem,
  toggleAgenda,
  importState
};
