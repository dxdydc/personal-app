(function () {
  'use strict';

  /* ---------- estado ---------- */
  // Los datos viven en SQLite, en el servidor. Este objeto es solo la copia
  // en memoria que se pinta en pantalla.
  var LEGACY_KEY = 'habitos-entreno-v1'; // formato viejo en localStorage
  var state = { habits: [], workouts: [] };
  var NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  var localStore = window.AFullStore || null;
  var bootAt = Date.now();
  var UPDATE_MANIFEST = 'https://dxdydc.github.io/personal-app/version.json';
  var OTA_MANIFEST = 'https://dxdydc.github.io/personal-app/latest.json';
  var SUPABASE_URL = 'https://ldhmazyzlkdyqgdqahca.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_ahCJzPtyrD8Z9Zsi6aykmQ_MSqoBSVa';
  var KEY_STORE = 'afull-key';
  var HASH_STORE = 'afull-hash';
  var AGENDA_VER = 'afull-agenda-version';
  var DEVICE_STORE = 'afull-device';

  function parseVersion(v) {
    return String(v || '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  }

  function isNewer(a, b) {
    var pa = parseVersion(a);
    var pb = parseVersion(b);
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var x = pa[i] || 0;
      var y = pb[i] || 0;
      if (x > y) return true;
      if (x < y) return false;
    }
    return false;
  }

  /* ---------- acceso con clave ---------- */

  function deviceId() {
    var id = '';
    try { id = localStorage.getItem(DEVICE_STORE) || ''; } catch (e) {}
    if (!id) {
      id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      try { localStorage.setItem(DEVICE_STORE, id); } catch (e) {}
    }
    return id;
  }

  function normalizarClave(v) {
    return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function bytesToHex(buf) {
    var out = '';
    var b = new Uint8Array(buf);
    for (var i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
    return out;
  }

  async function sha256Hex(text) {
    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return bytesToHex(buf);
  }

  function base64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function sbRpc(fn, body) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 6000) : null;
    try {
      var res = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + fn, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: 'Bearer ' + SUPABASE_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) throw new Error('supabase ' + res.status);
      return await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function decryptAgenda(blob, clave) {
    var obj = JSON.parse(blob);
    var salt = base64ToBytes(obj.salt);
    var iv = base64ToBytes(obj.iv);
    var data = base64ToBytes(obj.data);
    var base = await crypto.subtle.importKey('raw', new TextEncoder().encode(clave), 'PBKDF2', false, ['deriveKey']);
    var key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: 210000, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, data);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  function lockShow(titulo, mensaje, error) {
    var el = document.getElementById('lock');
    if (!el) return;
    el.hidden = false;
    document.body.classList.add('locked');
    document.getElementById('lock-title').textContent = titulo || 'Acceso';
    document.getElementById('lock-msg').textContent = mensaje || 'Ingresa tu clave para usar la app.';
    var err = document.getElementById('lock-error');
    err.hidden = !error;
    err.textContent = error || '';
  }

  function lockHide() {
    var el = document.getElementById('lock');
    if (el) el.hidden = true;
    document.body.classList.remove('locked');
  }

  async function refrescarAgenda(clave, hash, id) {
    if (!localStore || !localStore.setAgenda) return;
    var local = 0;
    try { local = Number(localStorage.getItem(AGENDA_VER) || 0) || 0; } catch (e) {}
    try {
      var r = await sbRpc('mi_agenda', { p_id: id, p_hash: hash, p_device: deviceId() });
      if (!r || !r.ok) return;
      if (Number(r.version) <= local) return;
      var data = await decryptAgenda(r.blob, clave);
      await localStore.setAgenda(data);
      localStorage.setItem(AGENDA_VER, String(r.version));
    } catch (e) {
      console.warn('agenda:', e);
    }
  }

  async function validarAcceso() {
    var clave = '';
    var hash = '';
    try {
      clave = localStorage.getItem(KEY_STORE) || '';
      hash = localStorage.getItem(HASH_STORE) || '';
    } catch (e) {}
    if (!clave) {
      lockShow('Acceso', 'Ingresa tu clave para usar la app.');
      return false;
    }
    lockShow('Acceso', 'Verificando clave…');
    var id = clave.slice(5, 11);
    if (!hash) hash = await sha256Hex(clave);
    var est = 'offline';
    try {
      var r = await sbRpc('estado', { p_id: id, p_hash: hash, p_device: deviceId() });
      est = typeof r === 'string' ? r : (Array.isArray(r) ? r[0] : r);
    } catch (e) {
      est = 'offline';
    }
    if (est === 'pausada') {
      lockShow('Acceso en pausa', 'Tu clave está en pausa. Reanúdala desde el panel de claves.');
      return false;
    }
    if (est === 'revocada' || est === 'ajena' || est === 'no-existe' || est === 'clave-incorrecta') {
      lockShow('Clave dada de baja', 'Esta clave ya no está activa. Ingresa otra clave.');
      return false;
    }
    if (est === 'activa') await refrescarAgenda(clave, hash, id);
    lockHide();
    return true;
  }

  async function activarClave(texto) {
    var clave = normalizarClave(texto);
    if (clave.length < 21 || clave.slice(0, 5) !== 'AFULL') {
      throw new Error('La clave no tiene el formato correcto.');
    }
    var id = clave.slice(5, 11);
    var hash = await sha256Hex(clave);
    var r = await sbRpc('activar', { p_id: id, p_hash: hash, p_device: deviceId() });
    var row = Array.isArray(r) ? r[0] : r;
    if (!row || !row.ok) {
      var motivo = row && row.motivo;
      if (motivo === 'usada') throw new Error('Esa clave ya fue usada en otro dispositivo.');
      if (motivo === 'inactiva') throw new Error('Esa clave está en pausa o dada de baja.');
      if (motivo === 'clave-incorrecta') throw new Error('Clave incorrecta.');
      if (motivo === 'no-existe') throw new Error('Clave no encontrada.');
      throw new Error('No se pudo activar la clave.');
    }
    var data = await decryptAgenda(row.agenda, clave);
    await localStore.setAgenda(data);
    localStorage.setItem(KEY_STORE, clave);
    localStorage.setItem(HASH_STORE, hash);
    localStorage.setItem(AGENDA_VER, String(row.version || 1));
  }

  function bindLock() {
    var btn = document.getElementById('lock-btn');
    var input = document.getElementById('lock-input');
    if (!btn || !input) return;
    var submit = async function () {
      var err = document.getElementById('lock-error');
      err.hidden = true;
      btn.disabled = true;
      btn.textContent = 'Verificando…';
      try {
        await activarClave(input.value);
        lockHide();
        await startApp();
      } catch (e) {
        err.hidden = false;
        err.textContent = e.message || 'No se pudo activar.';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Entrar';
      }
    };
    btn.addEventListener('click', submit);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') submit();
    });
  }

  /* ---------- notificaciones de la agenda ---------- */
  var NOTIF_CHANNEL = 'agenda';
  var notifReady = false;

  function notifPlugin() {
    return NATIVE && window.Capacitor && window.Capacitor.Plugins
      ? window.Capacitor.Plugins.LocalNotifications
      : null;
  }

  function notifDate(dayKey, time) {
    var p = String(time).split(':');
    var d = String(dayKey).split('-');
    return new Date(+d[0], +d[1] - 1, +d[2], +p[0] || 0, +p[1] || 0, 0, 0);
  }

  async function programarNotificaciones() {
    var ln = notifPlugin();
    if (!ln) return;
    var now = Date.now();
    var lista = [];
    for (var i = 0; i < weekAgenda.length; i++) {
      var day = weekAgenda[i];
      for (var j = 0; j < day.items.length; j++) {
        var item = day.items[j];
        if (!item.start) continue;
        var at = notifDate(day.date, item.start).getTime();
        if (!at) continue;
        if (at - 600000 > now) lista.push({ item: item, when: at - 600000, ahead: true });
        if (at > now) lista.push({ item: item, when: at, ahead: false });
      }
    }
    lista.sort(function (a, b) { return a.when - b.when; });
    if (lista.length > 180) lista = lista.slice(0, 180);
    try {
      var pend = await ln.getPending();
      if (pend && pend.notifications && pend.notifications.length) {
        await ln.cancel({
          notifications: pend.notifications.map(function (n) { return { id: n.id }; })
        });
      }
    } catch (e) {}
    if (!lista.length) return;
    var notifications = lista.map(function (n, idx) {
      return {
        id: idx + 1,
        title: n.ahead ? 'En 10 min · ' + n.item.title : n.item.title,
        body: n.ahead ? 'Empieza a las ' + n.item.start : 'Ahora · ' + n.item.start,
        channelId: NOTIF_CHANNEL,
        schedule: { at: new Date(n.when), allowWhileIdle: true }
      };
    });
    await ln.schedule({ notifications: notifications });
  }

  async function setupNotifications() {
    var ln = notifPlugin();
    if (!ln || notifReady) return;
    notifReady = true;
    try {
      var perm = await ln.checkPermissions();
      if (perm.display !== 'granted') perm = await ln.requestPermissions();
      if (perm.display !== 'granted') {
        notifReady = false;
        return;
      }
      try {
        await ln.createChannel({
          id: NOTIF_CHANNEL,
          name: 'Recordatorios',
          description: 'Avisos de tu agenda',
          importance: 3,
          visibility: 1,
          vibration: true
        });
      } catch (e) {}
      await programarNotificaciones();
    } catch (e) {
      notifReady = false;
      console.warn('notif:', e);
    }
  }

  /* ---------- estudiar ---------- */
  var STUDY_DEFAULT = window.AFULL_TEMAS || [];
  var STUDY_ICONS = window.AFULL_ICONOS || {};
  var STUDY_LVL_ICONS = ['sprout', 'code', 'globe', 'database', 'server', 'boxes', 'cloud', 'briefcase'];
  var studyTemas = [];
  var studyLogs = [];
  var studyPickIndex = 0;
  var studyTemaActual = null;
  var studyCurrent = 'pick';
  var studyPrevScreen = 'bank';
  var studyRes = '';
  var studyDur = 20;
  var studyRun = { total: 1200, left: 1200, endAt: 0, timer: null, paused: false };
  try { studyDur = Number(localStorage.getItem('afull-study-min')) || 20; } catch (e) {}
  if ([10, 20, 25, 45].indexOf(studyDur) < 0) studyDur = 20;

  function studyIcon(name) {
    return STUDY_ICONS[name] || '';
  }

  function studyNivelIcon(t) {
    var m = /^Nivel\s+(\d+)/.exec(String(t.materia || ''));
    var idx = m ? (+m[1]) - 1 : -1;
    return studyIcon(STUDY_LVL_ICONS[idx] || 'book-open');
  }

  function studyChip(t) {
    return '<span class="study-chip-lvl">' + studyNivelIcon(t) + '<span>' + t.materia + '</span></span>';
  }

  function studyDue() {
    var hoy = today();
    return studyTemas.filter(function (t) { return !t.proximo || t.proximo <= hoy; });
  }

  function studyOrden(a, b) {
    var na = a.proximo ? 0 : 1;
    var nb = b.proximo ? 0 : 1;
    if (na !== nb) return na - nb;
    if (na === 0 && a.proximo !== b.proximo) return a.proximo < b.proximo ? -1 : 1;
    var oa = a.orden || 9999;
    var ob = b.orden || 9999;
    if (oa !== ob) return oa - ob;
    return a.titulo < b.titulo ? -1 : 1;
  }

  function studyCandidates() {
    return studyDue().sort(studyOrden);
  }

  function studyFmtDate(iso) {
    if (!iso) return '';
    var p = String(iso).split('-');
    return (+p[2]) + ' ' + String(MESES[+p[1] - 1] || '').slice(0, 3);
  }

  function studyReason(t) {
    if (!t.ultima) return 'Nuevo · siguiente en tu ruta';
    if (t.proximo && t.proximo < today()) return 'Te toca repasar · vencido';
    if (t.proximo === today()) return 'Te toca repasar hoy';
    return 'Nivel ' + ((t.nivel || 0) + 1);
  }

  async function studyLoad() {
    if (!localStore || !localStore.getTemas) return;
    try {
      studyTemas = await localStore.getTemas();
      var seedVer = '';
      try { seedVer = localStorage.getItem('afull-temas-seed') || ''; } catch (e) {}
      if (seedVer !== '3' && STUDY_DEFAULT.length) {
        for (var d = 0; d < studyTemas.length; d++) await localStore.deleteTema(studyTemas[d].id);
        var lote = STUDY_DEFAULT.map(function (x, i) {
          return { titulo: x[1], materia: x[0], prioridad: 2, orden: i + 1 };
        });
        if (localStore.addTemas) await localStore.addTemas(lote);
        else for (var k = 0; k < lote.length; k++) await localStore.addTema(lote[k]);
        try { localStorage.setItem('afull-temas-seed', '3'); } catch (e) {}
        studyTemas = await localStore.getTemas();
      }
      studyLogs = await localStore.getEstudioLogs();
    } catch (e) {
      console.warn('estudio:', e);
    }
  }

  function renderStudyCard() {
    var card = document.getElementById('study-card');
    var title = document.getElementById('study-card-title');
    var sub = document.getElementById('study-sub');
    if (!card || !sub) return;
    if (!NATIVE || !localStore || !localStore.getTemas) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    var cands = studyCandidates();
    if (!studyTemas.length) {
      if (title) title.textContent = 'Estudiar';
      sub.textContent = 'Agrega tus primeros temas';
    } else if (!cands.length) {
      if (title) title.textContent = 'Estudiar';
      sub.textContent = 'Todo al día · ' + studyTemas.length + ' temas';
    } else {
      if (title) title.textContent = 'Hoy toca';
      sub.textContent = cands[0].titulo;
    }
  }

  function studyScreen(name) {
    studyCurrent = name;
    ['pick', 'run', 'result', 'bank', 'hist', 'tema'].forEach(function (n) {
      var el = document.getElementById('study-' + n);
      if (el) el.hidden = n !== name;
    });
    var t = document.getElementById('study-title');
    if (t) {
      t.textContent = name === 'bank' ? 'Temas' : name === 'hist' ? 'Historial' : name === 'tema' ? 'Ficha' : name === 'run' ? 'Estudiando' : 'Estudiar';
    }
    var nav = document.getElementById('study-nav');
    if (nav) nav.hidden = !(name === 'pick' || name === 'bank' || name === 'hist');
    var navMap = { pick: 'nav-hoy', bank: 'nav-temas', hist: 'nav-hist' };
    ['nav-hoy', 'nav-temas', 'nav-hist'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.classList.toggle('on', id === navMap[name]);
    });
    if (name === 'bank') studyRenderBank();
    if (name === 'hist') studyRenderHist();
  }

  function studyRenderDur() {
    var btns = document.querySelectorAll('.study-dur');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', Number(btns[i].getAttribute('data-min')) === studyDur);
    }
    var startBtn = document.getElementById('study-start');
    if (startBtn) startBtn.textContent = 'Estudiar ' + studyDur + ' min';
  }

  function studyRenderPick() {
    var topic = document.getElementById('study-topic');
    var meta = document.getElementById('study-meta');
    var note = document.getElementById('study-pick-note');
    var startBtn = document.getElementById('study-start');
    var otherBtn = document.getElementById('study-other');
    var fichaBtn = document.getElementById('study-ficha-btn');
    var chip = document.getElementById('study-chip');
    var durs = document.getElementById('study-durations');
    topic.textContent = '—';
    meta.textContent = '';
    note.textContent = '';
    if (chip) chip.innerHTML = '';
    studyTemaActual = null;
    studyRenderDur();
    if (!studyTemas.length) {
      topic.textContent = 'Sin temas';
      meta.textContent = 'Agrega temas en el banco para empezar.';
      startBtn.hidden = true;
      if (fichaBtn) fichaBtn.hidden = true;
      if (durs) durs.hidden = true;
      otherBtn.hidden = false;
      otherBtn.textContent = 'Agregar temas';
      return;
    }
    var cands = studyCandidates();
    if (!cands.length) {
      topic.textContent = 'Todo al día';
      meta.textContent = 'No tienes temas pendientes de repaso.';
      startBtn.hidden = true;
      if (fichaBtn) fichaBtn.hidden = true;
      if (durs) durs.hidden = true;
      otherBtn.hidden = false;
      otherBtn.textContent = 'Ver temas';
      return;
    }
    var t = cands[studyPickIndex % cands.length];
    studyTemaActual = t;
    if (chip) chip.innerHTML = studyChip(t);
    topic.textContent = t.titulo;
    meta.textContent = studyReason(t);
    startBtn.hidden = false;
    otherBtn.hidden = false;
    if (fichaBtn) fichaBtn.hidden = false;
    if (durs) durs.hidden = false;
    otherBtn.textContent = 'Otro tema';
  }

  async function openStudy() {
    await studyLoad();
    renderStudyCard();
    document.getElementById('study').hidden = false;
    studyPickIndex = 0;
    studyTemaActual = null;
    studyScreen('pick');
    studyRenderPick();
  }

  function studyClose() {
    if (studyRun.timer) clearInterval(studyRun.timer);
    studyRun.timer = null;
    studyRun.paused = false;
    studyNotifCancel();
    document.getElementById('study').hidden = true;
  }

  function studyShowTime(sec) {
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    var el = document.getElementById('study-timer');
    if (el) el.textContent = m + ':' + (s < 10 ? '0' : '') + s;
    var ring = document.getElementById('study-ring-fg');
    if (ring) {
      var C = 653.45;
      var frac = studyRun.total > 0 ? sec / studyRun.total : 0;
      ring.style.strokeDashoffset = String(C * (1 - frac));
    }
  }

  function studyBegin(t) {
    if (!t) return;
    studyTemaActual = t;
    studyRes = '';
    studyRun.total = studyDur * 60;
    studyRun.left = studyRun.total;
    studyRun.paused = false;
    studyRun.endAt = Date.now() + studyRun.total * 1000;
    document.getElementById('study-run-topic').textContent = t.titulo;
    document.getElementById('study-pause').textContent = 'Pausar';
    studyScreen('run');
    studyShowTime(studyRun.left);
    if (studyRun.timer) clearInterval(studyRun.timer);
    studyRun.timer = setInterval(function () {
      if (studyRun.paused) return;
      var left = Math.max(0, Math.round((studyRun.endAt - Date.now()) / 1000));
      studyRun.left = left;
      studyShowTime(left);
      if (left <= 0) studyEnd();
    }, 300);
    studyNotifEnd();
  }

  function studyStart() {
    if (!studyTemaActual) return;
    studyBegin(studyTemaActual);
  }

  function studyTogglePause() {
    var btn = document.getElementById('study-pause');
    if (studyRun.paused) {
      studyRun.paused = false;
      studyRun.endAt = Date.now() + studyRun.left * 1000;
      if (btn) btn.textContent = 'Pausar';
    } else {
      studyRun.paused = true;
      studyRun.left = Math.max(0, Math.round((studyRun.endAt - Date.now()) / 1000));
      if (btn) btn.textContent = 'Seguir';
    }
  }

  function studyMinutes() {
    var elapsed = studyRun.total - studyRun.left;
    return Math.max(1, Math.round(elapsed / 60));
  }

  function studyConfetti() {
    if (typeof window.confetti !== 'function') return;
    try {
      window.confetti({
        particleCount: 70,
        spread: 65,
        origin: { y: 0.7 },
        colors: ['#b47cff', '#ffd451', '#41d18b', '#f4ecff'],
        disableForReducedMotion: true
      });
    } catch (e) {}
  }

  function studyEnd() {
    if (studyRun.timer) clearInterval(studyRun.timer);
    studyRun.timer = null;
    studyRun.paused = false;
    studyNotifCancel();
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    studyRes = '';
    document.getElementById('study-result-topic').textContent = studyTemaActual ? studyTemaActual.titulo : '';
    document.getElementById('study-result-note').value = '';
    document.getElementById('study-save').disabled = true;
    var chips = document.querySelectorAll('.study-chip');
    for (var i = 0; i < chips.length; i++) chips[i].classList.remove('on');
    studyScreen('result');
  }

  function studyNotifEnd() {
    var ln = notifPlugin();
    if (!ln) return;
    try {
      ln.schedule({
        notifications: [{
          id: 999999,
          title: 'Terminaste los ' + studyDur + ' min',
          body: 'Registra cómo te fue en la app',
          channelId: NOTIF_CHANNEL,
          schedule: { at: new Date(Date.now() + studyRun.total * 1000), allowWhileIdle: true }
        }]
      }).catch(function () {});
    } catch (e) {}
  }

  function studyNotifCancel() {
    var ln = notifPlugin();
    if (!ln) return;
    try { ln.cancel({ notifications: [{ id: 999999 }] }).catch(function () {}); } catch (e) {}
  }

  async function studySave() {
    if (!studyRes || !studyTemaActual) return;
    var nota = String(document.getElementById('study-result-note').value || '').trim();
    try {
      await localStore.registrarEstudio({
        temaId: studyTemaActual.id,
        titulo: studyTemaActual.titulo,
        materia: studyTemaActual.materia,
        fecha: today(),
        minutos: studyMinutes(),
        resultado: studyRes,
        nota: nota
      });
      await studyLoad();
      renderStudyCard();
      studyConfetti();
      toast('Registrado: ' + studyTemaActual.titulo);
      studyPickIndex = 0;
      studyTemaActual = null;
      studyScreen('pick');
      studyRenderPick();
    } catch (e) {
      toast('No se pudo guardar');
    }
  }

  var studyQuery = '';
  var studyNivel = '';

  function studyBankFillLevels() {
    var sel = document.getElementById('tema-nivel');
    if (!sel) return;
    var seen = {};
    var html = '<option value="">Todos los niveles</option>';
    studyTemas.forEach(function (t) {
      if (seen[t.materia]) return;
      seen[t.materia] = 1;
      html += '<option value="' + String(t.materia).replace(/"/g, '&quot;') + '">' + t.materia + '</option>';
    });
    sel.innerHTML = html;
    sel.value = studyNivel;
  }

  function studyRenderBank() {
    var list = document.getElementById('study-bank-list');
    if (!list) return;
    studyBankFillLevels();
    list.innerHTML = '';
    var q = String(studyQuery || '').toLowerCase();
    var filtrados = studyTemas.filter(function (t) {
      if (studyNivel && t.materia !== studyNivel) return false;
      if (q && String(t.titulo).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    if (!filtrados.length) {
      var empty = document.createElement('div');
      empty.className = 'study-note';
      empty.textContent = studyTemas.length ? 'Sin resultados.' : 'Aún no hay temas. Agrega el primero arriba.';
      list.appendChild(empty);
      return;
    }
    var lastMat = '';
    filtrados.forEach(function (t) {
      if (t.materia !== lastMat) {
        var g = document.createElement('div');
        g.className = 'study-group';
        g.textContent = String(t.materia).toUpperCase();
        list.appendChild(g);
        lastMat = t.materia;
      }
      var row = document.createElement('div');
      row.className = 'study-row';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'study-row-btn';
      var info = document.createElement('div');
      info.className = 'study-row-info';
      var title = document.createElement('div');
      title.className = 'study-row-title';
      title.innerHTML = studyNivelIcon(t);
      var tt = document.createElement('span');
      tt.textContent = t.titulo;
      title.appendChild(tt);
      var sub = document.createElement('div');
      sub.className = 'study-row-sub';
      sub.textContent = (t.proximo ? 'Próximo repaso: ' + studyFmtDate(t.proximo) : 'Sin repasar') + (t.notas ? ' · con apuntes' : '');
      info.appendChild(title);
      info.appendChild(sub);
      btn.appendChild(info);
      btn.addEventListener('click', function () { studyOpenTema(t); });
      row.appendChild(btn);
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'study-row-del';
      del.textContent = 'Quitar';
      del.addEventListener('click', async function (ev) {
        ev.stopPropagation();
        if (!confirm('¿Quitar "' + t.titulo + '" del banco?')) return;
        await localStore.deleteTema(t.id);
        await studyLoad();
        studyRenderBank();
        renderStudyCard();
      });
      row.appendChild(del);
      list.appendChild(row);
    });
  }

  async function studyAddTema() {
    var titulo = String(document.getElementById('tema-title').value || '').trim();
    var materia = String(document.getElementById('tema-materia').value || '').trim() || 'Mis temas';
    var link = String(document.getElementById('tema-link').value || '').trim();
    if (!titulo) {
      toast('Escribe el tema');
      return;
    }
    await localStore.addTema({ titulo: titulo, materia: materia, prioridad: 2, link: link });
    document.getElementById('tema-title').value = '';
    document.getElementById('tema-link').value = '';
    await studyLoad();
    studyRenderBank();
    renderStudyCard();
  }

  function studyResultLabel(r) {
    return r === 'bien' ? 'Lo entendí' : r === 'regular' ? 'Más o menos' : 'Repetir';
  }

  function studyOpenTema(t) {
    studyPrevScreen = studyCurrent === 'pick' ? 'pick' : 'bank';
    studyTemaActual = t;
    document.getElementById('tema-chip').innerHTML = studyChip(t);
    document.getElementById('tema-titulo').textContent = t.titulo;
    var estado = [];
    estado.push(t.proximo ? 'Próximo repaso: ' + studyFmtDate(t.proximo) : 'Sin repasar');
    estado.push('Nivel ' + ((t.nivel || 0) + 1));
    if (t.ultima) estado.push('Último: ' + studyFmtDate(t.ultima));
    document.getElementById('tema-estado').textContent = estado.join(' · ');
    document.getElementById('tema-link-edit').value = t.link || '';
    document.getElementById('tema-notas').value = t.notas || '';
    studyUpdateLinkOpen();
    studyScreen('tema');
    var box = document.getElementById('tema-historial');
    box.innerHTML = '';
    var pintar = function (hist) {
      box.innerHTML = '';
      if (!hist || !hist.length) {
        var e = document.createElement('div');
        e.className = 'study-note';
        e.textContent = 'Aún no estudiaste este tema.';
        box.appendChild(e);
        return;
      }
      hist.forEach(function (l) {
        var row = document.createElement('div');
        row.className = 'study-hist-row';
        var left = document.createElement('div');
        left.textContent = studyFmtDate(l.fecha) + ' · ' + (l.minutos || 0) + ' min';
        var sm = document.createElement('small');
        sm.textContent = studyResultLabel(l.resultado) + (l.nota ? ' · ' + l.nota : '');
        left.appendChild(sm);
        row.appendChild(left);
        box.appendChild(row);
      });
    };
    pintar([]);
    if (localStore.getEstudioLogsDe) {
      localStore.getEstudioLogsDe(t.id).then(pintar).catch(function () {});
    }
  }

  function studyUpdateLinkOpen() {
    var a = document.getElementById('tema-link-open');
    if (!a) return;
    var v = String(document.getElementById('tema-link-edit').value || '').trim();
    if (/^https?:\/\//i.test(v)) {
      a.href = v;
      a.hidden = false;
    } else {
      a.hidden = true;
    }
  }

  async function studyTemaGuardar() {
    if (!studyTemaActual) return;
    var link = String(document.getElementById('tema-link-edit').value || '').trim();
    var notas = String(document.getElementById('tema-notas').value || '');
    try {
      await localStore.guardarTema({
        id: studyTemaActual.id,
        titulo: studyTemaActual.titulo,
        materia: studyTemaActual.materia,
        link: link,
        notas: notas
      });
      await studyLoad();
      var t = null;
      for (var i = 0; i < studyTemas.length; i++) if (studyTemas[i].id === studyTemaActual.id) t = studyTemas[i];
      if (t) studyTemaActual = t;
      toast('Apuntes guardados');
    } catch (e) {
      toast('No se pudo guardar');
    }
  }

  function studyWeekStart() {
    var d = new Date();
    var dow = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dow);
    return dayKey(d);
  }

  function studyRenderHist() {
    var box = document.getElementById('study-hist-list');
    var sum = document.getElementById('study-hist-sum');
    if (!box || !sum) return;
    box.innerHTML = '';
    var week = studyWeekStart();
    var mins = 0;
    var count = 0;
    studyLogs.forEach(function (l) {
      if (l.fecha >= week) {
        mins += l.minutos || 0;
        count++;
      }
    });
    sum.innerHTML = 'Esta semana: <b>' + mins + ' min</b> · ' + count + ' sesión' + (count === 1 ? '' : 'es');
    if (!studyLogs.length) {
      var empty = document.createElement('div');
      empty.className = 'study-note';
      empty.textContent = 'Todavía no registraste sesiones.';
      box.appendChild(empty);
      return;
    }
    studyLogs.forEach(function (l) {
      var row = document.createElement('div');
      row.className = 'study-hist-row';
      var left = document.createElement('div');
      var b = document.createElement('div');
      b.textContent = l.titulo;
      var sm = document.createElement('small');
      sm.textContent = (l.materia || '') + (l.nota ? ' · ' + l.nota : '');
      left.appendChild(b);
      left.appendChild(sm);
      var right = document.createElement('div');
      right.style.textAlign = 'right';
      right.innerHTML = '<div>' + studyFmtDate(l.fecha) + ' · ' + (l.minutos || 0) + ' min</div><small>' + studyResultLabel(l.resultado) + '</small>';
      row.appendChild(left);
      row.appendChild(right);
      box.appendChild(row);
    });
  }

  function bindStudy() {
    var card = document.getElementById('study-card');
    if (card) card.addEventListener('click', openStudy);
    var close = document.getElementById('study-close');
    if (close) close.addEventListener('click', studyClose);
    var startBtn = document.getElementById('study-start');
    if (startBtn) startBtn.addEventListener('click', studyStart);
    var otherBtn = document.getElementById('study-other');
    if (otherBtn) {
      otherBtn.addEventListener('click', function () {
        var cands = studyCandidates();
        if (!cands.length) {
          studyScreen('bank');
          return;
        }
        studyPickIndex++;
        studyRenderPick();
      });
    }
    var fichaBtn = document.getElementById('study-ficha-btn');
    if (fichaBtn) {
      fichaBtn.addEventListener('click', function () {
        if (studyTemaActual) studyOpenTema(studyTemaActual);
      });
    }
    var pauseBtn = document.getElementById('study-pause');
    if (pauseBtn) pauseBtn.addEventListener('click', studyTogglePause);
    var finishBtn = document.getElementById('study-finish');
    if (finishBtn) finishBtn.addEventListener('click', studyEnd);
    var saveBtn = document.getElementById('study-save');
    if (saveBtn) saveBtn.addEventListener('click', studySave);
    var chips = document.querySelectorAll('.study-chip');
    for (var i = 0; i < chips.length; i++) {
      (function (chip) {
        chip.addEventListener('click', function () {
          studyRes = chip.getAttribute('data-res');
          for (var j = 0; j < chips.length; j++) chips[j].classList.remove('on');
          chip.classList.add('on');
          var btn = document.getElementById('study-save');
          if (btn) btn.disabled = false;
        });
      })(chips[i]);
    }
    var durs = document.querySelectorAll('.study-dur');
    for (var d = 0; d < durs.length; d++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          studyDur = Number(btn.getAttribute('data-min')) || 20;
          try { localStorage.setItem('afull-study-min', String(studyDur)); } catch (e) {}
          studyRenderDur();
        });
      })(durs[d]);
    }
    var nHoy = document.getElementById('nav-hoy');
    if (nHoy) {
      nHoy.innerHTML = studyIcon('sun') + '<span>Hoy</span>';
      nHoy.addEventListener('click', function () {
        studyScreen('pick');
        studyRenderPick();
      });
    }
    var nTemas = document.getElementById('nav-temas');
    if (nTemas) {
      nTemas.innerHTML = studyIcon('book-open') + '<span>Temas</span>';
      nTemas.addEventListener('click', function () { studyScreen('bank'); });
    }
    var nHist = document.getElementById('nav-hist');
    if (nHist) {
      nHist.innerHTML = studyIcon('history') + '<span>Historial</span>';
      nHist.addEventListener('click', function () { studyScreen('hist'); });
    }
    var buscar = document.getElementById('tema-buscar');
    if (buscar) buscar.addEventListener('input', function () {
      studyQuery = buscar.value || '';
      studyRenderBank();
    });
    var nivelSel = document.getElementById('tema-nivel');
    if (nivelSel) nivelSel.addEventListener('change', function () {
      studyNivel = nivelSel.value || '';
      studyRenderBank();
    });
    var addBtn = document.getElementById('tema-add');
    if (addBtn) addBtn.addEventListener('click', studyAddTema);
    var volver = document.getElementById('tema-volver');
    if (volver) {
      volver.addEventListener('click', function () {
        studyScreen(studyPrevScreen === 'pick' ? 'pick' : 'bank');
        if (studyPrevScreen === 'pick') studyRenderPick();
      });
    }
    var guardar = document.getElementById('tema-guardar');
    if (guardar) guardar.addEventListener('click', studyTemaGuardar);
    var estudiar = document.getElementById('tema-estudiar');
    if (estudiar) {
      estudiar.addEventListener('click', function () {
        if (studyTemaActual) studyBegin(studyTemaActual);
      });
    }
    var linkEdit = document.getElementById('tema-link-edit');
    if (linkEdit) linkEdit.addEventListener('input', studyUpdateLinkOpen);
  }

  async function checkOta() {
    if (!NATIVE) return;
    try {
      var up = window.Capacitor.Plugins.CapacitorUpdater;
      if (!up) return;
      var cur = await up.current();
      var current = cur && cur.bundle ? cur.bundle.version : '';
      var res = await fetch(OTA_MANIFEST, { cache: 'no-store' });
      var latest = await res.json();
      if (!latest.url || !latest.version) return;
      if (!isNewer(latest.version, current)) return;

      var bundle = await up.download({
        url: latest.url,
        version: latest.version,
        checksum: latest.checksum
      });
      await up.set({ id: bundle.id });
    } catch (e) {
      console.warn('ota:', e);
    }
  }

  function hideSplash() {
    if (!NATIVE) return;
    var splash = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SplashScreen;
    if (!splash) return;
    var wait = Math.max(0, 1400 - (Date.now() - bootAt));
    setTimeout(function () {
      try { splash.hide({ fadeOutDuration: 400 }); } catch (e) {}
    }, wait);
  }

  var pendingUpdateUrl = null;

  async function renderVersion() {
    if (!NATIVE) return;
    try {
      var app = await window.Capacitor.Plugins.App.getInfo();
      var up = window.Capacitor.Plugins.CapacitorUpdater;
      var cur = up ? await up.current() : null;
      var ota = cur && cur.bundle ? cur.bundle.version : '';
      var txt = 'v' + app.version;
      if (ota && ota !== 'builtin') txt += ' · OTA ' + ota;
      var el = document.getElementById('app-version');
      if (el) el.textContent = txt;
    } catch (e) {}
  }

  async function checkAppUpdate() {
    if (!NATIVE) return;
    try {
      var info = await window.Capacitor.Plugins.App.getInfo();
      var res = await fetch(UPDATE_MANIFEST, { cache: 'no-store' });
      var latest = await res.json();
      var current = parseInt(info.build, 10) || 0;
      if (Number(latest.versionCode) > current && latest.apkUrl) {
        pendingUpdateUrl = latest.apkUrl;
        document.getElementById('update-text').textContent =
          (latest.versionName ? 'Versión ' + latest.versionName + ' disponible.' : 'Hay una versión nueva disponible.') +
          ' Necesitas actualizar para continuar.';
        document.getElementById('update-overlay').hidden = false;
        document.body.classList.add('update-blocked');
      }
    } catch (e) {
      console.warn('update:', e);
    }
  }

  function bytesToBase64(bytes) {
    var binary = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  async function downloadAndInstall() {
    var btn = document.getElementById('update-install');
    var progress = document.getElementById('update-progress');
    var fill = document.getElementById('update-progress-fill');
    var err = document.getElementById('update-error');

    err.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Descargando…';
    progress.hidden = false;
    fill.style.width = '0%';

    try {
      if (!pendingUpdateUrl) throw new Error('No hay URL de actualización');

      var res = await fetch(pendingUpdateUrl, { cache: 'no-store' });
      if (!res.ok) throw new Error('Error de descarga (' + res.status + ')');

      var total = Number(res.headers.get('content-length')) || 0;
      var chunks = [];
      var received = 0;
      var reader = res.body && res.body.getReader ? res.body.getReader() : null;

      if (reader) {
        while (true) {
          var step = await reader.read();
          if (step.done) break;
          chunks.push(step.value);
          received += step.value.length;
          if (total) {
            var pct = Math.min(100, Math.round((received / total) * 100));
            fill.style.width = pct + '%';
            btn.textContent = 'Descargando ' + pct + '%';
          }
        }
      } else {
        var buf = await res.arrayBuffer();
        chunks.push(new Uint8Array(buf));
        received = buf.byteLength;
        fill.style.width = '100%';
      }

      var size = 0;
      for (var i = 0; i < chunks.length; i++) size += chunks[i].length;
      var bytes = new Uint8Array(size);
      var off = 0;
      for (var j = 0; j < chunks.length; j++) {
        bytes.set(chunks[j], off);
        off += chunks[j].length;
      }

      btn.textContent = 'Guardando…';
      var Installer = window.Capacitor.Plugins.AppInstaller;
      if (!Installer) throw new Error('Actualizador no disponible');

      btn.textContent = 'Abriendo instalador…';
      await Installer.installBase64({
        data: bytesToBase64(bytes),
        filename: 'afull-update.apk'
      });
    } catch (e) {
      console.warn('update install:', e);
      progress.hidden = true;
      err.textContent = (e && e.message ? e.message : 'Error al actualizar') + '. Revisa internet o permite instalar apps desconocidas y reintenta.';
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Reintentar';
    }
  }

  async function agendaFor(day, date) {
    if (NATIVE && localStore) return localStore.getAgenda(day, date);
    var res = await api('GET', '/api/agenda?day=' + day + '&date=' + date);
    return res.items || [];
  }

  async function api(method, url, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var res = await fetch(url, opts);
    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error((data && data.error) || 'Error del servidor');
    return data;
  }

  /* Migra una sola vez los datos que quedaron en localStorage. */
  async function migrateLegacy() {
    if (NATIVE) return;
    if (state.habits.length || state.workouts.length) return;
    var raw = null;
    try { raw = localStorage.getItem(LEGACY_KEY); } catch (e) { return; }
    if (!raw) return;
    var legacy;
    try { legacy = JSON.parse(raw); } catch (e) { return; }
    if (!legacy || (!(legacy.habits || []).length && !(legacy.workouts || []).length)) return;
    try {
      await api('POST', '/api/import', legacy);
      try { localStorage.removeItem(LEGACY_KEY); } catch (e) {}
      state = await api('GET', '/api/state');
      toast('Datos migrados a la base de datos');
    } catch (e) {
      console.warn('migración fallida:', e);
    }
  }

  /* ---------- utilidades ---------- */
  function dayKey(d) {
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }
  function today() { return dayKey(new Date()); }

  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

  var toastTimer;
  function toast(msg) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 1800);
  }
  var main = document.querySelector('main');

  /* ---------- navegación ---------- */
  var navButtons = document.querySelectorAll('nav button');
  var navDot = document.querySelector('nav .nav-dot');
  var navEl = document.querySelector('nav');
  var navPaths = document.querySelectorAll('nav .nav-notch path');
  var navWaves = document.querySelectorAll('nav .nav-notch .wave');
  var waveTotal = 0;
  var navPos = 0;  // posición animada del notch y el círculo, en pestañas
  var navRaf = null;
  var NOTCH_R = 27;   // radio del hueco
  var NOTCH_F = 7;    // radio de las curvas de union
  var NAV_R = 26;     // radio de las esquinas de la barra
  var NAV_DUR = 460;  // duración del viaje del notch

  function easeOutBack(t) {
    var c1 = 1.5, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }

  function navMetrics() {
    return {
      w: navEl.clientWidth || window.innerWidth,
      h: navEl.clientHeight || 70,
      n: navButtons.length || 1
    };
  }

  /* Pinta la barra con el notch de radio R centrado en cx. */
  function paintNav(cx, R, f, m) {
    if (!navPaths.length) return;
    m = m || navMetrics();
    var w = m.w, h = m.h;
    var s = Math.sqrt(R * R + 2 * R * f);  // donde arranca la union en el borde
    var tx = R * s / (R + f);              // punto tangente sobre el notch
    var ty = R * f / (R + f);
    var fp = function (v) { return v.toFixed(2); };
    var r = NAV_R;
    var d = 'M' + fp(r) + ',0H' + fp(cx - s) +
      'A' + fp(f) + ',' + fp(f) + ' 0 0 1 ' + fp(cx - tx) + ',' + fp(ty) +
      'A' + fp(R) + ',' + fp(R) + ' 0 0 0 ' + fp(cx + tx) + ',' + fp(ty) +
      'A' + fp(f) + ',' + fp(f) + ' 0 0 1 ' + fp(cx + s) + ',0' +
      'H' + fp(w - r) +
      'A' + r + ',' + r + ' 0 0 1 ' + fp(w) + ',' + fp(r) +
      'V' + fp(h - r) +
      'A' + r + ',' + r + ' 0 0 1 ' + fp(w - r) + ',' + fp(h) +
      'H' + fp(r) +
      'A' + r + ',' + r + ' 0 0 1 0,' + fp(h - r) +
      'V' + fp(r) +
      'A' + r + ',' + r + ' 0 0 1 ' + fp(r) + ',0Z';
    navPaths.forEach(function (p) { p.setAttribute('d', d); });
  }

  /* Ola: una banda de luz recortada sobre el borde de la barra, centrada
     en el notch, que se va apagando al terminar el viaje. */
  /* Largo de borde desde el inicio del path hasta el fondo del hueco. */
  function notchLen(cx, R, f) {
    var s = Math.sqrt(R * R + 2 * R * f);
    var arcs = f * Math.acos(f / (R + f)) + R * (Math.PI / 2 - Math.atan(f / s));
    return (cx - s) - NAV_R + arcs;
  }

  function paintWave(cx, R, f, alpha) {
    if (!navWaves.length || !navPaths.length) return;
    if (!waveTotal) {
      try { waveTotal = navPaths[0].getTotalLength() || 0; } catch (e) { waveTotal = 0; }
    }
    if (!waveTotal) return;
    var mid = notchLen(cx, R, f);
    navWaves.forEach(function (el) {
      var band = el.classList.contains('wave-core') ? 118 : 260;
      el.style.strokeDasharray = band + ' ' + (waveTotal + band);
      el.style.strokeDashoffset = (-(mid - band / 2)) + 'px';
      el.style.opacity = alpha;
    });
  }

  function drawNav() {
    if (!navEl) return;
    var m = navMetrics();
    paintNav((navPos + 0.5) * (m.w / m.n), NOTCH_R, NOTCH_F, m);
    paintWave((navPos + 0.5) * (m.w / m.n), NOTCH_R, NOTCH_F, 0);
    if (navDot) {
      navDot.style.width = (100 / m.n) + '%';
      navDot.style.transform = 'translateX(' + (navPos * 100) + '%)';
    }
  }

  /* Viaje líquido: el hueco se abre al salir, el círculo se estira, y ambos
     frenan con un pequeño rebote al llegar. */
  function moveNotchTo(idx) {
    var from = navPos, to = idx;
    cancelAnimationFrame(navRaf);
    if (from === to || !navDot || !navPaths.length) {
      navPos = to;
      drawNav();
      return;
    }
    var m = navMetrics();
    var t0 = performance.now();
    navDot.classList.remove('moving');
    void navDot.offsetWidth;  // reinicia la animación de squash
    navDot.classList.add('moving');
    var step = function (now) {
      var p = Math.min(1, (now - t0) / NAV_DUR);
      var bulge = Math.sin(Math.PI * p) * 6;  // 0 → 6 → 0
      navPos = from + (to - from) * easeOutBack(p);
      navDot.style.transform = 'translateX(' + (navPos * 100) + '%)';
      var cx = (navPos + 0.5) * (m.w / m.n);
      paintNav(cx, NOTCH_R + bulge, NOTCH_F + bulge * 0.55, m);
      paintWave(cx, NOTCH_R + bulge, NOTCH_F + bulge * 0.55, Math.sin(Math.PI * p));
      if (p < 1) {
        navRaf = requestAnimationFrame(step);
      } else {
        navPos = to;
        drawNav();
        setTimeout(function () { navDot.classList.remove('moving'); }, 60);
      }
    };
    navRaf = requestAnimationFrame(step);
  }

  window.addEventListener('resize', function () { waveTotal = 0; drawNav(); });
  window.addEventListener('load', drawNav);
  drawNav();

  /* ---------- pantalla siempre activa (solo en la rutina) ---------- */
  var wakeLock = null;

  function wakeOn() {
    if (!navigator.wakeLock || wakeLock) return;
    try {
      navigator.wakeLock.request('screen').then(function (lock) {
        wakeLock = lock;
        lock.addEventListener('release', function () {
          if (wakeLock === lock) wakeLock = null;
        });
      }).catch(function () {});
    } catch (e) {}
  }

  function wakeOff() {
    if (!wakeLock) return;
    try {
      var lock = wakeLock;
      wakeLock = null;
      lock.release();
    } catch (e) {}
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && document.body.classList.contains('on-workout')) wakeOn();
  });

  function showView(name) {
    document.querySelectorAll('.view').forEach(function (v) {
      v.classList.toggle('active', v.id === 'view-' + name);
    });
    document.body.classList.toggle('on-gym', name === 'gym');
    document.body.classList.toggle('on-calendar', name === 'calendar');
    document.body.classList.toggle('on-workout', name === 'workout');
    if (name === 'workout') wakeOn(); else wakeOff();
    if (name === 'calendar') renderCalendar();
    if (name !== 'workout') { restStop(); stopExTimer(); closeGuide(); }
    var navName = name === 'workout' ? 'gym' : name;
    var idx = 0;
    navButtons.forEach(function (b, i) {
      var on = b.dataset.view === navName;
      b.classList.toggle('active', on);
      if (on) idx = i;
    });
    moveNotchTo(idx);
    main.scrollTop = 0;
  }
  navButtons.forEach(function (b) {
    b.addEventListener('click', function () { showView(b.dataset.view); });
  });

  /* ---------- agenda de hoy ---------- */
  var agenda = [];

  var THEMES = {
    morning: { rgb: '255, 176, 68', rgb2: '255, 111, 97' },
    afternoon: { rgb: '47, 155, 255', rgb2: '41, 196, 107' },
    night: { rgb: '167, 139, 250', rgb2: '99, 102, 241' }
  };

  var FRASES = [
    '15 minutos y listo, no seas webón 😤',
    'Hazlo por el perrito 🐶, él sí cumple',
    'Tu cama te espera… pero primero cumple',
    'No necesitas ganas, necesitas levantarte',
    'El sofá no se va a ir a ningún lado',
    'Dale, que el día no se hace solo',
    'Ponte las pilas, campeón 🏆',
    'Una actividad a la vez, sin llorar',
    'Si lo haces ahora, después descansas tranquilo',
    'Tu yo de mañana te lo va a agradecer',
    'No es por obligación, es por no seguir de flojo 😌',
    'Ya estás aquí. Eso ya cuenta.'
  ];
  var daysSinceJan1 = Math.floor((new Date() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
  var fraseIdx = daysSinceJan1 % FRASES.length;

  var EMOJIS = [
    [/levantarte/i, '⏰'],
    [/senati|estudiar|estudié|repasar|tarea|clase/i, '📚'],
    [/entren|ejercicio|gym/i, '💪'],
    [/perrit|paseo/i, '🐶'],
    [/dormir|descans/i, '😴'],
    [/ducha|aseo|asearte|lavarte/i, '🚿'],
    [/desayun|almuerz|merienda|cena|com[ií]|comida|comer/i, '🍽️'],
    [/trabajo|trabajar|traslado|llegada|salir/i, '💼'],
    [/prepar|mochila|ropa/i, '🎒'],
    [/tiempo libre|personal|desconectarte/i, '🎮']
  ];

  function emojiFor(title) {
    for (var i = 0; i < EMOJIS.length; i++) {
      if (EMOJIS[i][0].test(title)) return EMOJIS[i][1];
    }
    return '⚡';
  }

  var SALUDOS = {
    morning: [
      'Buenos días, <b>Eleazar</b>. Hoy se gana temprano',
      'Arriba, <b>Eleazar</b>. El día no se hace solo',
      'Buenos días, <b>Eleazar</b>. Un paso a la vez'
    ],
    afternoon: [
      '¿Cómo va todo, <b>Eleazar</b>? Sigue que falta poco',
      'Tarde, <b>Eleazar</b>. No aflojes ahora',
      'Ya comiste, ¿no? Dale, <b>Eleazar</b>'
    ],
    evening: [
      'Ya es tarde, <b>Eleazar</b>. ¿Y ese entreno?',
      'Último empujón, <b>Eleazar</b>. Luego a descansar',
      '<b>Eleazar</b>, el día todavía no termina'
    ],
    night: [
      '¿Trasnochando otra vez, <b>Eleazar</b>?',
      'A esta hora, <b>Eleazar</b>... mañana te vas a odiar',
      '<b>Eleazar</b>, a dormir. Mañana se verá'
    ]
  };

  var GREETING_ICON = { morning: '☀️', afternoon: '🌤️', evening: '🌙', night: '😴' };
  var GREETING_TINT = {
    morning: '255, 190, 80',
    afternoon: '80, 170, 255',
    evening: '190, 140, 255',
    night: '120, 130, 230'
  };

  function greetingKey(h) {
    return h >= 6 && h < 12 ? 'morning' : h >= 12 && h < 19 ? 'afternoon' : h >= 19 ? 'evening' : 'night';
  }

  function greetingFor(h) {
    var list = SALUDOS[greetingKey(h)];
    var idx = (daysSinceJan1 + Math.floor(h / 6)) % list.length;
    return list[idx];
  }

  function applyTheme() {
    var h = new Date().getHours();
    var t = h >= 6 && h < 12 ? THEMES.morning : h >= 12 && h < 19 ? THEMES.afternoon : THEMES.night;
    var panel = document.getElementById('take-panel');
    if (!panel) return;
    panel.style.setProperty('--accent-rgb', t.rgb);
    panel.style.setProperty('--accent2-rgb', t.rgb2);

    var key = greetingKey(h);
    var greetingEl = document.getElementById('greeting');
    var icon = document.getElementById('greeting-icon');
    var text = document.getElementById('greeting-text');
    if (!icon || !text) return;
    if (greetingEl) greetingEl.style.setProperty('--g-rgb', GREETING_TINT[key]);
    icon.textContent = GREETING_ICON[key];
    text.innerHTML = greetingFor(h);
  }

  function buildParticles() {
    var box = document.getElementById('take-particles');
    if (!box) return;
    box.innerHTML = '';
    for (var i = 0; i < 12; i++) {
      var p = document.createElement('span');
      var size = 2 + Math.random() * 4;
      p.className = 'particle';
      p.style.left = (5 + Math.random() * 90) + '%';
      p.style.width = size + 'px';
      p.style.height = size + 'px';
      p.style.animationDuration = (7 + Math.random() * 9).toFixed(1) + 's';
      p.style.animationDelay = (-Math.random() * 14).toFixed(1) + 's';
      p.style.opacity = (0.3 + Math.random() * 0.5).toFixed(2);
      box.appendChild(p);
    }
  }

  function minutesOfDay(hhmm) {
    var p = String(hhmm).split(':');
    return (+p[0] || 0) * 60 + (+p[1] || 0);
  }

  async function loadAgenda() {
    var d = new Date();
    var day = d.getDay() === 0 ? 7 : d.getDay();
    agenda = await agendaFor(day, today());
  }

  /* Actividad en curso, si no la próxima, si no la última del día. */
  function pickCurrent() {
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var i, item;
    for (i = 0; i < agenda.length; i++) {
      item = agenda[i];
      if (!item.end) continue;
      if (nowMin >= minutesOfDay(item.start) && nowMin < minutesOfDay(item.end)) {
        return { item: item, when: 'Ahora' };
      }
    }
    for (i = 0; i < agenda.length; i++) {
      if (minutesOfDay(agenda[i].start) > nowMin) return { item: agenda[i], when: 'Después' };
    }
    if (agenda.length) return { item: agenda[agenda.length - 1], when: 'Última' };
    return null;
  }

  function renderPet() {
    var card = document.getElementById('pet-card');
    var tag = document.getElementById('pet-tag');
    var text = document.getElementById('pet-text');
    var time = document.getElementById('pet-time');
    if (!card || !tag || !text || !time) return;
    var walk = null;
    for (var i = 0; i < agenda.length; i++) {
      if (/paseo|perrit/i.test(agenda[i].title)) { walk = agenda[i]; break; }
    }
    card.hidden = false;
    if (!walk) {
      card.classList.add('rest');
      tag.textContent = 'DESCANSO';
      text.textContent = 'Hoy descansa el peludo';
      time.textContent = '';
      return;
    }
    card.classList.remove('rest');
    tag.textContent = 'PASEO';
    text.textContent = 'Toca sacar al peludo';
    time.textContent = walk.start;
  }

  function renderTrain() {
    var card = document.getElementById('train-card');
    var tag = document.getElementById('train-tag');
    var text = document.getElementById('train-text');
    var time = document.getElementById('train-time');
    if (!card || !tag || !text || !time) return;
    var train = null;
    for (var i = 0; i < agenda.length; i++) {
      if (/entrenamiento|entrenar/i.test(agenda[i].title)) { train = agenda[i]; break; }
    }
    if (!train) {
      card.classList.add('rest');
      tag.textContent = 'DESCANSO';
      text.textContent = 'Hoy descansa el cuerpo';
      time.textContent = '';
      return;
    }
    card.classList.remove('rest');
    tag.textContent = 'ENTRENO';
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    text.textContent = minutesOfDay(train.start) >= nowMin ? 'Hoy toca entrenar' : 'Entreno de hoy';
    time.textContent = train.start;
  }

  function relLabel(min) {
    if (min < 60) return 'en ' + min + ' min';
    var h = Math.floor(min / 60);
    var m = min % 60;
    return 'en ' + h + ' h' + (m ? ' ' + m + ' min' : '');
  }

  function renderNext() {
    var list = document.getElementById('next-list');
    var countEl = document.getElementById('next-count');
    if (!list) return;
    list.innerHTML = '';

    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var shown = 0;

    for (var i = 0; i < agenda.length && shown < 12; i++) {
      var item = agenda[i];
      var start = minutesOfDay(item.start);
      if (start <= nowMin) continue;

      var row = document.createElement('div');
      row.className = 'next-row' + (shown === 0 ? ' first' : '');

      var t = document.createElement('span');
      t.className = 'next-time';
      t.textContent = item.start;

      var emoji = document.createElement('span');
      emoji.className = 'next-emoji';
      emoji.textContent = emojiFor(item.title);

      var n = document.createElement('span');
      n.className = 'next-title';
      n.textContent = item.title;

      var rel = document.createElement('span');
      rel.className = 'next-rel';
      rel.textContent = relLabel(start - nowMin);

      row.appendChild(t);
      row.appendChild(emoji);
      row.appendChild(n);
      row.appendChild(rel);
      list.appendChild(row);
      shown++;
    }

    if (countEl) countEl.textContent = shown + (shown === 1 ? ' pendiente' : ' pendientes');

    if (!shown) {
      var empty = document.createElement('div');
      empty.className = 'next-empty';
      empty.textContent = 'Nada más por hoy 😌';
      list.appendChild(empty);
    }
  }

  function trainingOf(items) {
    for (var i = 0; i < items.length; i++) {
      if (/entrenamiento|entrenar/i.test(items[i].title)) return items[i];
    }
    return null;
  }

  /* ejercicios que se repiten en varias rutinas */
  var EX = {
    jumping: {
      name: 'Jumping jacks', unit: 's', base: 45, step: 5, max: 60, img: 'jumping-jacks.jpg', pos: '52% 40%',
      que: 'Todo el cuerpo y el corazón. Sirve para calentar y subir el ritmo.',
      ponte: 'De pie, pies juntos y brazos abajo a los lados.',
      pasos: ['Salta abriendo las piernas y subiendo los brazos.', 'Salta otra vez para juntar pies y brazos.', 'Mantén un ritmo constante.', 'Aterriza suave, con las rodillas un poco dobladas.'],
      respira: 'Respira al ritmo del salto, sin aguantar el aire.',
      errores: ['Caer duro con las piernas rectas.', 'Encoger los hombros.'],
      facil: 'Sin salto: abre un pie y luego el otro mientras subes los brazos.'
    },
    rodillas: {
      name: 'Rodillas altas', unit: 's', base: 45, step: 5, max: 60,
      que: 'Piernas y corazón (cardio).',
      ponte: 'De pie, espalda recta y brazos doblados como si corrieras.',
      pasos: ['Sube una rodilla a la altura de la cadera.', 'Bájala y sube la otra.', 'Mantén un ritmo rápido pero controlado.', 'Apoya la punta del pie, no el talón.'],
      respira: 'Respira rápido y constante.',
      errores: ['Inclinarte hacia atrás.', 'Golpear el suelo con fuerza.'],
      facil: 'Camina rápido en el sitio subiendo las rodillas.'
    },
    sentadillaSalto: {
      name: 'Sentadilla con salto', unit: 's', base: 20, step: 5, max: 60,
      que: 'Piernas y corazón. Trabaja la potencia.',
      ponte: 'De pie, pies al ancho de los hombros.',
      pasos: ['Baja en sentadilla.', 'Salta hacia arriba lo más alto que puedas.', 'Cae suave, con las rodillas dobladas.', 'Vuelve a bajar sin parar.'],
      respira: 'Suelta el aire al saltar.',
      errores: ['Caer con las piernas rectas.', 'Que las rodillas se junten al aterrizar.'],
      facil: 'Sin salto: levántate rápido de una silla.'
    },
    flexiones: {
      name: 'Flexiones', unit: 'reps', base: 5, step: 1, max: 20,
      que: 'Pecho, hombros y la parte de atrás de los brazos (tríceps).',
      ponte: 'Boca abajo. Manos en el suelo a la altura del pecho, un poco más anchas que los hombros. Estira las piernas y apoya las puntas de los pies.',
      pasos: ['Aprieta el abdomen y mantén el cuerpo recto, como una tabla.', 'Baja el pecho doblando los codos, cerca del cuerpo.', 'Cuando el pecho quede a un puño del suelo, empuja para subir.', 'Repite sin dejar caer la cadera.'],
      respira: 'Toma aire al bajar. Suelta el aire al empujar hacia arriba.',
      errores: ['Dejar caer la cadera o levantar el trasero.', 'Abrir mucho los codos hacia los lados.'],
      facil: 'Apoya las rodillas en el suelo o pon las manos en una mesa.'
    },
    climbers: {
      name: 'Mountain climbers', unit: 's', base: 45, step: 5, max: 60,
      que: 'Abdomen y cardio.',
      ponte: 'Plancha alta: manos bajo los hombros y cuerpo recto.',
      pasos: ['Lleva una rodilla al pecho.', 'Vuelve y lleva la otra.', 'Alterna rápido.', 'Mantén la cadera baja.'],
      respira: 'Respira rápido y constante.',
      errores: ['Subir el trasero.', 'Perder la línea del cuerpo.'],
      facil: 'Hazlo lento o apoya las manos en una silla.'
    },
    burpees: {
      name: 'Burpees', unit: 'reps', base: 5, step: 1, max: 12,
      que: 'Todo el cuerpo y el corazón.',
      ponte: 'De pie, pies al ancho de los hombros.',
      pasos: ['Agáchate y apoya las manos en el suelo.', 'Lleva los pies atrás a plancha.', 'Trae los pies de vuelta a la agachada.', 'Levántate y salta.'],
      respira: 'Respira al ritmo del movimiento, sin aguantar.',
      errores: ['Hundir la espalda en plancha.', 'Aterrizar rígido.'],
      facil: 'Hazlo sin salto y lleva los pies atrás caminando.'
    }
  };

  var ROUTINES = {
    1: { focus: 'Pecho y tríceps', exercises: [
      { name: 'Flexiones normales', unit: 'reps', base: 8, step: 1, max: 12, desde: '2026-12-21',
        que: 'Pecho, hombros y tríceps.',
        ponte: 'Boca abajo, manos en el suelo a la altura del pecho y un poco más anchas que los hombros. Piernas estiradas, punta de los pies apoyada.',
        pasos: ['Aprieta el abdomen y mantén el cuerpo recto como una tabla.', 'Baja el pecho doblando los codos cerca del cuerpo.', 'Empuja para volver arriba sin dejar caer la cadera.', 'Repite con control, sin prisa.'],
        respira: 'Toma aire al bajar. Suelta el aire al empujar hacia arriba.',
        errores: ['Dejar caer la cadera o levantar el trasero.', 'Abrir mucho los codos hacia los lados.'],
        facil: 'Apoya las rodillas en el suelo o usa una mesa más alta.' },
      { name: 'Flexiones inclinadas', unit: 'reps', base: 8, step: 1, max: 12, desde: '2026-12-21',
        que: 'Pecho y tríceps, con menos peso del cuerpo.',
        ponte: 'Apoya las manos en el borde de una mesa, una cama o una pared. Da un paso atrás y deja el cuerpo recto.',
        pasos: ['Manos un poco más anchas que los hombros.', 'Baja el pecho hacia el apoyo doblando los codos.', 'Empuja para volver arriba.', 'Mantén el cuerpo en línea todo el tiempo.'],
        respira: 'Toma aire al bajar. Suelta el aire al empujar.',
        errores: ['Doblar la cadera como si te sentaras.', 'Bajar solo la cabeza y no el pecho.'],
        facil: 'Usa un apoyo más alto. La pared es la versión más fácil.' },
      { name: 'Fondos en silla', unit: 'reps', base: 8, step: 1, max: 12, desde: '2026-12-21',
        que: 'Tríceps y hombros.',
        ponte: 'Siéntate al borde de una silla firme. Manos al lado de la cadera, agarrando el borde. Desliza el trasero hacia afuera.',
        pasos: ['Estira los brazos para sostener tu peso.', 'Baja el cuerpo doblando los codos hacia atrás.', 'Baja solo hasta donde no sientas dolor.', 'Empuja con las manos para volver a subir.'],
        respira: 'Toma aire al bajar. Suelta el aire al empujar.',
        errores: ['Encoger los hombros hacia las orejas.', 'Separar la espalda de la silla hacia adelante.'],
        facil: 'Dobla más las piernas y no bajes tanto.' },
      { name: 'Extensión de tríceps contra la pared', unit: 'reps', base: 10, step: 1, max: 15, desde: '2026-12-21',
        que: 'Tríceps (la parte de atrás del brazo).',
        ponte: 'De pie frente a la pared, a un paso. Apoya las manos en la pared a la altura de los hombros, con los brazos estirados.',
        pasos: ['Dobla los codos y acerca el cuerpo hacia la pared.', 'Los codos van pegados al cuerpo y apuntan hacia abajo.', 'Baja hasta donde controles.', 'Empuja con las manos para volver a estirar los brazos.'],
        respira: 'Toma aire al bajar. Suelta el aire al empujar.',
        errores: ['Abrir los codos hacia los lados.', 'Arquear la espalda baja.'],
        facil: 'Da un paso más cerca de la pared para cargar menos peso.' }
    ] },
    2: { focus: 'Espalda y bíceps', exercises: [
      { name: 'Superman', unit: 'reps', base: 8, step: 1, max: 20,
        que: 'Espalda y glúteos.',
        ponte: 'Boca abajo en el suelo. Brazos estirados al frente y piernas estiradas.',
        pasos: ['Levanta a la vez los brazos y las piernas.', 'Mira al suelo para no forzar el cuello.', 'Aprieta la espalda y los glúteos arriba.', 'Baja despacio.'],
        respira: 'Suelta el aire al subir. Toma aire al bajar.',
        errores: ['Levantar la cabeza y el cuello.', 'Hacerlo muy rápido.'],
        facil: 'Levanta solo los brazos, o solo las piernas.' },
      { name: 'Remo con mochila o botellas', unit: 'reps', base: 8, step: 1, max: 20,
        que: 'Espalda y bíceps.',
        ponte: 'Toma una mochila o dos botellas. Inclina el tronco un poco hacia adelante, con la espalda recta y las rodillas suaves.',
        pasos: ['Deja los brazos colgando hacia el suelo.', 'Tira de los codos hacia atrás, pegados al cuerpo.', 'Aprieta los omóplatos como si juntaras los hombros por detrás.', 'Baja despacio.'],
        respira: 'Suelta el aire al tirar. Toma aire al bajar.',
        errores: ['Doblar la espalda como joroba.', 'Usar impulso con la cadera.'],
        facil: 'Usa menos peso y hazlo sentado en una silla.' },
      { name: 'Bird-dog', unit: 'reps', base: 8, step: 1, max: 20,
        que: 'Espalda, abdomen y equilibrio.',
        ponte: 'En cuatro apoyos: rodillas y manos en el suelo. Manos bajo los hombros y rodillas bajo la cadera.',
        pasos: ['Estira un brazo al frente y la pierna contraria atrás.', 'Mantén la espalda plana, como una mesa.', 'Aguanta 2 segundos.', 'Vuelve y cambia de lado.'],
        respira: 'Respira normal durante todo el movimiento.',
        errores: ['Girar la cadera hacia un lado.', 'Subir la pierna demasiado y arquear la espalda.'],
        facil: 'Haz solo el brazo y luego solo la pierna.' },
      { name: 'Reverse snow angels', unit: 'reps', base: 10, step: 1, max: 25,
        que: 'Espalda alta y hombros.',
        ponte: 'Boca abajo, brazos estirados al frente y palmas hacia el suelo.',
        pasos: ['Desliza los brazos hacia los lados, como abriendo un ángel.', 'Sigue hasta llevarlos cerca de la cadera.', 'Mantén los brazos un poco levantados del suelo.', 'Vuelve al frente despacio.'],
        respira: 'Respira normal, sin aguantar el aire.',
        errores: ['Despegar mucho el pecho del suelo.', 'Hacerlo rápido y sin control.'],
        facil: 'Haz un recorrido más corto, sin llegar tan abajo.' },
      EX.rodillas
    ] },
    3: { focus: 'Piernas y glúteos', exercises: [
      { name: 'Sentadilla a silla', unit: 'reps', base: 10, step: 1, max: 25,
        que: 'Piernas y glúteos.',
        ponte: 'De pie delante de una silla. Pies al ancho de los hombros y brazos al frente.',
        pasos: ['Lleva la cadera hacia atrás, como si fueras a sentarte.', 'Baja hasta tocar apenas la silla.', 'Empuja con los talones para levantarte.', 'Mantén el pecho arriba.'],
        respira: 'Toma aire al bajar. Suelta el aire al subir.',
        errores: ['Que las rodillas se metan hacia adentro.', 'Levantar los talones del suelo.'],
        facil: 'Usa una silla más alta o ayúdate con las manos.' },
      { name: 'Zancadas', unit: 'reps', base: 8, step: 1, max: 20,
        que: 'Piernas y glúteos, una pierna a la vez.',
        ponte: 'De pie, da un paso largo al frente. Mantén el tronco recto.',
        pasos: ['Baja la rodilla de atrás hacia el suelo.', 'La rodilla de adelante queda sobre el pie.', 'Empuja con la pierna de adelante para volver.', 'Cambia de pierna.'],
        respira: 'Toma aire al bajar. Suelta el aire al subir.',
        errores: ['Que la rodilla de adelante pase mucho la punta del pie.', 'Inclinarte hacia adelante.'],
        facil: 'Apóyate en una pared o silla y baja menos.' },
      { name: 'Puente de glúteo', unit: 'reps', base: 12, step: 1, max: 25,
        que: 'Glúteos y parte baja de la espalda.',
        ponte: 'Boca arriba, rodillas dobladas, pies apoyados al ancho de la cadera y brazos a los lados.',
        pasos: ['Aprieta los glúteos y sube la cadera.', 'El cuerpo queda en línea de hombros a rodillas.', 'Aguanta 1 segundo arriba.', 'Baja despacio sin soltar del todo.'],
        respira: 'Suelta el aire al subir. Toma aire al bajar.',
        errores: ['Arquear la espalda en vez de apretar los glúteos.', 'Subir demasiado alto.'],
        facil: 'Sube menos y hazlo más lento.' },
      { name: 'Elevación de talones', unit: 'reps', base: 12, step: 1, max: 30,
        que: 'Pantorrillas y tobillos.',
        ponte: 'De pie, pies al ancho de la cadera. Apóyate en una pared si hace falta.',
        pasos: ['Sube los talones hasta quedar de puntillas.', 'Aprieta arriba 1 segundo.', 'Baja despacio.', 'Mantén el cuerpo recto.'],
        respira: 'Respira normal, sin aguantar.',
        errores: ['Botar o hacerlo con rebote.', 'Inclinarte hacia adelante.'],
        facil: 'Hazlo sentado, con las manos en las rodillas.' },
      EX.sentadillaSalto
    ] },
    4: { focus: 'Hombros y core', exercises: [
      { name: 'Pike push-up', unit: 'reps', base: 5, step: 1, max: 15, img: 'pike-push-up.jpg', pos: '45% 40%',
        que: 'Hombros y tríceps.',
        ponte: 'Desde plancha alta, camina con los pies hacia las manos. La cadera sube y formas una V.',
        pasos: ['Mantén las piernas casi rectas.', 'Baja la cabeza entre las manos doblando los codos.', 'Empuja para volver arriba.', 'Mantén siempre la cadera arriba.'],
        respira: 'Toma aire al bajar. Suelta el aire al empujar.',
        errores: ['Bajar la cadera y quedar en plancha normal.', 'Abrir los codos del todo.'],
        facil: 'Pon las manos en una silla alta y baja menos.' },
      { name: 'Elevaciones laterales con botellas', unit: 'reps', base: 10, step: 1, max: 20, img: 'elevaciones-laterales.jpg', pos: '50% 40%',
        que: 'Hombros, la parte de afuera.',
        ponte: 'De pie, una botella en cada mano. Brazos a los lados y codos un poco doblados.',
        pasos: ['Sube los brazos hacia los lados.', 'Llega hasta la altura de los hombros, no más.', 'Baja despacio.', 'Mantén el cuello relajado.'],
        respira: 'Suelta el aire al subir.',
        errores: ['Encoger los hombros hacia las orejas.', 'Subir con impulso del cuerpo.'],
        facil: 'Usa botellas con menos agua o sube solo hasta la mitad.' },
      { name: 'Plancha lateral', unit: 's', base: 15, step: 5, max: 45, img: 'plancha-lateral.jpg', pos: '26% 100%', zoom: 175,
        que: 'Abdomen de lado y cadera.',
        ponte: 'De lado, apóyate en un antebrazo con el codo debajo del hombro. Un pie sobre el otro.',
        pasos: ['Sube la cadera hasta formar una línea recta.', 'Aprieta el abdomen.', 'Mantén sin dejar caer la cadera.', 'Cambia de lado.'],
        respira: 'Respira normal y corto.',
        errores: ['Dejar caer la cadera.', 'Adelantar el hombro de apoyo.'],
        facil: 'Apoya la rodilla de abajo en el suelo.' },
      { name: 'Dead bug', unit: 'reps', base: 8, step: 1, max: 20, img: 'dead-bug.jpg', pos: '42% 40%',
        que: 'Abdomen profundo y coordinación.',
        ponte: 'Boca arriba, brazos apuntando al techo y rodillas dobladas en el aire, formando 90 grados.',
        pasos: ['Baja un brazo por encima de la cabeza.', 'A la vez, estira la pierna contraria sin tocar el suelo.', 'Vuelve al centro.', 'Cambia de brazo y pierna.'],
        respira: 'Suelta el aire al estirar.',
        errores: ['Arquear la espalda baja.', 'Hacerlo rápido.'],
        facil: 'Mueve solo los brazos, o solo las piernas.' },
      EX.jumping
    ] },
    5: { focus: 'Full body', exercises: [
      { name: 'Burpees sin flexión', unit: 'reps', base: 5, step: 1, max: 12,
        que: 'Todo el cuerpo y el corazón.',
        ponte: 'De pie, pies al ancho de los hombros.',
        pasos: ['Agáchate y apoya las manos en el suelo.', 'Lleva los pies atrás a plancha.', 'Trae los pies de vuelta a la agachada.', 'Levántate y salta.'],
        respira: 'Respira al ritmo del movimiento, sin aguantar.',
        errores: ['Hundir la espalda en plancha.', 'Aterrizar rígido.'],
        facil: 'Hazlo sin salto y lleva los pies atrás caminando.' },
      EX.sentadillaSalto,
      EX.flexiones,
      EX.climbers,
      EX.jumping
    ] },
    6: { focus: 'Cardio', exercises: [
      EX.jumping,
      EX.rodillas,
      EX.jumping,
      EX.climbers,
      EX.burpees
    ] }
  };

  function trainingEnabled(train) {
    if (!train) return false;
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var start = minutesOfDay(train.start);
    var end = train.end ? minutesOfDay(train.end) : start + 60;
    if (nowMin >= start && nowMin < end) return true;
    var pick = pickCurrent();
    return !!(pick && pick.item && pick.item.id === train.id);
  }

  var workoutCache = null; // fecha -> estado, solo en el APK

  function workoutStateKey() { return 'afull-workout-' + today(); }

  function workoutLogGet(dateKey) {
    if (NATIVE && workoutCache) return workoutCache[dateKey] || {};
    try { return JSON.parse(localStorage.getItem('afull-workout-' + dateKey) || '{}'); } catch (e) { return {}; }
  }

  function workoutLogEach(cb) {
    var i, k, dateKey, st;
    if (NATIVE && workoutCache) {
      for (k in workoutCache) {
        if (Object.prototype.hasOwnProperty.call(workoutCache, k)) cb(k, workoutCache[k]);
      }
      return;
    }
    for (i = 0; i < localStorage.length; i++) {
      k = localStorage.key(i);
      if (!k || k.indexOf('afull-workout-') !== 0) continue;
      dateKey = k.slice('afull-workout-'.length);
      try { st = JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { continue; }
      cb(dateKey, st);
    }
  }

  function loadWorkoutState() { return workoutLogGet(today()); }

  function saveWorkoutState(state) {
    var dateKey = today();
    if (NATIVE && workoutCache) workoutCache[dateKey] = state;
    if (NATIVE && localStore && localStore.setWorkoutLog) {
      localStore.setWorkoutLog(dateKey, state).catch(function () {});
    }
    try { localStorage.setItem(workoutStateKey(), JSON.stringify(state)); } catch (e) {}
  }

  async function hydrateWorkoutLogs() {
    if (!(NATIVE && localStore && localStore.getWorkoutLogs)) return;
    try {
      workoutCache = await localStore.getWorkoutLogs();
    } catch (e) {
      workoutCache = null;
      console.warn('workout logs:', e);
      return;
    }
    // Pasa a SQLite lo que solo exista en localStorage (una vez).
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k.indexOf('afull-workout-') !== 0) continue;
      var dateKey = k.slice('afull-workout-'.length);
      if (workoutCache[dateKey]) continue;
      try {
        var st = JSON.parse(localStorage.getItem(k) || '{}');
        workoutCache[dateKey] = st;
        if (localStore.setWorkoutLog) {
          localStore.setWorkoutLog(dateKey, st).catch(function () {});
        }
      } catch (e) {}
    }
  }

  function totalDone(state) {
    var n = 0;
    for (var k in state) {
      if (state[k]) n++;
    }
    return n;
  }

  function exDone(state, idx) {
    for (var s = 1; s <= 3; s++) {
      if (!state[idx + '-' + s]) return false;
    }
    return true;
  }

  function updateWorkoutProgress() {
    var state = loadWorkoutState();
    var doneEl = document.getElementById('wk-done');
    if (doneEl) doneEl.textContent = totalDone(state) + ' / ' + workoutSets() + ' series';
    var segs = document.getElementById('wk-segs');
    var routine = workoutRoutine();
    if (segs && routine) {
      for (var i = 0; i < routine.exercises.length; i++) {
        var el = segs.children[i];
        if (!el) continue;
        el.className = 'wk-seg'
          + (exDone(state, i) ? ' done' : '')
          + (i === workoutIdx ? ' active' : '');
      }
    }
  }

  function completedSessionsFor(idx, desde) {
    var count = 0;
    workoutLogEach(function (dateKey, st) {
      if (dateKey === today()) return;
      if (desde && dateKey < desde) return;
      if (st[idx + '-1'] && st[idx + '-2'] && st[idx + '-3']) count++;
    });
    return count;
  }

  function repsFor(ex, idx) {
    return Math.min(ex.max, ex.base + completedSessionsFor(idx, ex.desde) * ex.step);
  }

  function fmtTime(sec) {
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function setLabel(ex, idx) {
    var n = repsFor(ex, idx);
    return ex.unit === 's' ? fmtTime(n) : n + ' reps';
  }

  function workoutRoutine() {
    var d = new Date();
    var day = d.getDay() === 0 ? 7 : d.getDay();
    return ROUTINES[day] || null;
  }

  function routineSets(day) {
    var r = ROUTINES[day];
    return r ? r.exercises.length * 3 : 15;
  }

  function workoutSets() {
    var r = workoutRoutine();
    return r ? r.exercises.length * 3 : 15;
  }

  function workoutDayOf(dateKey) {
    var p = String(dateKey).split('-');
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    var day = d.getDay();
    return day === 0 ? 7 : day;
  }

  var restId = null;
  var restLeft = 0;
  var workoutIdx = 0;
  var exTimerId = null;
  var exTimerKey = null;
  var heroFront = 'a';
  var prevReady = false;
  var pendingMark = null;
  var swapTimer = null;
  var restHideTimer = null;
  var restDelayTimer = null;

  function setHero(img, pos, zoom) {
    var a = document.getElementById('wk-hero-a');
    var b = document.getElementById('wk-hero-b');
    if (!a || !b) return;
    var front = heroFront === 'a' ? a : b;
    var back = heroFront === 'a' ? b : a;
    if (!img) {
      front.classList.remove('on');
      back.classList.remove('on');
      front.style.backgroundImage = '';
      back.style.backgroundImage = '';
      return;
    }
    back.style.backgroundImage = 'url("img/ejercicios/' + img + '")';
    back.style.backgroundPosition = pos || '';
    back.style.backgroundSize = zoom ? 'auto ' + zoom + '%' : '';
    void back.offsetWidth;
    back.classList.add('on');
    front.classList.remove('on');
    heroFront = heroFront === 'a' ? 'b' : 'a';
  }

  function playWave() {
    var wave = document.getElementById('wk-wave');
    if (!wave || !window.anime) return;
    var drops = wave.querySelectorAll('.wk-drop');
    wave.style.opacity = 1;
    anime.remove(wave);
    anime.remove(drops);
    anime({
      targets: wave,
      translateX: ['-130%', '130%'],
      scaleX: [0.85, 1.1, 0.92],
      duration: 540,
      easing: 'easeInOutQuart',
      complete: function () { wave.style.opacity = 0; }
    });
    anime({
      targets: drops,
      translateY: [0, 90],
      scale: [0.4, 1, 0.6],
      opacity: [0, 1, 0],
      delay: anime.stagger(90, { start: 120 }),
      duration: 640,
      easing: 'easeOutQuad'
    });
  }

  function animateMarkedRow(list, info) {
    var row = list.children[info.s - 1];
    if (!row) return;
    if (!window.anime) return;

    if (info.undo) {
      anime({ targets: row, opacity: [0.55, 1], duration: 180, easing: 'easeOutQuad' });
      return;
    }

    var main = row.querySelector('.wk-set-main');
    if (main) {
      var liquid = document.createElement('span');
      liquid.className = 'wk-set-liquid';
      main.appendChild(liquid);
      anime({
        targets: liquid,
        scaleY: [0, 1],
        opacity: [{ value: 0.95, duration: 120 }, { value: 0, duration: 320, delay: 140 }],
        duration: 460,
        easing: 'easeOutQuad',
        complete: function () {
          if (liquid.parentNode) liquid.parentNode.removeChild(liquid);
        }
      });
    }

    anime({
      targets: row,
      scale: [1, 0.985, 1.012, 1],
      duration: 320,
      easing: 'easeOutQuad'
    });

    var mark = row.querySelector('.wk-set-mark');
    if (mark) {
      anime({
        targets: mark,
        scale: [0.35, 1.18, 1],
        opacity: [0, 1],
        duration: 360,
        easing: 'easeOutBack'
      });
    }

    var nextRow = list.children[info.s];
    if (nextRow) {
      var nextMain = nextRow.querySelector('.wk-set-main');
      if (nextMain) {
        var sheen = document.createElement('span');
        sheen.className = 'wk-set-sheen';
        nextMain.appendChild(sheen);
        anime({
          targets: sheen,
          translateX: ['-160%', '160%'],
          opacity: [0.9, 0],
          duration: 480,
          easing: 'easeOutQuad',
          complete: function () {
            if (sheen.parentNode) sheen.parentNode.removeChild(sheen);
          }
        });
      }
    }
  }

  var restTotal = 60;
  var restLong = false;

  function restRender() {
    var el = document.getElementById('rest-timer');
    var count = document.getElementById('rest-count');
    var bar = document.getElementById('rest-bar-fill');
    if (!el || !count || !bar) return;
    var m = Math.floor(restLeft / 60);
    var s = restLeft % 60;
    count.textContent = m + ':' + (s < 10 ? '0' : '') + s;
    bar.style.width = Math.max(0, Math.min(100, (restLeft / restTotal) * 100)) + '%';
  }

  function restStop() {
    if (restId) clearInterval(restId);
    restId = null;
    if (restHideTimer) { clearTimeout(restHideTimer); restHideTimer = null; }
    if (restDelayTimer) { clearTimeout(restDelayTimer); restDelayTimer = null; }
    restLeft = 0;
    restLong = false;
    var el = document.getElementById('rest-timer');
    if (el) { el.hidden = true; el.classList.remove('long', 'enter'); }
    var wave = document.getElementById('rest-wave');
    if (wave) { wave.style.opacity = 0; wave.style.transform = 'scale(0)'; }
    var count = document.getElementById('rest-count');
    if (count) count.classList.remove('tick', 'last10');
  }

  function restTick() {
    var count = document.getElementById('rest-count');
    if (!count) return;
    count.classList.remove('tick');
    void count.offsetWidth;
    count.classList.add('tick');
  }

  function restDismiss() {
    var el = document.getElementById('rest-timer');
    if (!el || el.hidden) return;
    if (restHideTimer) return;
    if (restId) { clearInterval(restId); restId = null; }
    restLeft = 0;
    var wave = document.getElementById('rest-wave');
    if (window.anime && wave) {
      anime.remove(wave);
      anime({
        targets: wave,
        scale: [0, 42],
        opacity: [0.95, 0],
        duration: 520,
        easing: 'easeOutQuad'
      });
    }
    restHideTimer = setTimeout(function () {
      restHideTimer = null;
      restStop();
    }, 460);
  }

  function renderRestNext() {
    var routine = workoutRoutine();
    if (!routine) return;
    var ex = routine.exercises[workoutIdx];
    if (!ex) return;
    var state = loadWorkoutState();

    document.getElementById('rest-step').textContent = (workoutIdx + 1) + ' / ' + routine.exercises.length;
    document.getElementById('rest-name').textContent = ex.name;
    document.getElementById('rest-meta').textContent = '3 × ' + setLabel(ex, workoutIdx);

    var thumb = document.getElementById('rest-thumb');
    if (ex.img) {
      thumb.style.backgroundImage = 'url("img/ejercicios/' + ex.img + '")';
      thumb.style.backgroundPosition = ex.pos || '';
      thumb.textContent = '';
    } else {
      thumb.style.backgroundImage = '';
      thumb.textContent = '💪';
    }

    var segs = document.getElementById('rest-segs');
    segs.innerHTML = '';
    routine.exercises.forEach(function (e, i) {
      var seg = document.createElement('span');
      seg.className = 'wk-rest-seg'
        + (exDone(state, i) ? ' done' : '')
        + (i === workoutIdx ? ' next' : '');
      segs.appendChild(seg);
    });
  }

  function startRest(seconds, long) {
    var el = document.getElementById('rest-timer');
    if (!el) return;
    if (restId) clearInterval(restId);
    if (restHideTimer) { clearTimeout(restHideTimer); restHideTimer = null; }
    restTotal = seconds || 60;
    restLeft = restTotal;
    restLong = !!long;
    el.classList.toggle('long', restLong);
    if (restLong) renderRestNext();
    el.classList.remove('enter');
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('enter');
    restRender();

    var count = document.getElementById('rest-count');
    if (count) count.classList.remove('tick', 'last10');
    if (window.anime) {
      anime.remove('#rest-count');
      anime({
        targets: '#rest-count',
        scale: [0.9, 1],
        opacity: [0.2, 1],
        duration: 300,
        easing: 'easeOutBack'
      });
      if (restLong) {
        anime({
          targets: '#rest-next-card',
          translateY: [18, 0],
          opacity: [0, 1],
          delay: 120,
          duration: 340,
          easing: 'easeOutQuint'
        });
        anime({
          targets: '#rest-segs .wk-rest-seg',
          scaleX: [0, 1],
          delay: anime.stagger(50, { start: 180 }),
          duration: 280,
          easing: 'easeOutQuad',
          transformOrigin: 'left center'
        });
      }
    }

    restId = setInterval(function () {
      restLeft--;
      if (restLeft <= 0) {
        restDismiss();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        return;
      }
      var c = document.getElementById('rest-count');
      if (restLeft <= 10) {
        if (c) c.classList.add('last10');
        if (restLeft === 10 && navigator.vibrate) navigator.vibrate(120);
      } else {
        restTick();
      }
      restRender();
    }, 1000);
  }

  function stopExTimer() {
    if (exTimerId) clearInterval(exTimerId);
    exTimerId = null;
    exTimerKey = null;
  }

  function workoutDoneOn(dateKey) {
    var st = workoutLogGet(dateKey);
    var n = 0;
    for (var k in st) if (st[k]) n++;
    return n >= routineSets(workoutDayOf(dateKey));
  }

  function shiftDate(d, days) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  }

  function renderStreak() {
    var daysEl = document.getElementById('streak-days');
    var countEl = document.getElementById('streak-count');
    if (!daysEl || !countEl) return;

    var labels = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
    var todayDate = new Date();
    var todayKey = dayKey(todayDate);
    var mondayOffset = (todayDate.getDay() + 6) % 7;
    var monday = shiftDate(todayDate, -mondayOffset);
    daysEl.innerHTML = '';

    for (var i = 0; i < 7; i++) {
      var d = shiftDate(monday, i);
      var key = dayKey(d);
      var isFuture = key > todayKey;
      var dow = d.getDay();
      var done = !isFuture && workoutDoneOn(key);
      var rest = dow === 0;
      var cell = document.createElement('div');
      cell.className = 'streak-day'
        + (done ? ' done' : '')
        + (rest ? ' rest' : '')
        + (isFuture ? ' future' : '')
        + (key === todayKey ? ' today' : '');
      var lab = document.createElement('div');
      lab.textContent = labels[i];
      var dot = document.createElement('span');
      dot.textContent = done ? '✓' : (rest && !isFuture ? '·' : '');
      cell.appendChild(lab);
      cell.appendChild(dot);
      daysEl.appendChild(cell);
    }

    var streak = 0;
    var cur = new Date();
    if (!workoutDoneOn(dayKey(cur))) cur = shiftDate(cur, -1);
    for (var guard = 0; guard < 90; guard++) {
      if (cur.getDay() === 0) { cur = shiftDate(cur, -1); continue; }
      if (!workoutDoneOn(dayKey(cur))) break;
      streak++;
      cur = shiftDate(cur, -1);
    }
    countEl.textContent = streak;
  }

  function completeSet(idx, s) {
    var key = idx + '-' + s;
    var st = loadWorkoutState();
    if (st[key]) return;
    st[key] = true;
    saveWorkoutState(st);
    stopExTimer();
    pendingMark = { idx: idx, s: s };
    renderWorkout();
    if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
    if (totalDone(st) >= workoutSets()) {
      setTimeout(showFinish, 340);
      return;
    }
    if (s < 3) {
      if (restDelayTimer) clearTimeout(restDelayTimer);
      restDelayTimer = setTimeout(function () {
        restDelayTimer = null;
        startRest(60, false);
      }, 240);
    }
  }

  function toggleSet(idx, s) {
    var key = idx + '-' + s;
    var st = loadWorkoutState();
    if (st[key]) {
      delete st[key];
      saveWorkoutState(st);
      stopExTimer();
      restStop();
      pendingMark = { idx: idx, s: s, undo: true };
      renderWorkout();
      return;
    }
    completeSet(idx, s);
  }

  function startExTimer(ex, idx, s, valEl, playEl) {
    var key = idx + '-' + s;
    if (exTimerKey === key) {
      stopExTimer();
      valEl.textContent = setLabel(ex, idx);
      playEl.textContent = '▶';
      return;
    }
    stopExTimer();
    var st = loadWorkoutState();
    if (st[key]) return;
    exTimerKey = key;
    var left = repsFor(ex, idx);
    valEl.textContent = fmtTime(left);
    playEl.textContent = '❚❚';
    exTimerId = setInterval(function () {
      left--;
      if (left <= 0) {
        stopExTimer();
        completeSet(idx, s);
        return;
      }
      valEl.textContent = fmtTime(left);
    }, 1000);
  }

  function goToExercise(target) {
    var routine = workoutRoutine();
    if (!routine) return;
    target = Math.max(0, Math.min(target, routine.exercises.length - 1));
    if (target === workoutIdx) {
      renderWorkout();
      return;
    }
    if (swapTimer) {
      clearTimeout(swapTimer);
      swapTimer = null;
    }
    var body = document.querySelector('#view-workout .wk-body');
    if (!body || !window.anime) {
      workoutIdx = target;
      renderWorkout();
      return;
    }

    anime({
      targets: body,
      opacity: [1, 0],
      translateX: [0, -24],
      duration: 150,
      easing: 'easeInQuad'
    });
    playWave();

    swapTimer = setTimeout(function () {
      swapTimer = null;
      workoutIdx = target;
      prevReady = false;
      renderWorkout();
      anime({
        targets: body,
        opacity: [0, 1],
        translateX: [28, 0],
        duration: 260,
        easing: 'easeOutQuint'
      });
    }, 150);
  }

  function renderWorkout() {
    var routine = workoutRoutine();
    var section = document.getElementById('view-workout');
    if (!routine || !section) return;
    if (workoutIdx >= routine.exercises.length) workoutIdx = routine.exercises.length - 1;
    if (workoutIdx < 0) workoutIdx = 0;

    var names = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
    var d = new Date();
    var day = d.getDay() === 0 ? 7 : d.getDay();
    var ex = routine.exercises[workoutIdx];
    var state = loadWorkoutState();

    var dayEl = document.getElementById('wk-day');
    dayEl.innerHTML = '';
    var dayB = document.createElement('b');
    dayB.textContent = names[day - 1];
    var dayDot = document.createElement('i');
    dayEl.appendChild(dayB);
    dayEl.appendChild(dayDot);
    dayEl.appendChild(document.createTextNode(routine.focus));
    document.getElementById('wk-step').textContent = 'EJERCICIO ' + (workoutIdx + 1) + ' / ' + routine.exercises.length;
    document.getElementById('wk-name').textContent = ex.name;

    setHero(ex.img, ex.pos, ex.zoom);
    document.getElementById('wk-metric').textContent = '3 × ' + (ex.unit === 's' ? fmtTime(repsFor(ex, workoutIdx)) : repsFor(ex, workoutIdx));
    document.getElementById('wk-metric-sub').textContent = ex.unit === 's' ? 'tiempo por serie' : 'repeticiones por serie';

    var segs = document.getElementById('wk-segs');
    segs.innerHTML = '';
    routine.exercises.forEach(function (e, i) {
      var seg = document.createElement('button');
      seg.type = 'button';
      seg.className = 'wk-seg';
      seg.setAttribute('aria-label', 'Ir al ejercicio ' + (i + 1));
      seg.addEventListener('click', function () {
        stopExTimer();
        goToExercise(i);
      });
      segs.appendChild(seg);
    });

    var firstPending = 0;
    for (var q = 1; q <= 3; q++) {
      if (!state[workoutIdx + '-' + q]) { firstPending = q; break; }
    }

    var list = document.getElementById('wk-sets');
    list.innerHTML = '';
    for (var s = 1; s <= 3; s++) {
      (function (s) {
        var key = workoutIdx + '-' + s;
        var done = !!state[key];
        var row = document.createElement('div');
        row.className = 'wk-set' + (done ? ' done' : '') + (!done && s === firstPending ? ' active' : '');

        var main = document.createElement('button');
        main.type = 'button';
        main.className = 'wk-set-main';

        var num = document.createElement('span');
        num.className = 'wk-set-n';
        num.textContent = s;

        var val = document.createElement('span');
        val.className = 'wk-set-val';
        val.textContent = setLabel(ex, workoutIdx);

        var mark = document.createElement('span');
        mark.className = 'wk-set-mark';
        mark.textContent = done ? '✓' : '';

        main.appendChild(num);
        main.appendChild(val);
        main.appendChild(mark);
        main.addEventListener('click', function () {
          toggleSet(workoutIdx, s);
        });
        row.appendChild(main);

        if (ex.unit === 's' && !done) {
          var play = document.createElement('button');
          play.type = 'button';
          play.className = 'wk-set-play';
          play.textContent = '▶';
          play.setAttribute('aria-label', 'Iniciar serie ' + s);
          play.addEventListener('click', function (e) {
            e.stopPropagation();
            startExTimer(ex, workoutIdx, s, val, play);
          });
          row.appendChild(play);
        }

        list.appendChild(row);
      })(s);
    }

    if (pendingMark && pendingMark.idx === workoutIdx) {
      animateMarkedRow(list, pendingMark);
      pendingMark = null;
    }

    var ready = exDone(state, workoutIdx);
    var nextBtn = document.getElementById('wk-next');
    nextBtn.classList.remove('just-ready');
    nextBtn.disabled = !ready;
    nextBtn.classList.toggle('ready', ready);
    nextBtn.textContent = ready && workoutIdx === routine.exercises.length - 1 ? '✓' : '→';
    if (ready && !prevReady) {
      void nextBtn.offsetWidth;
      nextBtn.classList.add('just-ready');
    }
    prevReady = ready;

    updateWorkoutProgress();
    renderStreak();
  }

  var guideEx = null;
  var guideTab = 0;

  function guideSections(ex) {
    return [
      { label: 'QUÉ TRABAJA', value: ex.que },
      { label: 'CÓMO PONERTE', value: ex.ponte },
      { label: 'PASO A PASO', value: ex.pasos },
      { label: 'RESPIRA', value: ex.respira },
      { label: 'ERRORES', value: ex.errores },
      { label: 'SI TE CUESTA', value: ex.facil }
    ];
  }

  function renderGuide() {
    if (!guideEx) return;
    var sections = guideSections(guideEx);
    var tabs = document.getElementById('wk-guide-tabs');
    var body = document.getElementById('wk-guide-body');
    var pill = document.getElementById('wk-guide-pill');
    if (!pill) {
      pill = document.createElement('span');
      pill.id = 'wk-guide-pill';
      pill.className = 'wk-guide-pill';
      pill.setAttribute('aria-hidden', 'true');
      tabs.appendChild(pill);
    }
    var oldTabs = tabs.querySelectorAll('.wk-guide-tab');
    for (var oi = 0; oi < oldTabs.length; oi++) {
      if (oldTabs[oi].parentNode) oldTabs[oi].parentNode.removeChild(oldTabs[oi]);
    }
    sections.forEach(function (sec, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wk-guide-tab' + (i === guideTab ? ' on' : '');
      b.textContent = sec.label;
      b.addEventListener('click', function () {
        guideTab = i;
        renderGuide();
      });
      tabs.appendChild(b);
    });

    body.innerHTML = '';
    var val = sections[guideTab] ? sections[guideTab].value : '';
    if (Object.prototype.toString.call(val) === '[object Array]') {
      var ol = document.createElement('ol');
      val.forEach(function (step) {
        var li = document.createElement('li');
        li.textContent = step;
        ol.appendChild(li);
      });
      body.appendChild(ol);
    } else {
      var p = document.createElement('p');
      p.textContent = val || '';
      body.appendChild(p);
    }

    var onBtn = tabs.querySelector('.wk-guide-tab.on');
    if (onBtn && onBtn.scrollIntoView) {
      try { onBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }); } catch (e) {}
    }

    requestAnimationFrame(function () {
      var active = tabs.querySelector('.wk-guide-tab.on');
      if (!active || !pill) return;
      pill.style.width = active.offsetWidth + 'px';
      pill.style.height = active.offsetHeight + 'px';
      pill.style.transform = 'translate(' + active.offsetLeft + 'px,' + active.offsetTop + 'px)';
      tabs.classList.add('ready');
    });

    if (window.anime) {
      anime({
        targets: body,
        opacity: [0.2, 1],
        translateY: [6, 0],
        duration: 190,
        easing: 'easeOutQuad'
      });
    }
  }

  function openGuide() {
    var routine = workoutRoutine();
    if (!routine) return;
    guideEx = routine.exercises[workoutIdx];
    if (!guideEx) return;
    guideTab = 0;
    var tabs = document.getElementById('wk-guide-tabs');
    if (tabs) tabs.classList.remove('ready');
    document.getElementById('wk-guide-title').textContent = guideEx.name;
    renderGuide();
    document.getElementById('wk-guide').hidden = false;
  }

  function closeGuide() {
    var el = document.getElementById('wk-guide');
    if (el) el.hidden = true;
  }

  function countUp(el, to, duration, delay) {
    if (!el) return;
    if (!window.anime) { el.textContent = to; return; }
    var obj = { n: 0 };
    el.textContent = '0';
    anime({
      targets: obj,
      n: to,
      duration: duration,
      delay: delay,
      easing: 'easeOutQuart',
      update: function () { el.textContent = Math.round(obj.n); }
    });
  }

  function spawnFinishParts() {
    var box = document.getElementById('wk-finish-parts');
    if (!box || !window.anime) return;
    box.innerHTML = '';
    for (var i = 0; i < 14; i++) {
      var p = document.createElement('span');
      var size = 4 + Math.random() * 6;
      p.style.left = (8 + Math.random() * 84) + '%';
      p.style.bottom = '16%';
      p.style.width = size + 'px';
      p.style.height = size + 'px';
      box.appendChild(p);
    }
    anime({
      targets: box.children,
      translateY: function () { return -80 - Math.random() * 150; },
      translateX: function () { return -30 + Math.random() * 60; },
      scale: [0.4, 1, 0.2],
      opacity: [{ value: 0, duration: 60 }, { value: 0.9, duration: 220 }, { value: 0, duration: 720 }],
      delay: anime.stagger(40),
      duration: 1100,
      easing: 'easeOutQuad',
      complete: function () { box.innerHTML = ''; }
    });
  }

  function showFinish() {
    if (!document.body.classList.contains('on-workout')) return;
    restStop();
    stopExTimer();
    renderStreak();

    var total = totalDone(loadWorkoutState());
    var streak = document.getElementById('streak-count');
    var streakNum = streak ? parseInt(streak.textContent, 10) || 0 : 0;

    var el = document.getElementById('wk-finish');
    if (!el) return;
    el.hidden = false;

    countUp(document.getElementById('wk-finish-sets'), total, 700, 320);
    countUp(document.getElementById('wk-finish-streak'), streakNum, 700, 380);
    var rachaLabel = document.getElementById('wk-finish-racha-label');
    if (rachaLabel) rachaLabel.textContent = streakNum === 1 ? 'día' : 'días';
    if (window.anime) {
      anime.remove('#wk-finish-badge');
      anime.remove('#wk-finish-ring');
      anime({
        targets: '#wk-finish-badge',
        scale: [0.55, 1.08, 1],
        opacity: [0, 1],
        duration: 560,
        easing: 'easeOutBack'
      });
      anime({
        targets: '#wk-finish-ring',
        scale: [0.8, 3.4],
        opacity: [0.9, 0],
        duration: 700,
        easing: 'easeOutQuad'
      });
      anime({
        targets: '.wk-finish-title',
        translateY: [18, 0],
        opacity: [0, 1],
        delay: 180,
        duration: 480,
        easing: 'easeOutQuint'
      });
      anime({
        targets: ['.wk-finish-stats', '.wk-finish-streak'],
        translateY: [14, 0],
        opacity: [0, 1],
        delay: anime.stagger(90, { start: 280 }),
        duration: 440,
        easing: 'easeOutQuint'
      });
      anime({
        targets: '.wk-finish-btn',
        translateY: [14, 0],
        opacity: [0, 1],
        delay: 460,
        duration: 440,
        easing: 'easeOutQuint'
      });
      spawnFinishParts();
    } else {
      document.getElementById('wk-finish-sets').textContent = total;
      var fs = document.getElementById('wk-finish-streak');
      if (fs) fs.textContent = streakNum;
    }
  }

  function openWorkout(force) {
    var train = trainingOf(agenda);
    if (!train) return;
    if (!force && !trainingEnabled(train)) return;
    var routine = workoutRoutine();
    if (!routine) return;
    var badge = document.getElementById('workout-test');
    if (badge) badge.hidden = !force;

    var state = loadWorkoutState();
    workoutIdx = 0;
    for (var i = 0; i < routine.exercises.length; i++) {
      if (!exDone(state, i)) { workoutIdx = i; break; }
      workoutIdx = i;
    }

    stopExTimer();
    restStop();
    prevReady = false;
    document.getElementById('wk-finish').hidden = true;
    document.getElementById('wk-guide').hidden = true;
    renderWorkout();
    showView('workout');

    var view = document.getElementById('view-workout');
    if (view) {
      view.classList.remove('enter');
      void view.offsetWidth;
      view.classList.add('enter');
      setTimeout(function () { view.classList.remove('enter'); }, 900);
    }
  }

  var weekAgenda = [];

  async function loadWeek() {
    weekAgenda = [];
    var d = new Date();
    var dow = (d.getDay() + 6) % 7;
    var monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
    for (var i = 0; i < 7; i++) {
      var dt = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      var items = [];
      try {
        items = await agendaFor(i + 1, dayKey(dt));
      } catch (e) {
        console.warn('semana:', e);
      }
      weekAgenda.push({ day: i + 1, date: dayKey(dt), items: items });
    }
    renderWeek();
    renderCalendar();
  }

  var calIndex = null;

  function calEmoji(title) {
    var t = String(title).toLowerCase();
    if (/entrenamiento|entrenar/.test(t)) return '🏋️';
    if (/senati|clase/.test(t)) return '💻';
    if (/trabajo/.test(t)) return '💼';
    if (/paseo|perrit/.test(t)) return '🐶';
    if (/desayuno|almuerzo|cena|merienda|comida/.test(t)) return '🍽️';
    if (/tiempo libre|desconectarte/.test(t)) return '🎮';
    if (/ducha|aseo/.test(t)) return '🚿';
    if (/dormir|descanso/.test(t)) return '😴';
    if (/traslado|regreso|llegada|salir/.test(t)) return '🚌';
    if (/levantarte/.test(t)) return '☀️';
    if (/estudiar|tarea|preparar/.test(t)) return '📚';
    return '·';
  }

  function calDate(key) {
    var p = String(key).split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }

  function calFullDate(key) {
    var days = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    var months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    var d = calDate(key);
    return days[d.getDay()] + ' ' + d.getDate() + ' de ' + months[d.getMonth()];
  }

  function positionCalPill() {
    var strip = document.getElementById('cal-days');
    var pill = document.getElementById('cal-pill');
    if (!strip || !pill) return;
    var on = strip.querySelector('.cal-day.on');
    if (!on) return;
    var first = !strip.classList.contains('ready');
    if (first) pill.style.transition = 'none';
    pill.style.width = on.offsetWidth + 'px';
    pill.style.height = on.offsetHeight + 'px';
    pill.style.transform = 'translate(' + on.offsetLeft + 'px,' + on.offsetTop + 'px)';
    if (first) {
      void pill.offsetWidth;
      pill.style.transition = '';
      strip.classList.add('ready');
    }
  }

  function renderCalendar() {
    var strip = document.getElementById('cal-days');
    var list = document.getElementById('cal-list');
    var head = document.getElementById('cal-head');
    var monthEl = document.getElementById('cal-month');
    if (!strip || !list || !head || !weekAgenda.length) return;

    if (calIndex === null) calIndex = (new Date().getDay() + 6) % 7;
    if (calIndex < 0 || calIndex > 6) calIndex = 0;

    var labels = ['LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB', 'DOM'];
    var abbr = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
    var months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

    var old = strip.querySelectorAll('.cal-day');
    for (var oi = 0; oi < old.length; oi++) {
      if (old[oi].parentNode) old[oi].parentNode.removeChild(old[oi]);
    }

    var prevMonth = null;
    weekAgenda.forEach(function (w, i) {
      var d = calDate(w.date);
      var dow = d.getDay();
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'cal-day'
        + (i === calIndex ? ' on' : '')
        + (dow === 0 || dow === 6 ? ' weekend' : '');
      var lab = document.createElement('span');
      lab.className = 'cal-lab';
      lab.textContent = labels[i];
      var num = document.createElement('span');
      num.className = 'cal-num';
      num.textContent = d.getDate();
      b.appendChild(lab);
      b.appendChild(num);

      if (prevMonth === null || d.getMonth() !== prevMonth) {
        var mon = document.createElement('span');
        mon.className = 'cal-mon';
        mon.textContent = abbr[d.getMonth()];
        b.appendChild(mon);
      }
      prevMonth = d.getMonth();

      b.addEventListener('click', function () {
        if (calIndex === i) return;
        calIndex = i;
        var m = document.querySelector('main');
        if (m) m.scrollTop = 0;
        renderCalendar();
      });
      strip.appendChild(b);
    });

    var sel = weekAgenda[calIndex];
    var selDate = calDate(sel.date);
    head.textContent = calFullDate(sel.date);
    if (monthEl) monthEl.textContent = months[selDate.getMonth()];

    positionCalPill();

    list.innerHTML = '';
    if (!sel.items.length) {
      var empty = document.createElement('div');
      empty.className = 'cal-empty';
      empty.textContent = 'Día libre 🐶';
      list.appendChild(empty);
      return;
    }

    sel.items.forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'cal-row';
      var t = document.createElement('span');
      t.className = 'cal-time';
      t.textContent = it.start;
      var dot = document.createElement('span');
      dot.className = 'cal-dot';
      var e = document.createElement('span');
      e.className = 'cal-emoji';
      e.textContent = calEmoji(it.title);
      var n = document.createElement('span');
      n.className = 'cal-title';
      n.textContent = it.title;
      row.appendChild(t);
      row.appendChild(dot);
      row.appendChild(e);
      row.appendChild(n);
      list.appendChild(row);
    });

    if (window.anime) {
      anime({
        targets: list,
        opacity: [0.35, 1],
        translateY: [4, 0],
        duration: 180,
        easing: 'easeOutQuad'
      });
    }
  }

  function renderWeek() {
    var list = document.getElementById('week-list');
    if (!list) return;
    list.innerHTML = '';
    var names = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
    var todayKey = today();
    weekAgenda.forEach(function (w) {
      var train = trainingOf(w.items);
      var row = document.createElement('div');
      row.className = 'week-row' + (train ? '' : ' rest') + (w.date === todayKey ? ' today' : '');
      var dayEl = document.createElement('span');
      dayEl.className = 'week-day';
      dayEl.textContent = names[w.day - 1];
      var titleEl = document.createElement('span');
      titleEl.className = 'week-title';
      titleEl.textContent = train ? 'Entrenamiento · 1 h' : 'Descanso';
      var timeEl = document.createElement('span');
      timeEl.className = 'week-time';
      timeEl.textContent = train ? train.start : '—';
      row.appendChild(dayEl);
      row.appendChild(titleEl);
      row.appendChild(timeEl);
      list.appendChild(row);
    });
    renderStreak();
  }

  function renderTrainPanel() {
    var panel = document.getElementById('train-panel');
    var tag = document.getElementById('train-panel-tag');
    var time = document.getElementById('train-panel-time');
    var title = document.getElementById('train-panel-title');
    if (!panel || !tag || !time || !title) return;
    var train = trainingOf(agenda);
    if (!train) {
      panel.classList.add('rest');
      panel.classList.remove('locked');
      tag.textContent = 'DESCANSO';
      title.textContent = 'Hoy descansa';
      time.textContent = '';
      return;
    }
    if (!trainingEnabled(train)) {
      panel.classList.add('locked');
      panel.classList.remove('rest');
      tag.textContent = 'INACTIVO';
      title.textContent = 'Entrenamiento inactivo';
      time.textContent = train.start;
      return;
    }
    panel.classList.remove('rest', 'locked');
    tag.textContent = 'ENTRENO';
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    title.textContent = minutesOfDay(train.start) >= nowMin ? 'Hoy toca entrenar' : 'Entreno de hoy';
    time.textContent = train.start;
  }

  function renderTake() {
    applyTheme();
    renderPet();
    renderTrain();
    renderTrainPanel();
    renderNext();

    var nowDate = new Date();
    var nowClock = nowDate.getHours() * 60 + nowDate.getMinutes();
    var remaining = 0;
    for (var i = 0; i < agenda.length; i++) {
      var it = agenda[i];
      var startMin = minutesOfDay(it.start);
      var endMin = it.end ? minutesOfDay(it.end) : startMin;
      var stillTodo = it.end ? endMin > nowClock : startMin >= nowClock;
      if (stillTodo && !it.done) remaining++;
    }
    document.getElementById('take-hour').textContent = remaining + ' de ' + agenda.length;

    var panel = document.getElementById('take-panel');
    var timeEl = document.getElementById('take-time');
    var stateEl = document.getElementById('take-state');
    var emojiEl = document.getElementById('take-emoji');
    var quoteEl = document.getElementById('take-quote');
    var nowEl = document.getElementById('take-now');

    var pick = pickCurrent();
    if (!pick) {
      panel.setAttribute('data-state', 'free');
      stateEl.textContent = 'Libre';
      timeEl.textContent = '--:--';
      emojiEl.textContent = '🌴';
      nowEl.textContent = 'Día libre';
      quoteEl.textContent = FRASES[fraseIdx];
      return;
    }

    panel.setAttribute('data-state', pick.when === 'Ahora' ? 'now' : pick.when === 'Después' ? 'next' : 'last');
    stateEl.textContent = pick.when === 'Última' ? 'Para cerrar' : pick.when;
    timeEl.textContent = pick.item.start;
    emojiEl.textContent = emojiFor(pick.item.title);
    nowEl.textContent = pick.item.title;
    quoteEl.textContent = remaining === 0
      ? 'Por hoy, listo 😌'
      : FRASES[fraseIdx];
  }


  /* ---------- PWA ---------- */
  var deferredPrompt = null;
  var installBtn = document.getElementById('install-btn');

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    installBtn.style.display = 'block';
  });
  installBtn.addEventListener('click', async function () {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    installBtn.style.display = 'none';
  });
  window.addEventListener('appinstalled', function () { installBtn.style.display = 'none'; });

  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0 && !window.__DEV__ && !NATIVE) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }

  /* ---------- init ---------- */
  var now = new Date();
  document.getElementById('head-sub').textContent =
    DIAS[now.getDay()] + ' ' + now.getDate() + ' de ' + MESES[now.getMonth()];

  var started = false;

  async function startApp() {
    if (started) return;
    started = true;
    try {
      if (!NATIVE) state = await api('GET', '/api/state');
      await hydrateWorkoutLogs();
      await loadAgenda();
    } catch (e) {
      toast('No se pudo cargar la base de datos');
      console.warn('api:', e);
    }
    await migrateLegacy();
    await loadWeek();
    await studyLoad();
    renderStudyCard();
    if (NATIVE) setupNotifications();
    buildParticles();
    applyTheme();
    var panel = document.getElementById('take-panel');
    panel.addEventListener('click', function (e) {
      fraseIdx = (fraseIdx + 1) % FRASES.length;
      document.getElementById('take-quote').textContent = FRASES[fraseIdx];

      var rect = panel.getBoundingClientRect();
      var ring = document.createElement('span');
      ring.className = 'tap-ring';
      ring.style.left = (e.clientX - rect.left) + 'px';
      ring.style.top = (e.clientY - rect.top) + 'px';
      ring.addEventListener('animationend', function () {
        if (ring.parentNode) ring.parentNode.removeChild(ring);
      });
      panel.appendChild(ring);

      panel.classList.remove('tapped');
      void panel.offsetWidth;
      panel.classList.add('tapped');
      setTimeout(function () { panel.classList.remove('tapped'); }, 450);
    });

    var trainPanel = document.getElementById('train-panel');
    if (trainPanel) {
      var pressTimer = null;
      var cancelPress = function () {
        if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      };
      trainPanel.addEventListener('click', function () { openWorkout(false); });
      trainPanel.addEventListener('pointerdown', function () {
        cancelPress();
        pressTimer = setTimeout(function () {
          pressTimer = null;
          openWorkout(true);
        }, 2000);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
        trainPanel.addEventListener(ev, cancelPress);
      });
      trainPanel.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }
    var workoutBack = document.getElementById('workout-back');
    if (workoutBack) {
      workoutBack.addEventListener('click', function () { showView('gym'); });
    }
    var wkNext = document.getElementById('wk-next');
    if (wkNext) {
      wkNext.addEventListener('click', function () {
        var routine = workoutRoutine();
        if (!routine) return;
        var state = loadWorkoutState();
        if (!exDone(state, workoutIdx)) return;
        stopExTimer();
        if (workoutIdx < routine.exercises.length - 1) {
          goToExercise(workoutIdx + 1);
          if (restDelayTimer) clearTimeout(restDelayTimer);
          restDelayTimer = setTimeout(function () {
            restDelayTimer = null;
            startRest(120, true);
          }, 540);
        } else {
          showFinish();
        }
      });
    }
    var wkGuideBtn = document.getElementById('wk-guide-btn');
    if (wkGuideBtn) wkGuideBtn.addEventListener('click', openGuide);
    var wkGuideClose = document.getElementById('wk-guide-close');
    if (wkGuideClose) wkGuideClose.addEventListener('click', closeGuide);
    var wkGuideWrap = document.getElementById('wk-guide');
    if (wkGuideWrap) {
      wkGuideWrap.addEventListener('click', function (e) {
        if (e.target === wkGuideWrap) closeGuide();
      });
    }
    var wkFinishClose = document.getElementById('wk-finish-close');
    if (wkFinishClose) {
      wkFinishClose.addEventListener('click', function () {
        document.getElementById('wk-finish').hidden = true;
        showView('gym');
      });
    }
    var restPlus = document.getElementById('rest-plus');
    if (restPlus) {
      restPlus.addEventListener('click', function () {
        if (restLeft > 0) { restLeft += 15; restTotal += 15; restRender(); }
      });
    }
    var restCard = document.getElementById('rest-next-card');
    if (restCard) restCard.addEventListener('click', openGuide);
    var restSkip = document.getElementById('rest-skip');
    if (restSkip) {
      restSkip.addEventListener('click', restDismiss);
    }
    var updateBtn = document.getElementById('update-install');
    if (updateBtn) {
      updateBtn.addEventListener('click', downloadAndInstall);
    }
    var nextToggle = document.getElementById('next-toggle');
    var nextCard = document.getElementById('next-card');
    if (nextToggle && nextCard) {
      nextToggle.addEventListener('click', function () {
        var collapsed = nextCard.classList.toggle('collapsed');
        nextToggle.setAttribute('aria-expanded', String(!collapsed));
      });
    }

    document.addEventListener('visibilitychange', function () {
      var panel = document.getElementById('take-panel');
      if (panel) panel.classList.toggle('paused', document.hidden);
    });
    bindStudy();
    renderTake();
    setInterval(renderTake, 60000);

    if (NATIVE) renderVersion();

    try {
      hideSplash();
    } catch (e) {}
  }

  async function init() {
    if (NATIVE) {
      try {
        var updater = window.Capacitor.Plugins.CapacitorUpdater;
        if (updater) updater.notifyAppReady();
      } catch (e) {}
      checkAppUpdate();
      checkOta();
      var ok = false;
      try {
        ok = await validarAcceso();
      } catch (e) {
        console.warn('acceso:', e);
      }
      if (!ok) {
        bindLock();
        try { hideSplash(); } catch (e2) {}
        return;
      }
    }
    await startApp();
  }

  init();
})();
