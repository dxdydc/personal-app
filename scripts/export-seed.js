/* Exporta la agenda semanal y las excepciones a public/agenda-seed.json,
 * que el APK carga en SQLite la primera vez que abre.
 *
 * Uso: npm run export:seed
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'base.db');
const OUT = path.join(__dirname, '..', 'data', 'agenda-seed.json');

const db = new DatabaseSync(DB_PATH);

const agenda = db.prepare(
  'SELECT day, start, end, title FROM agenda ORDER BY day ASC, start ASC'
).all();

const overrides = db.prepare(
  'SELECT date, start, end, title FROM agenda_overrides ORDER BY date ASC, start ASC'
).all();

db.close();

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ agenda, overrides }, null, 1));
console.log('Exportado: ' + agenda.length + ' actividades, ' + overrides.length + ' excepciones.');
