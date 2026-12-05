/* Carga la agenda semanal del plan en la base de datos.
 * El horario personal vive en seed.local.js, que NO se sube al repo.
 * Idempotente: una actividad repetida (mismo día, hora y título) no se duplica.
 *
 * Uso: node seed.js     (o `npm run seed`)
 *       DB_PATH=/ruta/base.db node seed.js
 *
 * day: 1 = lunes ... 7 = domingo.
 */
const fs = require('fs');
const path = require('path');
const db = require('./db');

const LOCAL = path.join(__dirname, 'seed.local.js');
if (!fs.existsSync(LOCAL)) {
  console.error('Falta seed.local.js con tu horario. No se cargó nada.');
  process.exit(1);
}

const { AGENDA, OVERRIDES } = require('./seed.local');

let added = 0;

for (const { day, items } of AGENDA) {
  for (const [start, end, title] of items) {
    if (db.addAgendaItem({ day, start, end, title })) added++;
  }
}

let addedOverrides = 0;

for (const { date, items } of OVERRIDES) {
  for (const [start, end, title] of items) {
    if (db.addAgendaOverride({ date, start, end, title })) addedOverrides++;
  }
}

const total = db.getAgenda().length;
console.log(added
  ? 'Listo: ' + added + ' actividad(es) agregada(s) a la agenda.'
  : 'Sin cambios: la agenda ya estaba cargada.');
console.log(addedOverrides
  ? 'Excepciones de esta semana: ' + addedOverrides + ' actividad(es) agregada(s).'
  : 'Sin cambios: las excepciones ya estaban cargadas.');
console.log('Actividades en la agenda base: ' + total);
