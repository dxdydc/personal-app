# AGENTS.md

App personal de hábitos/entrenamiento ("A Full"). Express sirve `public/` como PWA y como APK (Capacitor + SQLite); API JSON pequeña sobre SQLite. JS vanilla sin bundler para la UI, sin tests. Texto de UI y comentarios en español; mantenerlo así.

## Commands

- `npm run dev` — servidor en 3001 (`PORT` lo cambia). Recarga sola al cambiar `public/` (polling `/__dev/mtime`) y desregistra el service worker.
- `npm start` — producción (`--prod`): sin inyección de dev, caché y SW activos.
- `npm run seed` — carga `AGENDA` y `OVERRIDES` desde **`seed.local.js`** (ignorado por git) en `base.db`; sin ese archivo falla a propósito.
- `npm run export:seed` — lee `base.db` y escribe `data/agenda-seed.json` (ignorado por git, fuera de `public/` para que no entre al APK). Solo uso local.
- `npm run build:store` — esbuild `src/store-native.js` → `public/store.js` (IIFE minificado). Necesario ante cualquier cambio en la capa nativa.
- `npm run apk:debug` — `cd android && gradlew.bat assembleDebug` (Windows). Salida: `android/app/build/outputs/apk/debug/app-debug.apk`.
- `npm run pack` — tar para Termux/PWA (no es el APK). `npm run ota:pack <version>` — arma `ota/bundle.zip` (excluye la agenda), calcula sha256 y reescribe `docs/latest.json`.
- `npx cap copy android` / `npm run cap:sync` — copia `public/` al proyecto Android.
- `npm test` falla a propósito: no hay tests. Verifica sintaxis con `node --check public/app.js`.
- Admin de claves (fuera del repo): `cd C:\Users\thele\Documents\afull-admin && node server.js` → `http://localhost:4100`.

## Arquitectura

