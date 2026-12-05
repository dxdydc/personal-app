const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3001;
// Modo desarrollo por defecto (recarga automática). Para la versión final: `npm start`.
const DEV = !process.argv.includes('--prod');
const PUBLIC_DIR = path.join(__dirname, 'public');


app.use(cors());
app.use(express.json({ limit: '1mb' }));

/* ---------- API (datos en SQLite) ---------- */

function isDate(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
}
function bad(res, msg) {
  return res.status(400).json({ error: msg });
}

app.get('/api/state', (req, res) => {
  res.json(db.getState());
});

app.post('/api/habits', (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const time = typeof req.body.time === 'string' && req.body.time.trim() ? req.body.time.trim() : null;
  if (!name) return bad(res, 'El nombre es obligatorio');
  if (name.length > 60) return bad(res, 'Nombre demasiado largo');
  if (time && !/^\d{2}:\d{2}$/.test(time)) return bad(res, 'Hora inválida (HH:MM)');
  res.status(201).json(db.addHabit(name, time));
});

app.patch('/api/habits/:id', (req, res) => {
  const time = typeof req.body.time === 'string' && req.body.time.trim() ? req.body.time.trim() : null;
  if (time && !/^\d{2}:\d{2}$/.test(time)) return bad(res, 'Hora inválida (HH:MM)');
  if (!db.updateHabitTime(req.params.id, time)) return res.status(404).json({ error: 'Hábito no encontrado' });
  res.json({ ok: true });
});

app.delete('/api/habits/:id', (req, res) => {
  if (!db.deleteHabit(req.params.id)) return res.status(404).json({ error: 'Hábito no encontrado' });
  res.json({ ok: true });
});

app.post('/api/habits/:id/toggle', (req, res) => {
  const date = isDate(req.body.date) ? req.body.date : null;
  if (!date) return bad(res, 'Fecha inválida (YYYY-MM-DD)');
  const result = db.toggleHabit(req.params.id, date);
  if (!result) return res.status(404).json({ error: 'Hábito no encontrado' });
  res.json(result);
});

app.post('/api/workouts', (req, res) => {
  const b = req.body;
  const exercise = typeof b.exercise === 'string' ? b.exercise.trim() : '';
  const sets = Number(b.sets);
  const reps = Number(b.reps);
  const kg = Number(b.kg);
  if (!exercise) return bad(res, 'El ejercicio es obligatorio');
  if (exercise.length > 60) return bad(res, 'Ejercicio demasiado largo');
  if (!Number.isInteger(sets) || sets < 1 || sets > 99) return bad(res, 'Series inválidas');
  if (!Number.isInteger(reps) || reps < 1 || reps > 999) return bad(res, 'Reps inválidas');
  if (!Number.isFinite(kg) || kg < 0 || kg > 999) return bad(res, 'Kg inválidos');
  if (b.date != null && !isDate(b.date)) return bad(res, 'Fecha inválida (YYYY-MM-DD)');
  res.status(201).json(db.addWorkout({ exercise, sets, reps, kg, date: b.date }));
});

app.delete('/api/workouts/:id', (req, res) => {
  if (!db.deleteWorkout(req.params.id)) return res.status(404).json({ error: 'Registro no encontrado' });
  res.json({ ok: true });
});

app.get('/api/agenda', (req, res) => {
  const day = req.query.day == null ? null : Number(req.query.day);
  const date = req.query.date == null ? null : req.query.date;
  if (day !== null && (!Number.isInteger(day) || day < 1 || day > 7)) {
    return bad(res, 'Día inválido (1=lunes ... 7=domingo)');
  }
  if (date !== null && !isDate(date)) return bad(res, 'Fecha inválida (YYYY-MM-DD)');
  res.json({ day, date, items: db.getAgenda(day, date) });
});

app.post('/api/agenda/:id/toggle', (req, res) => {
  const date = isDate(req.body.date) ? req.body.date : null;
  if (!date) return bad(res, 'Fecha inválida (YYYY-MM-DD)');
  const result = db.toggleAgenda(req.params.id, date);
  if (!result) return res.status(404).json({ error: 'Actividad no encontrada' });
  res.json(result);
});

app.post('/api/import', (req, res) => {
  res.json(db.importState(req.body));
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Ruta no encontrada' });
});

// Errores de la API en JSON (body malformado, excepciones de SQLite, etc.).
app.use((err, req, res, next) => {
  if (!req.path.startsWith('/api/')) return next(err);
  console.error('api error:', err.message);
  res.status(err.status || 500).json({ error: 'Error del servidor' });
});

/* ---------- modo desarrollo ---------- */

// Marca de tiempo de los archivos de public/. El navegador la consulta y recarga solo.
app.get('/__dev/mtime', (req, res) => {
  let last = 0;
  for (const f of fs.readdirSync(PUBLIC_DIR)) {
    const p = path.join(PUBLIC_DIR, f);
    const st = fs.statSync(p);
    if (st.isFile() && st.mtimeMs > last) last = st.mtimeMs;
  }
  res.set('Cache-Control', 'no-store');
  res.json({ mtime: last });
});

// El paquete para el teléfono se puede bajar directo desde acá mientras la PC esté prendida.
app.get('/habitos-app.tar.gz', (req, res) => {
  const file = path.join(__dirname, 'habitos-app.tar.gz');
  if (!fs.existsSync(file)) return res.status(404).send('Corre `npm run pack` primero.');
  res.download(file);
});

const DEV_SCRIPT = `
<script>
  window.__DEV__ = true;
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(function (rs) {
      rs.forEach(function (r) { r.unregister(); });
    }).catch(function () {});
  }
  (function poll(prev) {
    fetch('/__dev/mtime', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (prev && d.mtime !== prev) location.reload();
        setTimeout(function () { poll(d.mtime); }, 700);
      })
      .catch(function () { setTimeout(function () { poll(prev); }, 1500); });
  })();
</script>`;

// En desarrollo el HTML se sirve sin caché y con el script de recarga inyectado.
app.use((req, res, next) => {
  if (!DEV || req.method !== 'GET') return next();
  const url = req.path === '/' ? '/index.html' : req.path;
  if (!url.endsWith('.html')) return next();
  const file = path.join(PUBLIC_DIR, url);
  if (!fs.existsSync(file)) return next();
  const html = fs
    .readFileSync(file, 'utf8')
    .replace('</body>', DEV_SCRIPT + '\n</body>');
  res.set('Cache-Control', 'no-store');
  res.type('html').send(html);
});

app.use(express.static(PUBLIC_DIR, DEV ? { etag: false, lastModified: false, maxAge: 0 } : {}));

app.listen(PORT, '0.0.0.0', () => {
  console.log('Servidor en http://localhost:' + PORT + (DEV ? '  [modo desarrollo]' : ''));
});
