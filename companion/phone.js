/* Companion · celular: el control de la TV. Lee el estado de la TV (rooms/{code}) y le manda comandos (rooms/{code}/players/{pid}).
   Entrada automática: el QR de la TV trae ?sala=…; sin códigos ni pasos extra. */
(function (CP) {
  'use strict';
  var C = CP.content, store = CP.store;
  var POLL_MS = 900, HEARTBEAT_MS = 15000, ALIVE_MS = 60000, COLORS = ['#7A4CC4', '#E58AC3', '#2F6FE0', '#2F9E62', '#E0A93A'];

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ls = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  };
  var lsJSON = function (k, def) { try { return JSON.parse(ls.get(k) || '') || def; } catch (e) { return def; } };
  /* En modo demo cada pestaña es un "celular" distinto: el id vive en sessionStorage para no compartirse. */
  var idStore = CP.DEMO ? { get: function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } } } : ls;

  var params = new URLSearchParams(location.search);
  /* dentro de la app iOS de Totalplay (?app=1): la app ya muestra arriba lo que se está viendo; clase para ocultar lo que se repita */
  /* se recuerda en la sesión para que siga aplicando si el control navega (juego ¿Qué vemos? y regreso) */
  try { if (params.get('app')) sessionStorage.setItem('cp-app', '1'); } catch (e) { /* ignore */ }
  var IN_APP = !!params.get('app'); try { IN_APP = IN_APP || sessionStorage.getItem('cp-app') === '1'; } catch (e) { /* ignore */ }
  /* v7.88 · respaldo si la app no manda ?app=1: dentro de una app iOS (WKWebView con puente nativo) el navegador
     no se identifica como Safari ni como Chrome/Firefox/Edge y expone window.webkit.messageHandlers */
  try {
    var ua = navigator.userAgent || '';
    if (!IN_APP && navigator.standalone !== true && window.webkit && window.webkit.messageHandlers && /iPhone|iPad|iPod/.test(ua) && !/Safari\/|CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) IN_APP = true;
  } catch (e) { /* ignore */ }
  if (IN_APP) document.documentElement.className += ' in-app';
  var S = { code: (params.get('sala') || ls.get('cp-last-sala' + (CP.DEMO ? '-demo' : '')) || '').toUpperCase(), pid: null, name: '', room: null, tab: 'control', cmds: [], lastSeq: 0,
            writing: false, dirty: false, songSeen: null, seg: 'lineup', peeked: {}, offline: false, myIndex: 0, padDir: 0,
            fake: null, sheet: null, polling: false, hb: null };

  /* Decodificadores del hogar que no existen en la demo: se pueden elegir y "controlar", pero los comandos no llegan a ninguna TV. */
  var FAKES = [
    { name: 'Recámara', state: 'sleep', vol: 20 },
    { name: 'Estudio', state: 'on', vol: 35 },
    { name: 'Terraza', state: 'off', vol: 30 }
  ];
  var STATE_TXT = { on: 'Conectado', sleep: 'En reposo', off: 'Desconectado' };
  var APP_NAMES = {}; for (var ai = 0; ai < C.APPS.length; ai++) APP_NAMES[C.APPS[ai].id] = C.APPS[ai].title;

  /* ---------- háptica: vibración en Android; en iPhone (iOS 18+) el truco del interruptor nativo ---------- */
  var hapLabel = null;
  function buzz() {
    if (typeof PREF !== 'undefined' && !PREF.vib) return;
    try {
      if (navigator.vibrate) { navigator.vibrate(14); return; }
      if (!hapLabel) {
        hapLabel = document.createElement('label');
        hapLabel.setAttribute('aria-hidden', 'true');
        hapLabel.style.cssText = 'position:fixed;left:-200px;top:0;width:1px;height:1px;overflow:hidden;opacity:0';
        var inp = document.createElement('input'); inp.type = 'checkbox'; inp.setAttribute('switch', ''); inp.tabIndex = -1;
        hapLabel.appendChild(inp); document.body.appendChild(hapLabel);
      }
      hapLabel.click();
    } catch (e) { /* sin háptica */ }
  }

  /* ---------- envío de comandos (cola de los últimos 10, escrituras en serie, reintento) ---------- */
  function nextSeq() { var t = Date.now(); S.lastSeq = t > S.lastSeq ? t : S.lastSeq + 1; return S.lastSeq; }
  function send(cmd) {
    if (S.fake) { fakeCommand(cmd); return; }
    if (!S.pid) return;
    cmd.seq = nextSeq();
    S.cmds.push(cmd); if (S.cmds.length > 10) S.cmds = S.cmds.slice(-10);
    flush();
  }
  var retryTimer = null;
  function flush() {
    if (S.writing) { S.dirty = true; return; }
    S.writing = true; S.dirty = false;
    store.updatePlayer(S.code, S.pid, { cmds: S.cmds, seen: Date.now() }, function (err) {
      S.writing = false;
      setOffline(!!err);
      if (err) { toast('No se pudo ejecutar – reintentando', true); clearTimeout(retryTimer); retryTimer = setTimeout(flush, 1500); return; }
      if (S.dirty) flush();
    });
  }
  function setOffline(off) { if (S.offline !== off) { S.offline = off; renderHeader(); } }
  var toastEl = null, toastTimer = null;
  function toast(t, err) {
    if (!toastEl) { toastEl = document.createElement('div'); document.body.appendChild(toastEl); }
    toastEl.className = 'toast' + (err ? ' err' : ''); toastEl.textContent = t; toastEl.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { toastEl.hidden = true; }, 2200);
  }

  /* ---------- entrada automática ---------- */
  function deviceName() {
    var ua = navigator.userAgent || '';
    if (/iPhone/.test(ua)) return 'iPhone'; if (/iPad/.test(ua)) return 'iPad'; if (/Android/.test(ua)) return 'Android';
    return 'Celular';
  }
  function gate(title, sub, spin, retry) {
    $('gate').hidden = false; $('main').hidden = true; $('tabs').hidden = true;
    $('gTitle').textContent = title; $('gSub').textContent = sub || ''; $('gSpin').hidden = !spin; $('gRetry').hidden = !retry;
  }
  $('gRetry').onclick = function () { connect(S.code); };
  function connect(code, quiet) {
    if (!code) { gate('Escanea el QR de tu TV', 'Abre la cámara y apunta al código que aparece en la pantalla de Sala TV. Te conectas solo, sin códigos.', false, false); return; }
    if (!quiet) gate('Conectando con la TV…', '', true, false);
    store.getRoom(code, function (err, room) {
      if (err) { if (quiet) { toast('No pudimos conectar con esa TV', true); return; } gate('Sin conexión', 'Revisa el internet de tu celular e intenta de nuevo.', false, true); return; }
      if (!room || room.kind !== 'companion') { if (quiet) { toast('Esa TV ya no está disponible', true); return; } gate('No encontramos esta TV', 'Vuelve a escanear el código QR que aparece en la pantalla.', false, true); return; }
      S.name = ls.get('cp-name') || deviceName();
      var pid = idStore.get('cp-pid-' + code) || ('p' + Math.random().toString(36).slice(2, 10));
      idStore.set('cp-pid-' + code, pid);
      store.updatePlayer(code, pid, { name: S.name, joinedAt: Date.now(), seen: Date.now(), kind: 'companion', cmds: [] }, function (err2) {
        if (err2) { if (quiet) { toast('No pudimos conectar con esa TV', true); return; } gate('No pudimos conectarte', 'Intenta de nuevo en un momento.', false, true); return; }
        S.code = code; S.pid = pid; S.cmds = []; S.room = room; S.fake = null; S.songSeen = room.songSeq || 0;
        ls.set('cp-last-sala' + (CP.DEMO ? '-demo' : ''), code);
        rememberRoom(code, room.tvName || 'Sala');
        decUpdate('r' + code, function (x) { x.linked = true; }); S.fakeId = null; S.noDec = false;
        $('gate').hidden = true; $('main').hidden = false; $('tabs').hidden = false;
        render(); startPolling();
        pushSave(); setTimeout(pushAsk, 2500);   /* v8.06 · avisos de la TV */
        if (!S.hb) S.hb = setInterval(function () { if (S.pid && !S.fake && !document.hidden) store.updatePlayer(S.code, S.pid, { seen: Date.now() }, function (e) { setOffline(!!e); }); }, HEARTBEAT_MS);
        if (quiet) toast('Controlando ' + (room.tvName || 'Sala'));
      });
    });
  }
  function rememberRoom(code, name) {
    var list = lsJSON('cp-rooms' + (CP.DEMO ? '-demo' : ''), []), out = [{ code: code, name: name }];
    for (var i = 0; i < list.length; i++) if (list[i].code !== code && list[i].name !== name) out.push(list[i]);
    ls.set('cp-rooms' + (CP.DEMO ? '-demo' : ''), JSON.stringify(out.slice(0, 6)));
  }

  /* ---------- polling del estado de la TV ---------- */
  function startPolling() {
    if (S.polling) return; S.polling = true;
    (function loop() {
      if (S.fake) { setTimeout(loop, POLL_MS); return; }
      var code = S.code;
      store.getRoom(code, function (err, room) {
        setOffline(!!err);
        if (!err && room && code === S.code && !S.fake) { S.room = room; render(); }
        setTimeout(loop, POLL_MS);
      });
    })();
  }

  /* ---------- estado de la TV para el encabezado ---------- */
  function tvState() {
    if (S.fake) return S.fake.state;
    var r = S.room; if (!r || S.offline) return 'off';
    if (r.aliveAt && Date.now() - r.aliveAt > ALIVE_MS && Date.now() - (r.posAt || 0) > ALIVE_MS) return 'off';
    return r.off ? 'sleep' : 'on';
  }
  function renderHeader() {
    if (!S.room && !S.fake) return;
    var st = tvState();
    $('decName').textContent = S.fake ? S.fake.name : (realAlias(S.code) || S.room.tvName || 'Sala');
    $('decState').textContent = S.offline && !S.fake ? 'Sin conexión' : (STATE_TXT[st] + (S.fake ? ' · simulado' : ''));
    $('dot').className = 'dot' + (st === 'off' ? ' off' : st === 'sleep' ? ' sleep' : '');
    $('decState').parentNode.className = st === 'on' && !(S.offline && !S.fake) ? 'on' : '';
    $('pwr').className = 'pwr' + (st === 'sleep' ? ' sleep' : '');
    var vol = S.fake ? S.fake.vol : (S.room.vol == null ? 30 : S.room.vol), muted = S.fake ? S.fake.muted : S.room.muted;
    $('muteBtn').classList.toggle('on', !!muted);
    if (!S.vDrag) paintVol(vol, muted);
    var playing = !S.fake && !!S.room.playing;
    $('playBtn').classList.toggle('playing', playing); $('miniPlay').classList.toggle('playing', playing); if ($('ndPlay')) $('ndPlay').classList.toggle('playing', playing);
    $('fakeNote').hidden = !S.fake;
    if (S.fake) $('fakeNote').textContent = S.fake.name + ' es un decodificador simulado: los botones responden aquí, pero no hay una TV real detrás. Toca su nombre arriba para elegir otro.';
  }
  function appColor(id) { for (var i = 0; i < C.APPS.length; i++) if (C.APPS[i].id === id) return C.APPS[i].color; return '#006ADB'; }

  /* ---------- decodificador simulado: responde con feedback, sin TV detrás ---------- */
  /* v7.62 · barra vertical de volumen: muestra el volumen de la TV y se arrastra para cambiarlo */
  function paintVol(v, muted) {
    var p = Math.max(0, Math.min(100, v)) + '%';
    $('vFill').style.height = p; $('vThumb').style.bottom = p;
    $('vSlider').className = 'vslider' + (muted ? ' muted' : ''); $('vSlider').setAttribute('aria-valuenow', v);
  }
  (function () {
    var sl = $('vSlider'), last = 0, pend = null, tmr = null;
    function valAt(y) { var r = sl.getBoundingClientRect(); return Math.round(Math.max(0, Math.min(1, (r.bottom - 12 - y) / (r.height - 24))) * 100); }
    function push(v) {
      pend = v; if (tmr) return;
      var go = function () { tmr = null; if (pend === null) return; send({ t: 'vol', v: pend }); if (!S.fake) { S.room.vol = pend; S.room.muted = false; } pend = null; };
      var wait = Math.max(0, 120 - (Date.now() - last)); last = Date.now() + wait; tmr = setTimeout(go, wait);
    }
    function move(e) { var v = valAt(e.clientY); paintVol(v, false); push(v); }
    sl.addEventListener('pointerdown', function (e) { S.vDrag = true; try { sl.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } buzz(); move(e); });
    sl.addEventListener('pointermove', function (e) { if (S.vDrag) move(e); });
    var end = function () { if (!S.vDrag) return; S.vDrag = false; if (!S.fake) toast('Volumen ' + (S.room.vol == null ? 30 : S.room.vol)); renderHeader(); };
    sl.addEventListener('pointerup', end); sl.addEventListener('pointercancel', end);
  })();
  /* v7.66 · "Siguiendo en TV": título e imagen de lo que pasa en la TV (campo now); el fondo es esa imagen difuminada */
  function nowDetailsKind(r) {
    if (!r || r.screen !== 'player') return '';
    if (r.content === 'series') return 'series';
    if (r.content === 'video') return r.vid === 'avengers' || r.vid === 'friends' ? r.vid : 'bunny';
    if (r.content === 'match') return 'match';
    if (r.content === 'recipe') return 'recipe';
    return '';
  }
  function renderNow(r) {
    var n = !S.fake && r && r.now, card = $('nowCard'), kind = nowDetailsKind(r);
    var hero = $('nowHero'), onCtl = S.tab === 'control' || !S.tab;
    /* v7.92 · si terminó y dejó información nueva (soundtrack, receta completa…), la tarjeta se queda con lo último que se vio */
    if ((!n || !n.title) && !S.fake && S.cardNow && S.news.length) { n = { title: S.cardNow.title, image: S.cardNow.image, subtitle: 'Terminó en la TV', playing: false }; kind = S.cardKind; }
    if ((!n || !n.title) && S.ndKind) closeNowDetail();
    else if (S.ndKind && kind !== S.ndKind && S.ndKind !== 'other') closeNowDetail();
    if (!n || !n.title) { card.hidden = true; hero.hidden = true; document.body.classList.remove('has-now'); S.cardNow = null; return; }
    S.cardNow = n; S.cardKind = kind;
    card.hidden = false; hero.hidden = true; document.body.classList.remove('has-now');
    var nk = kind + '|' + n.title; if (S.newsKey !== nk) { S.newsKey = nk; S.news = []; }
    $('ncT').textContent = n.title; $('ncS').textContent = n.subtitle || '';
    var img = n.image ? 'url("' + n.image + '")' : '';
    if (card._img !== img) { card._img = img; $('ncBg').style.backgroundImage = img; $('ncPo').style.backgroundImage = img; }
    /* la franja cubre solo la información, de borde a borde, con cortes definidos */
    requestAnimationFrame(function () { var rc = card.getBoundingClientRect(), y = window.pageYOffset; if (rc.height) { hero.style.top = Math.round(rc.top + y) + 'px'; hero.style.height = Math.round(rc.height) + 'px'; } });
    $('ncMore').hidden = !kind; paintNews();
    $('ncPo').querySelector('i').innerHTML = n.playing ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5.5h3v13h-3zM13.5 5.5h3v13h-3z" fill="currentColor"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>';
  }
  /* ---------- v7.74 · la tarjeta se despliega a pantalla completa (recorte animado desde su posición) ---------- */
  var HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-9.2-8.6C1.4 8.6 3.2 5 6.6 5c2 0 3.4 1.1 4.4 2.5C12 6.1 13.4 5 15.4 5c3.4 0 5.2 3.6 3.8 6.4C19 15.6 12 20 12 20Z" fill="currentColor"/></svg>';
  var DOTS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="19" r="2" fill="currentColor"/></svg>';
  function ndRow(i, th, b, sub, right) { return '<div class="nd-row" style="--i:' + i + '">' + th + '<div class="nd-tx"><b>' + b + '</b>' + (sub ? '<span>' + sub + '</span>' : '') + '</div>' + (right || '') + '</div>'; }
  function ndSec(i, t) { return '<p class="nd-sec" style="--i:' + i + '">' + t + '</p>'; }
  function songSaved(sg) { var l = soundtrack(); for (var i = 0; i < l.length; i++) if (l[i].t === sg.t && l[i].a === sg.a) return true; return false; }
  /* v7.83 · la vista desplegada muestra la información con la misma estructura de las hojas de siempre */
  function ndListHtml(k, d) {
    var nh = newsHtml();
    /* v7.99 · lo nuevo arriba; la información del inicio va bajando conforme llegan más momentos */
    var base = MOVK[k] ? '<div class="sheet ndsheet mvx">' + mvTopHtml(k, d) + '</div>' : ndBaseHtml(k, d);
    return nh ? nh + '<p class="mvx-feed-h">Al empezar</p>' + base : base;
  }
  function ndBaseHtml(k, d) {
    var n = S.cardNow || {}, cls = 'sheet ndsheet';
    if (MOVK[k]) return '<div class="' + cls + '">' + mvInfoHtml(k, d) + '</div>';
    if (k === 'match') return '<div class="' + cls + ' sport">' + matchInfoHtml(SEG_PRE) + '</div>';
    if (k === 'recipe') return '<div class="' + cls + '">' + rcHead('') + rcIngList() + '<button class="mv-end" data-act="mvToEnd">Ir al final (demo)</button></div>';
    return '<div class="' + cls + '"><p class="sub">' + esc(n.subtitle || 'En la TV') + '</p></div>';
  }
  function ndMeta(k, d) {
    var n = S.cardNow || {}, bits = [];
    if (MV[k] && MV[k].tv) {
      var ef = MV[k].fallback, T = MV[k].tv, ad = d && d.release_date || ef.airDate, ert = d && d.runtime || ef.runtime;
      bits.push(MV[k].show + ' · T' + T.season + ' E' + T.episode); if (ad) bits.push(ad.substring(0, 4)); if (ert) bits.push(ert + ' min');
    } else if (MOVK[k]) {
      var fb = MV[k].fallback, y = d ? (d.release_date || '').substring(0, 4) : fb.year, rt = d ? d.runtime : fb.runtime, g = d ? (d.genres || []).map(function (x) { return x.name; }).slice(0, 2).join(', ') : fb.genres;
      if (y) bits.push(y); if (rt) bits.push(rt >= 60 ? Math.floor(rt / 60) + ' h ' + (rt % 60) + ' min' : rt + ' min'); if (g) bits.push(g);
    } else if (k === 'recipe') { bits = [C.RECIPE.portions, C.RECIPE.time, C.RECIPE.level]; }
    else if (n.subtitle) bits.push(n.subtitle);
    return bits.map(function (b) { return '<span>' + esc(b) + '</span>'; }).join('');
  }
  function ndFill(k, d) {
    var n = S.cardNow || {};
    $('ndT').textContent = d && d.title ? d.title : n.title || '';
    $('ndM').innerHTML = ndMeta(k, d);
    var po = d && d.poster_path ? 'url(' + TP + 'w342' + d.poster_path + ')' : (n.image ? 'url("' + n.image + '")' : '');
    $('ndPo').style.backgroundImage = po; $('ndBg').style.backgroundImage = n.image ? 'url("' + n.image + '")' : po;
    newsRefresh();
    $('ndList').innerHTML = ndListHtml(k, d); paintPlatLogos($('ndList'));
    var kids = $('ndList').querySelectorAll('.ndsheet > *');
    for (var ki = 0; ki < kids.length; ki++) kids[ki].style.setProperty('--i', Math.min(ki, 14));
  }
  function openNowDetail() {
    var el = $('nowDetail'), card = $('nowCard'), rc = card.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight, k = S.cardKind || 'other';
    S.ndKind = k; el.classList.remove('open', 'compact', 'nd-still');
    el.classList.toggle('nd-mv', !!MOVK[k]);
    el.classList.toggle('nd-sp', k === 'match');
    var hadNew = false;
    for (var ni = 0; ni < S.news.length; ni++) { if (S.news[ni].unread && !NEWS_BASE[S.news[ni].name]) hadNew = true; S.news[ni].hot = !!S.news[ni].unread; S.news[ni].unread = false; }
    paintNews();
    if (hadNew) setTimeout(ndToNewest, 450);
    el.style.setProperty('--ct', rc.top + 'px'); el.style.setProperty('--cl', rc.left + 'px');
    el.style.setProperty('--cr', (W - rc.right) + 'px'); el.style.setProperty('--cb', (H - rc.bottom) + 'px'); el.style.setProperty('--crad', '16px');
    ndFill(k, (MOVK[k]) ? MVD[k] : null);
    el.hidden = false; $('ndList').scrollTop = 0; void el.offsetWidth;
    ['--ct', '--cl', '--cr', '--cb', '--crad'].forEach(function (v) { el.style.setProperty(v, '0px'); });
    el.classList.add('open'); buzz();
    if (MOVK[k]) mvLoad(k, function (d) { if (!el.hidden && S.ndKind === k && d) ndFill(k, d); });
  }
  /* v7.96 · al entrar a Los Pecadores el celular va directo al módulo de información, que trae los botones de la película:
     el control intermedio ya no se muestra. Al salir de la película se regresa al control (si terminó, se queda abierto con el final). */
  function mvAutoDetail(r) {
    var el = $('nowDetail'), mk = mvKind(r), inMv = !!mk && newsMode();
    ytSync(r); if (mk) inMv = false;   /* v8.23 · todas las películas usan el reproductor tipo YouTube Music */
    /* v8.03 · si sales del partido (o de otro contenido) con Inicio o Regresar, la información se cierra; solo se queda si dejó un final */
    if (S.ndKind === 'match' && r && nowDetailsKind(r) !== 'match' && !el.classList.contains('nd-lock')) { S.news = []; closeNowDetail(); renderNow(r); }
    if (inMv) {
      el.classList.add('nd-lock');
      if (S.ndKind !== mk && !$('nowCard').hidden) openNowDetail();
    } else if (el.classList.contains('nd-lock')) {
      el.classList.remove('nd-lock');
      if (!(S.news[0] && S.news[0].name === 'mv-end')) { S.news = []; if (MOVK[S.ndKind]) closeNowDetail(); renderNow(r); }
    }
  }
  /* ---------- v8.20 · EXPERIMENTO: Big Buck Bunny como reproductor tipo YouTube Music ----------
     Video espejo (silenciado y sincronizado con la TV) · Cambiar a audio/video · guardar (⊕) · barra para adelantar ·
     aleatorio · anterior/siguiente por capítulo · repetir (todo / uno) · doble toque ±10 s · deslizar para cambiar de capítulo ·
     deslizar hacia abajo o ⌄ para minimizar (mini reproductor) · dispositivo, compartir, fila «A continuación». */
  var YT = { open: false, min: false, audio: false, shuffle: false, rep: 0, drag: null, built: false, lastTap: 0 };
  var YIC = {
    down: '<svg viewBox="0 0 24 24"><path d="M5 9l7 7 7-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    more: '<svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="19" r="1.8" fill="currentColor"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M19.4 13.5l1.6 1.2-1.8 3.1-1.9-.6a7.6 7.6 0 0 1-1.9 1.1L15 20.5h-3.6l-.4-2a7.6 7.6 0 0 1-1.9-1.1l-1.9.6-1.8-3.1 1.6-1.2a7.4 7.4 0 0 1 0-2.2L5.4 10.3l1.8-3.1 1.9.6a7.6 7.6 0 0 1 1.9-1.1l.4-2.2H15l.4 2a7.6 7.6 0 0 1 1.9 1.1l1.9-.6 1.8 3.1-1.6 1.2a7.4 7.4 0 0 1 0 2.2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    full: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-6.5 6.5M10 20H4v-6M4 20l6.5-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    note: '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="6.5" cy="18" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.5" cy="16" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    vid: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor"/></svg>',
    add: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5v9M7.5 12h9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    added: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.5" fill="currentColor"/><path d="M7.5 12.3l3 3 6-6.3" fill="none" stroke="#121212" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    shuf: '<svg viewBox="0 0 24 24"><path d="M3 7h3.5c2 0 3.2 1 4.3 2.6l2.4 4.8C14.3 16 15.5 17 17.5 17H21M3 17h3.5c1.4 0 2.4-.5 3.2-1.4M14.3 8.4C15 7.5 16 7 17.5 7H21M18.5 4.5L21 7l-2.5 2.5M18.5 14.5L21 17l-2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    prev: '<svg viewBox="0 0 24 24"><path d="M6 5v14" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><path d="M19 5.5v13L8.5 12z" fill="currentColor"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M18 5v14" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><path d="M5 5.5v13L15.5 12z" fill="currentColor"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M7 5.5h3.6v13H7zM13.4 5.5H17v13h-3.6z" fill="currentColor"/></svg>',
    rep: '<svg viewBox="0 0 24 24"><path d="M17 3.5L20 6.5 17 9.5M4 12v-1.5a4 4 0 0 1 4-4h12M7 20.5L4 17.5 7 14.5M20 12v1.5a4 4 0 0 1-4 4H4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    dev: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="11" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="13.5" y="8" width="7.5" height="12" rx="1.8" fill="currentColor" opacity=".25" stroke="currentColor" stroke-width="1.8"/><circle cx="17.25" cy="16" r="1.6" fill="currentColor"/></svg>',
    share: '<svg viewBox="0 0 24 24"><circle cx="18" cy="5.5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="6" cy="12" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="18.5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.2 10.8l7.6-4.1M8.2 13.2l7.6 4.1" stroke="currentColor" stroke-width="1.8"/></svg>',
    queue: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4" width="17" height="5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 13.5h16M4 18.5h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
  };
  function ytK() { return YT.k || 'bunny'; }
  function ytChs() { return ytK() === 'recipe' ? rcChapters() : mvScenes(ytK()); }
  /* v8.49 · la receta usa el mismo reproductor que las películas: sus capítulos son los pasos */
  function ytRc() { return ytK() === 'recipe'; }
  function rcChapters() {
    if (S.rcChs) return S.rcChs;
    var RC = C.RECIPE, out = [], last = -1, p, st;
    for (p = 0; p <= RC.dur; p += 0.5) { st = C.recipeStep(p); if (st !== last) { if (out.length) out[out.length - 1].to = p; out.push({ from: p, to: RC.dur, place: RC.steps[st].t, art: ['#3E7A3A', '#1A2A1A', '#0F0F0F'] }); last = st; } }
    S.rcChs = out; return out;
  }
  function rcInfoHtml() {
    var RC = C.RECIPE, cur = (S.room && S.room.recipeStep) || 0, i, h = '<div class="sheet ndsheet mvx rcx"><p class="yt-sec">Acerca de la receta</p>' +
      '<div class="mvx-stats"><div><small>Porciones</small><b>' + esc(RC.portions) + '</b></div><div><small>Tiempo</small><b>' + esc(RC.time) + '</b></div><div><small>Dificultad</small><b>' + esc(RC.level) + '</b></div></div>';
    h += '<h3 class="mvx-sub">Pasos</h3><div class="rcx-steps">';
    for (i = 0; i < RC.steps.length; i++) h += '<div class="rcx-st' + (i === cur ? ' on' : i < cur ? ' done' : '') + '"><span class="n">' + (i < cur ? '✓' : i + 1) + '</span><span class="grow">' + (i === cur ? '<em>En la TV ahora</em>' : '') + '<b>' + esc(RC.steps[i].t) + '</b><small>' + esc(RC.steps[i].d) + '</small></span></div>';
    h += '</div><h3 class="mvx-sub">Ingredientes · ' + RC.ingredients.length + '</h3><div class="rc-ings">';
    for (i = 0; i < RC.ingredients.length; i++) h += '<div><span class="ic">' + RC.ingredients[i].ic + '</span><span class="grow">' + esc(RC.ingredients[i].n) + '</span><b>' + esc(RC.ingredients[i].q) + '</b></div>';
    h += '</div><button class="btn" data-act="recipe">Comprar ingredientes en Shop</button><button class="mv-end" data-act="mvToEnd">Ir al final (demo)</button></div>';
    return h;
  }
  function ytDur() { return ytK() === 'match' ? 90 : ytRc() ? C.RECIPE.dur : (mvDur(ytK()) || 60); }
  function ytCh(p) { return mvSceneAt(ytK(), p == null ? pos() : p); }
  function ytName() { return (ytRc() && C.RECIPE.dish) || mvTitle(ytK()) || (S.cardNow && S.cardNow.title) || ''; }
  function ytPoster() { if (ytRc()) return C.PHOTOS.recipe + '320'; var it = C.byId ? C.byId(ytK()) : null; return (S.cardNow && S.cardNow.image) || (it && it.poster) || ''; }
  function ytBuild() {
    if (YT.built) return; YT.built = true;
    var el = document.createElement('div'); el.id = 'ytm'; el.className = 'ytm'; el.hidden = true;
    el.innerHTML = '<div class="yt-top" id="ytTop"><div class="yt-head"><button class="yt-ic yt-x" data-act="ytClose" aria-label="Cerrar" hidden><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button><span class="yt-ic yt-sp"></span><p>Reproduciendo desde<b>Recomendaciones para ti</b></p><span class="yt-ic"></span></div>' +
      '<div class="yt-media" id="ytMedia" hidden><div class="yt-art" id="ytArt"></div><span class="yt-rip l" id="ytRipL"></span><span class="yt-rip r" id="ytRipR"></span></div>' +
      '<div class="yt-body yt-fix">' +
      '<div class="yt-track"><span class="yt-th" id="ytTh"></span><span class="grow"><b id="ytT"></b><span id="ytS"></span></span><button class="yt-ic yt-add" data-act="ytSave" id="ytAdd" aria-label="Guardar"></button></div>' +
      '<div class="yt-prog" id="ytProg"><div class="yt-bar"><i id="ytFill"></i><b id="ytKnob"></b></div><div class="yt-tm"><span id="ytPos">0:00</span><span id="ytDur">0:00</span></div></div>' +
      '<div class="yt-ctl"><button class="yt-ic sm" data-act="openSubs" aria-label="Títulos y subtítulos"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.5 10.2a2.2 2.2 0 1 0 0 3.6M17 10.2a2.2 2.2 0 1 0 0 3.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button class="yt-ic md" data-key="REW" aria-label="Retroceder"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.5 6.5v11L3.8 12zM20.5 6.5v11L12.8 12z" fill="currentColor"/></svg></button>' +
      '<button class="yt-play" data-key="PLAY" id="ytPlay" aria-label="Reproducir o pausar"></button><button class="yt-ic md" data-key="FF" aria-label="Adelantar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6.5v11l7.7-5.5zM12.5 6.5v11l7.7-5.5z" fill="currentColor"/></svg></button>' +
      '<button class="yt-ic sm" data-act="voice" aria-label="Control por voz"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>' +
      '<div class="yt-row2"><button class="yt-ic sm" data-key="BACK" aria-label="Regresar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.5L4.5 12 9 16.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 12h10a4.5 4.5 0 0 1 4.5 4.5V18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button class="yt-ic sm" data-cmd="home" aria-label="Inicio"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11l8-6.5 8 6.5M6.5 9.5V19h11V9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><span class="grow"></span><button class="yt-ic sm" data-vol="-10" aria-label="Bajar volumen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" fill="currentColor"/><path d="M15.5 12h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button class="yt-ic sm" data-vol="10" aria-label="Subir volumen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" fill="currentColor"/><path d="M15.5 12h5M18 9.5v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>' +
      '</div></div><div class="yt-body yt-scroll">' +
      '<div id="ytFeed"></div>' +
      '<div class="yt-card" hidden><button class="yt-nx" id="ytNx"></button></div>' +
      '<div class="yt-card yt-info" id="ytInfoBox"></div></div><div class="nd-song yt-song" id="ytSong" hidden></div>';
    document.body.appendChild(el);
    var mini = document.createElement('div'); mini.id = 'ytMini'; /* v8.21 · sin mini reproductor: no hay control intermedio */ mini.className = 'yt-mini'; mini.hidden = true;
    mini.innerHTML = '<button class="yt-mx" data-act="ytExpand"><span class="yt-th" id="ytMTh"></span><span class="grow"><b id="ytMT"></b><span id="ytMS"></span></span></button><button class="yt-ic" data-key="PLAY" id="ytMPlay" aria-label="Reproducir o pausar"></button><i class="yt-mbar" id="ytMBar"></i>';
    document.body.appendChild(mini);
    ytWire();
  }
  function ytWire() {
    var media = $('ytMedia'), sx = 0, sy = 0, st = 0;
    /* doble toque a los lados: ±10 s; deslizar a los lados: cambia de capítulo */
    media.addEventListener('pointerdown', function (e) { sx = e.clientX; sy = e.clientY; st = Date.now(); });
    media.addEventListener('pointerup', function (e) {
      if (e.target.closest && e.target.closest('.yt-ic')) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) { if (dx < 0) ytNext(); else ytPrev(true); return; }
      if (Date.now() - st > 300) return;
      var t = Date.now(), r = media.getBoundingClientRect(), side = e.clientX < r.left + r.width / 2 ? 'L' : 'R';
      if (t - YT.lastTap < 320 && YT.lastSide === side) { send({ t: 'key', k: side === 'L' ? 'REW' : 'FF' }); buzz(); var rp = $('ytRip' + side); rp.classList.remove('on'); void rp.offsetWidth; rp.classList.add('on'); YT.lastTap = 0; }
      else { YT.lastTap = t; YT.lastSide = side; }
    });
    /* deslizar hacia abajo desde el encabezado: minimizar */
    var head = document.querySelector('#ytm .yt-head'), hy = 0;
    head.addEventListener('touchstart', function (e) { hy = e.touches[0].clientY; }, { passive: true });

    /* barra de progreso: arrastrar para adelantar o regresar */
    var pr = $('ytProg');
    function at(e) { var b = pr.querySelector('.yt-bar').getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)); }
    pr.addEventListener('pointerdown', function (e) { if (ytLive()) { toast('Es una transmisión en vivo'); return; } YT.drag = at(e) * ytDur(); try { pr.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } pr.classList.add('drag'); ytPaint(); });
    pr.addEventListener('pointermove', function (e) { if (YT.drag != null) { YT.drag = at(e) * ytDur(); ytPaint(); } });
    function end() { if (YT.drag == null) return; send({ t: 'seekTo', p: Math.round(YT.drag * 10) / 10 }); S.ytSeekAt = Date.now(); S.ytSeekP = YT.drag; YT.drag = null; pr.classList.remove('drag'); buzz(); }
    pr.addEventListener('pointerup', end); pr.addEventListener('pointercancel', end);
  }
  /* v8.22 · lo que en Los Pecadores va en la pantalla de información, aquí vive dentro del reproductor:
     respuestas por voz y final (lo más nuevo arriba), luego capítulos y «Acerca del corto» (sinopsis, datos, personajes) */
  function ytFeed() {
    var f = $('ytFeed'); if (!f) return; YT.fed = true;
    S.newsQuiet = true; try { newsRefresh(); } finally { S.newsQuiet = false; }
    f.innerHTML = newsHtml(); paintPlatLogos(f);
    var k = ytK(), d = MVD[k] || null;
    $('ytInfoBox').hidden = k === 'recipe';
    if (k === 'recipe') { $('ytInfoBox').innerHTML = ''; if (!f.innerHTML) f.innerHTML = '<button class="mv-end" data-act="mvToEnd">Ir al final (demo)</button>'; return; }   /* v8.50 · en cocina solo aparece el final */
    if (k === 'match') { $('ytInfoBox').innerHTML = '<p class="yt-sec">Acerca del partido</p>' + ndBaseHtml('match', null); return; }
    $('ytInfoBox').innerHTML = '<div class="sheet ndsheet mvx"><p class="yt-sec">' + (k === 'bunny' ? 'Acerca del corto' : k === 'friends' ? 'Acerca del episodio' : 'Acerca de la película') + '</p>' + mvTopHtml(k, d) + '</div>';
    if (!d && !YT.loading) { YT.loading = true; mvLoad(k, function () { YT.loading = false; if (ytK() === k) ytFeed(); }); }
  }
  function ytTopH() { var t = $('ytTop'); return (t ? t.offsetHeight : 64) + 8; }
  function ytToFeed() { var f = $('ytFeed'), m = $('ytm'); if (!f || !m) return; var top = f.offsetTop - ytTopH(); try { m.scrollTo({ top: top, behavior: 'smooth' }); } catch (e) { m.scrollTop = top; } }
  /* v8.26 · año · género · duración junto al título */
  function ytMeta(k) {
    var d = MVD[k], fb = (MV[k] && MV[k].fallback) || {};
    var y = d && (d.release_date || d.first_air_date || d.air_date) ? String(d.release_date || d.first_air_date || d.air_date).slice(0, 4) : fb.year;
    var g = d && d.genres && d.genres.length ? d.genres.slice(0, 2).map(function (x) { return x.name; }).join(', ') : String(fb.genres || '').split(', ').slice(0, 2).join(', ');
    var rt = d && d.runtime ? d.runtime : +fb.runtime;
    return [y, g, rt ? mvRt(rt) : 'Estreno'].filter(Boolean).join(' · ');
  }
  function ytLive() { return ytK() === 'match'; }
  function ytPos() {
    if (ytLive()) { var c = S.room && S.room.matchStart ? mck() : { min: 0 }; return c.min; } return (S.ytSeekAt && Date.now() - S.ytSeekAt < 1500) ? S.ytSeekP + (Date.now() - S.ytSeekAt) / 1000 : pos(); }
  function ytSync(r) {
    var nk0 = nowDetailsKind(r), mk = mvKind(r) || (nk0 === 'match' ? nk0 : ''), on = !!mk && !S.fake && newsMode();   /* v8.24 · también el partido en vivo */
    if (on && YT.k !== mk) { YT.k = mk; YT.fed = false; }
    if (on) {
      ytBuild();
      var hp = $('ytm').querySelector('.yt-head p'), ht = mk === 'match' ? '<span class="yt-live">● En vivo</span><b>' + 'Liga de la Ciudad · Jornada 12' + '</b>' : mk === 'recipe' ? 'Reproduciendo desde<b>' + esc(C.RECIPE.title) + '</b>' : 'Reproduciendo desde<b>Recomendaciones para ti</b>';
      if (!YT.ended && hp._k !== mk) { hp._k = mk; hp.innerHTML = ht; }
      $('ytm').classList.toggle('live', mk === 'match'); $('ytm').classList.toggle('rcp', mk === 'recipe');
      if (YT.ended) { YT.ended = false; hp._k = null; document.querySelector('#ytm .yt-x').hidden = true; document.querySelector('#ytm .yt-sp').hidden = false; $('ytm').querySelector('.yt-head p').innerHTML = 'Reproduciendo desde<b>Recomendaciones para ti</b>'; }
      if (!YT.open && !YT.min) { YT.open = true; S.ytK = (S.ytK || 0) + 1; }
      YT.open = true; YT.min = false; $('ytm').hidden = false; $('ytMini').hidden = true;
      document.body.classList.toggle('yt-on', YT.open);
      ytPaint();
    } else if (YT.built && YT.open && S.news[0] && (S.news[0].name === 'mv-end' || S.news[0].name === 'rend') && S.cardKind === YT.k) {
      /* terminó: el final se queda dentro del reproductor (sin pantalla extra) hasta que lo cierres con ✕ */
      if (!YT.ended) { YT.ended = true; document.querySelector('#ytm .yt-x').hidden = false; document.querySelector('#ytm .yt-sp').hidden = true; $('ytm').querySelector('.yt-head p').innerHTML = '<b>' + esc(ytName()) + '</b>'; ndSongHide(); ytFeed(); setTimeout(ytToFeed, 150); }
    } else if (YT.built && (YT.open || YT.min)) {
      YT.open = YT.min = false; YT.fed = false; $('ytm').hidden = true; $('ytMini').hidden = true; document.body.classList.remove('yt-on');
      /* saliste con Inicio o Regresar: la tarjeta solo se queda si dejó el final */
      if (!(S.news[0] && (S.news[0].name === 'mv-end' || S.news[0].name === 'rend'))) { S.news = []; if (MOVK[S.ndKind]) closeNowDetail(); renderNow(r); }
    }
  }
  /* v8.52 · cocina: el reproductor solo aparece cuando termina el programa, ya con el final dentro */
  function ytRecipeEnd() {
    ytBuild(); YT.k = 'recipe'; YT.fed = false; S.cardKind = 'recipe';
    S.newsQuiet = true; S.forceNews = true; try { openRecipeEnd(); } finally { S.newsQuiet = false; S.forceNews = false; }
    $('ytm').classList.remove('live', 'fin'); $('ytm').classList.add('rcp');
    YT.open = true; YT.min = false; YT.ended = true; $('ytm').hidden = false; $('ytMini').hidden = true; document.body.classList.add('yt-on');
    document.querySelector('#ytm .yt-x').hidden = false; document.querySelector('#ytm .yt-sp').hidden = true;
    var hp = $('ytm').querySelector('.yt-head p'); hp._k = null; hp.innerHTML = '<b>' + esc(C.RECIPE.title) + '</b>';
    ytPaint(); $('ytm').scrollTop = 0;
  }
  function ytPaint() {
    if (!YT.built || (!YT.open && !YT.min)) return;
    var r = S.room || {}, playing = !!(r.now ? r.now.playing : r.playing), dur = ytDur(), p = YT.drag != null ? YT.drag : Math.max(0, Math.min(dur, ytPos()));
    if (YT.ended) p = dur;
    var chs = ytChs(), i = ytCh(p), ch = chs[i] || {}, art = ch.art || ['#3E7A3A', '#1A2A1A', '#0F0F0F'];
    $('ytm').style.setProperty('--yt-a', art[1]);
    $('ytFill').style.width = (p / dur * 100) + '%'; $('ytKnob').style.left = (p / dur * 100) + '%';
    if (ytLive()) { var mc = S.room && S.room.matchStart ? mck() : { label: '', score: [0, 0] }, M = C.MATCH || {}; var fin = mc.phase === 'FIN'; $('ytPos').textContent = fin ? 'Terminó' : mc.label; $('ytDur').innerHTML = fin ? '<span class="yt-fin">FINAL</span>' : '<span class="yt-live">● EN VIVO</span>';
      var hl = document.querySelector('#ytm .yt-head .yt-live'); if (hl) hl.textContent = fin ? 'Final del partido' : '● En vivo'; if (hl) hl.classList.toggle('done', fin); $('ytm').classList.toggle('fin', fin); }
    else { $('ytPos').textContent = C.fmt(Math.floor(p)); $('ytDur').textContent = C.fmt(dur); }
    $('ytT').textContent = ytName(); $('ytMT').textContent = ytName(); $('ytS').textContent = ytRc() ? [C.RECIPE.portions, C.RECIPE.time, C.RECIPE.level].join(' · ') : !ytLive() && MOVK[ytK()] ? ytMeta(ytK()) : ytLive() ? (M.home ? M.home.name : '') + ' ' + mc.score[0] + '–' + mc.score[1] + ' ' + (M.away ? M.away.name : '') + ' · ' + mc.label : chs.length ? (ch.place || '') + ' · Escena ' + (i + 1) + ' de ' + chs.length : ((S.cardNow && S.cardNow.subtitle) || '');

    var th = 'url(' + ytPoster() + ')'; $('ytTh').style.backgroundImage = th; $('ytMTh').style.backgroundImage = th;
    $('ytMS').textContent = ch.place || 'Blender Foundation'; $('ytMBar').style.width = (p / dur * 100) + '%';
    var pi = playing ? YIC.pause : YIC.play; if ($('ytPlay')._p !== playing) { $('ytPlay')._p = playing; $('ytPlay').innerHTML = pi; $('ytMPlay').innerHTML = pi; }
    var saved = ls.get('cp-yt-saved-' + ytK()) === '1'; $('ytAdd').innerHTML = saved ? YIC.added : YIC.add; $('ytAdd').classList.toggle('on', saved);
    var ni = ytNextIdx(i), nx = chs[ni];
    var nxHtml = nx ? '<span class="yt-nth" style="background:linear-gradient(150deg,' + nx.art[0] + ',' + nx.art[2] + ')"></span><span class="grow"><b>' + esc(nx.place) + '</b><span>' + esc(ytName()) + ' · Escena ' + (ni + 1) + ' · ' + C.fmt(nx.from) + '</span></span>' : '<span class="grow"><b>Fin de la fila</b><span>Activa repetir para volver a empezar</span></span>';
    if ($('ytNx')._h !== nxHtml) { $('ytNx')._h = nxHtml; $('ytNx').innerHTML = nxHtml; }
    if (!YT.fed) ytFeed();
    /* repetir uno: vuelve al inicio del capítulo; repetir todo: vuelve al inicio antes de que termine */
    if (playing && YT.drag == null && !(S.ytSeekAt && Date.now() - S.ytSeekAt < 2000)) {
      if (YT.rep === 2 && ch.to && p >= ch.to - 0.6) ytGo(ch.from);
      else if (YT.rep === 1 && p >= dur - 1.4) ytGo(0);
      else if (YT.shuffle && ch.to && p >= ch.to - 0.6 && i < chs.length - 1 && S.ytShufFrom !== i) { S.ytShufFrom = i; ytNext(); }
    }
  }
  setInterval(function () { if (YT.open || YT.min) ytPaint(); }, 500);
  function ytNextIdx(i) {
    var n = ytChs().length;
    if (YT.shuffle) { var o = []; for (var k = 0; k < n; k++) if (k !== i) o.push(k); if (S.ytShufNext == null || S.ytShufNext === i) S.ytShufNext = o[Math.floor(Math.random() * o.length)]; return S.ytShufNext; }
    return i + 1 < n ? i + 1 : (YT.rep === 1 ? 0 : -1);
  }
  function ytGo(p) { S.ytSeekAt = Date.now(); S.ytSeekP = p; send({ t: 'seekTo', p: p }); ytPaint(); }
  function ytNext() { var i = ytCh(ytPos()), n = ytNextIdx(i); S.ytShufNext = null; if (n < 0) { toast('Es el último capítulo'); return; } ytGo(ytChs()[n].from + 0.05); buzz(); }
  function ytPrev(swipe) { var p = ytPos(), i = ytCh(p), ch = ytChs()[i]; if (!swipe && p - ch.from > 3) { ytGo(ch.from + 0.05); } else ytGo(ytChs()[Math.max(0, i - 1)].from + 0.05); buzz(); }
  function ytMin() { YT.open = false; YT.min = true; $('ytm').hidden = true; document.body.classList.remove('yt-on'); $('ytMini').hidden = S.tab !== 'control'; buzz(); }
  function ytExpand() { YT.min = false; YT.open = true; $('ytMini').hidden = true; $('ytm').hidden = false; document.body.classList.add('yt-on'); $('ytm').classList.remove('in'); void $('ytm').offsetWidth; $('ytm').classList.add('in'); ytPaint(); }
  function ytQueueSheet() {
    var chs = ytChs(), cur = ytCh(ytPos()), h = '<p class="eyebrow">A continuación</p><h2>Escenas de ' + esc(ytName()) + '</h2><p class="sub">' + (YT.shuffle ? 'Aleatorio activado' : 'En orden') + (YT.rep ? ' · ' + (YT.rep === 2 ? 'Repetir este capítulo' : 'Repetir todo') : '') + '</p><div class="mv-list" style="margin-top:12px">';
    for (var i = 0; i < chs.length; i++) h += '<button class="opt' + (i === cur ? ' on' : '') + '" data-ytch="' + i + '"><span class="ic" style="background:linear-gradient(150deg,' + chs[i].art[0] + ',' + chs[i].art[2] + ');color:#fff">' + (i === cur ? '♪' : i + 1) + '</span><span class="grow"><span class="t">' + esc(chs[i].place) + '</span><span class="s">Escena ' + (i + 1) + ' · ' + C.fmt(chs[i].from) + '–' + C.fmt(chs[i].to) + '</span></span></button>';
    openSheet('ytq', h + '</div><button class="btn" data-act="closeSheet" style="margin-top:16px">Listo</button>');
  }
  function ytAct(act, el) {
    if (act === 'ytMin') ytMin();
    else if (act === 'ytExpand') ytExpand();
    else if (act === 'ytClose') { YT.ended = false; YT.open = false; YT.fed = false; $('ytm').hidden = true; document.body.classList.remove('yt-on'); document.querySelector('#ytm .yt-x').hidden = true; document.querySelector('#ytm .yt-sp').hidden = false; $('ytm').querySelector('.yt-head p').innerHTML = 'Reproduciendo desde<b>Recomendaciones para ti</b>'; S.news = []; renderNow(S.room); }
    else if (act === 'ytAudio') { YT.audio = !YT.audio; ytPaint(); toast(YT.audio ? 'Modo audio: se ve la portada' : 'Modo video'); }
    else if (act === 'ytSave') { var sk = 'cp-yt-saved-' + ytK(), sv = ls.get(sk) === '1'; ls.set(sk, sv ? '0' : '1'); buzz(); ytPaint(); toast(sv ? 'Se quitó de tu biblioteca' : 'Guardado en tu biblioteca'); }
    else if (act === 'ytShuf') { YT.shuffle = !YT.shuffle; S.ytShufNext = null; ytPaint(); toast(YT.shuffle ? 'Aleatorio activado' : 'Aleatorio desactivado'); }
    else if (act === 'ytRep') { YT.rep = (YT.rep + 1) % 3; ytPaint(); toast(['Repetir desactivado', 'Repetir todo', 'Repetir este capítulo'][YT.rep]); }
    else if (act === 'ytNext') ytNext();
    else if (act === 'ytPrev') ytPrev(false);
    else if (act === 'ytQueue') ytQueueSheet();
    else if (act === 'ytFull') { var v = $('ytVid'); try { (v.requestFullscreen || v.webkitEnterFullscreen || v.webkitRequestFullscreen).call(v); } catch (e) { toast('Pantalla completa no disponible'); } }
    else if (act === 'ytGear') openSheet('ytq', '<h2>Calidad del video</h2><p class="sub">Solo en tu celular; la TV mantiene su calidad</p><div class="mv-list" style="margin-top:12px">' + ['Automática (recomendada)', 'Alta · 1080p', 'Normal · 480p', 'Ahorro de datos · 144p'].map(function (q, i) { return '<button class="opt' + ((S.ytQ || 0) === i ? ' on' : '') + '" data-ytq="' + i + '"><span class="grow"><span class="t">' + q + '</span></span>' + ((S.ytQ || 0) === i ? '<span class="ic">✓</span>' : '') + '</button>'; }).join('') + '</div>');
    else if (act === 'ytDev') openSheet('ytq', '<h2>Conectar a un dispositivo</h2><div class="mv-list" style="margin-top:12px"><button class="opt on" data-act="closeSheet"><span class="ic">📺</span><span class="grow"><span class="t">' + esc((S.room && S.room.name) || 'Sala') + '</span><span class="s">Reproduciendo ahora</span></span><span class="ic">✓</span></button><button class="opt" data-act="ytHere"><span class="ic">📱</span><span class="grow"><span class="t">Este celular</span><span class="s">Ver aquí con sonido</span></span></button></div>');
    else if (act === 'ytHere') { closeSheet(); var hv = $('ytVid'); YT.audio = false; hv.muted = false; ytPaint(); toast('Ahora también suena en tu celular'); }
    else if (act === 'ytShare') { var url = location.origin; if (navigator.share) { try { navigator.share({ title: ytName(), url: url }).catch(function () {}); } catch (e) { /* ignore */ } } else { openSheet('ytq', '<h2>Compartir</h2><div class="mv-list" style="margin-top:12px"><button class="opt" data-act="ytCopy"><span class="ic">🔗</span><span class="grow"><span class="t">Copiar enlace</span></span></button><button class="opt" data-act="ytCopy"><span class="ic">💬</span><span class="grow"><span class="t">WhatsApp</span></span></button><button class="opt" data-act="ytCopy"><span class="ic">✉️</span><span class="grow"><span class="t">Mensajes</span></span></button></div>'); } }
    else if (act === 'ytCopy') { closeSheet(); try { navigator.clipboard.writeText(ytName() + ' · ' + location.origin); } catch (e) { /* ignore */ } toast('Enlace copiado'); }
    else if (act === 'ytMore') openSheet('ytq', '<h2>' + esc(ytName()) + '</h2><div class="mv-list" style="margin-top:12px"><button class="opt" data-act="ytInfo"><span class="ic">ℹ</span><span class="grow"><span class="t">Información y datos curiosos</span></span></button><button class="opt" data-act="ytShare"><span class="ic">↗</span><span class="grow"><span class="t">Compartir</span></span></button><button class="opt" data-cmd="home"><span class="ic">⏹</span><span class="grow"><span class="t">Dejar de ver en la TV</span></span></button></div><p class="sub" style="margin-top:12px">' + esc((C.BUNNY && C.BUNNY.credit) || '') + '</p>');
    else if (act === 'ytInfo') { closeSheet(); var ib = $('ytInfoBox'); if (ib) { try { $('ytm').scrollTo({ top: ib.offsetTop - ytTopH(), behavior: 'smooth' }); } catch (e) { $('ytm').scrollTop = ib.offsetTop - ytTopH(); } } }
    else return false;
    return true;
  }
  function closeNowDetail() {
    var el = $('nowDetail'); if (el.hidden) return;
    if (el.classList.contains('nd-lock') && mvKind(S.room)) return;
    var rc = $('nowCard').getBoundingClientRect();
    el.style.setProperty('--crad', '16px');
    if (rc.height) { el.style.setProperty('--ct', rc.top + 'px'); el.style.setProperty('--cl', rc.left + 'px'); el.style.setProperty('--cr', (window.innerWidth - rc.right) + 'px'); el.style.setProperty('--cb', (window.innerHeight - rc.bottom) + 'px'); }
    el.classList.remove('open'); S.ndKind = null;
    for (var ni = 0; ni < S.news.length; ni++) { S.news[ni].hot = false; if (S.news[ni].late) { S.news[ni].late = false; S.news[ni].unread = true; } }
    paintNews();
    /* ya se leyó lo que dejó al terminar: la tarjeta se va si en la TV ya no hay nada */
    if (!(S.room && S.room.now && S.room.now.title) && !newsUnread()) { S.news = []; setTimeout(function () { if (!S.ndKind) renderNow(S.room); }, 500); }
    setTimeout(function () { if (!el.classList.contains('open')) el.hidden = true; }, 480);
  }
  $('ndList').addEventListener('scroll', function () { $('nowDetail').classList.toggle('compact', $('ndList').scrollTop > 24); });
  function openNowDetails() {
    var k = nowDetailsKind(S.room);
    if (MOVK[k]) mvOpen('info', k);
    else if (k === 'match') { S.seg = 'lineup'; openPre(); }
    else if (k === 'recipe') openRecipeStart();
  }
  /* ---------- v7.91 · modo película (Los Pecadores): audio inteligente y títulos/subtítulos ---------- */
  var AMODES = [['std', 'Estándar', 'El sonido tal como viene en la película'], ['dialog', 'Diálogos claros', 'Resalta las voces sobre la música y los efectos'], ['night', 'Modo noche', 'Baja los sonidos fuertes para no despertar a nadie']];
  var ALANGS = [['es', 'Español (latino)', 'Doblaje'], ['en', 'Inglés', 'Audio original']];
  var SUBSL = [['off', 'Desactivados', ''], ['es', 'Español (CC)', 'Describe lo que se escucha'], ['en', 'English (CC)', 'Describes what you hear']];
  function lbl(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === v) return list[i][1]; return list[0][1]; }
  function radios(list, cur, attr) {
    var h = '';
    for (var i = 0; i < list.length; i++) h += '<button class="opt radio' + (list[i][0] === cur ? ' on' : '') + '" ' + attr + '="' + list[i][0] + '"><span class="rd"></span><span class="grow"><span class="t">' + esc(list[i][1]) + '</span>' + (list[i][2] ? '<span class="s">' + esc(list[i][2]) + '</span>' : '') + '</span></button>';
    return h;
  }
  function openAudio() {
    openSheet('maudio', '<p class="eyebrow">Los Pecadores</p><h2 style="margin-top:4px">Audio inteligente</h2><p class="sub">Ajusta cómo se escucha la película en la TV</p>' + radios(AMODES, S.room.amode || 'std', 'data-amode'));
  }
  function openSubs() {
    openSheet('msubs', '<p class="eyebrow">Los Pecadores</p><h2 style="margin-top:4px">Títulos y subtítulos</h2>' +
      '<p class="lf">Audio</p>' + radios(ALANGS, S.room.alang || 'es', 'data-alang') + '<p class="lf">Subtítulos</p>' + radios(SUBSL, S.room.subs || 'off', 'data-subs'));
  }
  function paintMvMode(r) {
    var on = !S.fake && !!mvKind(r);
    document.body.classList.toggle('mv-mode', !!on);
    var was = S.wasMv; S.wasMv = on;
    if (!on) { if (S.sheet === 'maudio' || S.sheet === 'msubs') closeSheet(); if (was && $('voiceOv') && !$('voiceOv').hidden) voClose(); return; }
    $('mvfS').textContent = (r.subs && r.subs !== 'off') ? lbl(SUBSL, r.subs) : 'Desactivados · ' + lbl(ALANGS, r.alang || 'es'); $('mvfS').parentNode.classList.toggle('on', !!r.subs && r.subs !== 'off');
  }
  /* ---------- v7.94 · control por voz (modo película): reconocimiento del navegador si existe; si no, frases de ejemplo ---------- */
  var VO_CHIPS = ['¿Quién sale en esta escena?', '¿Dónde es esta escena?', '¿Qué está usando?', 'Pausa', 'Continúa', 'Adelanta', 'Regresa 30 segundos', 'Sube el volumen', 'Baja el volumen', 'Subtítulos en español', 'Quita los subtítulos', 'Ir al inicio'];
  function voNorm(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!.,]/g, '').trim(); }
  /* interpreta la frase y regresa [texto para mostrar, acción] */
  function voParse(raw) {
    var t = voNorm(raw), r = S.room || {}, playing = !!(r.now ? r.now.playing : r.playing);
    var inMv = !!mvKind(r);
    if (/(quien|que actor|que actriz|actores|actriz|actor|reparto)/.test(t)) return inMv ? ['Quién sale en esta escena', function () { mvAsk('actor', raw); }] : ['Solo disponible en películas', function () {}];
    if (/(usando|que (trae|traen|lleva|llevan|tiene puesto|tienen puesto|viste|visten)|que ropa|outfit|vestuario|donde (lo )?(compro|consigo)|comprar)/.test(t)) return inMv ? ['Qué está usando', function () { mvAsk('wear', raw); }] : ['Solo disponible en películas', function () {}];
    if (/(donde|locacion|lugar|ubicacion|se filmo)/.test(t)) return inMv ? ['Locación de la escena', function () { mvAsk('loc', raw); }] : ['Solo disponible en películas', function () {}];
    if (/\b(inicio|home|menu principal|pantalla principal)\b/.test(t)) return ['Ir al inicio', function () { send({ t: 'home' }); }];
    if (/\b(atras|regresar|volver)\b/.test(t) && !/segundo|minuto/.test(t)) return ['Regresar', function () { send({ t: 'key', k: 'BACK' }); }];
    if (/(quita|apaga|desactiva|sin).*subtitulo/.test(t)) return ['Subtítulos desactivados', function () { send({ t: 'subs', v: 'off' }); }];
    if (/subtitulo.*(ingles|english)/.test(t)) return ['Subtítulos en inglés', function () { send({ t: 'subs', v: 'en' }); }];
    if (/subtitulo/.test(t)) return ['Subtítulos en español', function () { send({ t: 'subs', v: 'es' }); }];
    if (/audio.*(ingles|original)/.test(t)) return ['Audio en inglés', function () { send({ t: 'alang', v: 'en' }); }];
    if (/audio.*(espanol|latino|doblad)/.test(t)) return ['Audio en español', function () { send({ t: 'alang', v: 'es' }); }];
    if (/(silencio|silencia|mute|calla)/.test(t)) return ['Silencio', function () { send({ t: 'mute' }); }];
    if (/(sube|subir|mas fuerte|aumenta).*(volumen)?/.test(t) && /(volumen|fuerte|sube)/.test(t)) return ['Subir volumen', function () { send({ t: 'vol', d: 10 }); }];
    if (/(baja|bajar|mas bajo|disminuye)/.test(t)) return ['Bajar volumen', function () { send({ t: 'vol', d: -10 }); }];
    if (/(adelanta|avanza|siguiente)/.test(t)) return ['Adelantar 30 segundos', function () { send({ t: 'key', k: 'FF' }); }];
    if (/(regresa|retrocede|atrasa|repite)/.test(t)) return ['Regresar 30 segundos', function () { send({ t: 'key', k: 'REW' }); }];
    if (/(pausa|pausar|deten|para\b|alto)/.test(t)) return ['Pausa', function () { if (playing) send({ t: 'key', k: 'PLAY' }); }];
    if (/(continua|reproduce|play|sigue|reanuda|dale)/.test(t)) return ['Reproducir', function () { if (!playing) send({ t: 'key', k: 'PLAY' }); }];
    return null;
  }
  function voEl() {
    var el = $('voiceOv'); if (el) return el;
    el = document.createElement('div'); el.id = 'voiceOv'; el.hidden = true;
    var h = '<div class="vo-card"><button class="vo-mic" data-act="voMic" aria-label="Hablar"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>' +
      '<p class="vo-st" id="voSt">Te escucho…</p><p class="vo-tx" id="voTx"></p><p class="vo-hint">Prueba diciendo</p><div class="vo-chips">';
    for (var i = 0; i < VO_CHIPS.length; i++) h += '<button data-vosay="' + esc(VO_CHIPS[i]) + '">«' + esc(VO_CHIPS[i]) + '»</button>';
    el.innerHTML = h + '</div><button class="vo-x" data-act="voClose">Cerrar</button></div>';
    el.addEventListener('click', function (e) { if (e.target === el) voClose(); });
    document.body.appendChild(el); return el;
  }
  function voSet(st, tx, on) { $('voSt').textContent = st; $('voTx').textContent = tx || ''; $('voiceOv').querySelector('.vo-mic').classList.toggle('on', !!on); }
  function voRun(raw) {
    var p = voParse(raw);
    if (!p) { voSet('No entendí, intenta otra vez', '«' + raw + '»', false); return; }
    voSet('Listo: ' + p[0], '«' + raw + '»', false); buzz(); p[1]();
    send({ t: 'notice', text: '🎙 ' + (S.name || 'Celular') + ': «' + raw + '»' });
    clearTimeout(S.voT); S.voT = setTimeout(voClose, 1600);
  }
  function voListen() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (S.voRec) { try { S.voRec.abort(); } catch (e) { /* ignore */ } S.voRec = null; }
    if (!SR) { voSet('Elige una frase para probar', 'El dictado no está disponible en este navegador', false); return; }
    var rec; try { rec = new SR(); } catch (e) { voSet('Elige una frase para probar', '', false); return; }
    S.voRec = rec; rec.lang = 'es-MX'; rec.interimResults = true; rec.maxAlternatives = 1;
    var done = false;
    rec.onresult = function (e) { var r = e.results[e.results.length - 1], t = r[0].transcript; $('voTx').textContent = '«' + t + '»'; if (r.isFinal && !done) { done = true; voRun(t); } };
    rec.onerror = function () { if (!done) voSet('No pude escucharte', 'Toca el micrófono o elige una frase', false); };
    rec.onend = function () { S.voRec = null; if (!done && !$('voiceOv').hidden) $('voiceOv').querySelector('.vo-mic').classList.remove('on'); };
    try { rec.start(); voSet('Te escucho…', '', true); } catch (e) { voSet('Elige una frase para probar', '', false); }
  }
  function openVoice() {
    clearTimeout(S.voT); var el = voEl(), mv = !!mvKind(S.room);
    /* las preguntas de escena solo aparecen en películas */
    var ch = el.querySelectorAll('[data-vosay]'); for (var i = 0; i < ch.length; i++) if (/escena|ubt|usando/.test(ch[i].getAttribute('data-vosay'))) ch[i].hidden = !mv;
    el.hidden = false; buzz(); voListen();
  }
  function voClose() { clearTimeout(S.voT); if (S.voRec) { try { S.voRec.abort(); } catch (e) { /* ignore */ } S.voRec = null; } var el = $('voiceOv'); if (el) el.hidden = true; }
  function fakeCommand(cmd) {
    var f = S.fake, n = f.name;
    if (cmd.t === 'peek' || cmd.t === 'vote') return;
    if (cmd.t === 'power') { f.state = f.state === 'sleep' ? 'on' : 'sleep'; toast(n + (f.state === 'sleep' ? ' en reposo' : ' encendida') + ' (simulado)'); renderHeader(); return; }
    if (f.state === 'sleep') { toast(n + ' está en reposo · toca ⏻'); return; }
    if (cmd.t === 'vol') { f.vol = Math.max(0, Math.min(100, typeof cmd.v === 'number' ? cmd.v : f.vol + cmd.d)); f.muted = false; toast(n + ' · volumen ' + f.vol + ' (simulado)'); renderHeader(); return; }
    if (cmd.t === 'mute') { f.muted = !f.muted; toast(n + (f.muted ? ' en silencio' : ' con sonido') + ' (simulado)'); renderHeader(); return; }
    if (cmd.t === 'app') { toast('Abriendo ' + APP_NAMES[cmd.id] + ' en ' + n + ' (simulado)'); return; }
    if (cmd.t === 'chstep') { toast(n + ' · canal ' + (cmd.d > 0 ? '▲' : '▼') + ' (simulado)'); return; }
    if (cmd.t === 'key') { toast(n + ' · ' + ({ UP: '▲', DOWN: '▼', LEFT: '◀', RIGHT: '▶', OK: 'OK', BACK: 'Regresar', PLAY: '⏯', REW: '⏪', FF: '⏩' }[cmd.k] || cmd.k) + ' (simulado)'); return; }
    toast('Enviado a ' + n + ' (simulado)');
  }

  /* ---------- helpers de estado ---------- */
  function pos() { var r = S.room; if (!r) return 0; return r.playing ? r.pos + Math.max(0, (Date.now() - r.posAt) / 1000) : r.pos; }
  function mck() { return C.matchClock(Math.max(0, Date.now() - (S.room.matchStart || Date.now()))); }
  function matchMinute() { return mck().label; }
  function sceneNow() { return C.SERIES.scenes[C.sceneAt(pos())]; }
  function soundtrack() { try { return JSON.parse(ls.get('cp-soundtrack') || '[]'); } catch (e) { return []; } }
  function saveSong(song) {
    var list = soundtrack(), key = song.t + '|' + song.a;
    for (var i = 0; i < list.length; i++) if (list[i].t + '|' + list[i].a === key) { toast('Ya está en tu soundtrack'); return; }
    list.unshift(song); ls.set('cp-soundtrack', JSON.stringify(list.slice(0, 20)));
    send({ t: 'save', what: song.t }); toast('Guardada en tu soundtrack'); render();
  }

  /* ---------- render ---------- */
  function render() {
    var r = S.room; if (!r) return;
    if (S.fake) { renderHeader(); renderNow(null); paintMvMode(null); return; }
    renderHeader(); renderGame(); renderPad2(); renderNow(r); paintMvMode(r); mvAutoDetail(r);
    /* v7.35 · momentos del partido: al elegirlo (previa), jugada clave (gol) y medio tiempo llegan como hojas */
    /* v7.63 · un solo QR: la TV abrió ¿Qué vemos? y anunció su sala → este celular entra solo al juego */
    if (S.skipSwipe === undefined) S.skipSwipe = params.get('stay') && r.swipe ? r.swipe.seq : 0;   /* volvió del juego con "Volver al control": no lo regreses a esa misma partida */
    if (r.screen === 'swipe' && r.swipe && r.swipe.code && r.swipe.seq !== S.skipSwipe && Date.now() - (r.swipe.at || 0) < 45000 && !S.toSwipe && !CP.DEMO) {
      S.toSwipe = true; toast('Entrando a ¿Qué vemos?…');
      setTimeout(function () { location.href = '../?sala=' + r.swipe.code + '&auto=1&cp=' + S.code + '&name=' + encodeURIComponent(S.name || ''); }, 700);
      return;
    }
    var inMatch = r.screen === 'player' && r.content === 'match';
    if (S.mevSeen === undefined) S.mevSeen = r.mev ? r.mev.seq : 0;
    if (r.mev && r.mev.seq !== S.mevSeen) { S.mevSeen = r.mev.seq; if (inMatch) { openMoment(r.mev.k); buzz(); setTimeout(buzz, 180); } }
    if (!inMatch && /^(mpre|mgoal|mht)$/.test(S.sheet || '')) closeSheet();
    if (S.tab === 'ahora') renderAhora();
    /* receta: llega sola a los pocos segundos de empezar el video (la TV no se pausa) */
    if (S.recipeSeen === undefined) S.recipeSeen = r.recipeSeq || 0;
    if (r.recipeSeq && r.recipeSeq !== S.recipeSeen) { S.recipeSeen = r.recipeSeq; openRecipeStart(); }
    if (S.sheet === 'recipe' && S.rcTab === 'pasos' && S.rcStepShown !== (r.recipeStep || 0)) openRecipe();
    if (S.sheet === 'match' && (r.playing || r.screen !== 'player' || r.content !== 'match')) closeSheet();   /* se reanudó o cambió de canal */
    /* pausa en un canal: sugerencia (On Demand renta o Anytime) */
    mvWatch(r);
    if (S.offerSeen === undefined) S.offerSeen = r.offer ? r.offer.seq : 0;
    if (r.offer && r.offer.seq !== S.offerSeen) { S.offerSeen = r.offer.seq; showOffer(r.offer); }
  }
  function renderAhora() {
    var r = S.room, el = $('ahora'), html = '';
    if (r.screen === 'player' && r.content === 'match') {
      var m = C.MATCH;
      var ck0 = mck();
      html += '<p class="eyebrow">Partido en vivo · ' + ck0.label + '</p><h2 style="margin-top:4px">' + m.home.name + ' ' + ck0.score[0] + ' – ' + ck0.score[1] + ' ' + m.away.name + '</h2>';
      html += matchInfoHtml(SEG_LIVE);
      el.innerHTML = html; return;
    }
    if (r.screen === 'player' && r.content === 'series') {
      var sc = sceneNow();
      html += '<p class="eyebrow">En esta escena · ' + esc(sc.place) + '</p><h2 style="margin-top:4px">Los Pecadores</h2>';
      html += '<div style="margin-top:16px">' + (r.playing
        ? '<button class="btn" data-act="pause">❚❚  Pausar y descubrir en la TV</button>'
        : '<button class="btn ghost" data-act="play">▶  Seguir viendo</button>') + '</div>';
      html += '<div class="sec"><p class="sec-h">Personajes</p><div class="card">';
      for (var c = 0; c < sc.cast.length; c++) html += '<div class="item"><span class="av">' + esc(sc.cast[c][0].charAt(0)) + '</span><div class="grow"><div class="t">' + esc(sc.cast[c][0]) + '</div><div class="s">Interpretado por ' + esc(sc.cast[c][1]) + '</div></div></div>';
      html += '</div></div>';
      html += '<div class="sec"><p class="sec-h">Productos de la escena</p><div class="card">';
      for (var p = 0; p < sc.products.length; p++) html += '<div class="item"><span class="av">🛍</span><div class="grow"><div class="t">' + esc(sc.products[p][0]) + '</div><div class="s">' + esc(sc.products[p][1]) + '</div></div><button class="btn sm ghost" data-act="product" data-i="' + p + '">Ver</button></div>';
      html += '</div></div>';
      el.innerHTML = html; return;   /* el soundtrack de Los Pecadores llega al terminar la película */
    }
    html += '<div class="empty"><p class="eyebrow">Ahora en la TV</p><h2 style="margin-top:8px">Elige algo para ver</h2><p class="muted">Aquí verás información de lo que se está reproduciendo: personajes, canciones, productos o la alineación del partido.</p><div class="stack">' +
      '<button class="btn" data-open="match">Ver el partido en vivo</button><button class="btn ghost" data-open="series" data-from="">Ver Los Pecadores</button><button class="btn ghost" data-cmd="game">Jugar Atrapa estrellas</button></div></div>';
    html += soundtrackHtml();
    el.innerHTML = html;
  }
  /* Alineación / Estadísticas / Datos del partido: se usa en "Ahora en la TV" y en la hoja que sale al pausar */
  var SEG_NAMES = { lineup: ['Alineaciones', 'las alineaciones'], h2h: ['Historial', 'el historial'], table: ['Tabla', 'la tabla de posiciones'], inj: ['Lesionados', 'los lesionados'], stats: ['Estadísticas', 'las estadísticas'] };
  var SEG_PRE = ['lineup', 'h2h', 'table', 'inj'], SEG_LIVE = ['lineup', 'stats', 'h2h', 'table', 'inj'];
  function statBars(list) {
    var m = C.MATCH, html = '';
    for (var i = 0; i < list.length; i++) {
      var s = list[i], tot = (s[1] + s[2]) || 1;
      html += '<div class="stat"><div class="row"><span>' + s[1] + s[3] + '</span><span class="muted">' + s[0] + '</span><span>' + s[2] + s[3] + '</span></div><div class="bars"><i style="flex:' + s[1] / tot + ';background:' + m.home.color + '"></i><i style="flex:' + s[2] / tot + ';background:' + m.away.color + '"></i></div></div>';
    }
    return html;
  }
  /* tabla: [equipo, PJ, PTS, DG]; resalta a los dos equipos del partido */
  function tableHtml(rows, moves) {
    var m = C.MATCH, h = '<div class="mtable"><div class="mt-h"><span>#</span><span class="grow">Equipo</span><span>PJ</span><span>DG</span><span>PTS</span></div>';
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], hl = r[0] === m.home.name ? m.home.color : r[0] === m.away.name ? m.away.color : '', mv = moves ? moves[r[0]] : 0;
      h += '<div class="mt-r' + (hl ? ' hl' : '') + '"' + (hl ? ' style="--tc:' + hl + '"' : '') + '><span>' + (i + 1) + '</span><span class="grow">' + esc(r[0]) +
        (moves ? (mv > 0 ? ' <em class="up">▲' + mv + '</em>' : mv < 0 ? ' <em class="dn">▼' + (-mv) + '</em>' : '') : '') + '</span><span>' + r[1] + '</span><span>' + (r[3] > 0 ? '+' : '') + r[3] + '</span><b>' + r[2] + '</b></div>';
    }
    return h + '</div>';
  }
  /* Alineaciones / Historial / Tabla / Lesionados (y Estadísticas en vivo): previa, pausa y "Ahora en la TV" */
  function matchInfoHtml(segs) {
    var m = C.MATCH, html = '', i;
    segs = segs || SEG_LIVE; if (segs.indexOf(S.seg) < 0) S.seg = segs[0];
    if (!S.peeked[S.seg]) { S.peeked[S.seg] = true; send({ t: 'peek', what: SEG_NAMES[S.seg][1] }); }
    html += '<div class="seg mseg">';
    for (i = 0; i < segs.length; i++) html += '<button data-seg="' + segs[i] + '"' + (S.seg === segs[i] ? ' class="on"' : '') + '>' + SEG_NAMES[segs[i]][0] + '</button>';
    html += '</div>';
    if (S.seg === 'lineup') {
      html += '<div class="lineup">' + team(m.home, m.lineups.home) + team(m.away, m.lineups.away) + '</div>';
    } else if (S.seg === 'stats') {
      html += statBars(m.stats);
    } else if (S.seg === 'h2h') {
      var rc = m.h2h.record;
      html += '<div class="h2h"><div><b style="color:' + m.home.color + '">' + rc[0] + '</b><span>' + esc(m.home.name) + '</span></div><div><b>' + rc[2] + '</b><span>Empates</span></div><div><b style="color:' + m.away.color + '">' + rc[1] + '</b><span>' + esc(m.away.name) + '</span></div></div>';
      html += '<p class="sec-h" style="margin-top:16px">Últimos 5 partidos</p>';
      for (i = 0; i < m.h2h.last.length; i++) html += '<div class="mrow"><div class="grow"><div class="t">' + esc(m.h2h.last[i][0]) + '</div><div class="s">' + esc(m.h2h.last[i][1]) + '</div></div></div>';
      html += '<div class="mfact">' + esc(m.facts[2]) + '</div>';
    } else if (S.seg === 'table') {
      html += '<p class="sec-h" style="margin-top:4px">Liga de la Ciudad · antes de la jornada 12</p>' + tableHtml(m.table);
    } else if (S.seg === 'inj') {
      var tms = [['home', m.home], ['away', m.away]];
      for (var t = 0; t < 2; t++) {
        html += '<p class="sec-h" style="margin-top:' + (t ? 16 : 4) + 'px"><span class="sw" style="background:' + tms[t][1].color + '"></span>' + esc(tms[t][1].name) + '</p>';
        for (i = 0; i < m.injuries.length; i++) if (m.injuries[i][0] === tms[t][0]) {
          var j = m.injuries[i];
          html += '<div class="mrow"><span class="inj">✚</span><div class="grow"><div class="t">' + esc(j[1]) + ' <em>' + j[2] + '</em></div><div class="s">' + esc(j[3]) + ' · ' + esc(j[4]) + '</div></div></div>';
        }
      }
    }
    return html;
  }
  /* Al pausar el partido, el celular abre sus datos + la repetición en Anytime */
  function openMatchSheet() {
    var m = C.MATCH, of = C.offerSource('match').offer, ck = mck();
    openSheet('match', '<p class="eyebrow">Pausaste el partido · ' + ck.label + '</p><h2 style="margin-top:4px">' + esc(m.home.name) + ' ' + ck.score[0] + ' – ' + ck.score[1] + ' ' + esc(m.away.name) + '</h2>' +
      matchInfoHtml(SEG_LIVE) +
      (of ? '<div class="mreplay"><div class="grow"><div class="t">' + esc(of.line) + '</div><div class="s">Disponible en Anytime · desde el inicio</div></div><button class="btn sm ghost" data-act="offerGo" data-ch="match">Ver en la TV</button></div>' : '') +
      '<button class="btn" data-act="play" style="margin-top:16px">▶  Seguir viendo el partido</button>');
  }

  /* ---------- v7.35 · Partido en tres momentos (bottom sheets) ----------
     1) al elegirlo: alineaciones, historial, tabla y lesionados
     2) jugada clave (gol al 27'): repetición desde otro ángulo, dato del goleador y cómo cambia la tabla
     3) medio tiempo: estadísticas, mapa de calor, mejores jugadas, encuesta y promociones de patrocinadores */
  function openMoment(k) {
    S.mAng = 0; S.mPlay = 0;
    if (k === 'pre') { S.seg = 'lineup'; S.mVote = null; S.mHeat = 'home'; openPre(); }
    else if (k === 'goal') openGoal();
    else if (k === 'ht') openHT();
    else if (k === 'fin') { S.mFPlay = 0; openFinal(); }
  }
  /* v8.34 · al terminar el partido: la tabla con el resultado final, las mejores jugadas y las estadísticas finales */
  function openFinal() {
    var m = C.MATCH, F = m.final || {}, ck = mck(), gt = goalTable(), pos = 0, i;
    for (i = 0; i < gt.rows.length; i++) if (gt.rows[i][0] === m.home.name) pos = i + 1;
    var h = '<p class="eyebrow">Final del partido</p><h2 style="margin-top:4px">' + esc(m.home.name) + ' ' + ck.score[0] + ' – ' + ck.score[1] + ' ' + esc(m.away.name) + '</h2><p class="sub">Gol: ' + esc(m.goal.scorer) + ' ' + m.goal.min + '\'</p>';
    h += '<p class="sec-h">Así quedó la tabla</p><p class="sub" style="margin-top:-2px">' + esc(m.home.name) + ' gana y sube al ' + pos + '.º lugar</p>' + tableHtml(gt.rows, gt.moves);
    if (F.plays && F.plays.length) h += '<p class="sec-h" style="margin-top:16px">Mejores jugadas</p>' + playsBlock(F.plays, S.mFPlay || 0, 'mFPlay', ck);
    if (F.mvp) h += '<p class="sec-h" style="margin-top:16px">Jugador del partido</p><div class="scorer"><span class="num" style="background:' + m.home.color + '">' + esc(F.mvp[1].split('· ')[1] || '') + '</span><div class="grow"><div class="t">' + esc(F.mvp[0]) + '</div><div class="s">' + esc(F.mvp[1]) + '</div><div class="nth">⭐ ' + esc(F.mvp[2]) + '</div></div></div>';
    if (F.stats) h += '<p class="sec-h" style="margin-top:16px">Estadísticas finales</p>' + statBars(F.stats);
    h += '<button class="btn" data-act="closeSheet" style="margin-top:16px">Listo</button>';
    openSheet('mfin', h);
  }
  function reSheet(fn) { var st = $('sheet').scrollTop; S.newsEdit = true; try { fn(); } finally { S.newsEdit = false; } $('sheet').scrollTop = st; }
  function openPre() {
    var m = C.MATCH;
    openSheet('mpre', '<p class="eyebrow">Empieza el partido · ' + esc(m.sub) + '</p><h2 style="margin-top:4px">' + esc(m.home.name) + ' vs. ' + esc(m.away.name) + '</h2>' +
      '<p class="sub">Todo lo que tienes que saber antes de verlo</p>' + matchInfoHtml(SEG_PRE) +
      '<button class="btn" data-act="closeSheet" style="margin-top:16px">Ver el partido</button>');
  }
  var ANGLES = ['Cámara aérea', 'Detrás de la portería', 'Cámara lateral'];
  /* repetición simulada: vista aérea animada (SVG) o la toma desde otra cámara con acercamiento */
  function replayHtml(ang, label) {
    var h = '<div class="rp">';
    if (ang === 0) {
      h += '<svg class="rp-pitch" viewBox="0 0 320 180" aria-label="Repetición vista aérea">' +
        '<rect width="320" height="180" fill="#2E7D49"/><g fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1.5"><rect x="6" y="6" width="308" height="168"/><line x1="160" y1="6" x2="160" y2="174"/><circle cx="160" cy="90" r="22"/><rect x="262" y="48" width="52" height="84"/><rect x="296" y="72" width="18" height="36"/></g>' +
        '<rect x="314" y="78" width="5" height="24" fill="#fff"/>' +
        '<g fill="#D9364F"><circle cx="300" cy="92" r="5"/><circle cx="262" cy="70" r="5"/><circle cx="265" cy="112" r="5"/><circle cx="240" cy="90" r="5"/></g>' +
        '<g fill="#2F6FE0" stroke="#fff" stroke-width="1"><circle r="5.5"><animateMotion dur="5s" repeatCount="indefinite" path="M200,150 L240,150 L240,150"/></circle>' +
        '<circle r="5.5"><animateMotion dur="5s" repeatCount="indefinite" keyPoints="0;0;1;1" keyTimes="0;.35;.6;1" calcMode="linear" path="M215,70 L276,96"/></circle></g>' +
        '<text font-size="9" fill="#fff" font-weight="700"><tspan x="196" y="168">Rotondi</tspan></text>' +
        '<circle r="3.5" fill="#fff" stroke="#111" stroke-width="1"><animateMotion dur="5s" repeatCount="indefinite" keyPoints="0;0.06;0.45;0.55;1;1" keyTimes="0;.2;.45;.6;.75;1" calcMode="linear" path="M200,150 L240,150 L276,96 L281,96 L316,84"/></circle>' +
        '<path d="M240,150 L276,96 L316,84" fill="none" stroke="rgba(255,255,255,.7)" stroke-width="1.4" stroke-dasharray="4 4"/></svg>';
    } else {
      h += '<div class="rp-cam a' + ang + '" style="background-image:url(' + C.PHOTOS.match + '900)"></div>';
    }
    h += '<span class="rp-tag">REPETICIÓN · ' + esc(label || ANGLES[ang]) + '</span><span class="rp-bar"><i></i></span></div>';
    return h;
  }
  function goalTable() {
    var m = C.MATCH, ck = mck(), d = ck.score[0] - ck.score[1], before = {}, rows = [], i;
    for (i = 0; i < m.table.length; i++) {
      var r = m.table[i].slice(); before[r[0]] = i;
      if (r[0] === m.home.name) { r[1]++; r[2] += 3; r[3] += d; } else if (r[0] === m.away.name) { r[1]++; r[3] -= d; }
      rows.push(r);
    }
    rows.sort(function (a, b) { return b[2] - a[2] || b[3] - a[3] || before[a[0]] - before[b[0]]; });
    var moves = {};
    for (i = 0; i < rows.length; i++) moves[rows[i][0]] = before[rows[i][0]] - i;
    return { rows: rows, moves: moves };
  }
  /* v8.38 · Jugada clave: nombre de la jugada e involucrados (con su posición) arriba, luego las repeticiones por ángulo */
  var POSN = { POR: 'Portero', DEF: 'Defensa', MED: 'Mediocampista', DEL: 'Delantero' };
  function lineupOf(name) { var L = (C.MATCH.lineups && C.MATCH.lineups.home) || []; for (var i = 0; i < L.length; i++) if (L[i][1] === name) return L[i]; return null; }
  /* v8.39 · tarjeta de jugada estilo «ficha de jugador»: imagen del jugador, nombre, la jugada y, si es gol, el marcador */
  function playWho(title, desc) {
    var L = C.MATCH.lineups || {}, txt = (title || '') + ' ' + (desc || '');
    for (var side in { home: 1, away: 1 }) { var l = L[side] || []; for (var i = 0; i < l.length; i++) if (txt.indexOf(l[i][1]) >= 0) return { name: l[i][1], num: l[i][0], pos: POSN[l[i][2]] || l[i][2], side: side }; }
    var m = C.MATCH; if (txt.indexOf(m.away.name) >= 0) return { name: m.away.name, side: 'away', team: true }; return { name: m.home.name, side: 'home', team: true };
  }
  function crest(t) { return '<span class="pk-crest" style="background:' + t.color + '">' + esc(t.short || t.name.slice(0, 3)) + '</span>'; }
  function playerPic(w, t) {
    return '<span class="pk-pic" style="--tc:' + t.color + '"><svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="22" r="11" fill="rgba(255,255,255,.92)"/><path d="M10 62c1-14 10-22 22-22s21 8 22 22z" fill="rgba(255,255,255,.92)"/></svg>' + '<img class="pk-ph" alt="" loading="lazy" src="https://loremflickr.com/160/160/soccer,football?lock=' + picLock(w.name || '') + '" onerror="this.remove()">' + (w.num ? '<b>' + esc(w.num) + '</b>' : '') + '</span>';
  }
  function picLock(n) { var x = 7, i; for (i = 0; i < n.length; i++) x = (x * 31 + n.charCodeAt(i)) % 9973; return x + 1; }
  function playCard(min, title, desc, o) {
    o = o || {}; var m = C.MATCH, w = o.who || playWho(title, desc), t = w.side === 'away' ? m.away : m.home, goal = /^gol/i.test(title);
    var h = '<' + (o.act ? 'button data-act="' + o.act + '" data-i="' + o.i + '"' : 'div') + ' class="pk' + (o.sel ? ' on' : '') + '" style="--tc:' + t.color + '">';
    h += '<div class="pk-top">' + (w.team ? crest(t).replace('pk-crest', 'pk-crest pk-big') : playerPic(w, t)) + '<div class="pk-mid"><div class="pk-n">' + esc(w.name) + '</div>' +
      '<div class="pk-tags"><span>' + (goal ? '⚽ ' : '') + esc(title.replace(/ de .*$/, '')) + ' · ' + esc(min) + '</span>' + (w.pos ? '<span>' + esc(w.pos) + '</span>' : '') + (o.extra ? '<span>' + esc(o.extra) + '</span>' : '') + '</div></div>' + crest(t) + '</div>';
    if (goal && o.score) h += '<div class="pk-score">' + crest(m.home) + '<b>' + o.score[0] + '<i>–</i>' + o.score[1] + '</b>' + crest(m.away) + '</div>';
    return h + '</' + (o.act ? 'button' : 'div') + '>';
  }
  /* la jugada elegida: su tarjeta, la repetición y los ángulos; abajo las demás para tocarlas */
  function playsBlock(list, sel, act, ck) {
    var p = list[sel], h = playCard(p[0], p[1], p[2], { score: /^gol/i.test(p[1]) ? (C.MATCH.goal && p[0] === C.MATCH.goal.min + "'" ? [2, 0] : ck.score) : null }) +
      '<div style="margin-top:10px">' + replayHtml(S.mAng || 0, p[0] + ' ' + p[1]) + '</div>' + anglesHtml() + '<div class="pk-list">';
    for (var i = 0; i < list.length; i++) if (i !== sel) h += playCard(list[i][0], list[i][1], list[i][2], { act: act, i: i, mini: true });
    return h + '</div>';
  }
  function pollTot() { var H = C.MATCH.halftime, t = 0; for (var i = 0; i < H.poll.length; i++) t += H.poll[i][2] + (S.mVote === i ? 1 : 0); return t; }
  function pollBanner() {
    var H = C.MATCH.halftime, v = S.mVote;
    if (v == null) return '<button class="poll-bn" data-act="pollOpen"><span class="pb-ic">🏆</span><span class="pb-tx"><small>Encuesta del medio tiempo</small><b>¿Quién fue el mejor del primer tiempo?</b><em>' + H.poll.length + ' candidatos · 1,248 votos</em></span><span class="pb-go">Votar</span></button>';
    var pc = Math.round((H.poll[v][2] + 1) / pollTot() * 100);
    return '<button class="poll-bn done" data-act="pollOpen"><span class="pb-ic">✅</span><span class="pb-tx"><small>Ya votaste</small><b>' + esc(H.poll[v][0]) + ' · ' + pc + '%</b><em>Toca para ver los resultados</em></span><span class="pb-go">Ver</span></button>';
  }
  function openPoll() {
    var H = C.MATCH.halftime, m = C.MATCH, h = '<p class="eyebrow">Encuesta del medio tiempo</p><h2>¿Quién fue el mejor del primer tiempo?</h2>', i;
    if (S.mVote == null) {
      h += '<p class="sub">Toca a tu jugador para votar</p><div class="pk-list">';
      for (i = 0; i < H.poll.length; i++) { var w = playWho(H.poll[i][0], ''); h += '<button class="pk poll-pk" data-act="mVote" data-i="' + i + '" style="--tc:' + (w.side === 'away' ? m.away.color : m.home.color) + '"><div class="pk-top">' + playerPic(w, w.side === 'away' ? m.away : m.home) + '<div class="pk-mid"><div class="pk-n">' + esc(H.poll[i][0]) + '</div><div class="pk-tags"><span>' + esc(H.poll[i][1]) + '</span>' + (w.pos ? '<span>' + esc(w.pos) + '</span>' : '') + '</div></div><span class="pb-go">Votar</span></div></button>'; }
      h += '</div>';
    } else {
      var tot = pollTot();
      h += '<p class="sub">Votaron ' + (tot + 1244).toLocaleString('es-MX') + ' aficionados (resultados simulados)</p>';
      for (i = 0; i < H.poll.length; i++) { var pc = Math.round((H.poll[i][2] + (S.mVote === i ? 1 : 0)) / tot * 100);
        h += '<div class="pollr' + (S.mVote === i ? ' me' : '') + '"><i style="width:' + pc + '%"></i><span class="grow">' + esc(H.poll[i][0]) + (S.mVote === i ? ' · tu voto' : '') + '</span><b>' + pc + '%</b></div>'; }
    }
    h += '<button class="btn" data-act="closeSheet" style="margin-top:16px">' + (S.mVote == null ? 'Ahora no' : 'Listo') + '</button>';
    openSheet('mpoll', h);
  }
  function anglesHtml() {
    var h = '<div class="chips rp-angs">';
    for (var i = 0; i < ANGLES.length; i++) h += '<button data-act="mAng" data-i="' + i + '"' + ((S.mAng || 0) === i ? ' class="on"' : '') + '>' + ANGLES[i] + '</button>';
    return h + '</div>';
  }
  function openGoal() {
    var m = C.MATCH, gl = m.goal, ck = mck(), lp = lineupOf(gl.scorer);
    var h = playCard(gl.min + "'", 'Gol de ' + gl.scorer, '', { who: { name: gl.scorer, num: gl.num, pos: gl.pos, side: gl.team || 'home' }, score: ck.score, extra: gl.assist ? 'Asistencia: ' + gl.assist : '' });
    h += '<p class="sec-h" style="margin-top:16px">Repeticiones desde otro ángulo</p>' + replayHtml(S.mAng || 0) + anglesHtml();
    h += '<button class="btn" data-act="closeSheet" style="margin-top:16px">Seguir viendo el partido</button>';
    send({ t: 'peek', what: 'la repetición del gol' });
    openSheet('mgoal', h);
  }
  function heatSvg(side) {
    var pts = C.MATCH.halftime.heat[side], col = side === 'home' ? '255,90,60' : '255,170,40', g = '', i;
    for (i = 0; i < pts.length; i++) g += '<circle cx="' + pts[i][0] * 3.2 + '" cy="' + pts[i][1] * 1.8 + '" r="' + (26 + pts[i][2] * 22) + '" fill="url(#hg' + side + ')" opacity="' + pts[i][2] + '"/>';
    return '<svg class="heat" viewBox="0 0 320 180" aria-label="Mapa de calor"><defs><radialGradient id="hg' + side + '"><stop offset="0" stop-color="rgb(' + col + ')" stop-opacity=".95"/><stop offset=".5" stop-color="rgb(' + col + ')" stop-opacity=".45"/><stop offset="1" stop-color="rgb(' + col + ')" stop-opacity="0"/></radialGradient></defs>' +
      '<rect width="320" height="180" fill="#2E7D49"/>' + g +
      '<g fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1.5"><rect x="6" y="6" width="308" height="168"/><line x1="160" y1="6" x2="160" y2="174"/><circle cx="160" cy="90" r="22"/><rect x="6" y="48" width="52" height="84"/><rect x="262" y="48" width="52" height="84"/></g></svg>';
  }
  function openHT() {
    var m = C.MATCH, H = m.halftime, ck = mck(), side = S.mHeat || 'home', i;
    /* v8.41 · igual que la jugada clave: tarjeta con el marcador arriba, sin textos explicativos */
    var h = '<div class="pk" style="--tc:' + m.home.color + '"><div class="pk-tags" style="margin:0 0 2px;justify-content:center"><span>⏱ Medio tiempo · 45\'</span><span>⚽ ' + esc(m.goal.scorer) + ' ' + m.goal.min + '\'</span></div><div class="pk-score">' + crest(m.home) + '<b>' + ck.score[0] + '<i>–</i>' + ck.score[1] + '</b>' + crest(m.away) + '</div></div>';
    h += '<p class="sec-h" style="margin-top:16px">Resumen de estadísticas</p>' + statBars(H.stats);
    h += '<p class="sec-h" style="margin-top:16px">Mapa de calor</p><div class="seg2 mseg2"><button data-act="mHeat" data-t="home"' + (side === 'home' ? ' class="on"' : '') + '>' + esc(m.home.name) + '</button><button data-act="mHeat" data-t="away"' + (side === 'away' ? ' class="on"' : '') + '>' + esc(m.away.name) + '</button></div>' + heatSvg(side) +
      '';
    var pl = H.plays[S.mPlay || 0];
    h += '<p class="sec-h" style="margin-top:16px">Mejores jugadas</p>' + playsBlock(H.plays, S.mPlay || 0, 'mPlay', ck);
    /* v8.40 · la encuesta es solo un banner; al tocarlo se abre para votar y ver resultados */
    h += pollBanner();
    h += '<p class="sec-h" style="margin-top:16px">Promociones de patrocinadores</p>';
    for (i = 0; i < H.sponsors.length; i++) { var sp = H.sponsors[i];
      h += '<div class="promo"><span class="pic" style="background:' + sp[4] + '">' + sp[0] + (sp[5] ? '<img alt="" loading="lazy" src="https://loremflickr.com/160/160/' + sp[5] + '?lock=' + (i + 11) + '" onerror="this.remove()">' : '') + '</span><div class="grow"><div class="t">' + esc(sp[1]) + '</div><div class="s">' + esc(sp[2]) + '</div></div><button class="btn sm ghost" data-act="mPromo" data-i="' + i + '">' + esc(sp[3]) + '</button></div>'; }
    h += '<button class="btn" data-act="closeSheet" style="margin-top:16px">Listo</button>';
    openSheet('mht', h);
  }
  function team(t, list) {
    var h = '<div class="team"><div class="tn"><span class="sw" style="background:' + t.color + '"></span>' + esc(t.name) + '</div>';
    for (var i = 0; i < list.length; i++) h += '<div class="pl"><b>' + list[i][0] + '</b><span>' + esc(list[i][1]) + '</span><em>' + list[i][2] + '</em></div>';
    return h + '</div>';
  }
  function soundtrackHtml() {
    var list = soundtrack(); if (!list.length) return '';
    var h = '<div class="sec"><p class="sec-h">Tu soundtrack</p><div class="card">';
    for (var i = 0; i < list.length; i++) h += '<div class="item"><span class="av">♪</span><div class="grow"><div class="t">' + esc(list[i].t) + '</div><div class="s">' + esc(list[i].a) + '</div></div></div>';
    return h + '</div></div>';
  }


  /* ---------- C2 · gamepad ---------- */
  function renderGame() {
    var r = S.room, g = r.game || {}, inGame = r.screen === 'game' && (g.state === 'running' || g.state === 'over');
    $('game').hidden = !inGame; $('tabs').style.display = inGame ? 'none' : '';
    if (!inGame) { if (S.padDir) setDir(0); return; }
    var scores = g.scores || {}, mine = scores[S.pid] || 0;
    $('gMe').innerHTML = '<span class="av" style="background:' + ((g.colors && g.colors[S.pid]) || COLORS[0]) + '">' + esc((S.name || '?').charAt(0).toUpperCase()) + '</span>' + esc(S.name);
    $('gPts').textContent = mine;
    var left = Math.max(0, Math.ceil(((g.endsAt || 0) - Date.now()) / 1000));
    $('gInfo').textContent = g.state === 'running' ? 'Atrapa estrellas · quedan ' + left + ' s' : 'Fin del juego · hiciste ' + mine + ' puntos';
    $('gPad').hidden = g.state !== 'running'; $('gOver').hidden = g.state !== 'over';
  }
  function setDir(d) {
    if (S.padDir === d) return; S.padDir = d;
    var bs = $('gPad').querySelectorAll('button'); for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('on', Number(bs[i].getAttribute('data-dir')) === d);
    send({ t: 'pad', dir: d }); if (d) buzz();
  }
  (function () {
    var bs = $('gPad').querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) (function (b) {
      var d = Number(b.getAttribute('data-dir'));
      b.addEventListener('pointerdown', function (e) { e.preventDefault(); setDir(d); });
      b.addEventListener('pointerup', function () { setDir(0); });
      b.addEventListener('pointercancel', function () { setDir(0); });
      b.addEventListener('pointerleave', function () { if (S.padDir === d) setDir(0); });
    })(bs[i]);
  })();

  /* ---------- banner y hoja ---------- */
  var bannerTimer = null;
  /* La canción real se escucha en el servicio de música (no se reproduce aquí: tiene derechos) */
  function listenUrl(song) { return 'https://music.youtube.com/search?q=' + encodeURIComponent(song.t + ' ' + song.a + ' Sinners'); }
  /* Imagen real de Los Pecadores (TMDB) para miniaturas; mientras carga, el degradado de la escena */
  var SINP = { b: '', p: '', loading: false };
  function loadSin() {
    if (SINP.b || SINP.loading) return; SINP.loading = true;
    QV.http.get(CP.tmdb('/search/movie', 'language=es-MX&query=' + encodeURIComponent(C.SERIES.tmdbQuery) + '&year=' + C.SERIES.tmdbYear), function (err, d) {
      var m = !err && d && d.results && d.results[0]; SINP.loading = false;
      if (m) { SINP.b = m.backdrop_path || ''; SINP.p = m.poster_path || ''; if (S.room) render(); }
    });
  }
  function sinArt(a, wide) {
    var path = wide ? SINP.b : (SINP.p || SINP.b);
    return path ? 'background:#000 url(https://image.tmdb.org/t/p/' + (wide ? 'w780' : 'w154') + path + ') center/cover no-repeat' : 'background:linear-gradient(150deg,' + a[0] + ',' + a[1] + ')';
  }
  function openProduct(prod) {
    $('sheet').innerHTML = '<div class="img"></div><p class="eyebrow" style="color:#006ADB">De la escena · Los Pecadores</p><h2 style="margin:4px 0 4px">' + esc(prod[0]) + '</h2><p style="color:#555;margin-bottom:16px">' + esc(prod[1]) + ' · Demo: compra no disponible en el prototipo</p><button class="btn" data-act="closeSheet">Listo</button>';
    $('sheet').hidden = false; $('scrim').hidden = false; S.sheet = 'product';
    send({ t: 'product', what: prod[0] });
  }

  /* ---------- v7.31 · Películas en tres momentos (bottom sheets) ----------
     1) al elegirla: la misma ficha del juego ¿Qué vemos? (título, sinopsis, duración, director, calificación, plataformas, reparto)
     2) al pausarla: información extra (datos de la película y, en Los Pecadores, lo que hay en la escena)
     3) al terminar: el soundtrack y películas recomendadas. Los datos salen de TMDB; si no hay internet, se usa lo local. */
  /* v7.89 · la ficha de cada película (sinopsis de respaldo, datos curiosos, soundtrack y recomendadas) vive en content.json → movieInfo */
  var MV = C.MOVIE_INFO;
  var MVD = {};   /* detalles de TMDB por película */
  function mvLoad(k, cb) {
    if (MVD[k]) return cb(MVD[k]);
    if (MV[k].tv) return epLoad(k, cb);
    var m = MV[k], url = function (id) { return CP.tmdb('/movie/' + id, 'language=es-MX&append_to_response=credits,watch/providers,recommendations'); };
    var got = function (err, d) { if (!err && d && d.id) MVD[k] = d; cb(MVD[k] || null); };
    if (m.tmdbId) return QV.http.get(url(m.tmdbId), got);
    QV.http.get(CP.tmdb('/search/movie', 'language=es-MX&query=' + encodeURIComponent(m.search[0]) + '&year=' + m.search[1]), function (err, d) {
      var r = !err && d && d.results && d.results[0]; if (!r) return cb(null); m.tmdbId = r.id; QV.http.get(url(r.id), got);
    });
  }
  var TP = 'https://image.tmdb.org/t/p/';
  /* v8.04 · episodio de serie (Friends T1 E2): la información es del EPISODIO, no de la serie.
     TMDB /tv/{id}/season/{s}/episode/{e} (+ la temporada para el póster y los siguientes episodios). Sin red: content.json → movieInfo.friends */
  function epLoad(k, cb) {
    var m = MV[k], T = m.tv, base = '/tv/' + T.id + '/season/' + T.season, ep = null, sea = null, left = 2;
    var done = function () {
      if (--left) return;
      if (ep && ep.id) MVD[k] = epNorm(m, ep, sea);
      cb(MVD[k] || null);
    };
    QV.http.get(CP.tmdb(base + '/episode/' + T.episode, 'language=es-MX&append_to_response=credits'), function (err, d) { if (!err && d) ep = d; done(); });
    QV.http.get(CP.tmdb(base, 'language=es-MX'), function (err, d) { if (!err && d) sea = d; done(); });
  }
  function epNorm(m, e, sea) {
    var cr = e.credits || {}, main = cr.cast || [], guests = cr.guest_stars || e.guest_stars || [], crew = e.crew && e.crew.length ? e.crew : (cr.crew || []), next = [];
    var eps = sea && sea.episodes || [];
    for (var i = 0; i < eps.length && next.length < 3; i++) if (eps[i].episode_number > m.tv.episode) next.push(eps[i]);
    return { id: e.id, ep: true, title: e.name || m.title, overview: e.overview || m.fallback.overview, release_date: e.air_date, runtime: e.runtime || m.fallback.runtime,
      vote_average: e.vote_average, still_path: e.still_path, poster_path: sea && sea.poster_path, credits: { cast: main.concat(guests), crew: crew }, main: main, guests: guests, next: next };
  }
  function epWriters(d, fb) {
    var w = [], cr = d && d.credits && d.credits.crew || [];
    for (var i = 0; i < cr.length; i++) if ((cr[i].job === 'Writer' || cr[i].job === 'Teleplay' || cr[i].job === 'Story') && w.indexOf(cr[i].name) < 0) w.push(cr[i].name);
    return w.length ? w.slice(0, 3).join(', ') : fb.writers;
  }
  function epPeople(list, k) {
    var h = '<div class="mvx-cast">';
    for (var i = 0; i < list.length; i++) h += '<div class="mvx-person">' + avatar(list[i][0], '', k) + '<b>' + esc(list[i][0]) + '</b><small>' + esc(list[i][1] || '') + '</small></div>';
    return h + '</div>';
  }
  function epFacts(m, title, cls) {
    var h = '<p class="' + (cls || 'mvx-h') + '">' + title + '</p><div class="mv-list">';
    for (var f = 0; f < m.facts.length; f++) h += '<div class="opt"><span class="ic">' + (f + 1) + '</span><span class="grow"><span class="t" style="font-weight:600">' + esc(m.facts[f]) + '</span></span></div>';
    return h + '</div>';
  }
  /* inicio del episodio: sinopsis, duración · dirección · calificación, estreno y guion, reparto, invitados y datos curiosos */
  function epTopHtml(k, d) {
    var m = MV[k], fb = m.fallback, rt = d && d.runtime || fb.runtime, rate = d && d.vote_average ? d.vote_average : fb.rating;
    var h = '<p class="mvx-syn">' + esc(d && d.overview ? d.overview : fb.overview) + '</p>';
    h += '<div class="mvx-stats"><div><small>Duración</small><b>' + mvRt(rt) + '</b></div><div><small>Dirección</small><b>' + esc(mvDir(d, fb)) + '</b></div>' +
      '<div><small>Calificación</small><b>' + (rate ? '★ ' + Number(rate).toFixed(1) + '<i>/10</i>' : '—') + '</b></div></div>';
    h += '<div class="mvx-stats two"><div><small>Se estrenó</small><b>' + esc(fmtDate(d && d.release_date || fb.airDate)) + '</b></div><div><small>Guion</small><b>' + esc(epWriters(d, fb)) + '</b></div></div>';
    var main = d && d.main && d.main.length ? d.main.map(function (p) { return [p.name, p.character]; }) : fb.cast;
    var guests = d && d.guests && d.guests.length ? d.guests.map(function (p) { return [p.name, p.character]; }) : fb.guests;
    if (main.length) h += '<p class="mvx-h">Reparto</p>' + epPeople(main, k);
    if (guests.length) h += '<p class="mvx-h">Actores invitados en este episodio</p>' + epPeople(guests, k);
    return h + epFacts(m, 'Datos curiosos del episodio');
  }
  /* final del episodio: calificar, la música, datos curiosos y los siguientes episodios */
  function epEndHtml(k, d) {
    var m = MV[k], T = m.tv, rate = +(ls.get('cp-rate-' + k) || 0), h = '<h2>Terminó el episodio</h2><p class="sub">' + esc(m.show + ' · T' + T.season + ' E' + T.episode + ' · ' + mvTitle(k)) + '</p>';
    h += '<p class="mvx-also">Califica el episodio</p><div class="mvx-rate">';
    for (var st = 1; st <= 5; st++) h += '<button class="' + (st <= rate ? 'on' : '') + '" data-mvstar="' + k + ':' + st + '" aria-label="' + st + ' de 5">★</button>';
    h += '<span>' + (rate ? ['', 'No me gustó', 'Regular', 'Bueno', 'Muy bueno', '¡Me encantó!'][rate] : 'Toca una estrella') + '</span></div>';
    var songs = mvSongs(k);
    h += '<p class="mvx-also">Música del episodio</p><div class="mv-list">';
    for (var i = 0; i < songs.length; i++) h += '<div class="opt"><span class="ic">♪</span><span class="grow"><span class="t">' + esc(songs[i].t) + '</span><span class="s">' + esc(songs[i].a) + '</span></span><button class="dots" data-mvmore="' + k + ':' + i + '" aria-label="Más opciones">⋮</button></div>';
    h += '</div>' + (m.composer ? '<p class="sub" style="margin-top:8px">Música del tema de ' + esc(m.composer) + '.</p>' : '');
    h += epFacts(m, 'Datos curiosos', 'mvx-also');
    var nx = d && d.next && d.next.length ? d.next.map(function (x) { return ['T' + x.season_number + ' E' + x.episode_number, x.name, x.air_date, x.still_path]; }) : m.next;
    if (nx.length) {
      h += '<p class="mvx-also">Siguientes episodios</p><div class="mv-list">';
      for (var n = 0; n < nx.length; n++) h += '<div class="opt">' + (nx[n][3] ? '<span class="ic" style="width:72px;border-radius:8px;background:#222 url(' + TP + 'w185' + nx[n][3] + ') center/cover !important"></span>' : '<span class="ic">▶</span>') +
        '<span class="grow"><span class="t">' + esc(nx[n][0] + ' · ' + nx[n][1]) + '</span><span class="s">' + esc(fmtDate(nx[n][2])) + '</span></span></div>';
      h += '</div>';
    }
    return h;
  }
  function mvHead(k, d, eyebrow) {
    var m = MV[k], fb = m.fallback, t = d ? d.title : m.title, ot = d && d.original_title && d.original_title !== d.title ? d.original_title : '';
    var y = d ? (d.release_date || '').substring(0, 4) : fb.year, g = d ? (d.genres || []).map(function (x) { return x.name; }).slice(0, 3).join(', ') : fb.genres;
    if (m.tv) { ot = m.show + ' · T' + m.tv.season + ' E' + m.tv.episode; g = ''; }
    var po = d && d.poster_path ? '<img class="mv-po" src="' + TP + 'w185' + d.poster_path + '" alt="">' : '<span class="mv-po ph">🎬</span>';
    return '<div class="mv-head">' + po + '<div><p class="eyebrow" style="color:#006ADB">' + eyebrow + '</p><h2>' + esc(t) + '</h2><p class="sub">' + esc([ot, y, g].filter(Boolean).join(' · ')) + '</p></div></div>';
  }
  function provChips(list) {
    var h = '<span class="mv-prov">';
    for (var i = 0; i < list.length; i++) h += '<span>' + (list[i].logo_path ? '<img src="' + TP + 'w92' + list[i].logo_path + '" alt="">' : '') + esc(list[i].provider_name) + '</span>';
    return h + '</span>';
  }
  /* ---------- v7.95 → v8.02 · módulo de información de películas (Los Pecadores, Big Buck Bunny, Avengers) ----------
     Arriba: controles de la película. Debajo, lo más reciente primero: respuestas del control por voz y el final;
     al último lo del inicio (sinopsis, duración · dirección · calificación, reparto). La canción que suena va flotando. */
  var MOVK = { series: 1, bunny: 1, avengers: 1, friends: 1 };
  function mvKind(r) { var k = nowDetailsKind(r); return MOVK[k] ? k : ''; }
  function mvScenes(k) { return k === 'series' ? C.SERIES.scenes : (MV[k] && MV[k].scenes) || []; }
  function mvSceneSong(k, sc) { return typeof sc.song === 'number' ? mvSongs(k)[sc.song] : sc.song; }
  function mvSongIdx(k, song) { var l = mvSongs(k); for (var i = 0; i < l.length; i++) if (l[i].t === song.t) return i; return 0; }
  function mvSceneAt(k, p) { var sc = mvScenes(k), i = 0; for (var j = 0; j < sc.length; j++) if (p >= sc[j].from) i = j; return i; }
  function mvDur(k) { var r = S.room || {}; return k === 'series' ? C.SERIES.duration : ((r.now && r.now.dur) || (C.byId(k) || C.BUNNY).dur || 0); }
  function mvTitle(k) { return (MV[k] && MV[k].title) || (S.cardNow && S.cardNow.title) || ''; }
  function mvDir(d, fb) { return d && d.credits ? ((d.credits.crew || []).filter(function (c) { return c.job === 'Director'; }).map(function (c) { return c.name; }).slice(0, 2).join(', ') || fb.director) : fb.director; }
  function mvRt(rt) { return rt ? (rt >= 60 ? Math.floor(rt / 60) + ' h ' + (rt % 60) + ' min' : rt + ' min') : '—'; }
  function profileOf(name, k) {
    var d = MVD[k || S.ndKind || 'series'], c = d && d.credits && d.credits.cast || [];
    for (var i = 0; i < c.length; i++) if (c[i].name === name && c[i].profile_path) return TP + 'w185' + c[i].profile_path;
    return '';
  }
  function avatar(name, cls, k) {
    var u = profileOf(name, k);
    /* v8.49 · con !important: los estilos del modo oscuro (DS) reemplazan el fondo con !important y borraban la foto */
    return '<span class="' + (cls || 'mvx-av') + '"' + (u ? ' style="background:url(' + u + ') center/cover no-repeat !important"' : '') + '>' + (u ? '' : esc(name.charAt(0))) + '</span>';
  }
  function mvTopHtml(k, d) {
    if (MV[k].tv) return epTopHtml(k, d);
    var m = MV[k], fb = m.fallback, rt = d && d.runtime ? d.runtime : fb.runtime, rate = d && d.vote_average ? d.vote_average : fb.rating;
    var h = '<p class="mvx-syn">' + esc(d && d.overview ? d.overview : fb.overview) + '</p>';
    h += '<div class="mvx-stats"><div><small>Duración</small><b>' + (rt ? mvRt(rt) : 'Estreno') + '</b></div><div><small>Dirección</small><b>' + esc(mvDir(d, fb)) + '</b></div>' +
      '<div><small>Calificación</small><b>' + (rate ? '★ ' + Number(rate).toFixed(1) + '<i>/10</i>' : (k === 'avengers' ? 'Pronto' : '—')) + '</b></div></div>';
    var cast = d && d.credits && d.credits.cast && d.credits.cast.length ? d.credits.cast.slice(0, 10).map(function (p) { return [p.name, p.character]; }) : (fb.cast && fb.cast.length ? fb.cast : (m.characters || []));
    if (cast.length) {
      h += '<p class="mvx-h">' + (fb.cast && fb.cast.length || (d && d.credits && d.credits.cast && d.credits.cast.length) ? 'Reparto' : 'Personajes') + '</p><div class="mvx-cast">';
      for (var i = 0; i < cast.length; i++) h += '<div class="mvx-person">' + avatar(cast[i][0], '', k) + '<b>' + esc(cast[i][0]) + '</b><small>' + esc(cast[i][1] || '') + '</small></div>';
      h += '</div>';
    }
    return h;
  }
  /* proactivo: la canción que suena aparece en un contenedor flotante y cambia con cada canción nueva */
  function mvSongWatch() {
    var r = S.room, k = mvKind(r); if (!k || !newsMode()) return;
    if (!S.songSeen || S.songSeen.key !== S.newsKey) S.songSeen = { key: S.newsKey, t: '' };
    var sc = mvScenes(k); if (!sc.length) return;
    var p = pos(), i = mvSceneAt(k, p), song = mvSceneSong(k, sc[i]);
    if (song && p >= sc[i].from + 1 && S.songSeen.t !== song.t) { S.songSeen.t = song.t; ndSongShow(k, song); }
  }
  function ndSongShow(k, song) {
    var el = (YT.open && k === YT.k && $('ytSong')) ? $('ytSong') : $('ndSong'); if (!el) return;
    var ix = mvSongIdx(k, song);
    el.innerHTML = '<span class="nds-eq"><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span><span class="nds-tx"><small>Está sonando</small><b>' + esc(song.t) + '</b><span>' + esc(song.a) + '</span></span>' +
      '<button class="nd-ic' + (songSaved(song) ? ' on' : '') + '" data-ndlike="' + k + ':' + ix + '" aria-label="Guardar">' + HEART + '</button><button class="nd-ic" data-mvmore="' + k + ':' + ix + '" aria-label="Abrir en otras apps">' + DOTS + '</button>';
    el.hidden = false; el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
    $('nowDetail').classList.add('has-song');
    /* v8.36 · si el control está en segundo plano, la canción también llega como notificación (la manda este mismo celular) */
    try { if (document.hidden && PUSH.reg && window.Notification && Notification.permission === 'granted') PUSH.reg.showNotification('🎵 Está sonando «' + song.t + '»', { body: song.a + ' · en «' + (mvTitle(k) || '') + '»', icon: 'img/icon-192.png', badge: 'img/icon-192.png', tag: 'tv-song-' + Date.now(), data: { url: location.href } }); } catch (e) { /* ignore */ }
    if (ndOpenNow()) buzz();
  }
  function ndSongHide() { var el = $('ndSong'); if (el) el.hidden = true; if ($('ytSong')) $('ytSong').hidden = true; $('nowDetail').classList.remove('has-song'); }
  setInterval(function () { if (!mvKind(S.room)) { if (($('ndSong') && !$('ndSong').hidden) || ($('ytSong') && !$('ytSong').hidden)) { ndSongHide(); S.songSeen = null; } } else if (S.songSeen && S.songSeen.key !== S.newsKey) ndSongHide(); }, 1000);
  setInterval(mvSongWatch, 1000);
  /* barra de progreso de los controles de película */
  function ndProg() {
    var k = S.ndKind; if (!MOVK[k] || !$('ndBar')) return;
    var dur = mvDur(k), p = Math.max(0, Math.min(dur, pos()));
    if (mvKind(S.room) !== k) p = dur;
    $('ndBar').style.width = (dur ? p / dur * 100 : 0) + '%';
    $('ndPos').textContent = C.fmt(Math.floor(p)); $('ndDur').textContent = '-' + C.fmt(Math.max(0, Math.ceil(dur - p)));
  }
  setInterval(ndProg, 1000);
  /* activo (control por voz): quién sale en esta escena y en qué películas ha salido */
  function mvActorHtml(k, q) {
    var scs = mvScenes(k), sc = scs[mvSceneAt(k, pos())], m = MV[k], people = m.people || {};
    var h = '';
    for (var i = 0; i < sc.cast.length; i++) {
      var who = sc.cast[i][1], films = people[who] || [], anim = !who;
      h += '<div class="mvx-actor"><div class="mvx-ahead">' + avatar(who || sc.cast[i][0], 'mvx-av lg', k) + '<div><b>' + esc(who || sc.cast[i][0]) + '</b><span>' + (anim ? 'Personaje animado' : 'como ' + esc(sc.cast[i][0])) + '</span></div></div>';
      if (films.length) { h += '<p class="mvx-also">También lo viste en</p><div class="mvx-films">'; for (var f = 0; f < films.length; f++) { var pl = PLAT[films[f][0]]; h += (pl ? '<button class="mvx-film" data-app="' + pl + '">' : '<span class="mvx-film">') + '<b>' + esc(films[f][0]) + '</b><small>' + esc(films[f][1]) + '</small>' + (pl ? '<em class="mvx-pl"><i class="mvx-pli" data-plogo="' + pl + '"></i>' + esc(APP_NAMES[pl] || pl) + '</em>' : '<em class="mvx-pl off">No disponible en tus apps</em>') + (pl ? '</button>' : '</span>'); } h += '</div>'; }
      else if (anim) h += (i === sc.cast.length - 1 && m.animNote ? '<p class="mvx-also" style="text-transform:none;letter-spacing:0;font-weight:600">' + esc(m.animNote) + '</p>' : '');
      else if (!m.tv) h += '<p class="mvx-also">' + esc(mvTitle(k)) + ' es su debut en el cine</p>';
      h += '</div>';
    }
    return h;
  }
  /* activo (control por voz): la locación de la escena y sus datos curiosos */
  /* v8.27 · en qué plataforma está cada película del actor (ilustrativo: la disponibilidad cambia por país y fecha) */
  var PLAT = {
    'Pantera Negra': 'disney', 'Avengers: Endgame': 'disney', 'Iron Man': 'disney', 'Thor': 'disney', 'Capitán América: Un nuevo mundo': 'disney',
    'Falcon y el Soldado del Invierno (serie)': 'disney', 'Deadpool & Wolverine': 'disney', 'Loki (serie)': 'disney', 'Thunderbolts*': 'disney',
    'Los 4 Fantásticos: Primeros pasos': 'disney', 'Hawkeye (serie)': 'disney', 'Up: Una aventura de altura (voz)': 'disney', 'The Mandalorian (serie)': 'disney',
    'The Batman': 'max', 'Furiosa': 'max', 'Sherlock Holmes': 'max', 'Malcolm X': 'max', 'The Last of Us (serie)': 'max',
    'Tyler Rake': 'netflix', 'Da 5 Bloods': 'netflix', 'The Crown (serie)': 'netflix', 'His House': 'netflix',
    'Creed III': 'prime', 'Till': 'prime', 'Get Shorty': 'prime',
    'Gladiador II': 'paramount', 'Misión imposible: Repercusión': 'paramount', 'Bumblebee': 'paramount', 'Temple de acero': 'paramount',
    'Napoleón': 'appletv'
  };
  function paintPlatLogos(root) {
    var is = (root || document).querySelectorAll('[data-plogo]');
    for (var i = 0; i < is.length; i++) { if (is[i]._d) continue; var im = CP.logos.img(is[i].getAttribute('data-plogo'), 'w92', 'logo'); if (im) { is[i]._d = 1; is[i].innerHTML = im; } }
  }
  /* v8.37 · «¿Qué está usando?»: productos parecidos en Totalplay Shop, en tarjetas deslizables */
  S.wbag = {};
  function mvWearHtml(k, at) {
    var scs = mvScenes(k), si = at != null ? at : mvSceneAt(k, pos()), sc = scs[si] || {}, W = sc.wear || [], h = '<p class="sub" style="margin:0 0 4px">Productos parecidos en Totalplay Shop</p>';
    if (!W.length) return h + '<p class="sub">En esta escena no encontramos productos parecidos.</p>';
    for (var w = 0; w < W.length; w++) {
      h += '<p class="wr-who">' + esc(W[w].who) + '</p><div class="wr-row">';
      for (var i = 0; i < W[w].products.length; i++) {
        var pr = W[w].products[i], id = k + ':' + si + ':' + w + ':' + i, on = !!S.wbag[id];
        h += '<div class="wr-card"><div class="wr-img" style="background:linear-gradient(150deg,' + pr.c[0] + ',' + pr.c[1] + ')"><span>' + pr.ic + '</span><em>Shop</em></div>' +
          '<div class="wr-tx"><b>' + esc(pr.n) + '</b><small>' + esc(pr.d) + '</small><strong>' + money(pr.p) + '</strong></div>' +
          '<button class="wr-add' + (on ? ' on' : '') + '" data-wadd="' + id + '">' + (on ? '✓ En tu bolsa' : 'Agregar a la bolsa') + '</button></div>';
      }
      h += '</div>';
    }
    var n = 0, t = 0;
    for (var key in S.wbag) if (S.wbag.hasOwnProperty(key) && S.wbag[key]) { var pp = wearProd(key); if (pp) { n++; t += pp.p; } }
    h += '<button class="btn wr-buy" data-act="wearBuy" data-at="' + si + '"' + (n ? '' : ' disabled') + '>' + (n ? 'Comprar ' + n + ' en Totalplay Shop · ' + money(t) : 'Agrega algo a tu bolsa') + '</button><p class="sub" style="text-align:center;margin-top:6px">Demo: no se hace ningún cargo.</p>';
    return h;
  }
  function wearProd(id) { var a = id.split(':'), sc = mvScenes(a[0])[+a[1]]; return sc && sc.wear && sc.wear[+a[2]] ? sc.wear[+a[2]].products[+a[3]] : null; }
  function wearRefresh(si) {
    for (var i = 0; i < S.news.length; i++) if (/^vwear/.test(S.news[i].name)) { S.news[i].html = mvWearHtml(S.news[i].k || ytK(), S.news[i].si); }
    if (YT.open) { var st = $('ytm').scrollTop; ytFeed(); $('ytm').scrollTop = st; }
    else if (ndOpenNow()) { var l = $('ndList'), st2 = l.scrollTop; $('nowDetail').classList.add('nd-still'); ndFill(S.ndKind, MVD[S.ndKind] || null); l.scrollTop = st2; }
  }
  function mvLocHtml(k, q) {
    var scs = mvScenes(k), sc = scs[mvSceneAt(k, pos())], L = sc.loc || { name: sc.place, when: '', facts: [] }, art = sc.art || ['#333', '#222', '#111'], h = '';
    h += '<div class="mvx-loc" style="background:linear-gradient(150deg,' + art[0] + ',' + art[1] + ' 60%,' + art[2] + ')"><span class="pin"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0C18.5 15 12 21 12 21z" fill="currentColor"/><circle cx="12" cy="10" r="2.4" fill="#000" opacity=".35"/></svg></span><b>' + esc(L.name) + '</b><small>' + esc(L.when) + '</small></div>';
    h += '<div class="mv-list" style="margin-top:12px">';
    for (var f = 0; f < L.facts.length; f++) h += '<div class="opt"><span class="ic">' + (f + 1) + '</span><span class="grow"><span class="t" style="font-weight:600">' + esc(L.facts[f]) + '</span></span></div>';
    return h + '</div>';
  }
  function mvAsk(kind, q) {
    var k = mvKind(S.room); if (!k || !mvScenes(k).length) return;
    S.askN = (S.askN || 0) + 1;
    var html = kind === 'actor' ? mvActorHtml(k, q) : kind === 'wear' ? mvWearHtml(k) : mvLocHtml(k, q);
    if (!newsMode()) { openSheet('vask', html); return; }
    var nm = (kind === 'actor' ? 'vactor-' : kind === 'wear' ? 'vwear-' : 'vloc-') + S.askN;
    putNews(nm, html, kind === 'actor' ? 'Quién sale en esta escena' : kind === 'wear' ? 'Qué está usando' : 'Locación de la escena');
    var ni = newsFind(nm); if (ni >= 0 && kind === 'wear') { S.news[ni].k = k; S.news[ni].si = mvSceneAt(k, pos()); }
    send({ t: 'peek', what: kind === 'actor' ? 'quién sale en esta escena' : kind === 'wear' ? 'lo que usan en esta escena' : 'dónde es esta escena' });
    setTimeout(function () { if (YT.open && k === YT.k) return; if (!ndOpenNow() && S.cardKind === k) openNowDetail(); else if (ndOpenNow()) ndToNewest(); }, 900);
  }
  function mvFactsHtml(k) {
    var m = MV[k] || {}, facts = (m.facts || []).concat(m.moreFacts || []), h = '<div class="mv-list" style="margin-top:8px">';
    for (var f = 0; f < facts.length; f++) h += '<div class="opt"><span class="ic">' + (f + 1) + '</span><span class="grow"><span class="t" style="font-weight:600">' + esc(facts[f]) + '</span></span></div>';
    return h + '</div>';
  }
  function mvFactsNews(k) {
    var m = MV[k] || {}; if (!((m.facts || []).length + (m.moreFacts || []).length)) return;
    if (newsMode()) { putNews('mv-facts', mvFactsHtml(k), 'Datos curiosos'); buzz(); }
    else openSheet('mv-facts', '<h2>Datos curiosos</h2>' + mvFactsHtml(k) + '<button class="btn" data-act="closeSheet" style="margin-top:16px">Seguir viendo</button>');
  }
  /* al terminar: calificar, todas las canciones y películas recomendadas (los datos curiosos salen al pausar) */
  function mvEndMovieHtml(k, d) {
    if (MV[k].tv) return epEndHtml(k, d);
    /* v8.30 · orden: calificar, películas recomendadas y todas las canciones; subtítulos sin mayúsculas */
    var m = MV[k], h = '<h2>Terminó ' + esc(mvTitle(k)) + '</h2>', rate = +(ls.get('cp-rate-' + k) || 0);
    h += '<p class="mvx-sub">Califica la película</p><div class="mvx-rate">';
    for (var st = 1; st <= 5; st++) h += '<button class="' + (st <= rate ? 'on' : '') + '" data-mvstar="' + k + ':' + st + '" aria-label="' + st + ' de 5">★</button>';
    h += '<span>' + (rate ? ['', 'No me gustó', 'Regular', 'Buena', 'Muy buena', '¡Me encantó!'][rate] : 'Toca una estrella') + '</span></div>';
    var recs = d && d.recommendations && d.recommendations.results && d.recommendations.results.length ? d.recommendations.results.slice(0, 8).map(function (x) { return [x.title, (x.release_date || '').substring(0, 4), x.poster_path]; }) : m.recs;
    h += '<p class="mvx-sub">Películas recomendadas</p><div class="mv-recs">';
    for (var r = 0; r < recs.length; r++) h += '<button class="mv-rec" data-mvrec="' + esc(recs[r][0]) + '">' + (recs[r][2] ? '<img src="' + TP + 'w185' + recs[r][2] + '" alt="" loading="lazy">' : '<span class="ph">🎬</span>') + '<b>' + esc(recs[r][0]) + '</b>' + (recs[r][1] ? '<small>' + esc(recs[r][1]) + '</small>' : '') + '</button>';
    h += '</div>';
    var songs = mvSongs(k);
    h += '<p class="mvx-sub">Todas las canciones</p><div class="mv-list">';
    for (var i = 0; i < songs.length; i++) h += '<div class="opt"><span class="ic">♪</span><span class="grow"><span class="t">' + esc(songs[i].t) + '</span><span class="s">' + esc(songs[i].a) + '</span></span><button class="dots" data-mvmore="' + k + ':' + i + '" aria-label="Más opciones">⋮</button></div>';
    return h + '</div>' + (m.composer ? '<p class="sub" style="margin-top:8px">Música original de ' + esc(m.composer) + '.</p>' : '');
  }

  /* 1) al elegir la película: la ficha del juego ¿Qué vemos? */
  function mvInfoHtml(k, d) {
    if (MV[k].tv) return mvHead(k, d, 'Estás viendo en la TV') + epTopHtml(k, d) + '<button class="btn" data-act="closeSheet" style="margin-top:16px">Ver en la TV</button>';
    var m = MV[k], fb = m.fallback, h = mvHead(k, d, 'Estás viendo en la TV');
    if (k === 'series') h += '<div id="mvNow">' + nowSongHtml() + '</div>';
    h += '<p class="mv-syn">' + esc(d && d.overview ? d.overview : fb.overview) + '</p>';
    var rt = d ? d.runtime : fb.runtime, dir = d ? ((d.credits && d.credits.crew) || []).filter(function (c) { return c.job === 'Director'; }).map(function (c) { return c.name; }).slice(0, 2).join(', ') : fb.director;
    var mx = d && d['watch/providers'] && d['watch/providers'].results && d['watch/providers'].results.MX || {}, flat = mx.flatrate || [];
    h += '<div class="mv-rows">' + (rt ? '<div><span>⏱</span>' + (rt >= 60 ? Math.floor(rt / 60) + ' h ' + (rt % 60) + ' min' : rt + ' min') + '</div>' : '') +
      (dir ? '<div><span>🎬</span>Dirigida por ' + esc(dir) + '</div>' : '') + (d && d.vote_average ? '<div><span>★</span>' + d.vote_average.toFixed(1) + ' de 10 en TMDB</div>' : '') +
      '<div><span>📺</span><span>' + (flat.length ? 'También disponible en ' + provChips(flat) : 'Disponible en Totalplay') + '</span></div></div>';
    var cast = d && d.credits ? d.credits.cast.slice(0, 10).map(function (p) { return [p.name, p.character]; }) : fb.cast;
    if (cast.length) {
      h += '<p class="lf">Reparto</p><div class="mv-cast">';
      for (var i = 0; i < cast.length; i++) h += '<div class="person"><span class="ph">' + esc(cast[i][0].charAt(0)) + '</span><b>' + esc(cast[i][0]) + '</b><small>' + esc(cast[i][1] || '') + '</small></div>';
      h += '</div>';
    }
    if (k === 'series') h += factsHtml(m);
    return h + '<button class="btn" data-act="closeSheet" style="margin-top:16px">Ver en la TV</button>';
  }
  function factsHtml(m) {
    if (!m.facts || !m.facts.length) return '';
    var h = '<p class="lf">Datos curiosos</p><div class="mv-list">';
    for (var f = 0; f < m.facts.length; f++) h += '<div class="opt"><span class="ic">' + (f + 1) + '</span><span class="grow"><span class="t" style="font-weight:600">' + esc(m.facts[f]) + '</span></span></div>';
    return h + '</div>';
  }
  /* 2) al pausar: información extra */
  function fmtDate(s2) { var p = (s2 || '').split('-'), mm = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']; return p.length === 3 ? Number(p[2]) + ' de ' + mm[Number(p[1]) - 1] + ' de ' + p[0] : ''; }
  function usd(n) { return n >= 1e6 ? 'US$' + Math.round(n / 1e6) + ' millones' : ''; }
  function mvExtraHtml(k, d) {
    var m = MV[k], h = mvHead(k, d, 'En pausa · ' + C.fmt(pos()));
    if (d && d.tagline) h += '<p class="mv-tag">«' + esc(d.tagline) + '»</p>';
    if (k === 'series') {
      var sc = sceneNow();
      h += '<p class="lf">En esta escena · ' + esc(sc.place) + '</p><div class="mv-list">';
      for (var i = 0; i < sc.cast.length; i++) h += '<div class="opt"><span class="ic">' + esc(sc.cast[i][1].charAt(0)) + '</span><span class="grow"><span class="t">' + esc(sc.cast[i][0]) + '</span><span class="s">' + esc(sc.cast[i][1]) + '</span></span></div>';
      h += '</div>' + factsHtml(m);   /* la canción y el soundtrack salen al terminar la película, no al pausar */
    } else {
      h += '<p class="lf">Datos curiosos</p><div class="mv-list">';
      for (var f = 0; f < m.facts.length; f++) h += '<div class="opt"><span class="ic">' + (f + 1) + '</span><span class="grow"><span class="t" style="font-weight:600">' + esc(m.facts[f]) + '</span></span></div>';
      h += '</div>';
    }
    var rows = [];
    if (d) {
      if (d.release_date) rows.push(['Estreno', fmtDate(d.release_date)]);
      if (d.original_title && d.original_title !== d.title) rows.push(['Título original', d.original_title]);
      if (d.production_companies && d.production_companies.length) rows.push(['Producción', d.production_companies.slice(0, 2).map(function (x) { return x.name; }).join(', ')]);
      if (d.production_countries && d.production_countries.length) rows.push(['País', d.production_countries.map(function (x) { return x.name; }).slice(0, 2).join(', ')]);
      if (usd(d.budget)) rows.push(['Presupuesto', usd(d.budget)]);
      if (usd(d.revenue)) rows.push(['Taquilla mundial', usd(d.revenue)]);
    }
    rows = rows.concat(m.extra || []);
    if (rows.length) { h += '<p class="lf">Sobre la película</p><div class="mv-facts">'; for (var r = 0; r < rows.length; r++) h += '<div><span>' + esc(rows[r][0]) + '</span><b>' + esc(rows[r][1]) + '</b></div>'; h += '</div>'; }
    return h + '<button class="btn" data-act="play" style="margin-top:16px">▶  Seguir viendo</button><button class="mv-end" data-act="mvToEnd">Ir al final (demo)</button>';
  }
  /* 3) al terminar: soundtrack y recomendadas */
  function mvSongs(k) { if (MV[k] && MV[k].songs) return MV[k].songs; var l = [], sc = C.SERIES.scenes; for (var i = 0; i < sc.length; i++) l.push(sc[i].song); return l; }
  function mvEndHtml(k, d) {
    if (MOVK[k]) return mvEndMovieHtml(k, d) + '<button class="btn" data-act="closeSheet" style="margin-top:16px">Listo</button>';
    var m = MV[k], h = mvHead(k, d, 'Terminó en la TV'), songs = mvSongs(k);
    h += '<p class="lf">Soundtrack</p><div class="mv-list">';
    for (var i = 0; i < songs.length; i++) h += '<div class="opt"><span class="ic">♪</span><span class="grow"><span class="t">' + esc(songs[i].t) + '</span><span class="s">' + esc(songs[i].a) + '</span></span><button class="dots" data-mvmore="' + k + ':' + i + '" aria-label="Más opciones">⋮</button></div>';
    h += '</div>' + (k === 'series' ? '<p class="sub" style="margin-top:8px">Música original de Ludwig Göransson.</p>' + factsHtml(m) : '');
    var recs = d && d.recommendations && d.recommendations.results && d.recommendations.results.length ? d.recommendations.results.slice(0, 8).map(function (x) { return [x.title, (x.release_date || '').substring(0, 4), x.poster_path]; }) : m.recs;
    h += '<p class="lf">Películas recomendadas</p><div class="mv-recs">';
    for (var r = 0; r < recs.length; r++) h += '<button class="mv-rec" data-mvrec="' + esc(recs[r][0]) + '">' + (recs[r][2] ? '<img src="' + TP + 'w185' + recs[r][2] + '" alt="" loading="lazy">' : '<span class="ph">🎬</span>') + '<b>' + esc(recs[r][0]) + '</b><small>' + esc(recs[r][1] || '') + '</small></button>';
    return h + '</div><button class="btn" data-act="closeSheet" style="margin-top:16px">Listo</button>';
  }
  /* v7.38 · tres puntos (como Shazam): abrir la canción en la app de música que elijas */
  var MUSIC = [
    ['spotify', 'Spotify', '#1DB954', function (q) { return 'https://open.spotify.com/search/' + encodeURIComponent(q); }, 'open.spotify.com'],
    ['apple', 'Apple Music', '#FA2D48', function (q) { return 'https://music.apple.com/mx/search?term=' + encodeURIComponent(q); }, 'music.apple.com'],
    ['ytm', 'YouTube Music', '#FF0000', function (q) { return 'https://music.youtube.com/search?q=' + encodeURIComponent(q); }, 'music.youtube.com'],
    ['amazon', 'Amazon Music', '#25D1DA', function (q) { return 'https://music.amazon.com.mx/search/' + encodeURIComponent(q); }, 'music.amazon.com'],
    ['deezer', 'Deezer', '#A238FF', function (q) { return 'https://www.deezer.com/search/' + encodeURIComponent(q); }, 'www.deezer.com']
  ];
  /* logo oficial de cada servicio: se pide en tiempo real a su propio sitio (ícono del sitio, 128 px); sin red se queda la inicial */
  function musicLogo(domain) { return 'https://www.google.com/s2/favicons?sz=128&domain=' + domain; }
  function openMusicMenu(song) {
    S.mSong = song;
    var last = ls.get('cp-music-app'), h = '<button class="am-back" data-act="amClose" aria-label="Cerrar"></button><div class="am-panel"><div class="am-song"><span class="ic">♪</span><div class="grow"><div class="t">' + esc(song.t) + '</div><div class="s">' + esc(song.a) + '</div></div></div><p class="am-h">Escuchar en</p>';
    for (var i = 0; i < MUSIC.length; i++) h += '<button class="am-row" data-music="' + i + '"><span class="am-ic" style="background:' + MUSIC[i][2] + '"><b>' + MUSIC[i][1].charAt(0) + '</b><img alt="" src="' + musicLogo(MUSIC[i][4]) + '" onload="this.parentNode.className+=\' has\'" onerror="this.parentNode.removeChild(this)"></span><span class="grow">' + MUSIC[i][1] + (MUSIC[i][0] === last ? '<small>La última que usaste</small>' : '') + '</span><span class="am-go">↗</span></button>';
    h += '<button class="am-row" data-act="amSave"><span class="am-ic sv">♡</span><span class="grow">Guardar en mi soundtrack</span></button><button class="am-cancel" data-act="amClose">Cancelar</button></div>';
    var el = $('actMenu'); if (!el) { el = document.createElement('div'); el.id = 'actMenu'; document.body.appendChild(el); }
    el.innerHTML = h; el.hidden = false; buzz();
  }
  function closeMusicMenu() { var el = $('actMenu'); if (el) el.hidden = true; }
  function mvOpen(kind, k) {
    var build = kind === 'info' ? mvInfoHtml : kind === 'extra' ? mvExtraHtml : mvEndHtml, name = 'mv-' + kind;
    var nm = newsMode(); openSheet(name, build(k, MVD[k] || null)); S.mvK2 = k; buzz(); if (nm) setTimeout(buzz, 180);
    if (!MVD[k]) mvLoad(k, function (d) { if (d && newsFind(name) >= 0 && newsMode()) { S.newsEdit = true; try { openSheet(name, build(k, d)); } finally { S.newsEdit = false; } } else if (d && S.sheet === name) { var t = $('sheet').scrollTop; openSheet(name, build(k, d)); $('sheet').scrollTop = t; } });
  }
  /* v7.47 · "Está sonando" en vivo dentro de la ficha: cuando suena la canción en la TV aparece arriba de la sinopsis,
     con los tres puntos para abrirla en tu app de música; al terminar queda como "Sonó hace un momento". */
  function nowSongState() {
    var L = C.SERIES.liveSong, r = S.room; if (!L || !r || r.screen !== 'player' || r.content !== 'series') return '';
    var p = pos(); return p < L.from ? '' : p < L.to ? (r.playing ? 'on' : 'paused') : 'after';
  }
  function nowSongHtml() {
    var st = nowSongState(); if (!st) return '';
    var L = C.SERIES.liveSong, song = C.SERIES.scenes[L.i].song;
    return '<div class="mv-now ' + st + '"><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span><span class="grow"><span class="k">' +
      (st === 'after' ? 'Sonó hace un momento' : 'Está sonando en la película') + '</span><span class="t">' + esc(song.t) + '</span><span class="s">' + esc(song.a) + '</span></span>' +
      '<button class="dots" data-mvmore="series:' + L.i + '" aria-label="Abrir en otras apps">⋮</button></div>';
  }
  /* v7.76 · pasivo: no vibra ni abre nada; solo aparece en la información del celular mientras suena */
  function ndNowHtml() {
    var st = nowSongState(); if (st !== 'on' && st !== 'paused') return '';
    var L = C.SERIES.liveSong, song = C.SERIES.scenes[L.i].song, eq = '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>';
    return '<p class="nd-sec">Está sonando en lo que estás viendo</p>' + ndRow(0, '<span class="nd-th">' + eq + '</span>', esc(song.t), esc(song.a),
      '<button class="nd-ic' + (songSaved(song) ? ' on' : '') + '" data-ndlike="series:' + L.i + '" aria-label="Guardar">' + HEART + '</button><button class="nd-ic" data-mvmore="series:' + L.i + '" aria-label="Abrir en otras apps">' + DOTS + '</button>').replace('class="nd-row"', 'class="nd-row ' + st + '"');
  }
  function paintNowSong() {
    var st = nowSongState(), playing = st === 'on' || st === 'paused';
    var nc = $('ncSong');
    if (nc) {
      if (playing) {
        var L = C.SERIES.liveSong, song = C.SERIES.scenes[L.i].song, t = 'Está sonando: ' + song.t;
        if (nc._t !== t + st) { nc._t = t + st; nc.className = 'nc-song ' + st; nc.innerHTML = '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span><span class="tx">' + esc(t) + '</span>'; }
        nc.hidden = false;
      } else if (!nc.hidden) { nc.hidden = true; nc._t = ''; }
    }
    var nd = $('ndNow'); if (nd && S.ndKind === 'series') { var h2 = ndNowHtml(); if (nd._h !== h2) { nd.innerHTML = h2; nd._h = h2; nd.className = 'nd-now' + (st === 'paused' ? ' paused' : ''); } }
    var el = $('mvNow'); if (el && S.sheet === 'mv-info') { var h = nowSongHtml(); if (el._h !== h) { el.innerHTML = h; el._h = h; } }
    S.nowSt = st;
  }
  setInterval(paintNowSong, 1000);
  /* cuándo sale cada hoja: al empezar la película, al pausarla y cuando la TV avisa que terminó */
  function mvWatch(r) {
    var k = mvKind(r);
    if (S.mvK === undefined) { S.mvK = k; S.mvPlay = r.playing; S.finSeen = r.fin ? r.fin.seq : 0; return; }
    if (k && k !== S.mvK && (k !== 'series' || newsMode())) mvOpen('info', k);   /* v7.91 · Los Pecadores ya no abre la hoja al iniciar */
    else if (k && S.mvPlay && !r.playing) {
      var nearEnd = k === 'series' ? pos() >= C.SERIES.duration - 2 : pos() >= mvDur(k) - 1.5;
      if (!nearEnd && !MOVK[k]) mvOpen('extra', k);
      else if (!nearEnd && MOVK[k]) mvFactsNews(k);   /* v8.29 · al pausar una película aparecen sus datos curiosos */
    }
    if (S.sheet === 'mv-extra' && r.playing) closeSheet();   /* al reanudar se cierra sola */
    if (r.fin && r.fin.seq !== S.finSeen) { S.finSeen = r.fin.seq; if (r.fin.id === 'recipe') { if (S.fake) openRecipeEnd(); else ytRecipeEnd(); buzz(); setTimeout(buzz, 180); } else mvOpen('end', r.fin.id); }
    S.mvK = k; S.mvPlay = r.playing;
  }

  /* ---------- sugerencia al pausar un canal ---------- */
  /* v7.89 · la llave de TMDB vive solo en tmdb.js (CP.tmdb) */
  function money(n) { return '$' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function tmdbPoster(id, cb) {
    QV.http.get(CP.tmdb('/movie/' + id, 'language=es-MX'), function (err, d) { if (!err && d) cb(d); });
  }
  /* Al pausar en la TV llega una sugerencia distinta según lo que se está viendo */
  function showOffer(o) {
    if (o.ch === 'match') { var nm = newsMode(); openMatchSheet(); if (!nm) { buzz(); setTimeout(buzz, 180); } return; }
    var ch = C.offerSource(o.ch); if (!ch || !ch.offer) return;
    var of = ch.offer, b = $('banner'), k, t, s, btn;
    if (of.kind === 'rent') { k = 'Estabas viendo ' + ch.show; t = of.title + ' ya está en On Demand'; s = 'Renta por 48 horas · $' + of.price + ' MXN'; btn = 'Rentar y ver en la TV'; }
    else if (of.kind === 'anytime') { k = 'Pausaste ' + ch.show; t = of.line; s = 'Disponible en Anytime · desde el inicio'; btn = 'Ver en la TV'; }
    else if (of.kind === 'delivery') { k = 'Estabas viendo ' + ch.show; t = '¿Se antoja una pizza como la de Kevin?'; s = 'Pídela desde aquí sin dejar la película · ' + of.place; btn = 'Pedir pizza'; }
    else if (of.kind === 'facts') { k = 'Pausaste ' + ch.show; t = of.facts.length + ' datos curiosos de la película'; s = 'Para leer mientras está en pausa'; btn = 'Ver datos'; }
    else { k = 'Estabas viendo ' + ch.show; t = 'Compra el look de ' + of.who; s = of.products.length + ' prendas de la película en Shop'; btn = 'Ver en Shop'; }
    if (newsMode()) {
      putNews('offer', '<p class="eyebrow">' + esc(k) + '</p><h2 style="margin-top:4px">' + esc(t) + '</h2><p class="sub">' + esc(s) + '</p><button class="btn" data-act="offerGo" data-ch="' + ch.n + '" style="margin-top:12px">' + esc(btn) + '</button>', ch.show);
      return;
    }
    b.className = 'banner offer';
    b.innerHTML = '<span class="poster" id="ofPoster"></span><div class="grow"><div class="k">' + esc(k) + '</div><div class="t">' + esc(t) + '</div><div class="s">' + esc(s) + '</div></div>' +
      '<div class="row"><button data-act="offerGo" data-ch="' + ch.n + '">' + esc(btn) + '</button><button class="g" data-act="closeBanner">Ahora no</button></div>';
    b.hidden = false; buzz(); setTimeout(buzz, 180);
    clearTimeout(bannerTimer); bannerTimer = setTimeout(function () { b.hidden = true; }, 30000);
    var pid = of.kind === 'rent' ? of.tmdb : ch.tmdb;
    $('ofPoster').style.background = 'linear-gradient(150deg,' + ch.art[0] + ',' + ch.art[1] + ')';
    if (pid) tmdbPoster(pid, function (d) {
      var p = $('ofPoster'); if (d.poster_path && p) p.style.background = '#EEE url(https://image.tmdb.org/t/p/w154' + d.poster_path + ') center/cover';
      if (of.kind === 'rent' && d.title && b.querySelector('.t')) b.querySelector('.t').textContent = d.title + ' ya está en On Demand';
    });
  }
  function offerGo(id) {
    var ch = C.offerSource(id); if (!ch) return;
    var of = ch.offer;
    $('banner').hidden = true;
    if (of.kind === 'rent' || of.kind === 'anytime') { send({ t: 'offer', ch: ch.n }); toast(of.kind === 'rent' ? 'Confirma la renta en la TV con OK' : 'Abriendo en la TV desde el inicio'); return; }
    if (of.kind === 'facts') { openFactsList(ch); send({ t: 'notice', text: '📱 ' + S.name + ' está leyendo datos curiosos de ' + ch.show }); return; }
    if (of.kind === 'delivery') { S.cart = {}; openDelivery(ch); return; }
    if (of.kind === 'shop') { S.bag = {}; openShop(ch); }
  }
  /* Datos curiosos (pausa en Clásicos 7) */
  function openFactsList(ch, i) {
    var f = ch.offer.facts; i = i || 0;
    var d = ''; for (var k = 0; k < f.length; k++) d += '<i class="' + (k === i ? 'on' : '') + '"></i>';
    openSheet('factsList', '<p class="eyebrow" style="color:#006ADB">Mientras está en pausa</p><h2>Datos curiosos de ' + esc(ch.show) + '</h2><p class="sub">Dato ' + (i + 1) + ' de ' + f.length + '</p>' +
      '<div class="fact"><span class="fn">' + (i + 1) + '/' + f.length + '</span>' + esc(f[i]) + '</div><div class="dots">' + d + '</div>' +
      '<div class="pairb" style="margin-top:16px">' + (i > 0 ? '<button class="btn ghost" data-act="factPrev" data-ch="' + ch.n + '" data-i="' + i + '">Anterior</button>' : '<button class="btn ghost" data-act="closeSheet">Cerrar</button>') +
      (i < f.length - 1 ? '<button class="btn" data-act="factNext" data-ch="' + ch.n + '" data-i="' + i + '">Siguiente</button>' : '<button class="btn" data-act="factPlay">Seguir viendo</button>') + '</div>');
  }
  /* Delivery (pausa en Familia 5) */
  function cartTotal(menu, cart) { var t = 0, n = 0; for (var i = 0; i < menu.length; i++) { var q = cart[menu[i].id] || 0; t += q * menu[i].p; n += q; } return { t: t, n: n }; }
  function openDelivery(ch) {
    var of = ch.offer, html = '<p class="eyebrow" style="color:#006ADB">Delivery · ' + esc(of.place) + '</p><h2>Pide sin pausar la película</h2><p class="sub">Llega en unos ' + of.eta + ' minutos.</p>';
    for (var i = 0; i < of.menu.length; i++) {
      var m = of.menu[i], q = S.cart[m.id] || 0;
      html += '<div class="opt"><span class="ic">' + m.ic + '</span><span class="grow"><span class="t">' + esc(m.n) + '</span><span class="s" style="display:block">' + esc(m.d) + ' · ' + money(m.p) + '</span></span>' +
        '<span class="qty"><button data-qty="-1" data-id="' + m.id + '" data-ch="' + ch.n + '">−</button><b>' + q + '</b><button data-qty="1" data-id="' + m.id + '" data-ch="' + ch.n + '">＋</button></span></div>';
    }
    var tot = cartTotal(of.menu, S.cart);
    html += '<button class="btn" data-act="orderGo" data-ch="' + ch.n + '"' + (tot.n ? '' : ' disabled style="opacity:.45"') + '>' + (tot.n ? 'Pedir ' + tot.n + ' · ' + money(tot.t + 29) + ' con envío' : 'Elige qué se te antoja') + '</button>';
    openSheet('delivery', html);
  }
  /* Shop (pausa en Estilo 9) */
  function openShop(ch) {
    var of = ch.offer, html = '<p class="eyebrow" style="color:#006ADB">Shop · de la escena</p><h2>El look de ' + esc(of.who) + '</h2><p class="sub">Prendas como las que salen en ' + esc(ch.show) + '.</p>';
    for (var i = 0; i < of.products.length; i++) {
      var pr = of.products[i], inBag = S.bag[i];
      html += '<div class="opt"><span class="ic" style="background:linear-gradient(150deg,' + pr.c[0] + ',' + pr.c[1] + ');font-size:22px">' + pr.ic + '</span><span class="grow"><span class="t">' + esc(pr.n) + '</span><span class="s" style="display:block">' + esc(pr.d) + ' · ' + money(pr.p) + '</span></span>' +
        '<button class="chipb' + (inBag ? ' on' : '') + '" data-bag="' + i + '" data-ch="' + ch.n + '">' + (inBag ? '✓ En bolsa' : 'Agregar') + '</button></div>';
    }
    var t = 0, n = 0; for (var k in S.bag) if (S.bag.hasOwnProperty(k) && S.bag[k]) { t += of.products[k].p; n++; }
    html += '<button class="btn" data-act="buyGo" data-ch="' + ch.n + '"' + (n ? '' : ' disabled style="opacity:.45"') + '>' + (n ? 'Comprar ' + n + ' · ' + money(t) : 'Agrega algo a tu bolsa') + '</button><p class="sub" style="text-align:center;margin-top:8px">Demo: no se hace ningún cargo.</p>';
    openSheet('shop', html);
  }
  function doneSheet(icon, title, sub) {
    openSheet('done', '<div style="text-align:center;padding:10px 0"><div style="font-size:54px">' + icon + '</div><h2 style="margin-top:8px">' + esc(title) + '</h2><p class="sub">' + esc(sub) + '</p></div>' +
      '<button class="btn" data-act="factPlay">Seguir viendo</button>');
    buzz(); setTimeout(buzz, 160);
  }

  /* ---------- Recetas: ingredientes y compra en supermercados de Shop Totalplay, sin pausar la TV ---------- */
  /* v7.37 · al iniciar el programa: ingredientes, porciones, tiempo y dificultad (sin aviso previo) */
  function rcHead(eyebrow) {
    var RC = C.RECIPE;
    return '<div class="rc-img" style="background-image:url(' + C.PHOTOS.recipe + '800)"></div><p class="eyebrow" style="color:#006ADB">' + eyebrow + '</p><h2>' + esc(RC.dish) + '</h2>' +
      '<div class="rc-facts"><div><span>🍽️</span><b>' + esc(RC.portions) + '</b><small>Porciones</small></div><div><span>⏱️</span><b>' + esc(RC.time) + '</b><small>Tiempo</small></div><div><span>👩‍🍳</span><b>' + esc(RC.level) + '</b><small>Dificultad</small></div></div>';
  }
  function rcIngList() {
    var RC = C.RECIPE, h = '<p class="lf">Ingredientes · ' + RC.ingredients.length + '</p><div class="rc-ings">';
    for (var i = 0; i < RC.ingredients.length; i++) h += '<div><span class="ic">' + RC.ingredients[i].ic + '</span><span class="grow">' + esc(RC.ingredients[i].n) + '</span><b>' + esc(RC.ingredients[i].q) + '</b></div>';
    return h + '</div>';
  }
  function openRecipeStart() {
    $('banner').hidden = true;
    return;   /* v8.52 · cocina: al inicio no se abre nada; todo llega al terminar */
    openSheet('rstart', rcHead('Empezó en la TV · Cocina en casa') + rcIngList() +
      '<button class="btn" data-act="closeSheet" style="margin-top:16px">Seguir viendo</button>' +
      '<button class="mv-end" data-act="mvToEnd">Ir al final (demo)</button>');
  }
  /* v7.37 · al terminar el programa: la receta completa y la opción de guardarla */
  function rcSaved() { return ls.get('qv-recipe-saved') === '1'; }
  /* v8.47 · al terminar: nombre, personas, dificultad, el video en pequeño, guardar y otras recetas del programa */
  function rcShot(n) { var sh = C.RECIPE.shots, u = sh[n % sh.length]; return u + (u.indexOf('unsplash') >= 0 ? '?fm=jpg&q=70&fit=crop&w=480' : ''); }
  function openRecipeEnd() {
    var RC = C.RECIPE, more = RC.more || [], i, sv = rcSaved();
    var h = '<div class="rce"><p class="rce-k">Terminó en la TV</p><h2 class="rce-t">' + esc(RC.dish) + '</h2>' +
      '<div class="rce-f"><span>👥 Para ' + esc(RC.portions) + '</span><span>👩‍🍳 Dificultad: ' + esc(RC.level) + '</span></div>' +
      '<button class="rce-vid" data-act="rcReplay" aria-label="Ver el video de nuevo en la TV"><i class="rv-a on" style="background-image:url(' + rcShot(0) + ')"></i><i class="rv-b"></i>' +
      '<span class="rv-play"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg></span><em>' + esc(RC.tag || 'Cocina en casa') + '</em><b>' + Math.floor(RC.dur / 60) + ':' + ('0' + RC.dur % 60).slice(-2) + '</b></button>' +
      '<p class="rce-cap">Toca el video para verlo de nuevo en la TV</p>' +
      (sv ? '<button class="btn ghost" data-act="rcSave">✓ Guardada en tus recetas</button>' : '<button class="btn" data-act="rcSave">♡ Guardar receta</button>') +
      '<button class="rce-full" data-act="rcFull">' + (S.rcFull ? 'Ocultar ingredientes y pasos' : 'Ver ingredientes y pasos') + '</button>';
    if (S.rcFull) {
      h += rcIngList() + '<p class="lf">Preparación · ' + RC.steps.length + ' pasos</p>';
      for (i = 0; i < RC.steps.length; i++) h += '<div class="rc-step"><span class="n">' + (i + 1) + '</span><div class="grow"><div class="t">' + esc(RC.steps[i].t) + '</div><div class="s">' + esc(RC.steps[i].d) + '</div></div></div>';
    }
    if (more.length) {
      h += '<h3 class="rce-h">Más recetas de ' + esc(RC.title) + '</h3><div class="rce-more">';
      for (i = 0; i < more.length; i++) h += '<button class="rce-c" data-act="rcMore" data-i="' + i + '"><span class="rce-im" style="background:' + more[i].bg + '">' + more[i].ic +
        '<img alt="" loading="lazy" src="https://loremflickr.com/320/240/' + more[i].kw + '?lock=' + (i + 31) + '" onerror="this.remove()"></span><span class="rce-ct"><b>' + esc(more[i].dish) + '</b><small>' + esc(more[i].portions) + ' · ' + esc(more[i].level) + '</small></span></button>';
      h += '</div>';
    }
    openSheet('rend', h + '</div>');
  }
  /* el video pequeño avanza por las tomas del programa (fundido), mientras esté en pantalla */
  setInterval(function () {
    var v = document.querySelectorAll('.rce-vid'), k;
    if (!v.length) return;
    S.rcvN = (S.rcvN || 0) + 1;
    for (k = 0; k < v.length; k++) {
      var a = v[k].querySelector('.rv-a'), b = v[k].querySelector('.rv-b'), on = S.rcvN % 2 ? b : a, off = S.rcvN % 2 ? a : b;
      on.style.backgroundImage = 'url(' + rcShot(S.rcvN) + ')'; on.className = on.className.replace(' on', '') + ' on'; off.className = off.className.replace(' on', '');
    }
  }, 1800);
  function rcTotal() {
    var RC = C.RECIPE, st = RC.stores[S.rcStore || 0], t = 0, n = 0;
    for (var i = 0; i < RC.ingredients.length; i++) if (S.rcSel[i]) { t += Math.round(RC.ingredients[i].p * st.f); n++; }
    return { t: t, n: n, st: st };
  }
  function openRecipe() {
    var RC = C.RECIPE, tab = S.rcTab || 'ing';
    if (!S.rcSel) { S.rcSel = []; for (var i = 0; i < RC.ingredients.length; i++) S.rcSel.push(true); S.rcStore = 0; }
    var html = '<p class="eyebrow" style="color:#006ADB">Receta · se sigue viendo en la TV</p><h2>' + esc(RC.dish) + '</h2><p class="sub">Para 4 personas · 25 min</p>' +
      '<div class="seg2"><button class="' + (tab === 'ing' ? 'on' : '') + '" data-rctab="ing">Ingredientes</button><button class="' + (tab === 'pasos' ? 'on' : '') + '" data-rctab="pasos">Pasos</button></div>';
    if (tab === 'pasos') {
      var cur = (S.room && S.room.recipeStep) || 0; S.rcStepShown = cur;
      for (var k = 0; k < RC.steps.length; k++) html += '<div class="opt' + (k === cur ? ' on' : '') + '"><span class="ic">' + RC.steps[k].ic + '</span><span class="grow">' + (k === cur ? '<span class="nowtv">▶ En la TV ahora</span>' : '') + '<span class="t">' + (k + 1) + '. ' + esc(RC.steps[k].t) + '</span><span class="s" style="display:block">' + esc(RC.steps[k].d) + '</span></span></div>';
      openSheet('recipe', html); return;
    }
    var st = RC.stores[S.rcStore || 0];
    for (var j = 0; j < RC.ingredients.length; j++) {
      var it = RC.ingredients[j], on = S.rcSel[j];
      html += '<button class="opt ing' + (on ? ' on' : '') + '" data-ing="' + j + '"><span class="ck2">' + (on ? '✓' : '') + '</span><span class="ic">' + it.ic + '</span><span class="grow"><span class="t">' + esc(it.n) + '</span><span class="s" style="display:block">' + esc(it.q) + '</span></span><b class="pr">' + money(Math.round(it.p * st.f)) + '</b></button>';
    }
    html += '<p class="lf">Surtir en un supermercado de Shop Totalplay</p><div class="stores">';
    for (var s2 = 0; s2 < RC.stores.length; s2++) html += '<button class="' + (s2 === (S.rcStore || 0) ? 'on' : '') + '" data-store="' + s2 + '"><b>' + esc(RC.stores[s2].n) + '</b><small>Llega en ' + esc(RC.stores[s2].eta) + '</small></button>';
    var tot = rcTotal();
    html += '</div><p class="sub" style="margin:16px 0 8px">¿Ya tienes algo? Quítale la palomita.</p>' +
      '<button class="btn" data-act="rcBuy"' + (tot.n ? '' : ' disabled style="opacity:.45"') + '>' + (tot.n ? 'Comprar ' + tot.n + ' ingredientes · ' + money(tot.t + RC.ship) : 'Elige al menos un ingrediente') + '</button>' +
      '<p class="sub" style="text-align:center;margin-top:8px">Incluye envío de $' + RC.ship + ' · Demo: no se hace ningún cargo.</p>';
    openSheet('recipe', html);
  }

  /* ---------- Nave espacial: control clásico (cruceta, A, B, Start) ---------- */
  var P2 = { up: false, down: false, left: false, right: false, a: false, b: false, sent: '' };
  function p2Send() {
    var c = { t: 'ship', dx: (P2.right ? 1 : 0) - (P2.left ? 1 : 0), dy: (P2.down ? 1 : 0) - (P2.up ? 1 : 0), a: P2.a, b: P2.b }, k = [c.dx, c.dy, c.a, c.b].join();
    if (k === P2.sent) return; P2.sent = k; send(c);
  }
  function p2Reset() { P2.up = P2.down = P2.left = P2.right = P2.a = P2.b = false; var on = document.querySelectorAll('#pad2 .on'); for (var i = 0; i < on.length; i++) on[i].classList.remove('on'); p2Send(); }
  (function wireP2() {
    var bs = document.querySelectorAll('#pad2 [data-d],#pad2 [data-p2]');
    for (var i = 0; i < bs.length; i++) (function (b) {
      var key = b.getAttribute('data-d') || b.getAttribute('data-p2');
      b.addEventListener('pointerdown', function (e) {
        e.preventDefault(); tryLandscape();
        if (key === 'start') { buzz(); send({ t: 'shipStart' }); b.classList.add('on'); setTimeout(function () { b.classList.remove('on'); }, 150); return; }
        P2[key] = true; b.classList.add('on'); buzz(); p2Send();
      });
      var up = function () { if (key === 'start' || !P2[key]) return; P2[key] = false; b.classList.remove('on'); p2Send(); };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
    })(bs[i]);
  })();
  var triedLand = false;
  function tryLandscape() {
    if (triedLand) return; triedLand = true;
    try {
      var el = document.documentElement, rq = el.requestFullscreen || el.webkitRequestFullscreen;
      if (rq && screen.orientation && screen.orientation.lock) { var p = rq.call(el); if (p && p.then) p.then(function () { return screen.orientation.lock('landscape'); }).catch(function () {}); }
    } catch (e) { /* iPhone: se gira a mano */ }
  }
  function leaveLandscape() {
    triedLand = false;
    try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen(); if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) { /* ignore */ }
  }
  /* Tamaño real visible (en iPhone 100vh incluye la barra de Safari y cortaba el control): se mide con innerWidth/innerHeight.
     En vertical el control se dibuja girado para usar el celular de lado. */
  function sizePad2() {
    var el = $('pad2').firstElementChild, w = window.innerWidth, h = window.innerHeight;
    if (h > w) { el.style.width = h + 'px'; el.style.height = w + 'px'; el.style.transform = 'translateX(' + w + 'px) rotate(90deg)'; el.classList.add('rot'); }
    else { el.style.width = w + 'px'; el.style.height = h + 'px'; el.style.transform = 'none'; el.classList.remove('rot'); }
  }
  window.addEventListener('resize', function () { if (!$('pad2').hidden) sizePad2(); });
  window.addEventListener('orientationchange', function () { setTimeout(function () { if (!$('pad2').hidden) sizePad2(); }, 250); });
  function renderPad2() {
    var r = S.room, sh = r.ship || {}, on = r.screen === 'ship' && (sh.state === 'running' || sh.state === 'paused' || sh.state === 'over');
    var was = !$('pad2').hidden;
    $('pad2').hidden = !on;
    if (!on) { if (was) { p2Reset(); leaveLandscape(); } return; }
    $('tabs').style.display = 'none';
    if (!was) sizePad2();
    var scores = sh.scores || {}, mine = scores[S.pid] || 0;
    $('p2Me').innerHTML = '<span class="av" style="background:' + ((sh.colors && sh.colors[S.pid]) || COLORS[0]) + '">' + esc((S.name || '?').charAt(0).toUpperCase()) + '</span>' + esc(S.name);
    $('p2Pts').textContent = mine;
    var left = Math.max(0, Math.ceil((sh.state === 'paused' ? (sh.left || 0) : (sh.endsAt || 0) - Date.now()) / 1000));
    $('p2Info').textContent = sh.state === 'running' ? 'Quedan ' + left + ' s' : sh.state === 'paused' ? 'En pausa · Start para seguir' : 'Fin · hiciste ' + mine + ' puntos';
    $('p2Over').hidden = sh.state !== 'over';
    if (sh.state === 'over' && (P2.a || P2.b || P2.up || P2.down || P2.left || P2.right)) p2Reset();
  }

  /* ---------- v7.92 · lo que antes llegaba como hoja automática ahora vive en la tarjeta "Siguiendo en TV" ----------
     La tarjeta avisa "Nuevo · …" con un punto que late; al tocarla, la vista desplegada muestra lo nuevo arriba
     y debajo la información de siempre. Dentro de la app iOS (sin tarjeta) siguen saliendo como hojas. */
  var NEWS_LBL = { mpre: 'Previa del partido', mgoal: 'Jugada clave', mht: 'Medio tiempo', mfin: 'Final del partido', match: 'Datos del partido',
    'mv-info': 'Información', 'mv-extra': 'Datos extra', 'mv-end': 'Terminó · califica y descubre más', rstart: 'Ingredientes', rend: 'Terminó · tu receta', offer: 'Sugerencia' };
  var NEWS_BASE = { 'mv-info': 1, mpre: 1, rstart: 1 };   /* ya es la información de siempre: solo se avisa, no se repite */
  var NEWS_RE = { match: function () { openMatchSheet(); }, mgoal: function () { openGoal(); }, mht: function () { openHT(); }, mfin: function () { openFinal(); }, rend: function () { openRecipeEnd(); } };
  S.news = [];
  function newsMode() { return !IN_APP && !S.fake && $('nowCard') && !$('nowCard').hidden; }
  function newsFind(name) { for (var i = 0; i < S.news.length; i++) if (S.news[i].name === name) return i; return -1; }
  function putNews(name, html, label) {
    html = html.replace(/<button[^>]*data-act="closeSheet"[^>]*>[\s\S]*?<\/button>/g, '');
    var i = newsFind(name), it = i >= 0 ? S.news[i] : null, fresh = !S.newsQuiet && !S.newsEdit;
    if (it) { it.html = html; if (label) it.label = label; if (fresh) { S.news.splice(i, 1); S.news.unshift(it); } }
    else { it = { name: name, html: html, label: label || NEWS_LBL[name] }; S.news.unshift(it); }
    if (fresh) { it.late = ndOpenNow(); it.unread = true; it.hot = true; newsPing(); }
    if (S.news.length > 6) S.news.length = 6;
    paintNews();
    if (YT.open && S.cardKind === YT.k && !S.newsQuiet) { ytFeed(); if (fresh && !NEWS_BASE[name]) setTimeout(ytToFeed, 150); }
    if (ndOpenNow() && !S.newsQuiet) { var l = $('ndList'), st = l.scrollTop; $('nowDetail').classList.add('nd-still'); ndFill(S.ndKind, MVD[S.ndKind] || null); l.scrollTop = st; if (fresh) ndToNewest(); }
  }
  /* v7.93 · cada momento ilumina y sacude la tarjeta, y vibra el celular */
  function newsPing() {
    var c = $('nowCard'); if (c) { c.classList.remove('ping'); void c.offsetWidth; c.classList.add('ping'); clearTimeout(c._pt); c._pt = setTimeout(function () { c.classList.remove('ping'); }, 2600); }
    try { if (navigator.vibrate) navigator.vibrate([90, 80, 90, 80, 160]); } catch (e) { /* ignore */ }
  }
  /* baja suavemente hasta lo último que llegó */
  function ndToNewest() {
    setTimeout(function () {
      var l = $('ndList'), top = 0; try { l.scrollTo({ top: top, behavior: 'smooth' }); } catch (e) { l.scrollTop = top; }
    }, 120);
  }
  function ndOpenNow() { return !!S.ndKind && !$('nowDetail').hidden; }
  function newsUnread() { for (var i = 0; i < S.news.length; i++) if (S.news[i].unread) return S.news[i]; return null; }
  function paintNews() {
    var card = $('nowCard'), u = newsUnread(), more = $('ncMore'); if (!card || !more) return;
    card.classList.toggle('has-new', !!u);
    var t = u ? 'Nuevo · ' + u.label : 'Ver detalles';
    if (more._t !== t) { more._t = t; more.firstChild.nodeValue = t + ' '; }
    if (u) more.hidden = false;
  }
  /* al refrescar la vista desplegada, las piezas con selección (ángulo, mapa de calor, encuesta…) se vuelven a armar */
  function newsRefresh() {
    S.newsQuiet = true;
    try { for (var i = 0; i < S.news.length; i++) if (NEWS_RE[S.news[i].name]) NEWS_RE[S.news[i].name](); } finally { S.newsQuiet = false; }
  }
  function newsHtml() {
    var h = '';
    /* v7.99 · lo más reciente queda hasta arriba */
    for (var i = 0; i < S.news.length; i++) {
      var it = S.news[i]; if (NEWS_BASE[it.name]) continue;
      var actr = /^vactor/.test(it.name) ? '¿Quién sale en esta escena?' : /^vloc/.test(it.name) ? '¿Dónde es esta escena?' : it.name === 'mv-facts' ? 'Datos curiosos' : /^vwear/.test(it.name) ? '¿Qué está usando?' : it.name === 'mgoal' ? 'Jugada clave' : it.name === 'mht' ? 'Medio tiempo' : '';
      var notag = (it.name === 'mv-end' && MOVK[S.cardKind || '']) || it.name === 'rend';
      h += '<div class="sheet ndsheet nd-news' + (/^(match|mgoal|mht|mfin)$/.test(it.name) ? ' sport' : '') + '">' + (notag ? '' : actr ? '<p class="nd-ttl">' + actr + '</p>' : '<p class="nd-tag">' + (it.hot ? '<span>Nuevo</span>' : '') + esc(it.label) + '</p>') + it.html + '</div>';
    }
    return h;
  }

  /* ---------- hojas (modales): no tapan el control, se cierran deslizando al fondo o con ✕ ---------- */
  function openSheet(name, html) {
    if (NEWS_LBL[name] && (newsMode() || S.forceNews || (YT.open && YT.ended && name === 'rend'))) { putNews(name, html); return; }
    S.sheet = name;
    $('sheet').className = 'sheet' + (name === 'unlink' ? ' dark' : /^(match|mpre|mgoal|mht)$/.test(name) ? ' sport' : '');
    $('sheet').innerHTML = '<button class="x" data-act="closeSheet" aria-label="Cerrar">✕</button>' + html;
    $('sheet').hidden = false; $('scrim').hidden = false; $('sheet').scrollTop = 0;
  }
  function closeSheet() {
    S.sheet = null; $('sheet').hidden = true; $('scrim').hidden = true;
  }

  /* ---------- v7.19 · Decodificadores: lista con controlar, vincular, renombrar, desvincular, principal y agregar ----------
     Las TVs reales son las que este celular escaneó (QR); Recámara/Estudio/Terraza y las que agregues son simuladas. */
  var DKEY = 'cp-decs' + (CP.DEMO ? '-demo' : ''), RKEY = 'cp-rooms' + (CP.DEMO ? '-demo' : '');
  var FAKE_BY = {}, DEC_ST = {};
  var OK_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.5l4.2 4.2L18.5 8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var X_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
  var PEN_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 19.5l1-4.2L15.8 5a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.7 18.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M13.8 7l3.2 3.2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
  var STAR_IC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6L12 16.6l-5 2.6.9-5.6-4-3.9 5.6-.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  function decs() {
    var list = lsJSON(DKEY, null), rooms = lsJSON(RKEY, []), have = {}, i;
    if (!list) { list = []; for (i = 0; i < FAKES.length; i++) list.push({ id: 'f' + i, kind: 'fake', fi: i, name: FAKES[i].name, linked: true }); }
    for (i = 0; i < list.length; i++) have[list[i].id] = true;
    for (i = rooms.length - 1; i >= 0; i--) if (!have['r' + rooms[i].code]) list.unshift({ id: 'r' + rooms[i].code, kind: 'real', code: rooms[i].code, name: rooms[i].name, linked: true });
    var main = null; for (i = 0; i < list.length; i++) if (list[i].main) { if (main || !list[i].linked) list[i].main = false; else main = list[i]; }
    if (!main) for (i = 0; i < list.length; i++) if (list[i].linked) { list[i].main = true; break; }
    return list;
  }
  function saveDecs(list) { ls.set(DKEY, JSON.stringify(list)); }
  function decById(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function decUpdate(id, fn) { var l = decs(), d = decById(l, id); if (d) { fn(d, l); saveDecs(l); } return d; }
  function curDecId() { return S.fake ? S.fakeId : 'r' + S.code; }
  function realAlias(code) { var d = decById(decs(), 'r' + code); return d ? d.name : null; }
  function fakeFor(d) {
    var f = d.kind === 'fake' ? FAKES[d.fi] : (FAKE_BY[d.id] || (FAKE_BY[d.id] = { name: d.name, state: 'on', vol: 30 }));
    f.name = d.name; return f;
  }
  function decState(d) {
    if (!d.linked) return 'unlinked';
    if (d.kind === 'real') return DEC_ST[d.code] || (!S.fake && d.code === S.code ? tvState() : 'on');
    return fakeFor(d).state;
  }
  var DEC_TXT = { on: 'Conectado', sleep: 'En reposo', off: 'Desconectado', unlinked: 'No vinculado' };
  function renderDecs() {
    var list = decs(), cur = curDecId(), anyLinked = false, html = '', i;
    list.sort(function (a, b) { return (b.main ? 1 : 0) - (a.main ? 1 : 0); });
    for (i = 0; i < list.length; i++) if (list[i].linked) anyLinked = true;
    /* v7.22 · solo flecha + sección; texto guía; búsqueda tipo Bluetooth (lo que encuentra aparece en la lista) */
    html += '<div class="dv-bar"><button class="dv-back" data-act="decsBack" aria-label="Regresar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><span class="dv-title">Decodificadores</span><span></span></div>' +
      '<p class="dv-hint">Vincula tu control a un decodificador Totalplay</p>';
    if (!anyLinked) html += '<div class="dv-empty">No tienes decodificadores vinculados. Vincula uno para usar el control.</div>';
    for (i = 0; i < list.length; i++) {
      var d = list[i], st = decState(d), isCur = d.linked && d.id === cur && !S.noDec;
      /* v7.83 · solo el nombre con el círculo de estado al lado (sin texto); sin favorito, editar ni desvincular.
         Los que aún no están vinculados conservan "Vincular" para poder agregarlos. */
      html += '<div class="dcard' + (isCur ? ' cur' : '') + (d.linked ? '' : ' unl') + '">' +
        '<div class="dinfo" data-dpick="' + d.id + '" role="button" aria-label="Controlar ' + esc(d.name) + ' · ' + DEC_TXT[st] + '">' +
          '<div class="dline"><span class="dname">' + esc(d.name) + '</span><span class="sdot ' + (st === 'on' ? '' : st === 'unlinked' ? 'off' : st) + '" id="dst-' + d.id + '" title="' + DEC_TXT[st] + '"></span></div>' +
        '</div>' +
        (d.linked ? '' : '<button class="dcta pri" data-dlink="' + d.id + '">Vincular</button>') +
        '</div>';
    }
    html += S.decScan ? '<div class="dv-scan"><span class="spin"></span>Buscando decodificadores cercanos…</div>'
      : '<div class="dv-scan done">' + '<span>' + (S.decFound ? 'Se encontró ' + esc(S.decFound) + ' cerca de ti' : 'No hay más decodificadores cerca') + '</span><button data-act="decScan">Buscar de nuevo</button></div>';
    $('decsView').innerHTML = html;
    if (S.decEdit && $('decNameIn')) { var ni = $('decNameIn'); ni.focus(); try { ni.setSelectionRange(ni.value.length, ni.value.length); } catch (e) { /* ignore */ }
      ni.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); saveRename(S.decEdit); } else if (e.key === 'Escape') { S.decEdit = null; renderDecs(); } }; }
    for (i = 0; i < list.length; i++) if (list[i].kind === 'real' && list[i].linked) (function (d) {
      store.getRoom(d.code, function (err, room) {
        var st = 'off';
        if (!err && room) st = (room.aliveAt && Date.now() - room.aliveAt > ALIVE_MS) ? 'off' : (room.off ? 'sleep' : 'on');
        DEC_ST[d.code] = st;
        var sd = $('dst-' + d.id); if (!sd) return;
        sd.className = 'sdot ' + (st === 'on' ? '' : st); sd.title = err ? 'Sin conexión' : (!room ? 'Ya no está disponible' : DEC_TXT[st]);
      });
    })(list[i]);
  }
  function openDecoders() { closeSheet(); setTab('decs'); }
  function pickDec(id, silent) {
    var d = decById(decs(), id); if (!d) return;
    if (!d.linked) { toast('Primero vincula ' + d.name, true); return; }
    if (decState(d) === 'off') { toast(d.name + ' está desconectado', true); return; }
    S.noDec = false;
    if (d.kind === 'real') {
      if (!S.fake && d.code === S.code) { setTab('control'); return; }
      S.fake = null; S.fakeId = null; connect(d.code, true); setTab('control'); return;
    }
    S.fake = fakeFor(d); S.fakeId = d.id; setTab('control');
    if (!silent) toast('Controlando ' + d.name + ' (simulado)');
  }
  function setMain(id) {
    var cur = decById(decs(), id); if (cur && cur.main) { toast(cur.name + ' ya es tu principal'); return; }
    var d = decUpdate(id, function (x, l) { for (var i = 0; i < l.length; i++) l[i].main = false; x.main = true; });
    renderDecs(); if (d) toast('★ ' + d.name + ' ahora es tu principal');
  }
  function saveRename(id) {
    var nm = ($('decNameIn').value || '').trim().substring(0, 20); if (!nm) { toast('Escribe un nombre', true); return; }
    var d = decUpdate(id, function (x) { x.name = nm; });
    if (d && d.kind !== 'real') fakeFor(d);
    S.decEdit = null; renderDecs(); renderHeader(); toast('Listo: ahora se llama ' + nm);
  }
  function askUnlink(id) {
    var d = decById(decs(), id); if (!d) return;
    openSheet('unlink', '<h2>¿Desvincular ' + esc(d.name) + '?</h2><p class="sub">Ya no podrás controlarlo desde este celular hasta que lo vuelvas a vincular.</p>' +
      '<button class="btn warn" data-act="unlinkOk" data-id="' + id + '">Desvincular</button><button class="btn ghost" data-act="closeSheet" style="margin-top:8px">Cancelar</button>');
  }
  function doUnlink(id) {
    var wasCur = id === curDecId() && !S.noDec;
    var d = decUpdate(id, function (x) { x.linked = false; x.main = false; });
    var list = decs(); saveDecs(list);   /* reasigna la principal */
    closeSheet();
    if (wasCur) {
      var next = null; for (var i = 0; i < list.length; i++) if (list[i].linked && list[i].main) next = list[i];
      if (!next) for (var j = 0; j < list.length; j++) if (list[j].linked && decState(list[j]) !== 'off') { next = list[j]; break; }
      if (next) { pickDec(next.id, true); setTab('decs'); toast((d ? d.name : '') + ' desvinculado · ahora controlas ' + next.name); return; }
      S.noDec = true;
    }
    renderDecs(); toast((d ? d.name : 'Decodificador') + ' desvinculado');
  }
  function doLink(id, btn) {
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Vinculando…'; }
    setTimeout(function () {
      var d = decUpdate(id, function (x) { x.linked = true; });
      saveDecs(decs());
      if (S.noDec && d) { pickDec(d.id, true); setTab('decs'); }
      renderDecs(); if (d) { buzz(); toast('✓ Vinculado con ' + d.name); }
    }, 1200);
  }
  /* Búsqueda simulada: como Bluetooth, los decodificadores cercanos aparecen solos en la lista (sin vincular) */
  var NEARBY = [{ id: 'nCocina', name: 'Cocina' }, { id: 'nVisitas', name: 'Cuarto de visitas' }];
  function scanDecs() {
    if (S.decScan) return;
    S.decScan = true; S.decFound = null; renderDecs();
    setTimeout(function () {
      var l = decs(), found = null;
      for (var i = 0; i < NEARBY.length && !found; i++) if (!decById(l, NEARBY[i].id)) { found = NEARBY[i]; l.push({ id: found.id, kind: 'new', name: found.name, linked: false }); }
      saveDecs(l); S.decScan = false; S.decFound = found ? found.name : null;
      if (S.tab === 'decs') { renderDecs(); if (found) buzz(); }
    }, 2400);
  }

  /* ---------- v8.06 · Avisos de la TV (push) ----------
     Si los activas, cuando alguien empieza a ver algo en la TV te llega una notificación aunque tengas el control cerrado.
     Quien lo detecta es la TV (no esta página): avisa al worker y el worker manda la notificación. Al tocarla se abre el control.
     En iPhone (iOS 16.4+) solo funciona con el control instalado en la pantalla de inicio. En la app iOS no aplica (la app tiene lo suyo). */
  var PUSH = { reg: null, sub: null, ready: false };
  function isStandalone() { try { return navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches; } catch (e) { return false; } }
  function isIOS() { var u = navigator.userAgent || ''; return /iPhone|iPad|iPod/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1); }
  function pushCan() { return !IN_APP && !CP.DEMO && !!CP.push && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  /* on · off · denied · install (iPhone sin instalar) · no (no se puede aquí) */
  function pushSt() {
    if (IN_APP || CP.DEMO) return 'no';
    if (!pushCan()) return isIOS() && !isStandalone() ? 'install' : 'no';
    if (Notification.permission === 'denied') return 'denied';
    return PUSH.sub && Notification.permission === 'granted' ? 'on' : 'off';
  }
  function vapidKey(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '===='.substring(0, (4 - s.length % 4) % 4); var b = atob(s), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
  function pushSave() {
    if (!S.pid || S.fake || !PUSH.sub || Notification.permission !== 'granted') return;
    var j = PUSH.sub.toJSON();
    store.updatePlayer(S.code, S.pid, { push: { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth }, url: location.origin + location.pathname } }, function () {});
  }
  function pushInit() {
    if (!pushCan()) { PUSH.ready = true; return; }
    navigator.serviceWorker.register('sw.js').then(function (reg) { PUSH.reg = reg; return reg.pushManager.getSubscription(); })
      .then(function (sub) { PUSH.sub = sub; PUSH.ready = true; pushSave(); if (S.tab === 'cfg' && S.cfgPage === 'main') openSettings(); })
      .then(null, function () { PUSH.ready = true; });
  }
  function pushOn() {
    if (!pushCan()) { pushHelp(); return; }
    var done = false;
    var go = function (perm) {
      if (done) return; done = true;
      if (perm !== 'granted') { toast(perm === 'denied' ? 'Los avisos están bloqueados en este celular' : 'No se activaron los avisos', true); pushRefresh(); return; }
      (PUSH.reg ? Promise.resolve(PUSH.reg) : navigator.serviceWorker.register('sw.js'))
        .then(function () { return navigator.serviceWorker.ready; })
        .then(function (reg) { PUSH.reg = reg; return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKey(CP.push.vapidPublic) }); })
        .then(function (sub) { PUSH.sub = sub; pushSave(); ls.set('cp-push-ask', '1'); buzz(); toast('🔔 Listo: te avisamos de cada momento aunque estés fuera de la app'); pushRefresh(); })
        .then(null, function () { toast('No se pudieron activar los avisos', true); pushRefresh(); });
    };
    try { var pr = Notification.requestPermission(go); if (pr && pr.then) pr.then(go); } catch (e) { go('default'); }
  }
  function pushOff() {
    var s = PUSH.sub; PUSH.sub = null;
    if (s) s.unsubscribe().then(null, function () {});
    if (S.pid && !S.fake) store.updatePlayer(S.code, S.pid, { push: null }, function () {});
    toast('Avisos desactivados'); pushRefresh();
  }
  function pushRefresh() { if (S.tab === 'cfg' && S.cfgPage === 'main') openSettings(); }
  function pushSub() {
    return { on: 'Activados · te avisamos cuando empieza algo y en cada momento (gol, medio tiempo, pausa, canciones, final)', off: 'Desactivados · toca para activarlos', denied: 'Bloqueados en los ajustes del celular',
      install: 'En iPhone: agrega el control a tu pantalla de inicio', no: 'No disponibles en este navegador' }[pushSt()];
  }
  /* v8.07 · aviso de prueba: el worker te manda uno a ti (aunque tengas el control abierto) y te dice qué falta si algo no está listo */
  function pushTest(btn) {
    if (!S.pid || S.fake) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Enviando…'; }
    pushSave();
    setTimeout(function () {
      QV.http.post(CP.push.notifyUrl, { sala: S.code, pid: S.pid, test: true }, function (err, d) {
        if (btn) { btn.disabled = false; btn.textContent = 'Enviar aviso de prueba'; }
        var msg = '', bad = true;
        if (err) msg = /405|404/.test(err.message) ? 'El worker de Cloudflare todavía no tiene el código nuevo' : 'No se pudo conectar con el worker (' + err.message + ')';
        else if (d && d.why) msg = d.why === 'falta el secreto VAPID_PRIVATE' ? 'Falta el secreto VAPID_PRIVATE en Cloudflare' : d.why;
        else if (d && d.sent) { msg = '✓ Enviado: te llega en unos segundos'; bad = false; }
        else if (d && d.failed) msg = 'Apple/Google rechazó el aviso: ' + (d.last || '');
        else msg = 'Este celular no tiene los avisos guardados; desactívalos y vuelve a activarlos';
        toast(msg, bad);
        var el = $('pushRes'); if (el) { el.textContent = msg; el.style.color = bad ? '#C62828' : '#1B7F3B'; }
      });
    }, 900);
  }
  /* v8.08 · revisión: la sala de este celular y lo que ve el worker (secreto, la sala y si tus avisos están guardados) */
  function pushDiag() {
    QV.http.get(CP.push.notifyUrl.replace('/notify', '/status') + '?sala=' + encodeURIComponent(S.code), function (err, d) {
      var el = $('pushDiag'); if (!el) return;
      var row = function (k, v) { return '<div><span>' + k + '</span><b>' + esc(v) + '</b></div>'; }, h = row('Sala', S.code);
      if (err || !d) h += row('Worker', /405|404/.test(err && err.message) ? 'Sin el código nuevo' : 'No responde');
      else {
        h += row('Worker', d.secretoVAPID ? 'Listo ✓' : 'Falta VAPID_PRIVATE');
        if (d.existe === false) h += row('Sala en el servidor', 'No existe');
        else {
          var me = null, l = d.celulares || [];
          for (var i = 0; i < l.length; i++) if (l[i].nombre === S.name && (!me || l[i].avisosActivados)) me = l[i];
          h += row('Tus avisos', me && me.avisosActivados ? 'Guardados ✓' : 'No guardados');
          h += row('En la TV', d.reproduciendo || 'Nada');
          var pl = S.room && S.room.pushLast;
          h += '<div style="grid-column:1/-1"><span>Último aviso de la TV</span><b>' + esc(pl ? 'Hace ' + C.fmt(Math.max(0, Math.round((Date.now() - pl.t) / 1000))) + ' · ' + pl.r : 'La TV no ha intentado avisar. Recarga la TV (debe decir v8.09) y pon algo.') + '</b></div>';
        }
      }
      el.innerHTML = h;
    });
  }
  function pushHelp() {
    var st = pushSt(), h = '<h2>Avisos de la TV</h2>';
    if (st === 'on') {
      openSheet('pushHelp', h + '<p class="sub">Activados en este celular. Te llega un aviso cuando alguien empieza a ver algo en la TV y en cada momento: gol, medio tiempo y final del partido, cuando pausas, cuando suena una canción y cuando termina una película o la receta. Llega si tienes el control cerrado, en segundo plano o el celular bloqueado.</p>' +
        '<button class="btn" data-act="pushTest" style="margin-top:16px">Enviar aviso de prueba</button><p class="sub" id="pushRes" style="margin-top:8px;min-height:20px"></p>' +
        '<button class="btn ghost" data-act="pushOffB" style="margin-top:8px">Desactivar avisos</button>' +
        '<p class="mvx-also" style="margin-top:20px">Revisión</p><div class="mv-facts" id="pushDiag"><div><span>Sala</span><b>' + esc(S.code) + '</b></div><div><span>Estado</span><b>Revisando…</b></div></div>');
      pushDiag();
      return;
    }
    if (st === 'install') h += '<p class="sub">En iPhone los avisos llegan solo si el control está en tu pantalla de inicio (iOS 16.4 o más reciente).</p><div class="mv-list">' +
      '<div class="opt"><span class="ic">1</span><span class="grow"><span class="t">En Safari, toca Compartir</span><span class="s">El cuadro con la flecha hacia arriba</span></span></div>' +
      '<div class="opt"><span class="ic">2</span><span class="grow"><span class="t">Elige «Agregar a inicio»</span><span class="s">Se guarda como «Sala TV»</span></span></div>' +
      '<div class="opt"><span class="ic">3</span><span class="grow"><span class="t">Ábrelo desde tu pantalla de inicio</span><span class="s">Ahí toca «Activar avisos»</span></span></div></div>';
    else if (st === 'denied') h += '<p class="sub">Este celular tiene bloqueados los avisos del control. Actívalos en ' + (isIOS() ? 'Ajustes → Notificaciones → Sala TV' : 'la configuración del sitio en tu navegador (ícono junto a la dirección → Notificaciones)') + ' y vuelve a intentarlo.</p>';
    else h += '<p class="sub">Este navegador no permite avisos. Usa Chrome en Android, o en iPhone agrega el control a tu pantalla de inicio desde Safari.</p>';
    openSheet('pushHelp', h + '<button class="btn" data-act="closeSheet" style="margin-top:16px">Entendido</button>');
  }
  /* una sola vez, al conectarte: te pregunta si quieres los avisos (en iPhone sin instalar, te dice cómo) */
  function pushAsk() {
    var st = pushSt(), b = $('banner');
    if (ls.get('cp-push-ask') || (st !== 'off' && st !== 'install') || !b.hidden) return;
    b.className = 'banner offer push';
    b.innerHTML = '<span class="ic">🔔</span><div class="grow"><div class="k">Avisos de la TV</div><div class="t">¿Te avisamos de cada momento de lo que ves en la TV?</div><div class="s">' +
      (st === 'install' ? 'En iPhone, primero agrega el control a tu pantalla de inicio' : 'Gol, medio tiempo, pausa, canciones y final, aunque estés fuera de la app') + '</div></div>' +
      '<div class="row"><button data-act="' + (st === 'install' ? 'pushHelpB' : 'pushOnB') + '">' + (st === 'install' ? 'Ver cómo' : 'Activar avisos') + '</button><button class="g" data-act="pushLater">Ahora no</button></div>';
    b.hidden = false;
  }
  pushInit();
  /* v8.10 · al cerrar o bloquear el celular (o cambiar de app) se marca al momento como «control cerrado»,
     para que el aviso llegue sin esperar 30 s; al volver se marca abierto otra vez */
  function awayMark() { if (!S.pid || S.fake) return; store.updatePlayer(S.code, S.pid, { seen: document.hidden ? 1 : Date.now() }, function () {}); }
  document.addEventListener('visibilitychange', awayMark);
  window.addEventListener('pagehide', function () { if (S.pid && !S.fake) store.updatePlayer(S.code, S.pid, { seen: 1 }, function () {}); });

  /* ---------- v7.19 · Configuración (engrane del encabezado): apps favoritas, preferencias del control y apariencia ---------- */
  var FKEY = 'cp-favs', FAV_DEF = ['netflix', 'prime', 'youtube', 'ondemand'], FAV_MAX = 4;   /* v8.15 · 4 apps en cuadros + CTA «Elegir» arriba */
  var PREF = lsJSON('cp-prefs', { vib: true, touch: true });
  function favs() { var f = lsJSON(FKEY, null); if (!f) f = FAV_DEF.slice(); return f.filter(function (id) { return !!APP_NAMES[id]; }).slice(0, FAV_MAX); }
  /* v8.14 · cuadros como antes: 3 apps favoritas + un cuadro con + que abre la lista de apps */
  function appTile(id) { return '<button data-app="' + id + '" style="--c:' + appColor(id) + '" aria-label="' + esc(APP_NAMES[id]) + '"><span class="nm">' + esc(APP_NAMES[id]) + '</span></button>'; }
  function renderApps() {
    var f = favs(), html = ''; for (var i = 0; i < f.length; i++) html += appTile(f[i]);
    for (var e = f.length; e < FAV_MAX; e++) html += '<button class="ap-plus" data-act="setApps" aria-label="Elegir apps"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>';
    var row = $('appsRow'); row.innerHTML = html;
    paintAppLogos();
  }
  /* v7.23 · Configuración es una pantalla completa: flecha de regreso + nombre de la sección (sin encabezado del control) */
  function cfgBar(title, back) {
    return '<div class="dv-bar"><button class="dv-back" data-act="' + back + '" aria-label="Regresar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><span class="dv-title">' + title + '</span><span></span></div>';
  }
  /* ---------- v8.19 · buscador en el celular: escribes un título y la TV busca a la par; tocas un resultado y se abre ---------- */
  var SR_SUG = ['Los Pecadores', 'Avengers', 'Cruz Azul', 'Big Buck Bunny', 'Recetas', 'Canal 7'];
  function srResults(q) {
    q = String(q || '').toLowerCase().replace(/^\s+|\s+$/g, '');
    var nq = q.normalize ? q.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : q;
    function hit(t) { t = t.toLowerCase(); if (t.normalize) t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); return t.indexOf(nq) >= 0; }
    if (!q) return '';
    var items = C.all(), h = '', n = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i]; if (!it || !it.title) continue;
      if (hit(it.title + ' ' + (it.sub || '') + ' ' + (it.tag || ''))) { n++; h += '<button class="sr-row" data-open="' + esc(it.id) + '" data-from="start"><span class="sr-ic"' + (it.poster ? ' style="background-image:url(' + esc(it.poster) + ')"' : '') + '>' + (it.poster ? '' : esc(it.title.charAt(0))) + '</span><span class="grow"><b>' + esc(it.title) + '</b><small>' + esc(it.sub || it.tag || '') + '</small></span><span class="go">Ver</span></button>'; }
    }
    for (var c = 0; c < C.CHANNELS.length; c++) {
      var ch = C.CHANNELS[c];
      if (hit('canal ' + ch.n + ' ' + ch.name + ' ' + ch.show)) { n++; h += '<button class="sr-row" data-chan="' + ch.n + '"><span class="sr-ic" style="background:linear-gradient(140deg,' + ch.art[0] + ',' + ch.art[1] + ')">' + ch.n + '</span><span class="grow"><b>' + esc(ch.show) + '</b><small>Canal ' + ch.n + ' · ' + esc(ch.name) + '</small></span><span class="go">Sintonizar</span></button>'; }
    }
    return n ? h : '<p class="sr-empty">No encontramos «' + esc(q) + '». Prueba con otro título.</p>';
  }
  function openSearch(q) {
    q = q || '';
    var chips = ''; for (var i = 0; i < SR_SUG.length; i++) chips += '<button data-srch="' + esc(SR_SUG[i]) + '">' + esc(SR_SUG[i]) + '</button>';
    cfgShow('search', cfgBar('Buscar', 'cfgClose') +
      '<label class="sr-box"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 15l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' +
      '<input id="srQ" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="Escribe un título, canal o deporte" value="' + esc(q) + '">' +
      '<button class="sr-x' + (q ? ' on' : '') + '" data-act="srClear" aria-label="Borrar">✕</button></label>' +
      '<div id="srSug"' + (q ? ' hidden' : '') + '><p class="sr-h">Sugerencias</p><div class="sr-chips">' + chips + '</div></div>' +
      '<div class="sr-list" id="srList">' + srResults(q) + '</div>');
    send({ t: 'search', q: q });
    var inp = $('srQ'); inp.addEventListener('input', function () { srType(inp.value); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(S.srT); send({ t: 'search', q: inp.value }); inp.blur(); } });
    setTimeout(function () { try { inp.focus(); } catch (e) { /* ignore */ } }, 250);
  }
  function srType(v) {
    $('srList').innerHTML = srResults(v); $('srSug').hidden = !!v;
    var x = document.querySelector('.sr-x'); if (x) x.classList.toggle('on', !!v);
    clearTimeout(S.srT); S.srT = setTimeout(function () { send({ t: 'search', q: v }); }, 350);
  }
  function cfgShow(page, html) {
    S.cfgPage = page; closeSheet();
    $('cfgView').innerHTML = html;
    if (S.tab !== 'cfg') setTab('cfg'); else window.scrollTo(0, 0);
  }
  function setRow(act, ic, t, sub) {
    return '<button class="set-row" data-act="' + act + '"><span class="set-ic">' + ic + '</span><span class="grow"><span class="t">' + t + '</span><span class="s">' + sub + '</span></span><span class="go">›</span></button>';
  }
  function openSettings() {
    var th = { dark: 'Oscuro', light: 'Claro', auto: 'Automático' }[themeMode()];
    cfgShow('main', cfgBar('Configuración', 'cfgClose') + '<div class="cfg-list">' +
      setRow('setPrefs', '<svg viewBox="0 0 24 24"><rect x="7.5" y="3" width="9" height="18" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 9v6M20 9v6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
        'Preferencias del control', 'Vibración ' + (PREF.vib ? 'activada' : 'desactivada') + ' · respuesta táctil ' + (PREF.touch ? 'activada' : 'desactivada')) +
      setRow('setLook', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>',
        'Apariencia', 'Tema ' + th.toLowerCase()) +
      (IN_APP ? '' : setRow('setPush', '<svg viewBox="0 0 24 24"><path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
        'Avisos de la TV', pushSub())) +
      '</div>' + (S.fake ? '' : '<button class="set-link" data-act="ahoraGo">Ver lo que está en la TV ›</button>'));
  }
  /* v7.24 · todas las apps con Agregar / Quitar (como los decodificadores); máximo 4; contador abajo */
  function openFavs() {
    var f = favs(), full = f.length >= FAV_MAX, html = cfgBar('Mis apps', 'cfgClose') + '<p class="dv-hint">Agrega tus apps favoritas · aparecen en el control</p><div class="fav-list">';
    for (var j = 0; j < C.APPS.length; j++) {
      var id = C.APPS[j].id, on = f.indexOf(id) >= 0;
      html += '<div class="fav-row' + (on ? ' on' : '') + '"><span class="fav-ic" style="background:' + appColor(id) + '">' + (CP.logos.img(id, 'w92', 'logo') || '') + '</span><span class="grow">' + esc(APP_NAMES[id]) + '</span>' +
        (on ? '<button class="dcta warn" data-fdel="' + f.indexOf(id) + '">Quitar</button>' : '<button class="dcta pri" data-fadd="' + id + '"' + (full ? ' disabled' : '') + '>Agregar</button>') + '</div>';
    }
    html += '</div><div class="fav-foot"><span>Elige hasta ' + FAV_MAX + '</span><span class="fav-count' + (full ? ' full' : '') + '">' + f.length + ' de ' + FAV_MAX + (full ? ' · listo' : '') + '</span></div>';
    var keep = window.scrollY; cfgShow('favs', html); window.scrollTo(0, keep);
  }
  function favEdit(fn) { var f = favs(); fn(f); ls.set(FKEY, JSON.stringify(f)); renderApps(); openFavs(); }
  function sw(key, t, sub) { return '<button class="set-row sw-row" data-pref="' + key + '"><span class="grow"><span class="t">' + t + '</span><span class="s">' + sub + '</span></span><span class="sw' + (PREF[key] ? ' on' : '') + '"><i></i></span></button>'; }
  function openPrefs() {
    cfgShow('prefs', cfgBar('Preferencias del control', 'settings') + '<div class="cfg-list">' +
      sw('vib', 'Vibración', 'El celular vibra al tocar un botón y con los avisos') +
      sw('touch', 'Respuesta táctil', 'Los botones se iluminan al presionarlos') + '</div>');
  }
  function themeMode() { var m = ls.get('cp-theme'); return m === 'light' || m === 'auto' ? m : 'dark'; }
  var mqLight = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function applyTheme() {
    var m = themeMode(), light = m === 'light' || (m === 'auto' && mqLight && mqLight.matches);
    document.body.classList.toggle('light', !!light);
    var meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', light ? '#F3F2F8' : '#000000');
  }
  if (mqLight) { var onMq = function () { if (themeMode() === 'auto') applyTheme(); }; if (mqLight.addEventListener) mqLight.addEventListener('change', onMq); else if (mqLight.addListener) mqLight.addListener(onMq); }
  function openLook() {
    var m = themeMode(), opt = function (v, t, sub) { return '<button class="set-row radio' + (m === v ? ' on' : '') + '" data-theme="' + v + '"><span class="grow"><span class="t">' + t + '</span><span class="s">' + sub + '</span></span><span class="rd"></span></button>'; };
    cfgShow('look', cfgBar('Apariencia', 'settings') + '<div class="cfg-list">' + opt('dark', 'Oscuro', 'Fondo morado oscuro') + opt('light', 'Claro', 'Fondo claro') + opt('auto', 'Automático', 'Sigue el tema de tu celular') + '</div>');
  }

  /* ---------- eventos (delegación) ---------- */
  document.addEventListener('click', function (e) {
    var el = e.target.closest('button,[data-go],[data-dpick]'); if (!el) return;
    if (el.tagName === 'BUTTON') buzz();
    var g = function (a) { return el.getAttribute(a); };
    var k = g('data-key'), cmd = g('data-cmd'), go = g('data-go'), open = g('data-open'), act = g('data-act'), seg = g('data-seg');
    if (k) send({ t: 'key', k: k });
    else if (g('data-vol')) { var d = Number(g('data-vol')); send({ t: 'vol', d: d }); if (!S.fake) { var nv = Math.max(0, Math.min(100, (S.room.vol == null ? 30 : S.room.vol) + d)); S.room.vol = nv; S.room.muted = false; renderHeader(); toast('Volumen ' + nv); } }
    else if (g('data-ch')) { send({ t: 'chstep', d: Number(g('data-ch')) }); if (S.fake) { /* fakeCommand avisa */ } }
    else if (g('data-app')) { send({ t: 'app', id: g('data-app') }); if (!S.fake) toast('Abriendo ' + APP_NAMES[g('data-app')] + ' en la TV'); }
    else if (g('data-dpick')) pickDec(g('data-dpick'));
    else if (g('data-dmain')) setMain(g('data-dmain'));
    else if (g('data-dren')) { S.decEdit = g('data-dren'); renderDecs(); }
    else if (g('data-rsave')) saveRename(g('data-rsave'));
    else if (g('data-dunl')) askUnlink(g('data-dunl'));
    else if (g('data-dlink')) doLink(g('data-dlink'), el);
    else if (g('data-fdel') !== null && el.hasAttribute('data-fdel')) favEdit(function (f) { f.splice(Number(g('data-fdel')), 1); });
    else if (g('data-fadd')) favEdit(function (f) { if (f.length < FAV_MAX) f.push(g('data-fadd')); else toast('Ya elegiste ' + FAV_MAX + ': quita una para agregar otra', true); });
    else if (g('data-pref')) { var pk = g('data-pref'); PREF[pk] = !PREF[pk]; ls.set('cp-prefs', JSON.stringify(PREF)); if (pk === 'vib' && PREF.vib) buzz(); openPrefs(); }
    else if (g('data-theme')) { ls.set('cp-theme', g('data-theme')); applyTheme(); openLook(); }
    else if (cmd) { send({ t: cmd }); if (cmd === 'menu' && !S.fake) toast(S.room && S.room.menu ? 'Cerrando el menú' : 'Menú abierto en la TV'); }
    else if (open) { send({ t: 'open', id: open, from: g('data-from') || '' }); toast('Abriendo en la TV…'); if (S.tab === 'cfg' && S.cfgPage === 'search') setTab('control'); }
    else if (go) setTab(go);
    else if (seg && YT.open && YT.k === 'match') { S.seg = seg; var yst = $('ytm').scrollTop; ytFeed(); $('ytm').scrollTop = yst; }
    else if (seg && S.ndKind === 'match' && !$('nowDetail').hidden) { S.seg = seg; var nst = $('ndList').scrollTop; $('nowDetail').classList.add('nd-still'); ndFill('match', null); $('ndList').scrollTop = nst; }
    else if (seg) { S.seg = seg; if (S.sheet === 'match') reSheet(openMatchSheet); else if (S.sheet === 'mpre') reSheet(openPre); else renderAhora(); }
    else if (act === 'mAng') {
      S.mAng = Number(g('data-i'));
      var afn = { mgoal: openGoal, mht: openHT, mfin: openFinal }[S.sheet];
      if (afn && !$('sheet').hidden) reSheet(afn);
      else { S.newsEdit = true; try { if (newsFind('mgoal') >= 0) openGoal(); if (newsFind('mht') >= 0) openHT(); if (newsFind('mfin') >= 0) openFinal(); } finally { S.newsEdit = false; } }
    }
    else if (act === 'mHeat') { S.mHeat = g('data-t'); reSheet(openHT); }
    else if (act === 'mPlay') { S.mPlay = Number(g('data-i')); reSheet(openHT); }
    else if (act === 'mFPlay') { S.mFPlay = Number(g('data-i')); reSheet(openFinal); }
    else if (act === 'pollOpen') { buzz(); openPoll(); }
    else if (act === 'mVote') {
      S.mVote = Number(g('data-i')); send({ t: 'vote', who: C.MATCH.halftime.poll[S.mVote][0] }); toast('¡Gracias por votar!'); buzz();
      if (S.sheet === 'mpoll') openPoll();
      S.newsEdit = true; try { if (newsFind('mht') >= 0) openHT(); } finally { S.newsEdit = false; }
    }
    else if (act === 'mPromo') { toast(C.MATCH.halftime.sponsors[Number(g('data-i'))][1] + ' · promoción simulada'); }
    else if (act === 'power') { send({ t: 'power' }); if (!S.fake) toast(S.room && S.room.off ? 'Encendiendo la TV' : 'Apagando la TV'); }
    else if (act === 'openAudio') openAudio();
    else if (act === 'voice') openVoice();
    else if (act === 'voMic') voListen();
    else if (act === 'voClose') voClose();
    else if (g('data-vosay')) voRun(g('data-vosay'));
    else if (act === 'openSubs') openSubs();
    else if (g('data-amode')) { S.room.amode = g('data-amode'); send({ t: 'amode', v: S.room.amode }); var st1 = $('sheet').scrollTop; openAudio(); $('sheet').scrollTop = st1; paintMvMode(S.room); }
    else if (g('data-alang')) { S.room.alang = g('data-alang'); send({ t: 'alang', v: S.room.alang }); var st2 = $('sheet').scrollTop; openSubs(); $('sheet').scrollTop = st2; paintMvMode(S.room); }
    else if (g('data-subs')) { S.room.subs = g('data-subs'); send({ t: 'subs', v: S.room.subs }); var st3 = $('sheet').scrollTop; openSubs(); $('sheet').scrollTop = st3; paintMvMode(S.room); }
    else if (act === 'nowInfo') openNowDetail();
    else if (act === 'ndClose') closeNowDetail();
    else if (g('data-ndlike')) { var nl = g('data-ndlike').split(':'), sgl = mvSongs(nl[0])[Number(nl[1])]; if (!songSaved(sgl)) saveSong(sgl); el.classList.add('on'); }
    else if (act === 'mute') { send({ t: 'mute' }); if (!S.fake) { S.room.muted = !S.room.muted; renderHeader(); toast(S.room.muted ? 'TV en silencio' : 'Sonido activado'); } }
    else if (act === 'decoders') openDecoders();
    else if (act === 'decsBack') { if (S.noDec) toast('Vincula un decodificador para usar el control', true); else setTab('control'); }
    else if (act === 'renCancel') { S.decEdit = null; renderDecs(); }
    else if (act === 'decScan') scanDecs();
    else if (act === 'unlinkOk') doUnlink(g('data-id'));
    else if (act === 'setApps') openFavs();
    else if (act === 'setPrefs') openPrefs();
    else if (act === 'setLook') openLook();
    else if (act === 'setPush') { var pst = pushSt(); if (pst === 'off') pushOn(); else pushHelp(); }
    else if (act === 'pushTest') pushTest(el);
    else if (act === 'pushOffB') { closeSheet(); pushOff(); }
    else if (act === 'pushOnB') { $('banner').hidden = true; ls.set('cp-push-ask', '1'); pushOn(); }
    else if (act === 'pushHelpB') { $('banner').hidden = true; ls.set('cp-push-ask', '1'); pushHelp(); }
    else if (act === 'pushLater') { $('banner').hidden = true; ls.set('cp-push-ask', '1'); }
    else if (act === 'settings') openSettings();
    else if (act === 'ahoraGo') { closeSheet(); setTab('ahora'); }
    else if (act === 'cfgClose') setTab('control');
    else if (act && act.indexOf('yt') === 0 && ytAct(act, el)) { /* v8.20 · reproductor experimental */ }
    else if (g('data-ytch')) { closeSheet(); ytGo(ytChs()[+g('data-ytch')].from + 0.05); }
    else if (g('data-ytq')) { S.ytQ = +g('data-ytq'); closeSheet(); toast('Calidad: ' + ['Automática', 'Alta', 'Normal', 'Ahorro de datos'][S.ytQ]); }
    else if (act === 'openSearch') { buzz(); openSearch(''); }
    else if (act === 'srClear') { var sq = $('srQ'); if (sq) { sq.value = ''; srType(''); sq.focus(); } }
    else if (g('data-wadd')) { var wid = g('data-wadd'); S.wbag[wid] = !S.wbag[wid]; buzz(); wearRefresh(); toast(S.wbag[wid] ? 'Se agregó a tu bolsa' : 'Se quitó de tu bolsa'); }
    else if (g('data-srch')) { var sq2 = $('srQ'); if (sq2) { sq2.value = g('data-srch'); srType(sq2.value); clearTimeout(S.srT); send({ t: 'search', q: sq2.value }); } }
    else if (g('data-chan')) { send({ t: 'channel', n: Number(g('data-chan')) }); toast('Sintonizando el canal ' + g('data-chan') + '…'); setTab('control'); }
    else if (act === 'mvToEnd') { closeSheet(); closeNowDetail(); send({ t: 'toEnd' }); }
    else if (g('data-mvmore')) { var mm = g('data-mvmore').split(':'); openMusicMenu(mvSongs(mm[0])[Number(mm[1])]); }
    else if (g('data-music')) { var mu = MUSIC[Number(g('data-music'))], sg = S.mSong; ls.set('cp-music-app', mu[0]); closeMusicMenu(); toast('Abriendo «' + sg.t + '» en ' + mu[1]); window.open(mu[3](sg.t + ' ' + sg.a), '_blank'); }
    else if (act === 'amSave') { closeMusicMenu(); saveSong(S.mSong); }
    else if (act === 'amClose') closeMusicMenu();
    else if (g('data-mvsong')) { var ms = g('data-mvsong').split(':'); saveSong(ms[1] === 's' ? sceneNow().song : mvSongs(ms[0])[Number(ms[1])]); }
    else if (g('data-mvstar')) { var msk = g('data-mvstar').split(':'); ls.set('cp-rate-' + msk[0], msk[1]); buzz(); reSheet(function () { openSheet('mv-end', mvEndHtml(msk[0], MVD[msk[0]] || null)); }); toast('¡Gracias por calificar ' + mvTitle(msk[0]) + '!'); }
    else if (g('data-mvrec')) toast('Agregada a tu lista: ' + g('data-mvrec'));
    else if (act === 'pause') { send({ t: 'pause' }); toast('Pausado: mira la TV'); }
    else if (act === 'play') { send({ t: 'play' }); if (el.closest && el.closest('#nowDetail')) closeNowDetail(); }
    else if (act === 'saveSong') saveSong(sceneNow().song);
    else if (act === 'product') openProduct(sceneNow().products[Number(g('data-i'))]);
    else if (act === 'saveBanner') { saveSong($('banner')._song); $('banner').hidden = true; }
    else if (act === 'closeBanner') $('banner').hidden = true;
    else if (act === 'offerGo') offerGo(g('data-ch') === 'match' ? 'match' : Number(g('data-ch')));
    else if (act === 'factNext' || act === 'factPrev') openFactsList(C.channel(Number(g('data-ch'))), Number(g('data-i')) + (act === 'factNext' ? 1 : -1));
    else if (act === 'rcReplay') { send({ t: 'open', id: 'recipe' }); toast('Reproduciendo «' + C.RECIPE.dish + '» en la TV'); }
    else if (act === 'rcFull') { S.rcFull = !S.rcFull; var kt3 = $('sheet').scrollTop; S.newsEdit = true; try { openRecipeEnd(); } finally { S.newsEdit = false; } $('sheet').scrollTop = kt3; }
    else if (act === 'rcMore') { var mr = (C.RECIPE.more || [])[+g('data-i')]; if (mr) toast('Demo: «' + mr.dish + '» · ' + mr.time + ' · se abrirá en la TV'); }
    else if (act === 'rcSave') { var sv = !rcSaved(); ls.set('qv-recipe-saved', sv ? '1' : '0'); toast(sv ? 'Receta guardada en tu celular' : 'Quitaste la receta de tus guardados'); var kt2 = $('sheet').scrollTop; S.newsEdit = true; try { openRecipeEnd(); } finally { S.newsEdit = false; } $('sheet').scrollTop = kt2; }
    else if (act === 'recipe') { $('banner').hidden = true; S.rcTab = 'ing'; openRecipe(); }
    else if (g('data-rctab')) { S.rcTab = g('data-rctab'); openRecipe(); }
    else if (g('data-ing') !== null && el.hasAttribute('data-ing')) { var ii = Number(g('data-ing')); S.rcSel[ii] = !S.rcSel[ii]; var keepTop = $('sheet').scrollTop; openRecipe(); $('sheet').scrollTop = keepTop; }
    else if (g('data-store') !== null && el.hasAttribute('data-store')) { S.rcStore = Number(g('data-store')); var kt = $('sheet').scrollTop; openRecipe(); $('sheet').scrollTop = kt; }
    else if (act === 'rcBuy') {
      var rt = rcTotal(); if (!rt.n) return;
      openSheet('done', '<div style="text-align:center;padding:10px 0"><div style="font-size:54px">🛒</div><h2 style="margin-top:8px">¡Pedido en camino!</h2><p class="sub">' + rt.n + ' ingredientes de ' + esc(rt.st.n) + ' · ' + money(rt.t + C.RECIPE.ship) + ' · llegan en ' + esc(rt.st.eta) + '. Demo: no se hace ningún cargo.</p></div>' +
        '<button class="btn" data-act="closeSheet">Listo</button>');
      buzz(); setTimeout(buzz, 160);
      send({ t: 'notice', text: '🛒 ' + S.name + ' pidió los ingredientes en Shop · llegan en ' + rt.st.eta });
    }
    else if (act === 'factPlay') { closeSheet(); send({ t: 'play' }); }
    else if (g('data-qty')) { var dc = C.channel(Number(g('data-ch'))), qid = g('data-id'); S.cart[qid] = Math.max(0, Math.min(9, (S.cart[qid] || 0) + Number(g('data-qty')))); openDelivery(dc); }
    else if (g('data-bag') !== null && el.hasAttribute('data-bag')) { var bc = C.channel(Number(g('data-ch'))), bi = g('data-bag'); S.bag[bi] = !S.bag[bi]; openShop(bc); }
    else if (act === 'orderGo') {
      var oc2 = C.channel(Number(g('data-ch'))), tot = cartTotal(oc2.offer.menu, S.cart); if (!tot.n) return;
      doneSheet('🛵', '¡Pedido confirmado!', oc2.offer.place + ' · ' + tot.n + (tot.n === 1 ? ' producto' : ' productos') + ' · ' + money(tot.t + 29) + ' · llega en unos ' + oc2.offer.eta + ' min. Demo: no se hace ningún cargo.');
      send({ t: 'notice', text: '🍕 ' + S.name + ' pidió pizza · llega en unos ' + oc2.offer.eta + ' min' });
    }
    else if (act === 'wearBuy') {
      var wn = 0, wt = 0; for (var wk in S.wbag) if (S.wbag.hasOwnProperty(wk) && S.wbag[wk]) { var wp = wearProd(wk); if (wp) { wn++; wt += wp.p; } }
      if (!wn) return;
      S.wbag = {}; buzz(); setTimeout(buzz, 160); wearRefresh();
      toast('🛍️ Pedido listo en Totalplay Shop · ' + money(wt) + ' (demo)');
      send({ t: 'notice', text: '🛍️ ' + S.name + ' compró ' + (wn === 1 ? '1 producto' : wn + ' productos') + ' de la escena en Totalplay Shop' });
    }
    else if (act === 'buyGo') {
      var sc2 = C.channel(Number(g('data-ch'))), nb = 0, tb = 0; for (var bk in S.bag) if (S.bag.hasOwnProperty(bk) && S.bag[bk]) { nb++; tb += sc2.offer.products[bk].p; } if (!nb) return;
      doneSheet('🛍️', '¡Compra lista!', nb + (nb === 1 ? ' prenda' : ' prendas') + ' · ' + money(tb) + ' · llega en 2 a 3 días.');
      send({ t: 'notice', text: '🛍️ ' + S.name + ' compró el look de ' + sc2.offer.who + ' en Shop' });
    }
    else if (act === 'closeSheet') closeSheet();
    else if (act === 'exitGame') {
      if (S.padDir) setDir(0);
      openSheet('exit', '<h2 style="margin-bottom:6px">¿Salir del juego?</h2><p class="sub">La partida termina para todos y la TV regresa al inicio.</p><div class="stack"><button class="btn" data-act="confirmExit">Salir del juego</button><button class="btn ghost" data-act="closeSheet">Seguir jugando</button></div>');
    }
    else if (act === 'confirmExit') { send({ t: 'home' }); closeSheet(); toast('Saliendo del juego…'); }
  });
  $('scrim').onclick = closeSheet;

  function setTab(t) {
    if (YT.built && YT.min) $('ytMini').hidden = t !== 'control';
    S.tab = t;
    var panes = document.querySelectorAll('[data-tab]'); for (var i = 0; i < panes.length; i++) panes[i].hidden = panes[i].getAttribute('data-tab') !== t;
    var tabs = document.querySelectorAll('.tab'); for (var j = 0; j < tabs.length; j++) tabs[j].classList.toggle('on', tabs[j].getAttribute('data-go') === t);
    /* fuera del Control queda a la mano un mini control (Regresar, reproducir/pausar, Inicio) para no tener que volver de pestaña */
    var mini = t === 'ahora';
    $('mini').hidden = !mini; document.body.classList.toggle('has-mini', mini);
    $('tabs').classList.toggle('empty', !mini);
    document.body.classList.toggle('in-decs', t === 'decs' || t === 'cfg');
    if (S.room) renderNow(S.room);   /* la franja de "Siguiendo en TV" solo se ve en el control */   /* en Decodificadores y Configuración no se muestra el encabezado del control */
    if (t === 'decs') { S.decEdit = null; renderDecs(); if (!S.decScanned) { S.decScanned = true; scanDecs(); } }   /* sin pestañas: la barra de abajo solo existe para el mini control */
    render(); window.scrollTo(0, 0);
  }

  /* Botón presionado visible en iOS (Safari no muestra :active sin esto) y en Android. */
  document.addEventListener('touchstart', function () {}, { passive: true });
  var pressedAt = 0;
  document.addEventListener('pointerdown', function (e) {
    var b = e.target.closest && e.target.closest('button'); if (!b || !PREF.touch) return;
    b.classList.add('pressed'); pressedAt = Date.now();
  }, { passive: true });
  function release() {
    var wait = Math.max(0, 140 - (Date.now() - pressedAt));
    setTimeout(function () { var l = document.querySelectorAll('button.pressed'); for (var i = 0; i < l.length; i++) l[i].classList.remove('pressed'); }, wait);
  }
  document.addEventListener('pointerup', release, { passive: true });
  document.addEventListener('pointercancel', release, { passive: true });
  window.addEventListener('scroll', release, { passive: true });

  /* logos oficiales en los accesos directos (si no cargan, se queda el nombre) */
  function paintAppLogos() {
    var bs = document.querySelectorAll('.apps button[data-app]');
    for (var i = 0; i < bs.length; i++) { var id = bs[i].getAttribute('data-app'), im = CP.logos.img(id, 'w92', 'logo'), c = bs[i]; if (im && !c.querySelector('img')) { c.insertAdjacentHTML('afterbegin', im); bs[i].className += ' has-logo'; } }
  }
  CP.logos.ready(paintAppLogos);
  applyTheme(); renderApps();

  connect(S.code);
})(window.CP);