- `db.js` — SQLite del servidor vía `node:sqlite` (Node >= 22.5). Archivo `base.db` (gitignored), `DB_PATH` lo cambia. Tablas: `habits`/`logs` y `workouts` (legacy sin UI), `agenda`/`agenda_logs`/`agenda_overrides`. Un override por `date` reemplaza la agenda semanal de ese día.
- `seed.js` — loader de `AGENDA`/`OVERRIDES` desde `seed.local.js` (día 1=lunes..7=domingo). El horario personal nunca vive en el repo.
- `server.js` — estático + `/api` (`GET /api/state`, habits CRUD/toggle, workouts, `GET /api/agenda?day=&date=`, `POST /api/agenda/:id/toggle`, `POST /api/import`). También sirve `habitos-app.tar.gz` si existe.
- `public/app.js` — toda la UI en un IIFE estilo ES5 (`var`, `function`; `async` donde ya existía). Vistas: `view-home`, `view-gym`, `view-calendar` (solo lectura), `view-workout` a pantalla completa. `ROUTINES` mapea día 1..7 a `EX`.
- **Acceso**: en el APK la app arranca bloqueada (`#lock`). Sin clave activa no se ve ninguna vista. La clave (`AFULL-XXXXXX-XXXX-XXXX-XXXX`) se valida contra Supabase (proyecto `ldhmazyzlkdyqgdqahca`) con las RPC `activar` / `estado` / `mi_agenda`; es de un solo uso y queda atada al `deviceId` local. `activar` descifra la agenda (AES-GCM + PBKDF2 210k, clave normalizada) y la guarda con `setAgenda`. Cada arranque consulta `estado`: activa / pausada / revocada / ajena. Sin red se abre con la agenda local (offline-first); activar sí exige internet.
- `src/store-native.js` → `public/store.js` — SQLite del APK (`@capacitor-community/sqlite`). Expone `isNative`, `getAgenda`, `setAgenda`, `getWorkoutLogs`, `setWorkoutLog`, `getWorkoutPlan`, `setWorkoutPlan`, `getTemas`, `addTema`, `addTemas`, `guardarTema`, `deleteTema`, `getEstudioLogs`, `getEstudioLogsDe`, `registrarEstudio`. Ya no siembra desde archivo.
- **Estudiar** (solo APK): tablas `temas` (con `orden` para la ruta) y `estudio_logs`. Banco base en `public/temas.js` (`window.AFULL_TEMAS`, 456 temas en 8 niveles; debe ir en `ASSETS` del SW). Se siembra en bloque con `addTemas`/`executeSet` cuando `afull-temas-seed` != `'3'`, borrando los temas previos. Sugerencia: primero repasos vencidos, luego el siguiente tema nuevo por `orden` ("tema del día"); repetición espaciada 1/3/7/14/30 según `bien`/`regular`/`repetir`; temporizador flexible 10/20/25/45 (`afull-study-min`) con anillo; ficha por tema (`notas`, link, historial, `guardarTema`, `getEstudioLogsDe`); navbar Hoy/Temas/Historial; tarjeta en Inicio con el tema del día (`#study-card`). Assets de estudio: `public/iconos.js` (Lucide), `public/vendor/confetti.min.js`, `public/fonts/jetbrains-mono-600.woff2` (todos en `ASSETS` del SW).
- **Entrenamiento**: fijos desde `PLAN_SWITCH`: lunes = `ROUTINE_PUSH` ("Lunes - PUSH": Flexiones, Press de pecho con mancuernas, Extensión de tríceps, Press francés; 12 series), martes = `ROUTINE_PULL` ("Martes - PULL": Remo a una mano, Remo inclinado doble, Curl alterno, Curl martillo; 12 series) y miércoles = `ROUTINE_LEGS` ("Miércoles - LEGS": Sentadilla, Peso muerto rumano, Press militar de pie, Elevaciones frontales; 12 series) y viernes = `ROUTINE_PULL_FRI` ("Viernes - PULL", mismos ejercicios que Martes - PULL, id `PULL_V`). `ROUTINE_A`/`ROUTINE_B` quedan sin uso (solo compatibilidad con reprogramaciones viejas). `routineForDate(fecha)` consulta antes `workoutPlan` (tabla `workout_plan` en APK, `localStorage['afull-workout-plan']` en web) para reprogramaciones `A`/`B`/`PUSH`/`PULL`/`LEGS`/`PULL_V`/`REST`. Jueves, sábado y domingo descanso. Cada ejercicio tiene `id` estable, `sets` (default 3; curl 2), `peso` y `porLado` opcionales; la progresión cuenta sesiones por `id` (nunca por índice) y respeta `desde`. `workout_logs.state` guarda `"idx-serie": true` (series, únicas claves que cuentan), `"w-<id>"` (kg) y `"r-<id>-<serie>"` (reps). Descanso 60 s entre series / 120 s al cambiar de ejercicio, +30 s. "No puedo hoy" (90 min por defecto, `afull-plan-min`) mueve la sesión al siguiente día libre de `weekAgenda` sin trabajo, sin consecutivos y sin pisar completados; si no hay hueco queda pendiente. `PLAN_SWITCH = 2026-12-24` mantiene la regla legacy de racha antes de esa fecha.
- Los checks de series del APK viven en `workout_logs(date, state)` con espejo en `localStorage` (`afull-workout-YYYY-MM-DD`) y migración automática al arrancar. Un día completo es la suma de `sets` de la rutina de esa fecha; racha y progresión leen esa tabla. `setAgenda` no toca `workout_logs`.
- `docs/` — GitHub Pages desde `master`/`docs` del repo `dxdydc/personal-app`: `latest.json` (OTA) y `version.json` (aviso de APK). `ota/` está ignorado por git. La agenda cifrada NO se publica aquí; vive en Supabase.
- `android/` — Capacitor (`com.eleazar.afull`, `webDir public`). Su DB (`databases/afullSQLite.db`) está en el sandbox de la app y no toca `base.db`.
- `C:\Users\thele\Documents\afull-admin\` — panel local de claves (fuera del repo, con la secret key de Supabase en `.env`). Genera claves, lista, pausa/reanuda, da de baja y re-cifra la agenda para todas las claves guardadas.

## Gotchas

- **Regla del usuario:** antes de cada "publica", decir la versión actual y preguntar cómo se llamará la siguiente. No publicar sin eso.
- Versión actual: APK `1.0.11` (`versionCode 11`), OTA `1.1.0`. La línea OTA sigue la del APK instalado.
- Cualquier cambio en `public/` exige subir `CACHE` en `public/sw.js` (`habitos-entreno-vNN`, hoy `v88`) o las PWAs instaladas sirven assets viejos. Los archivos nuevos también van en `ASSETS`. `/api/` nunca se cachea.
- Cambios de agenda: editar `seed.local.js` → `npm run seed` → `npm run export:seed` → en el admin **Actualizar agenda** → la app la baja al arrancar con red (`mi_agenda`). Ya no se publica OTA por cambios de horario.
- `npm run ota:pack <v>` crea el zip pero no publica: `gh release create ota-v<v> ota/bundle.zip`, commit y push de `docs/latest.json`, y esperar el build de Pages. `checkOta` solo instala si `latest.version` es mayor que `current().bundle.version` (con builtin ese valor es la versión del APK).
- `docs/version.json` bloquea la app entera (`update-blocked`) cuando `versionCode` supera el instalado. No subirlo sin haber publicado el APK; para OTA solo se toca `docs/latest.json`.
- El APK es debug: con USB se puede `adb shell run-as com.eleazar.afull`. Estado de Capgo en `shared_prefs/CapWebViewSettings.xml` (UTF-16LE, `serverBasePath`, `pastVersion`, `<id>_info`). Sirve para forzar un OTA bajando la versión del bundle con la app cerrada (`am force-stop`), sin borrar datos.
- Los OTA no tocan los datos de la app; solo desinstalar o "Borrar datos" los pierde. Preservar racha/historial es requisito. Borrar datos también borra `deviceId` y la clave activada: hará falta una clave nueva.
- La `service_role` de Supabase vive solo en `afull-admin/.env`. Nunca en el repo, ni en `public/`, ni en un bundle.
- Si se pierden las claves en texto del admin (localStorage), se pueden revocar y emitir nuevas; los ids/estados siguen en Supabase. Conviene "Exportar JSON".
- `start.sh` tiene shebang de Termux y debe correr en el teléfono. Deploy PWA: `npm run pack`, transferir, extraer, `./start.sh`. Respaldar `base.db` (+ `-wal`/`-shm`) al cambiar de teléfono.
- Compilar APK necesita `android/local.properties` con `sdk.dir` y `JAVA_HOME` apuntando al JBR de Android Studio; el teléfono necesita "Instalar por USB".
- Con el servidor caído la PWA renderiza vacío aunque el shell esté cacheado: el estado inicial viene de la API.
- No construir sobre las tablas/endpoints legacy de `habits`/`workouts` sin decidir antes si se eliminan.
