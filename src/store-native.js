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
      await db.execute('CREATE TABLE IF NOT EXISTS workout_plan (date TEXT PRIMARY KEY, routine TEXT NOT NULL, original_date TEXT, created TEXT NOT NULL)');
      await db.execute('CREATE TABLE IF NOT EXISTS temas (id TEXT PRIMARY KEY, titulo TEXT NOT NULL, materia TEXT NOT NULL, prioridad INTEGER NOT NULL DEFAULT 2, link TEXT, notas TEXT, nivel INTEGER NOT NULL DEFAULT 0, proximo TEXT, ultima TEXT, creado TEXT NOT NULL, orden INTEGER NOT NULL DEFAULT 0)');
      await db.execute('CREATE TABLE IF NOT EXISTS estudio_logs (id TEXT PRIMARY KEY, tema_id TEXT NOT NULL, titulo TEXT, materia TEXT, fecha TEXT NOT NULL, minutos INTEGER NOT NULL, resultado TEXT NOT NULL, nota TEXT)');
      try { await db.execute('ALTER TABLE temas ADD COLUMN orden INTEGER NOT NULL DEFAULT 0'); } catch (e) {}
      try { await db.execute('ALTER TABLE temas ADD COLUMN notas TEXT'); } catch (e) {}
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

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function hoyLocal() {
  const d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function sumarDias(fecha, dias) {
  const p = fecha.split('-');
  const d = new Date(+p[0], +p[1] - 1, +p[2]);
  d.setDate(d.getDate() + dias);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/* Plan de entrenamiento (reprogramaciones): fecha -> { routine, originalDate }. */
async function getWorkoutPlan() {
  const db = await conn();
  const res = await db.query('SELECT date, routine, original_date FROM workout_plan');
  const out = {};
  (res.values || []).forEach((r) => {
    out[r.date] = { routine: r.routine, originalDate: r.original_date || null };
  });
  return out;
}

async function setWorkoutPlan(date, routine, originalDate) {
  const db = await conn();
  await db.run(
    'INSERT OR REPLACE INTO workout_plan(date, routine, original_date, created) VALUES(?,?,?,?)',
    [String(date), String(routine), originalDate ? String(originalDate) : null, new Date().toISOString()]
  );
}

async function getTemas() {
  const db = await conn();
  const res = await db.query('SELECT id, titulo, materia, prioridad, link, notas, nivel, proximo, ultima, creado, orden FROM temas ORDER BY orden ASC, materia ASC, titulo ASC');
  return (res.values || []).map((r) => ({
    id: r.id,
    titulo: r.titulo,
    materia: r.materia,
    prioridad: Number(r.prioridad) || 2,
    link: r.link || '',
    notas: r.notas || '',
    nivel: Number(r.nivel) || 0,
    proximo: r.proximo || null,
    ultima: r.ultima || null,
    creado: r.creado,
    orden: Number(r.orden) || 0
  }));
}

/* Inserta varios temas en una sola transacción (para el banco base). */
async function addTemas(list) {
  if (!list || !list.length) return 0;
  const db = await conn();
  const base = Date.now().toString(36);
  const stmts = list.map((t, i) => ({
    statement: 'INSERT INTO temas(id, titulo, materia, prioridad, link, nivel, proximo, ultima, creado, orden) VALUES(?,?,?,?,?,0,NULL,NULL,?,?)',
    values: [
      base + i + Math.random().toString(36).slice(2, 6),
      String(t.titulo || '').trim(),
      String(t.materia || 'General').trim(),
      Number(t.prioridad) || 2,
      t.link ? String(t.link) : null,
      hoyLocal(),
      Number(t.orden) || (i + 1)
    ]
  }));
  await db.executeSet(stmts, true);
  return stmts.length;
}

async function addTema(t) {
  const db = await conn();
  const id = uid();
  let orden = Number(t.orden);
  if (!orden) {
    const r = await db.query('SELECT COALESCE(MAX(orden), 0) AS m FROM temas');
    orden = (r.values && r.values.length ? Number(r.values[0].m) : 0) + 1;
  }
  await db.run(
    'INSERT INTO temas(id, titulo, materia, prioridad, link, nivel, proximo, ultima, creado, orden) VALUES(?,?,?,?,?,0,NULL,NULL,?,?)',
    [id, String(t.titulo || '').trim(), String(t.materia || 'General').trim(), Number(t.prioridad) || 2, t.link ? String(t.link) : null, hoyLocal(), orden]
  );
  return id;
}

/* Actualiza los datos editables de un tema (título, nivel, link, apuntes). */
async function guardarTema(t) {
  const db = await conn();
  await db.run(
    'UPDATE temas SET titulo = ?, materia = ?, link = ?, notas = ? WHERE id = ?',
    [String(t.titulo || '').trim(), String(t.materia || 'Mis temas').trim(), t.link ? String(t.link) : null, t.notas != null ? String(t.notas) : null, t.id]
  );
}

async function getEstudioLogsDe(temaId) {
  const db = await conn();
  const res = await db.query('SELECT id, tema_id, titulo, materia, fecha, minutos, resultado, nota FROM estudio_logs WHERE tema_id = ? ORDER BY fecha DESC, rowid DESC LIMIT 50', [temaId]);
  return (res.values || []).map((r) => ({
    id: r.id,
    temaId: r.tema_id,
    titulo: r.titulo || '',
    materia: r.materia || '',
    fecha: r.fecha,
    minutos: Number(r.minutos) || 0,
    resultado: r.resultado,
    nota: r.nota || ''
  }));
}

async function deleteTema(id) {
  const db = await conn();
  await db.run('DELETE FROM temas WHERE id = ?', [id]);
}

async function getEstudioLogs() {
  const db = await conn();
  const res = await db.query('SELECT id, tema_id, titulo, materia, fecha, minutos, resultado, nota FROM estudio_logs ORDER BY fecha DESC, rowid DESC LIMIT 200');
  return (res.values || []).map((r) => ({
    id: r.id,
    temaId: r.tema_id,
    titulo: r.titulo || '',
    materia: r.materia || '',
    fecha: r.fecha,
    minutos: Number(r.minutos) || 0,
    resultado: r.resultado,
    nota: r.nota || ''
  }));
}

/* Registra una sesión y calcula el próximo repaso (1, 3, 7, 14, 30 días). */
async function registrarEstudio(log) {
  const db = await conn();
  const temas = await getTemas();
  const tema = temas.find((t) => t.id === log.temaId);
  const iv = [1, 3, 7, 14, 30];
  const fecha = log.fecha || hoyLocal();
  let nivel = tema ? tema.nivel : 0;
  let next;
  if (log.resultado === 'bien') {
    nivel = tema && tema.proximo ? Math.min(nivel + 1, 4) : 0;
    next = sumarDias(fecha, iv[nivel]);
  } else if (log.resultado === 'regular') {
    next = sumarDias(fecha, 1);
  } else {
    nivel = 0;
    next = sumarDias(fecha, 1);
  }
  await db.run(
    'INSERT INTO estudio_logs(id, tema_id, titulo, materia, fecha, minutos, resultado, nota) VALUES(?,?,?,?,?,?,?,?)',
    [
      uid(),
      log.temaId,
      log.titulo || (tema ? tema.titulo : ''),
      log.materia || (tema ? tema.materia : ''),
      fecha,
      Math.max(0, Number(log.minutos) || 0),
      log.resultado,
      log.nota ? String(log.nota) : null
    ]
  );
  if (tema) {
    await db.run('UPDATE temas SET nivel = ?, proximo = ?, ultima = ? WHERE id = ?', [nivel, next, fecha, tema.id]);
  }
  return { nivel, proximo: next };
}

window.AFullStore = {
  isNative: native,
  getAgenda,
  setAgenda,
  getWorkoutLogs,
  setWorkoutLog,
  getWorkoutPlan,
  setWorkoutPlan,
  getTemas,
  addTema,
  addTemas,
  guardarTema,
  deleteTema,
  getEstudioLogs,
  getEstudioLogsDe,
  registrarEstudio
};
