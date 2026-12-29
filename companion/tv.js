/* Companion · TV (STB Totalplay simulada). ES5, sin módulos ni framework.
   Nunca llama sagem.*: todo lo de dispositivo pasa por TP.* (src/platform/totalplay).
   Los celulares escriben comandos en rooms/{code}/players/{pid}; la TV los lee por polling y publica su estado en rooms/{code}. */
(function (CP, TP) {
  'use strict';
  var PROTO = 1;   /* versión del protocolo TV ↔ celulares (ver companion/PROTOCOL.md) */

  var C = CP.content, store = CP.store;
  var COLORS = ['#7A4CC4', '#E58AC3', '#2F6FE0', '#2F9E62', '#E0A93A'];
  var POLL_IDLE = 2000, POLL_ACTIVE = 600, POLL_GAME = 300, SEEN_MS = 45000;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function now() { return new Date().getTime(); }

  /* ---------------- estado ---------------- */
  var S = {
    code: null, players: [], lastSeq: {}, known: {}, offline: false,
    screen: 'boot', content: null, playing: false, pos: 0, posAt: 0, saved: 0,
    sceneIdx: -1, songSeq: 0, songAt: 0, query: '', dialog: null, matchStart: 0,
    game: { state: 'idle', endsAt: 0, scores: {}, baskets: {}, stars: [], timer: null, lastSpawn: 0 },
    timer: null, standby: false, lastCmdAt: 0,
    /* v6 · control renovado */
    tvName: tvNameParam(), vol: 30, muted: false, off: false, app: null, channel: 7,
    menu: false, guide: false, lat: 0, movie: null, offer: null, fin: null, vsaved: 0, frsaved: 0, rsaved: 0, recipeSeq: 0, recipeStepIdx: 0
  };
  function tvNameParam() {
    var m = /[?&]tv=([^&#]*)/.exec(location.search), v = '';
    if (m) { try { v = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { v = ''; } }
    v = v.replace(/[<>]/g, '').substring(0, 18);
    return v || 'Sala';
  }

  function curPos() { if (S.content === 'video') return $('vid').currentTime || 0; return S.playing ? S.pos + (now() - S.posAt) / 1000 : S.pos; }
  function dur() { return S.content === 'movie' && S.movie ? S.movie.min * 60 : S.content === 'recipe' ? C.RECIPE.dur : C.SERIES.duration; }
  function setPos(p, playing) { S.pos = Math.max(0, Math.min(dur() - 1, p)); S.posAt = now(); S.playing = playing; }
  function vod() { return S.content === 'series' || S.content === 'movie' || S.content === 'recipe'; }
  function playerName(pid) { for (var i = 0; i < S.players.length; i++) if (S.players[i].id === pid) return S.players[i].name || 'Alguien'; return 'Alguien'; }
  function playerIndex(pid) { for (var i = 0; i < S.players.length; i++) if (S.players[i].id === pid) return i; return 0; }
  /* la app iOS de Totalplay se registra aparte como "App Totalplay" (para su cápsula); no es un celular más en la sala */
  function isNativeApp(p) { return p.name === 'App Totalplay'; }
  function connected() { var out = [], t = now(); for (var i = 0; i < S.players.length; i++) if (t - (S.players[i].seen || 0) < SEEN_MS && !isNativeApp(S.players[i])) out.push(S.players[i]); return out; }
  function anyLinked() { var t = now(); for (var i = 0; i < S.players.length; i++) if (t - (S.players[i].seen || 0) < SEEN_MS) return true; return false; }

  /* ---------------- toasts ---------------- */
  function toast(text, ms) {
    var el = document.createElement('div'); el.className = 'toast'; el.textContent = text;
    var box = $('toasts'); box.appendChild(el);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, ms || 4200);
  }

  /* ---------------- publicar estado a los celulares (con coalescencia) ---------------- */
  var pushTimer = null, pushing = false, pushAgain = false, lastPushed = '';
  function gameColors() { var out = {}; for (var i = 0; i < S.players.length; i++) out[S.players[i].id] = COLORS[i % COLORS.length]; return out; }
  /* v7.64 · "now": lo que se está viendo, ya resuelto, para la cápsula "Estás viendo" de la app iOS (y lo que venga).
     { title, subtitle, channel, image (URL https completa, 16:9), pos y dur en segundos (dur 0 en vivo), playing }. null si no hay nada. */
  var absA = document.createElement('a');
  function absUrl(u) { if (!u) return ''; absA.href = u; return absA.href; }
  function tmdbWide(path) { return path ? QV.catalog.img(path, 'w780') : ''; }
  function nowInfo() {
    var n = null, p = Math.round(curPos());
    if (S.off) return null;
    if (S.screen === 'player') {
      if (S.content === 'live') {
        var ch = C.channel(S.channel), tm = ch && ch.tmdb && TMDB[ch.tmdb];
        if (ch && ch.tmdb && !tm) tmdbMovie(ch.tmdb, function () { pushState(); });
        if (ch) n = { title: ch.show, subtitle: 'Canal ' + ch.n + ' · ' + ch.name.replace(/\s*\d+$/, ''), channel: ch.n, image: tm && tm.backdrop ? tmdbWide(tm.backdrop) : '', pos: 0, dur: 0 };
      } else if (S.content === 'match') {
        var ck = mClock();
        n = { title: C.MATCH.title, subtitle: 'En vivo · ' + (ck.phase === 'MT' ? 'Medio tiempo' : ck.phase === 'FIN' ? 'Final' : 'Min ' + ck.min) + ' · ' + ck.score[0] + '–' + ck.score[1], channel: null,
          image: C.PHOTOS.match + '640&h=360', pos: 0, dur: 0 };
      } else if (S.content === 'series') {
        var sb = SIN.backdrops.length ? SIN.backdrops[C.sceneAt(p) % SIN.backdrops.length] : '';
        n = { title: C.SERIES.title, subtitle: C.SERIES.sub, channel: null, image: tmdbWide(sb), pos: p, dur: C.SERIES.duration };
      } else if (S.content === 'video') {
        var VI = vItem();
        n = { title: VI.title, subtitle: VI.sub, channel: null, image: S.vid === 'avengers' && AVG.backdrop ? tmdbWide(AVG.backdrop) : S.vid === 'friends' ? tmdbWide(frnImg(frnScene(p))) : absUrl(VI.poster), pos: p, dur: VI.dur };
      } else if (S.content === 'recipe') {
        n = { title: C.RECIPE.title, subtitle: C.RECIPE.dish, channel: null, image: C.PHOTOS.recipe + '640&h=360', pos: p, dur: C.RECIPE.dur };
      } else if (S.content === 'movie' && S.movie) {
        n = { title: S.movie.title, subtitle: S.movie.label || ('En ' + appTitle(S.movie.app)), channel: null, image: (S.movie.bg || '').replace('/w1280/', '/w780/'), pos: p, dur: S.movie.min * 60 };
      }
      /* proto 1 · siempre hay now mientras screen === 'player' (aunque falte el dato, va lo mínimo) */
      if (!n) n = { title: '', subtitle: '', channel: null, image: '', pos: p, dur: 0 };
      n.playing = !!S.playing;
    } else if (S.screen === 'game' || S.screen === 'ship') {
      n = { title: S.screen === 'ship' ? 'Nave espacial' : 'Atrapa estrellas', subtitle: 'Juego · Sala TV', channel: null, image: absUrl(S.screen === 'ship' ? 'img/nave.jpg' : 'img/atrapa.jpg'), pos: 0, dur: 0, playing: true };
    } else if (S.screen === 'app' && S.app) {
      n = { title: appTitle(S.app), subtitle: 'App', channel: null, image: '', pos: 0, dur: 0, playing: true };
    }
    if (n) { n.kind = nowKind(); n.id = contentId(); n.posAt = now(); n.live = n.kind === 'live' || n.kind === 'match'; if (n.channel === undefined) n.channel = null; }
    return n;
  }
  /* ---- proto 1 · tipo e id del contenido, y "momentos" para clientes nativos (ver PROTOCOL.md) ---- */
  function nowKind() {
    if (S.screen === 'game' || S.screen === 'ship') return 'game';
    if (S.screen === 'app') return 'app';
    return S.content === 'live' ? 'live' : S.content === 'match' ? 'match' : S.content === 'series' ? 'series' :
      S.content === 'video' ? 'video' : S.content === 'recipe' ? 'recipe' : S.content === 'movie' ? 'movie' : (S.content || '');
  }
  function contentId() {
    if (S.screen === 'game' || S.screen === 'ship') return S.screen;
    if (S.screen === 'app') return S.app || '';
    if (S.content === 'live') return 'ch-' + S.channel;
    if (S.content === 'video') return S.vid || 'bunny';
    if (S.content === 'movie') return S.movie && S.movie.ref ? S.movie.ref : 'movie';
    return S.content || '';
  }
  function moment(phase, ref) { if (contentId() === 'recipe' && phase !== 'end') return;   /* v8.52 · cocina: nada al inicio ni durante, solo al terminar */ S.moment = { seq: now(), phase: phase, kind: nowKind(), id: contentId(), ref: ref || '' }; momentPush(phase, ref || ''); }
  /* v8.36 · cada momento también llega como notificación a los celulares que tienen el control cerrado o en segundo plano.
     La TV deja el texto en la sala (pushMsg) y le pide al worker que lo mande; el worker lo lee de la sala, no de quien llama. */
  function momentPush(phase, ref) {
    if (CP.DEMO || !CP.push || phase === 'start') return;
    var n = (snapshot().now) || {}, t = n.title || '', M = C.MATCH, ck = S.content === 'match' && S.matchStart ? mClock() : null, sc = ck ? M.home.name + ' ' + ck.score[0] + '–' + ck.score[1] + ' ' + M.away.name : '';
    var m = null;
    if (phase === 'key' && ref === M.goal.id) m = ['goal', '⚽ ¡Gol de ' + M.home.name + '! · ' + sc, 'Mira la repetición desde otro ángulo y cómo cambia la tabla'];
    else if (phase === 'key' && ref === M.halftime.id) m = ['ht', '⏱ Medio tiempo · ' + sc, 'Estadísticas, mapa de calor, mejores jugadas y la encuesta'];
    else if (phase === 'fin-match') m = ['fin', '🏁 Final · ' + sc, 'Así quedó la tabla, las mejores jugadas y las estadísticas finales'];
    else if (phase === 'pause' && S.content === 'match') m = ['pause', '⏸ Pausaste el partido · ' + sc, 'Repasa los datos del partido en tu celular'];
    else if (phase === 'pause' && S.offer && ref && ref.indexOf('info-') !== 0 && S.content !== 'series' && S.content !== 'video') m = ['offer', '⏸ Pausaste «' + t + '»', 'Tienes opciones para no perderte nada'];
    else if (phase === 'pause') m = ['pause', '⏸ Pausaste «' + t + '»', 'Mientras tanto: datos curiosos de lo que estás viendo'];
    else if (phase === 'end' && ref === 'recipe') m = ['end', '📖 Terminó «' + t + '»', 'La receta completa ya está en tu celular para guardarla'];
    else if (phase === 'end') m = ['end', '🎬 Terminó «' + t + '»', 'Califícala y descubre películas recomendadas'];
    if (!m || !t && !sc) return;
    S.pushMsg = { seq: now(), k: m[0], title: m[1], body: m[2] };
    var seq = S.pushMsg.seq; pushState();
    setTimeout(function () {   /* espera a que la sala ya tenga el texto guardado */
      var subs = false; for (var i = 0; i < S.players.length; i++) if (S.players[i].push && S.players[i].push.endpoint) subs = true;
      if (!subs) return;
      QV.http.post(CP.push.notifyUrl, { sala: S.code, moment: seq }, function (err, d) { TP.debug.log('push momento ' + m[0] + ' ' + (err ? err.message : JSON.stringify(d))); });
    }, 1800);
  }
  var MT = { key: '', playing: null };
  function startRef() {
    var k = nowKind(), id = contentId();
    if (k === 'series' || k === 'video') return 'info-' + id;
    if (k === 'live' || k === 'match' || k === 'recipe' || k === 'game') return id;
    if (k === 'movie') return S.movie && S.movie.ref ? S.movie.ref : '';
    return '';
  }
  function pauseRef() {
    var k = nowKind();
    if (k === 'series') return 'scene-' + (C.sceneAt(curPos()) + 1);
    if (k === 'video') return 'info-' + contentId();
    if (k === 'match') return 'offer-anytime-match';
    if (k === 'live') { var ch = C.channel(S.channel); return ch && ch.offer ? ch.offer.id : 'ch-' + S.channel; }
    return startRef();
  }
  function nearEnd() {
    var k = nowKind();
    if (k === 'series') return curPos() >= C.SERIES.duration - 3;
    if (k === 'recipe') return curPos() >= C.RECIPE.dur - 3;
    if (k === 'video') { var v = $('vid'); return (v.currentTime || 0) >= vItem().dur - 3; }
    return false;
  }
  /* se llama antes de publicar: detecta el inicio de un contenido y las pausas (no cerca del final) */
  function trackMoments() {
    var inP = S.screen === 'player' && !!S.content && !S.off, inG = (S.screen === 'game' || S.screen === 'ship') && !S.off;
    var key = inP || inG ? nowKind() + ':' + contentId() : '';
    if (!key) { MT.key = ''; MT.playing = null; return; }
    if (key !== MT.key) { MT.key = key; MT.playing = S.playing; S.songMoment = false; moment('start', startRef()); if (inP) pushSoon(key); return; }
    var justEnded = S.moment && S.moment.phase === 'end' && now() - S.moment.seq < 3000;
    if (inP && MT.playing === true && S.playing === false && !nearEnd() && !justEnded) moment('pause', pauseRef());
    MT.playing = S.playing;
  }
  /* v8.06 · aviso push: cuando empieza a reproducirse algo, el worker manda una notificación a los celulares de la sala
     que activaron los avisos y no tienen el control abierto. El texto lo arma el worker con "now" (lo que ya publicó la TV).
     v8.11 · para la prueba: inmediato y siempre, cada vez que se abre un contenido (sin esperas ni límites).
     Se manda justo después de que la sala ya tiene guardado el contenido nuevo, para que el worker lea el título correcto. */
  var PUSHN = { pending: '' };
  /* v8.09 · el último intento queda en la sala (pushLast) para que el celular lo muestre en «Avisos de la TV» → Revisión */
  function pushNote(r) { S.pushLast = { t: now(), r: r }; pushState(); }
  function pushSoon(key) { if (!CP.DEMO && CP.push) PUSHN.pending = key; }
  function pushFire(snap) {
    var key = PUSHN.pending;
    if (!snap.now || !snap.now.title || snap.screen !== 'player' || (snap.now.kind + ':' + snap.now.id) !== key) return;   /* aún no se guarda lo nuevo: espera la siguiente escritura */
    PUSHN.pending = '';
    var subs = false;
    for (var i = 0; i < S.players.length; i++) if (S.players[i].push && S.players[i].push.endpoint) subs = true;
    if (!subs) return pushNote('Ningún celular de esta sala tiene los avisos activados');
    QV.http.post(CP.push.notifyUrl, { sala: S.code }, function (err, d) {
      TP.debug.log('push ' + (err ? err.message : JSON.stringify(d)));
      if (err || !d) return pushNote('Error al llamar al worker: ' + (err ? err.message : 'sin respuesta'));
      if (d.why) return pushNote('El worker no mandó nada: ' + d.why);
      pushNote('Enviados: ' + (d.sent || 0) + (d.away ? ' · con el control abierto (no se les avisa): ' + d.away : '') + (d.failed ? ' · fallaron: ' + d.failed + ' (' + (d.last || '') + ')' : '') + (d.gone ? ' · vencidos: ' + d.gone : ''));
      if (d.sent > 0) toast('📱 Avisamos a ' + (d.sent === 1 ? '1 celular' : d.sent + ' celulares') + ' que está viendo esto', 3500);
    });
  }
  function snapshot() {
    var g = S.game, scores = {};
    for (var k in g.scores) if (g.scores.hasOwnProperty(k)) scores[k] = g.scores[k];
    return {
      proto: PROTO, moment: S.moment || null, ack: S.ack || null, pushMsg: S.pushMsg || null,
      kind: 'companion', screen: S.screen, content: S.content, playing: S.playing, subs: S.subs || 'off', amode: S.amode || 'std', alang: S.alang || 'es', pos: Math.round(curPos()), posAt: now(),
      saved: Math.round(S.saved), sceneIdx: S.sceneIdx, songSeq: S.songSeq, query: S.query, dialog: S.dialog || '',
      matchStart: S.matchStart, mev: S.mev || null, game: { state: g.state, endsAt: g.endsAt, scores: scores, colors: gameColors() },
      vid: S.vid || 'bunny', tvName: S.tvName, vol: S.vol, muted: S.muted, off: S.off, app: S.app || '', channel: S.channel,
      movie: S.content === 'movie' && S.movie ? { t: S.movie.title, app: S.movie.app || '', label: S.movie.label || '', dur: S.movie.min * 60, art: S.movie.art } : null, fin: S.fin, menu: S.menu, tvLat: S.lat, aliveAt: now(), offer: S.offer, vsaved: Math.round(S.vsaved), recipeSeq: S.recipeSeq || 0, recipeStep: S.recipeStepIdx || 0,
      ship: { state: SH.state, endsAt: SH.endsAt, left: SH.left, scores: shipScores(), colors: gameColors() },
      pushLast: S.pushLast || null,
      now: nowInfo()
    };
  }
  function pushState() {
    if (!S.code) return;
    trackMoments();
    if (pushing) { pushAgain = true; return; }
    if (pushTimer) return;
    pushTimer = setTimeout(function () {
      pushTimer = null;
      var snap = snapshot(), cmp = JSON.stringify([snap.subs, snap.amode, snap.alang, snap.screen, snap.content, snap.playing, Math.round(snap.pos / 5), snap.saved, snap.sceneIdx, snap.songSeq, snap.query, snap.dialog, snap.game,
        snap.vol, snap.muted, snap.movie && snap.movie.t, snap.off, snap.app, snap.channel, snap.menu, snap.offer && snap.offer.seq, snap.fin && snap.fin.seq, snap.ship, snap.recipeSeq, snap.recipeStep, snap.mev && snap.mev.seq,
        snap.now && [snap.now.title, snap.now.subtitle, snap.now.image], snap.vid,
        snap.moment && snap.moment.seq, snap.ack && snap.ack.seq, snap.pushLast && snap.pushLast.t, snap.pushMsg && snap.pushMsg.seq]);
      if (cmp === lastPushed) return;
      pushing = true;
      store.updateRoom(S.code, snap, function (err) {
        pushing = false;
        if (!err) lastPushed = cmp; else TP.debug.log('updateRoom: ' + err.message);
        if (!err && PUSHN.pending) pushFire(snap);
        if (pushAgain) { pushAgain = false; pushState(); }
      });
    }, 250);
  }

  /* ---------------- pantallas ---------------- */
  function show(name) {
    if (name !== 'player') stopVideo();
    if (S.screen === 'ship' && name !== 'ship') stopShip();
    var list = document.querySelectorAll('.screen');
    for (var i = 0; i < list.length; i++) list[i].hidden = list[i].getAttribute('data-screen') !== name;
    S.screen = name; syncSin(); syncMatch();
    if (name !== 'app') S.app = null;
    TP.focus.setScope(null);
    TP.focus.setFocus(null);
    if (name === 'home') TP.focus.ensure('#rows [data-id="match"]');
    if (name === 'search') TP.focus.ensure();
    pushState();
  }

  /* --- inicio --- */
  function artFor(item) {
    if (item.id === 'match') return 'background:url(' + C.PHOTOS.match + '640) center/cover no-repeat,repeating-linear-gradient(90deg,#2E7D49 0 12%,#2A7243 12% 24%)';
    if (item.id === 'series' && SIN.backdrops.length) return 'background:#000 url(' + QV.catalog.img(SIN.backdrops[0], 'w780') + ') center/cover no-repeat';
    if (item.id === 'series' || item.id === 'bunny') { if (item.id === 'bunny') return 'background:#000 url(' + C.BUNNY.poster + ') center/cover no-repeat'; var a = C.SERIES.scenes[0].art; return 'background:linear-gradient(150deg,' + a[0] + ',' + a[1] + ' 60%,' + a[2] + ')'; }
    if (item.id === 'swipe') return 'background:radial-gradient(30% 55% at 50% 35%,rgba(243,139,201,.5) 0%,rgba(243,139,201,0) 100%),linear-gradient(135deg,#2A1450 0%,#5A2A78 55%,#1A2A6A 100%)';
    if (item.id === 'bunny') return 'background:#000 url(' + C.BUNNY.poster + ') center/cover no-repeat';
    if (item.id === 'avengers') return 'background:url(' + (AVG.backdrop ? QV.catalog.img(AVG.backdrop, 'w780') : C.AVENGERS.poster) + ') center/cover no-repeat,#000 url(' + C.AVENGERS.poster + ') center/cover no-repeat';
    if (item.id === 'friends') { var fi = frnImg(0), fa = C.FRIENDS.art; return 'background:' + (fi ? 'url(' + QV.catalog.img(fi, 'w780') + ') center/cover no-repeat,' : '') + 'linear-gradient(150deg,' + fa[0] + ',' + fa[1] + ' 60%,' + fa[2] + ')'; }
    if (item.id === 'ship') return 'background:url(img/nave.jpg?v=7.8) center/cover no-repeat,radial-gradient(1.5px 1.5px at 25% 30%,#fff 50%,rgba(255,255,255,0) 51%),radial-gradient(1.5px 1.5px at 70% 25%,#fff 50%,rgba(255,255,255,0) 51%),radial-gradient(35% 35% at 70% 75%,rgba(127,214,255,.45) 0%,rgba(127,214,255,0) 70%),linear-gradient(180deg,#070512,#2A1E60)';
    if (item.id === 'recipe') return 'background:url(' + C.PHOTOS.recipe + '640) center/cover no-repeat,radial-gradient(40% 45% at 72% 40%,rgba(255,196,92,.55) 0%,rgba(255,196,92,0) 70%),linear-gradient(150deg,#3E7A3A 0%,#1E3A1C 100%)';
    if (item.id === 'tv') return 'background:linear-gradient(150deg,#3D7BE8,#2E7D49 55%,#3A2160)';
    if (item.id === 'game') return 'background:url(img/atrapa.jpg?v=7.8) center/cover no-repeat,radial-gradient(40% 40% at 70% 30%,rgba(255,210,122,.6) 0%,rgba(255,210,122,0) 70%),linear-gradient(150deg,#3A2A6E,#120C22)';
    return item.art ? 'background:linear-gradient(150deg,' + item.art[0] + ',' + item.art[1] + ')' : '';
  }
  /* ¿Qué vemos?: tres pósters reales en abanico (TMDB) con ✕ / ♥ y MATCH, como el juego */
  var SW = { films: [{ q: 'Pretty Woman', y: 1990 }, { q: 'La La Land', y: 2016 }, { q: 'An Affair to Remember', y: 1957 }], posters: [], loading: false };
  function swipeArt() {
    var h = '<span class="qv-art">';
    for (var i = 0; i < 3; i++) h += '<span class="qv-p qv-p' + (i + 1) + '"' + (SW.posters[i] ? ' style="background-image:url(' + QV.catalog.img(SW.posters[i], 'w342') + ')"' : '') + '></span>';
    return h + '<span class="qv-btn qv-x">✕</span><span class="qv-btn qv-h">♥</span><span class="qv-match">♥ MATCH</span></span>';
  }
  function artInner(item) { return item.id === 'swipe' ? swipeArt() : ''; }
  function loadSwipe(cb) {
    if (SW.loading || SW.posters.length) return; SW.loading = true;
    for (var i = 0; i < SW.films.length; i++) (function (i) {
      var f = SW.films[i];
      QV.http.get(CP.tmdb('/search/movie', 'language=es-MX&query=' + encodeURIComponent(f.q) + '&year=' + f.y), function (err, d) {
        var m = !err && d && d.results && d.results[0];
        if (m && m.poster_path) { SW.posters[i] = m.poster_path; if (cb) cb(); }
      });
    })(i);
  }
  function tileHtml(item, wide) {
    if (item.kind === 'app') {
      /* Como en un launcher de TV: tarjeta cuadrada que es el ícono oficial completo. Debajo queda el nombre por si el ícono no carga. */
      var logo = CP.logos.img(item.id, 'w185', 't-cover');
      return '<button class="tile app sq' + (logo ? ' has-logo' : '') + '" data-focusable data-action="open" data-id="' + item.id + '" aria-label="' + esc(item.title) + '"' +
        (logo ? '' : ' style="background:' + item.color + '"') + '><span class="t-name">' + esc(item.title) + '</span>' + logo + '</button>';
    }
    if (item.n) {
      var cb = item.tmdb && TMDB[item.tmdb] && TMDB[item.tmdb].backdrop;
      return '<button class="tile sm" data-focusable data-action="channel" data-id="ch' + item.n + '" data-n="' + item.n + '"><span class="t-art" style="' + (cb ? 'background:#000 url(' + QV.catalog.img(cb, 'w300') + ') center/cover no-repeat' : 'background:linear-gradient(150deg,' + item.art[0] + ',' + item.art[1] + ')') + '"></span><span class="t-shade"></span>' +
        '<span class="t-num">' + item.n + '</span>' +
        '<span class="t-body"><span class="t-tag t-red">● En vivo</span><span class="t-title" style="display:block">' + esc(item.name.replace(/ \d+$/, '')) + '</span></span></button>';
    }
    var extra = '';
    if (item.id === 'recipe') extra = '' + (S.rsaved > 1 ? '<div class="t-prog"><i style="width:' + Math.round(S.rsaved / C.RECIPE.dur * 100) + '%"></i></div>' : '');
    if (item.id === 'bunny' && S.vsaved > 1) extra = '<div class="t-prog"><i style="width:' + Math.round(S.vsaved / C.BUNNY.dur * 100) + '%"></i></div>';
    var sub = item.id === 'bunny' && S.vsaved > 1 ? 'Corto · quedan ' + C.fmt(C.BUNNY.dur - S.vsaved) : item.sub;
    return '<button class="tile' + (wide ? ' wide' : '') + '" data-focusable data-action="open" data-id="' + item.id + '">' +
      '<span class="t-art" style="' + artFor(item) + '">' + artInner(item) + '</span><span class="t-shade"></span>' +
      (item.kind === 'live' ? '<span class="t-live"><span class="live">EN VIVO</span></span>' : '') +
      '<span class="t-body"><span class="t-tag">' + esc(item.tag) + '</span>' +
      '<span class="t-title" style="display:block">' + esc(item.title) + '</span><span class="t-sub" style="display:block">' + esc(sub) + '</span>' + extra + '</span></button>';
  }
  /* Inicio (v7.5): como el launcher de la TV. Arriba, el fondo y los datos del contenido enfocado;
     abajo, "Populares para ti" (se desliza de lado) y "Mis apps" (íconos completos). */
  function homeItems() {
    return [C.MATCH, C.SERIES, C.BUNNY, C.RECIPE, C.AVENGERS, C.FRIENDS].concat(C.CHANNELS).concat([C.GAME, C.SHIP, C.SWIPE]);
  }
  function cardHtml(item) {
    var id = item.n ? 'ch' + item.n : item.id, art, extra = '', badge = '';
    if (item.n) {
      var cb = item.tmdb && TMDB[item.tmdb] && TMDB[item.tmdb].backdrop;
      art = cb ? 'background:#000 url(' + QV.catalog.img(cb, 'w300') + ') center/cover no-repeat' : 'background:linear-gradient(150deg,' + item.art[0] + ',' + item.art[1] + ')';
      badge = '<span class="c-num">' + item.n + '</span><span class="c-live">EN VIVO</span>';
    } else {
      art = artFor(item);
      if (item.id === 'match') badge = '<span class="c-live">EN VIVO</span>';
      if (item.id === 'bunny' && S.vsaved > 1) extra = '<span class="c-prog"><i style="width:' + Math.round(S.vsaved / C.BUNNY.dur * 100) + '%"></i></span>';
      if (item.id === 'avengers' && S.avsaved > 1) extra = '<span class="c-prog"><i style="width:' + Math.round(S.avsaved / C.AVENGERS.dur * 100) + '%"></i></span>';
      if (item.id === 'friends' && S.frsaved > 1) extra = '<span class="c-prog"><i style="width:' + Math.round(S.frsaved / C.FRIENDS.dur * 100) + '%"></i></span>';
      if (item.id === 'recipe' && S.rsaved > 1) extra = '<span class="c-prog"><i style="width:' + Math.round(S.rsaved / C.RECIPE.dur * 100) + '%"></i></span>';
    }
    return '<button class="card" data-focusable data-action="' + (item.n ? 'channel' : 'open') + '" data-id="' + id + '"' + (item.n ? ' data-n="' + item.n + '"' : '') + '>' +
      '<span class="c-art" style="' + art + '">' + (item.n ? '' : artInner(item)) + '</span><span class="c-shade"></span>' + badge +
      '<span class="c-title">' + esc(item.n ? item.show : item.title) + '</span>' + extra + '</button>';
  }
  function appTileHtml(item) {
    if (item.kind === 'live') { var lg = CP.logos.img('tv', 'w185', 't-cover'); return '<button class="tile app sq live-app' + (lg ? ' has-logo' : '') + '" data-focusable data-action="open" data-id="tv" aria-label="TV en vivo"><span class="t-name"><small>TV</small>en vivo</span>' + lg + '</button>'; }
    return tileHtml(item);
  }
  /* Datos grandes del contenido enfocado (fondo + etiqueta + título + detalle) */
  var heroId = null;
  function heroItem(id) {
    if (!id) return null;
    if (id.indexOf('ch') === 0) return C.channel(Number(id.substring(2)));
    var it = C.byId(id); return it && it.kind !== 'app' && it.kind !== 'live' ? it : (id === 'match' ? C.MATCH : null);
  }
  function heroBg(item) {
    if (item.n) {
      var cb = item.tmdb && TMDB[item.tmdb] && TMDB[item.tmdb].backdrop;
      return cb ? 'background:#000 url(' + QV.catalog.img(cb, 'w1280') + ') center/cover no-repeat' : 'background:linear-gradient(150deg,' + item.art[0] + ',' + item.art[1] + ')';
    }
    if (item.id === 'series' && SIN.backdrops.length) return 'background:#000 url(' + QV.catalog.img(SIN.backdrops[0], 'w1280') + ') center/cover no-repeat';
    if (item.id === 'avengers' && AVG.backdrop) return 'background:#000 url(' + QV.catalog.img(AVG.backdrop, 'w1280') + ') center/cover no-repeat';
    if (item.id === 'friends' && (FRN.backs[0] || FRN.stills[0])) return 'background:#000 url(' + QV.catalog.img(FRN.backs[0] || FRN.stills[0], 'w1280') + ') center/cover no-repeat';
    return artFor(item).replace(/640\)/g, '1600)');
  }
  /* v7.49 · destacado con el formato Home: canal (logo + número) | título a 2 líneas, "Ahora · Termina a las…",
     barra de progreso y botón "Ver ahora en [canal]". En contenido bajo demanda: On Demand, detalle y "Ver ahora". */
  var MATCH_CH = { n: 120, name: 'Deportes' };
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function liveSlot() {   /* programación simulada en bloques de 1 hora */
    var d = new Date(now()), start = new Date(d.getTime()); start.setMinutes(0, 0, 0);
    var end = new Date(start.getTime() + 3600000);
    return { pct: Math.round((d - start) / 3600000 * 100), end: two(end.getHours()) + ':' + two(end.getMinutes()) };
  }
  function renderHero(id, force) {
    var item = heroItem(id); if (!item) return;            /* en "Mis apps" se queda el último contenido */
    if (id === heroId && !force) return;
    heroId = id;
    var live = !!item.n || item.id === 'match', ch = item.n ? { n: item.n, name: item.name.replace(/ \d+$/, '') } : item.id === 'match' ? MATCH_CH : null;
    var title = item.n ? item.show : item.title, h = '', pct = 0, meta, btn;
    if (live) {
      var sl = liveSlot(); pct = sl.pct;
      meta = '<span class="h-now"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="2.2" fill="currentColor"/><path d="M8 8a5.6 5.6 0 0 0 0 8M16 8a5.6 5.6 0 0 1 0 8M5.2 5.2a9.6 9.6 0 0 0 0 13.6M18.8 5.2a9.6 9.6 0 0 1 0 13.6"/></svg>Ahora</span>Termina a las ' + sl.end + ' hrs';
      btn = 'Ver ahora en ' + esc(ch.name);
    } else {
      meta = esc(item.id === 'bunny' && S.vsaved > 1 ? 'Corto animado · quedan ' + C.fmt(C.BUNNY.dur - S.vsaved) : item.sub);
      if (item.id === 'bunny' && S.vsaved > 1) pct = Math.round(S.vsaved / C.BUNNY.dur * 100);
      if (item.id === 'avengers' && S.avsaved > 1) pct = Math.round(S.avsaved / C.AVENGERS.dur * 100);
      if (item.id === 'friends' && S.frsaved > 1) pct = Math.round(S.frsaved / C.FRIENDS.dur * 100);
      if (item.id === 'recipe' && S.rsaved > 1) pct = Math.round(S.rsaved / C.RECIPE.dur * 100);
      btn = item.kind === 'game' || item.id === 'swipe' ? 'Jugar ahora' : 'Ver ahora';
    }
    h += '<div class="h-row">';
    h += live ? '<div class="h-ch"><span class="h-logo">' + esc(ch.name) + '</span><b class="h-num">' + ch.n + '</b></div>'
              : '<div class="h-ch"><span class="h-logo od">' + (item.kind === 'game' || item.id === 'swipe' ? 'Juegos' : '<img src="img/ondemand-wide.png?v=7.9" alt="On Demand">') + '</span><b class="h-num sm">' + esc(item.tag) + '</b></div>';
    h += '<div class="h-main"><h2 class="h-title">' + esc(title) + '</h2><p class="h-meta">' + meta + '</p></div></div>';
    if (pct > 0) h += '<div class="h-prog"><i style="width:' + pct + '%"></i></div>';
    h += '<button class="h-btn" data-focusable data-action="heroGo" data-id="' + id + '"><svg viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5Z" fill="currentColor"/></svg>' + btn + '</button>';
    $('heroBg').setAttribute('style', heroBg(item));
    $('heroArt').innerHTML = item.id === 'swipe' ? '<span class="qv-box">' + swipeArt() + '</span>' : '';
    $('heroInfo').innerHTML = h;
  }
  /* Desliza la fila para que la tarjeta enfocada siempre se vea completa (sin scroll nativo: STB). */
  function slideRow(el, instant) {
    var track = el.parentNode; if (!track || !track.getAttribute || track.getAttribute('data-slide') === null) return;
    var view = track.parentNode.clientWidth, x = Number(track.getAttribute('data-x') || 0), l = el.offsetLeft, w = el.offsetWidth, pad = 4,
      padR = Math.round(window.innerWidth * 0.04) + 12;   /* a la derecha deja el margen de la pantalla libre */
    if (l - x < pad) x = Math.max(0, l - pad);
    else if (l + w - x > view - padR) x = l + w - view + padR;
    x = Math.max(0, Math.min(x, track.scrollWidth - view));
    track.setAttribute('data-x', x);
    track.style.transition = instant ? 'none' : '';
    track.style.transform = 'translateX(' + (-x) + 'px)';
  }
  TP.focus.onChange(function (el) {
    if (S.screen !== 'home' || !el || !$('rows').contains(el)) return;
    slideRow(el, homeRendering); renderHero(el.getAttribute('data-id'));
  });
  var homeRendering = false;
  function renderHome() {
    var cards = '', items = homeItems(); for (var i = 0; i < items.length; i++) cards += cardHtml(items[i]);
    var apps = appTileHtml(C.LIVE); for (var j = 0; j < C.APPS.length; j++) apps += appTileHtml(C.APPS[j]);
    var keep = TP.focus.current(), keepId = keep && $('rows').contains(keep) ? keep.getAttribute('data-id') : null;
    homeRendering = true;
    $('rows').innerHTML = '<div><p class="row-h">Populares para ti</p><div class="row-view"><div class="row-tiles cards" data-slide>' + cards + '</div></div></div>' +
      '<div><p class="row-h">Mis apps</p><div class="row-view"><div class="row-tiles apps-row" data-slide>' + apps + '</div></div></div>';
    if (S.screen === 'home') { TP.focus.setFocus(null); TP.focus.ensure(keepId ? '#rows [data-id="' + keepId + '"]' : '#rows [data-id="match"]'); }
    homeRendering = false;
    renderHero(heroId || 'match', true);
  }
  function gameTile(item) {
    return '<button class="tile sm" data-focusable data-action="open" data-id="' + item.id + '"><span class="t-art" style="' + artFor(item) + '">' + artInner(item) + '</span><span class="t-shade"></span>' +
      '<span class="t-body"><span class="t-tag">Juego</span><span class="t-title" style="display:block">' + esc(item.title) + '</span></span></button>';
  }
  function renderPairing() {
    var on = connected(), chip = $('phonesChip');
    chip.textContent = on.length ? (on.length === 1 ? '1 celular vinculado' : on.length + ' celulares vinculados') : 'Sin celulares vinculados';
    chip.className = 'chip' + (on.length ? ' on' : '');
    var html = '';
    for (var i = 0; i < on.length; i++) html += '<li><span class="av" style="background:' + COLORS[playerIndex(on[i].id) % COLORS.length] + '">' + esc((on[i].name || '?').charAt(0).toUpperCase()) + '</span>' + esc(on[i].name || 'Invitado') + '</li>';
    $('pairList').innerHTML = html;
    /* avatar del menú: el primer celular vinculado; el QR se muestra si no hay celulares o si lo abres desde el avatar */
    $('meAv').innerHTML = on.length ? '<span style="background:' + COLORS[playerIndex(on[0].id) % COLORS.length] + '">' + esc((on[0].name || '?').charAt(0).toUpperCase()) + '</span>' + (on.length > 1 ? '<em>+' + (on.length - 1) + '</em>' : '')
      : '<span class="none"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="8.5" r="4"/><path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5Z"/></svg></span>';
    /* v7.84 · el QR aparece al terminar la burbuja de Companion (20 s) y desde ahí se queda visible */
    $('pairPanel').hidden = true;   /* v7.85 · el QR vive en la burbuja de Companion */
  }

  /* --- búsqueda (B1) --- */
  function renderSearch() {
    $('searchQ').textContent = S.query;
    var q = S.query.toLowerCase().replace(/^\s+|\s+$/g, ''), items = C.all(), html = '', n = 0;
    for (var i = 0; i < items.length; i++) {
      var hay = (items[i].title + ' ' + items[i].sub + ' ' + items[i].tag).toLowerCase();
      if (!q || hay.indexOf(q) >= 0) { html += tileHtml(items[i]); n++; }
    }
    for (var c = 0; c < C.CHANNELS.length; c++) {
      var ch = C.CHANNELS[c], hc = ('canal ' + ch.n + ' ' + ch.name + ' ' + ch.show).toLowerCase();
      if (q && hc.indexOf(q) >= 0) { html += tileHtml(ch); n++; }
    }
    $('searchResults').innerHTML = html;
    $('searchEmpty').hidden = n > 0;
    if (S.screen === 'search') { TP.focus.setFocus(null); TP.focus.ensure(); }
  }

  /* --- reproductor --- */
  function openContent(id, from) {
    var item = C.byId(id);
    if (!item) return;
    if (id === 'game') { startGame(); return; }
    if (id === 'swipe') { launchSwipe(); return; }
    if (id === 'ship') { startShip(); return; }
    if (id === 'bunny') { playBunny(from === 'start'); return; }
    if (id === 'avengers') { playVideo('avengers', from === 'start'); return; }
    if (id === 'friends') { playVideo('friends', from === 'start'); return; }
    if (id === 'recipe') { playRecipe(); return; }
    if (item.kind === 'app') { openApp(id); return; }
    if (id === 'tv') { tune(S.channel); return; }
    if (id === 'match') { openMatch(); return; }
    closeOverlays();
    if (id === 'series') {
      setPos(0, true);   /* Los Pecadores siempre empieza desde el inicio (sin "continuar donde lo dejaste") */
      S.sceneIdx = -1;
    }
    S.content = id;
   
    show('player');
    paintPlayer();
  }
  /* --- TV en vivo: los canales se recorren con ▲▼ del control (o del celular) y OK abre la guía --- */
  var chTimer = null;
  function tune(n) {
    var ch = C.channel(n); if (!ch) return;
    closeOverlays(); stopVideo(); S.offer = null;
    if (S.screen === 'game') stopGame();
    if (S.screen === 'player' && S.content === 'series') { S.saved = curPos(); }
    S.channel = n; S.content = 'live'; S.playing = true;
   
    if (S.screen !== 'player') show('player'); else pushState();
    paintPlayer(); showChBanner();
  }
  /* El partido: evento en vivo propio (no es canal). ▲▼ desde aquí llevan a los canales. */
  function openMatch() {
    closeOverlays(); stopVideo(); S.offer = null;
    if (S.screen === 'game') stopGame();
    if (S.screen === 'player' && S.content === 'series') { S.saved = curPos(); }
    /* v7.35 · al elegir el partido el reloj simulado empieza (gol al 27', medio tiempo después) y el celular recibe la previa */
    var fresh = !(S.screen === 'player' && S.content === 'match');
    S.content = 'match'; S.playing = true;
    if (fresh || !S.matchStart) { S.matchStart = now(); S.mFired = {}; S.mShow = null; S.mev = { k: 'pre', seq: now() }; }
   
    if (S.screen !== 'player') show('player'); else pushState();
    paintPlayer();
    if (connected().length && fresh) setTimeout(function () { toast('📱 Alineaciones, historial, tabla y lesionados en tu celular', 3500); }, 700);
  }
  function stepChannel(d) {
    var list = C.CHANNELS, i = 0;
    for (var k = 0; k < list.length; k++) if (list[k].n === S.channel) i = k;
    tune(list[(i + d + list.length) % list.length].n);
  }
  function showChBanner() {
    var ch = C.channel(S.channel), b = $('chBanner'); if (!ch) return;
    b.innerHTML = '<span class="n">' + ch.n + '</span><div><div class="nm">' + esc(ch.name) + '</div><div class="sh">Ahora: ' + esc(ch.show) + ' · Después: ' + esc(ch.next) + '</div></div>';
    b.hidden = false; clearTimeout(chTimer); chTimer = setTimeout(function () { b.hidden = true; }, 4000);
  }
  function openGuide() {
    var html = '';
    for (var i = 0; i < C.CHANNELS.length; i++) {
      var ch = C.CHANNELS[i];
      html += '<button class="g-row' + (ch.n === S.channel ? ' cur' : '') + '" data-focusable data-action="tune" data-n="' + ch.n + '"><span class="n">' + ch.n + '</span><span><span class="nm" style="display:block">' + esc(ch.name) + '</span><span class="sh" style="display:block">' + esc(ch.show) + '</span></span></button>';
    }
    $('guideList').innerHTML = html; $('guide').hidden = false; S.guide = true; $('chBanner').hidden = true;
    TP.focus.setFocus(null); TP.focus.setScope($('guide'), '.g-row.cur');
  }
  function closeGuide() { if (!S.guide) return; S.guide = false; $('guide').hidden = true; TP.focus.setScope(null); }

  /* --- Apps de streaming: la apertura se simula (API de Totalplay pendiente, ver src/platform/totalplay/apps.js) --- */
  var appTimer = null;
  function openApp(id, alt) {
    var a = C.byId(id) || alt; if (!a) return;
    closeOverlays();
    if (S.screen === 'player') { if (S.content === 'series') S.saved = curPos(); S.content = null; S.playing = false; }
    if (S.screen === 'game') stopGame();
    show('app'); S.app = id; pushState();
    $('appAccent').style.background = a.color; $('appName').textContent = a.title; $('appLogo').innerHTML = CP.logos.img(id, 'w185', 'a-logo') || (a.logo ? '<img class="a-logo" src="' + QV.catalog.img(a.logo, 'w185') + '" alt="">' : ''); $('appEyebrow').textContent = 'Abriendo…';
    $('appNote').hidden = true; $('appBtns').hidden = true;
    var pr = $('appProgress'); pr.hidden = false; pr.className = 'app-progress'; setTimeout(function () { pr.className = 'app-progress go'; }, 30);
    clearTimeout(appTimer);
    appTimer = setTimeout(function () {
      if (S.screen !== 'app' || S.app !== id) return;
      pr.hidden = true; $('appEyebrow').textContent = 'Simulación';
      $('appNote').textContent = 'En el decodificador real aquí se abre la app de ' + a.title + ' que ya está instalada. Regresar te trae de vuelta.';
      $('appNote').hidden = false;
      $('appBtns').innerHTML = '<button class="btn ghost" data-focusable data-action="home">Volver al inicio</button>';
      $('appBtns').hidden = false;
      TP.focus.setFocus(null); TP.focus.ensure();
    }, 1300);
  }

  /* --- Menú lateral (☰ en el celular) --- */
  function menuItem(id, label, color) {
    var logo = CP.logos.img(id, 'w92', 'm-logo');
    return '<button class="m-item" data-focusable data-action="menuGo" data-id="' + id + '">' + (logo || (color ? '<span class="sw" style="background:' + color + '"></span>' : '')) + esc(label) + '</button>';
  }
  function openMenu() {
    closeGuide(); closeDialog();
    var html = menuItem('home', 'Inicio') + menuItem('search', 'Buscar') + menuItem('tv', 'TV en vivo') + menuItem('series', 'Los Pecadores') + '<p class="m-h">Apps</p>';
    for (var i = 0; i < C.APPS.length; i++) html += menuItem(C.APPS[i].id, C.APPS[i].title, C.APPS[i].color);
    html += '<p class="m-h">Juegos</p>' + menuItem('game', 'Atrapa estrellas') + menuItem('swipe', '¿Qué vemos?');
    $('menuList').innerHTML = html; $('menu').hidden = false; S.menu = true;
    TP.focus.setFocus(null); TP.focus.setScope($('menu'));
    pushState();
  }
  function closeMenu() { if (!S.menu) return; S.menu = false; $('menu').hidden = true; TP.focus.setScope(null); TP.focus.ensure(); pushState(); }
  function menuGo(id) {
    closeMenu();
    if (id === 'home') goHome();
    else if (id === 'search') openSearch('');
    else openContent(id);
  }
  function closeOverlays() { closeDialog(); closeMenu(); closeGuide(); }
  function openSearch(q) {
    closeOverlays();
    if (S.screen === 'player') leavePlayer();
    if (S.screen === 'game') stopGame();
    S.query = q || ''; if (S.screen !== 'search') show('search'); renderSearch(); pushState();
  }
  function goHome() {
    closeOverlays();
    if (S.screen === 'player') { leavePlayer(); return; }
    if (S.screen === 'game') { exitGame(); return; }
    S.query = ''; show('home'); renderHome();
  }

  /* ================= Big Buck Bunny (video real, sin cortes comerciales) ================= */
  var V = { needSound: false, uiTimer: null, endTimer: null };
  /* v7.81 · sonido: el navegador solo deja sonar después de un clic o una tecla en ESTA pantalla.
     Las teclas que llegan del celular no cuentan, así que mostramos un aviso hasta la primera interacción real. */
  var SOUND = { ok: !!(navigator.userActivation && navigator.userActivation.hasBeenActive) };
  function unlockSound() {
    if (SOUND.ok) return; SOUND.ok = true; $('soundGate').hidden = true;
    var list = [['vid', 'needSound'], ['sinVid', 'sinNeedSound'], ['matchVid', 'mNeedSound']];
    for (var i = 0; i < list.length; i++) {
      var v = $(list[i][0]); if (!v || !V[list[i][1]]) continue;
      V[list[i][1]] = false; v.muted = S.muted;
      if (!v.hidden && v.paused && S.playing) { try { var pr = v.play(); if (pr && pr.then) pr.then(function () {}, function () {}); } catch (e) { /* ignore */ } }
    }
    if (S.screen === 'player') { syncSin(); syncMatch(); paintPlayer(); toast('🔊 Sonido activado', 1500); }
  }
  (function () {
    var evs = ['keydown', 'pointerdown', 'mousedown', 'touchstart', 'click'];
    for (var i = 0; i < evs.length; i++) document.addEventListener(evs[i], unlockSound, true);
    if (!SOUND.ok) $('soundGate').hidden = false;
  })();
  function soundBlocked() { if (SOUND.ok) return false; $('soundGate').hidden = false; toast('🔇 El sonido se activa con un clic en la pantalla de la TV o con su control remoto', 4000); return true; }
  function playerEl() { return document.querySelector('[data-screen="player"]'); }
  function pokeUI() {
    var el = playerEl(); el.className = el.className.replace(/ ?ui-off/g, '');
    clearTimeout(V.uiTimer);
    if (S.content === 'video' && !$('vid').paused) V.uiTimer = setTimeout(function () { if (S.content === 'video' && !$('vid').paused) playerEl().className += ' ui-off'; }, 4000);
  }
  function vidVol() { var v = $('vid'); try { v.volume = Math.max(0, Math.min(1, S.vol / 100 * (S.amode === 'night' ? 0.6 : 1))); } catch (e) { /* ignore */ } if (!V.needSound) v.muted = S.muted || S.vid === 'friends'; }
  function vPlay() {
    var v = $('vid');
    try {
      var pr = v.play();
      if (pr && pr.then) pr.then(function () {}, function () {
        /* el navegador no deja sonar sin una tecla: se reproduce sin sonido y OK lo activa */
        V.needSound = true; v.muted = true;
        try { var p2 = v.play(); if (p2 && p2.then) p2.then(function () {}, function () {}); } catch (e) { /* ignore */ }
        toast(SOUND.ok ? 'Pulsa OK en el control para activar el sonido' : '🔇 Haz clic en la pantalla de la TV o pulsa una tecla de su control para activar el sonido', 4000); paintPlayer();
      });
    } catch (e) { /* ignore */ }
  }
  /* video que se está reproduciendo: Big Buck Bunny o el tráiler de Avengers */
  function vItem() { return S.vid === 'avengers' ? C.AVENGERS : S.vid === 'friends' ? C.FRIENDS : C.BUNNY; }
  function vSaved(id) { return id === 'avengers' ? (S.avsaved || 0) : id === 'friends' ? (S.frsaved || 0) : (S.vsaved || 0); }
  /* portada de Avengers: fondo de TMDB (si hay red) o un cuadro del tráiler */
  var AVG = { backdrop: '', loading: false };
  function loadAvengers(cb) {
    if (AVG.backdrop || AVG.loading) return; AVG.loading = true;
    QV.http.get(CP.tmdb('/search/movie', 'language=es-MX&query=' + encodeURIComponent(C.AVENGERS.tmdbQuery) + '&year=' + C.AVENGERS.tmdbYear), function (err, d) {
      var m = !err && d && d.results && d.results[0];
      if (m && m.backdrop_path) { AVG.backdrop = m.backdrop_path; if (cb) cb(); }
    });
  }
  /* v8.04 · Friends T1 E2 (episodio de serie): fotos del episodio (stills) y de la serie desde TMDB.
     El video es un reloj sin imagen ni sonido (90 s de demo); lo que se ve son las fotos, una por escena. */
  var FRN = { stills: [], backs: [], loading: false };
  function loadFriends(cb) {
    if (FRN.loading || FRN.stills.length || FRN.backs.length) return; FRN.loading = true;
    var F = C.FRIENDS, base = '/tv/' + F.tmdbTv, left = 2;
    var done = function () { if (--left) return; FRN.loading = false; if (cb && (FRN.stills.length || FRN.backs.length)) cb(); };
    QV.http.get(CP.tmdb(base + '/season/' + F.season + '/episode/' + F.episode + '/images'), function (err, d) {
      var l = (!err && d && d.stills) || []; for (var i = 0; i < l.length && FRN.stills.length < 6; i++) if (l[i].file_path) FRN.stills.push(l[i].file_path); done();
    });
    QV.http.get(CP.tmdb(base + '/images', 'include_image_language=null'), function (err, d) {
      var l = (!err && d && d.backdrops) || []; for (var i = 0; i < l.length && FRN.backs.length < 6; i++) if (l[i].file_path) FRN.backs.push(l[i].file_path); done();
    });
  }
  function frnScenes() { var m = C.MOVIE_INFO.friends; return (m && m.scenes) || []; }
  function frnScene(p) { var sc = frnScenes(), n = 0; for (var i = 0; i < sc.length; i++) if (p >= sc[i].from) n = i; return n; }
  /* foto de la escena n: primero las del episodio, luego las de la serie */
  function frnImg(n) { var all = FRN.stills.concat(FRN.backs); return all.length ? all[n % all.length] : ''; }
  function frnShot(p) {
    var n = frnScene(p), sc = frnScenes()[n] || {}, a = sc.art || C.FRIENDS.art;
    $('eShow').className = 'rshow' + ($('vid').paused ? ' paused' : '');
    if (n === S.esShot) return;
    S.esShot = n; S.esFlip = !S.esFlip;
    var on = $(S.esFlip ? 'esA' : 'esB'), off = $(S.esFlip ? 'esB' : 'esA'), img = frnImg(n);
    on.style.backgroundImage = (img ? 'url(' + QV.catalog.img(img, 'w1280') + '),' : '') + 'linear-gradient(150deg,' + a[0] + ',' + a[1] + ' 60%,' + a[2] + ')';
    on.className = 'rs-l'; void on.offsetWidth; on.className = 'rs-l on kb' + (n % 3);
    off.className = off.className.replace(' on', '');
    $('eTitle').textContent = img ? '' : (sc.place || '');
  }
  function playBunny(fromStart) { playVideo('bunny', fromStart); }
  function playVideo(id, fromStart) {
    var v = $('vid');
    if (S.screen === 'player' && S.content === 'video' && S.vid !== id) stopVideo();
    S.vid = id;
    var B = vItem();
    closeOverlays();
    if (S.screen === 'game') stopGame();
    if (S.screen === 'player' && S.content === 'series') S.saved = curPos();
    if (S.screen === 'player' && S.content === 'movie') S.movie = null;
    var start = fromStart ? 0 : vSaved(id); if (start > B.dur - 3) start = 0;
    S.content = 'video'; S.playing = true; S.posAt = now(); S.pos = start;
   
    show('player');
    if (v.getAttribute('src') !== B.src) { v.setAttribute('src', B.src); v.setAttribute('poster', B.poster); try { v.load(); } catch (e) { /* ignore */ } }
    var seekTo = function () { try { v.currentTime = start; } catch (e) { /* ignore */ } };
    if (v.readyState >= 1) seekTo(); else v.addEventListener('loadedmetadata', function once() { v.removeEventListener('loadedmetadata', once); seekTo(); });
    v.hidden = false; $('vidShade').hidden = false; vidVol(); vPlay();
    if (id === 'friends') { S.esShot = -1; loadFriends(function () { S.esShot = -1; if (S.content === 'video' && S.vid === 'friends') { paintPlayer(); pushState(); } }); }
    paintPlayer(); pokeUI();
    if (start > 1) toast('Continuando donde lo dejaste · ' + C.fmt(start));
  }
  function stopVideo() {
    var v = $('vid'); if (!v) return;
    if (S.content === 'video') { if (S.vid === 'avengers') S.avsaved = v.currentTime || 0; else if (S.vid === 'friends') S.frsaved = v.currentTime || 0; else S.vsaved = v.currentTime || 0; }
    if (!v.paused) { try { v.pause(); } catch (e) { /* ignore */ } }
    v.hidden = true; $('vidShade').hidden = true;
    clearTimeout(V.endTimer);
    var el = playerEl(); el.className = el.className.replace(/ ?ui-off/g, '');
  }
  function vSeek(d) {
    var v = $('vid'), B = vItem();
    try { v.currentTime = Math.max(0, Math.min(B.dur - 1, (v.currentTime || 0) + d)); } catch (e) { /* ignore */ }
    toast((d > 0 ? 'Adelantar ' : 'Regresar ') + Math.abs(d) + ' s', 1200); pokeUI();
  }
  (function wireVideo() {
    var v = $('vid');
    function sync() { if (S.content !== 'video') return; S.pos = v.currentTime || 0; S.posAt = now(); S.playing = !v.paused; pushState(); paintPlayer(); pokeUI(); }
    v.addEventListener('play', sync); v.addEventListener('pause', sync); v.addEventListener('seeked', sync);
    v.addEventListener('timeupdate', function () {
      if (S.content !== 'video') return;
      if (S.screen === 'player') paintPlayer();
      /* v8.04 · Friends: al entrar la canción del tema, momento "during" para los clientes nativos (como en Los Pecadores) */
      if (S.vid === 'friends') { var fs = frnScenes()[frnScene(v.currentTime || 0)]; if (fs && fs.id && typeof fs.song === 'number' && S.songMoment !== fs.id && !v.paused) { S.songMoment = fs.id; moment('during', fs.id); pushState(); } }
    });
    v.addEventListener('ended', function () {
      if (S.content !== 'video') return;
      if (S.vid === 'avengers') { S.avsaved = 0; finished('avengers'); toast('Fin del tráiler · 📱 música y más películas en tu celular', 3500); }
      else if (S.vid === 'friends') { S.frsaved = 0; finished('friends'); toast('Fin del episodio · 📱 datos curiosos y el siguiente episodio en tu celular', 3500); }
      else { S.vsaved = 0; finished('bunny'); toast('Fin del fragmento · 📱 música y más cortos en tu celular', 3500); }
      clearTimeout(V.endTimer); V.endTimer = setTimeout(function () { if (S.content === 'video' && S.screen === 'player') leavePlayer(); }, 2600);
    });
    v.addEventListener('error', function () { if (S.content === 'video') toast('No se pudo reproducir el video en este equipo', 3500); });
  })();

  /* ================= Recetas: la TV sigue reproduciendo y la lista de compras llega al celular ================= */
  function playRecipe() {
    closeOverlays(); stopVideo(); S.offer = null;
    if (S.screen === 'game') stopGame();
    if (S.screen === 'player' && S.content === 'series') S.saved = curPos();
    var start = S.rsaved > 1 && S.rsaved < C.RECIPE.dur - 5 ? S.rsaved : 0;
    S.content = 'recipe'; S.movie = null; S.rsShot = -1; S.rsSaid = -1; setPos(start, true);
    if (start < C.RECIPE.sendAt) S.recipeSeq = 0;
   
    show('player'); paintPlayer();
    if (start) toast('Continuando el programa donde lo dejaste');
  }
  /* v7.52 · toma actual del programa: fundido entre dos capas y acercamiento lento (se congela en pausa) */
  function recipeShot(p) {
    var sh = C.RECIPE.shots, n = Math.min(sh.length - 1, Math.floor(p / (C.RECIPE.dur / sh.length)));
    $('rShow').className = 'rshow' + (S.playing ? '' : ' paused');
    if (n === S.rsShot) return;
    S.rsShot = n; S.rsFlip = !S.rsFlip;
    var on = $(S.rsFlip ? 'rsA' : 'rsB'), off = $(S.rsFlip ? 'rsB' : 'rsA');
    on.style.backgroundImage = 'url(' + sh[n] + (sh[n].indexOf('unsplash') >= 0 ? '?fm=jpg&q=70&fit=crop&w=1600' : '') + ')';
    on.className = 'rs-l'; void on.offsetWidth; on.className = 'rs-l on kb' + (n % 3);
    off.className = off.className.replace(' on', '');
  }
  /* v7.53 · narración: al empezar cada paso la TV lo dice en voz alta (voz en español del navegador).
     En pausa se calla; al reanudar repite el paso actual. Respeta silencio y volumen de la TV. */
  var NUM = ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho'], esVoice = null;
  function pickVoice() {
    if (esVoice || !window.speechSynthesis) return esVoice;
    var vs = speechSynthesis.getVoices() || [], i;
    for (i = 0; i < vs.length && !esVoice; i++) if (/^es[-_]MX/i.test(vs[i].lang)) esVoice = vs[i];
    for (i = 0; i < vs.length && !esVoice; i++) if (/^es[-_]US/i.test(vs[i].lang)) esVoice = vs[i];
    for (i = 0; i < vs.length && !esVoice; i++) if (/^es/i.test(vs[i].lang)) esVoice = vs[i];
    return esVoice;
  }
  if (window.speechSynthesis && speechSynthesis.addEventListener) speechSynthesis.addEventListener('voiceschanged', function () { esVoice = null; pickVoice(); });
  function say(text) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text), v = pickVoice();
      u.lang = v ? v.lang : 'es-MX'; if (v) u.voice = v;
      u.rate = 0.95; u.volume = S.muted ? 0 : Math.min(1, 0.5 + (S.vol || 30) / 200);
      speechSynthesis.speak(u);
    } catch (e) { /* sin voz en este equipo */ }
  }
  function hush() { try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
  function narrateRecipe(p) {
    var RC = C.RECIPE, si = C.recipeStep(p);
    if (!S.playing) { if (S.rsSaid !== -1) { hush(); S.rsSaid = -1; } return; }
    if (si === S.rsSaid) return;
    S.rsSaid = si;
    var st = RC.steps[si], txt = 'Paso ' + NUM[si] + '. ' + st.t + '. ' + st.d;
    if (si === 0 && p < 3) txt = 'Hoy preparamos ' + RC.dish.toLowerCase() + '. ' + txt;
    say(txt);
  }
  function tickRecipe() {
    if (S.content !== 'recipe' || S.screen !== 'player' || S.off) { if (S.rsSaid >= 0) { hush(); S.rsSaid = -1; } return; }
    var p = curPos();
    if (!S.recipeSeq && p >= C.RECIPE.sendAt) {
      S.recipeSeq = now(); moment('during', 'recipe'); pushState();
      toast(connected().length ? '📱 Ingredientes, porciones y tiempo en tu celular' : '📱 Escanea el QR para recibir la receta en tu celular', 4500);
    }
    var st = C.recipeStep(p); if (st !== S.recipeStepIdx) { S.recipeStepIdx = st; pushState(); }
    narrateRecipe(p);
    if (p >= C.RECIPE.dur - 0.5) { S.rsaved = 0; say('¡Listo! Tus enchiladas verdes están servidas. ¡Buen provecho!'); S.rsSaid = -1; finished('recipe'); toast(connected().length ? '📱 La receta completa ya está en tu celular · ¡Buen provecho! 🍽️' : '¡Buen provecho! 🍽️', 4000); leavePlayer(); }
  }

  /* ================= Pausa en un canal → sugerencia en el celular (On Demand renta / Anytime) ================= */
  var TMDB = {};   /* la llave de TMDB vive solo en tmdb.js (CP.tmdb) */
  function tmdbMovie(id, cb) {
    if (TMDB[id]) { if (TMDB[id].title) cb(TMDB[id]); else TMDB[id].wait.push(cb); return; }
    TMDB[id] = { wait: [cb] };
    QV.http.get(CP.tmdb('/movie/' + id, 'language=es-MX'), function (err, d) {
      var w = TMDB[id].wait;
      if (err || !d) { delete TMDB[id]; return; }
      TMDB[id] = { title: d.title, overview: d.overview, poster: d.poster_path, backdrop: d.backdrop_path, year: (d.release_date || '').substring(0, 4), runtime: d.runtime, vote: d.vote_average };
      for (var i = 0; i < w.length; i++) { try { w[i](TMDB[id]); } catch (e) { /* ignore */ } }
    });
  }
  /* Los Pecadores: se busca en TMDB y se usan sus fondos (sin texto) para la portada y las escenas */
  var SIN = { backdrops: [], loading: false };
  function loadSinners(cb) {
    if (SIN.backdrops.length || SIN.loading) return; SIN.loading = true;
    QV.http.get(CP.tmdb('/search/movie', 'language=es-MX&query=' + encodeURIComponent(C.SERIES.tmdbQuery) + '&year=' + C.SERIES.tmdbYear), function (err, d) {
      var m = !err && d && d.results && d.results[0];
      if (!m) { SIN.loading = false; return; }
      QV.http.get(CP.tmdb('/movie/' + m.id + '/images', 'include_image_language=null'), function (e2, im) {
        var list = (!e2 && im && im.backdrops) || [], out = [];
        for (var i = 0; i < list.length && out.length < 3; i++) if (list[i].file_path) out.push(list[i].file_path);
        if (!out.length && m.backdrop_path) out.push(m.backdrop_path);
        SIN.backdrops = out; SIN.loading = false; if (cb) cb();
      });
    });
  }
  /* Portadas reales para el inicio: Los Pecadores y las películas de los canales */
  function loadCovers() {
    var redraw = function () { if (S.screen === 'home') renderHome(); };
    loadSinners(redraw);
    loadSwipe(redraw);
    loadAvengers(redraw);
    loadFriends(redraw);
    for (var i = 0; i < C.CHANNELS.length; i++) if (C.CHANNELS[i].tmdb) tmdbMovie(C.CHANNELS[i].tmdb, redraw);
  }
  function sendOffer() {
    var ch = S.content === 'match' ? C.offerSource('match') : C.channel(S.channel); if (!ch || !ch.offer) return;
    S.offer = { seq: now(), ch: ch.n }; moment('pause', ch.offer.id); MT.playing = false; pushState();
    if (connected().length) setTimeout(function () { toast('📱 Te enviamos una sugerencia a tu celular', 3500); }, 700);
  }
  var R = { ch: null, info: null };
  function goOffer(n) {
    var ch = C.offerSource(n); if (!ch || !ch.offer) return;
    if (ch.offer.kind !== 'rent' && ch.offer.kind !== 'anytime') return;   /* delivery, datos y Shop pasan en el celular */
    closeOverlays(); S.offer = null;
    if (ch.offer.kind === 'anytime') { playAnytime(ch); return; }
    R.ch = ch; R.info = null;
    if (S.screen === 'player' && S.content === 'series') S.saved = curPos();
    S.content = null; S.playing = false;
    show('rent');
    $('rentTitle').textContent = ch.offer.title; $('rentMeta').textContent = 'On Demand'; $('rentOv').textContent = '';
    $('rentPrice').textContent = 'Renta por 48 horas · $' + ch.offer.price + ' MXN';
    $('rentPoster').style.backgroundImage = ''; $('rentBg').style.background = '#120C1E';
    TP.focus.setFocus(null); TP.focus.ensure('[data-action="rentGo"]');
    tmdbMovie(ch.offer.tmdb, function (m) {
      if (S.screen !== 'rent' || R.ch !== ch) return;
      R.info = m;
      $('rentTitle').textContent = m.title;
      $('rentMeta').textContent = m.year + (m.runtime ? ' · ' + Math.floor(m.runtime / 60) + ' h ' + (m.runtime % 60) + ' min' : '') + (m.vote ? ' · ★ ' + (Math.round(m.vote * 10) / 10) : '');
      $('rentOv').textContent = m.overview || '';
      if (m.poster) $('rentPoster').style.backgroundImage = 'url(' + QV.catalog.img(m.poster, 'w342') + ')';
      if (m.backdrop) $('rentBg').style.background = '#120C1E url(' + QV.catalog.img(m.backdrop, 'w1280') + ') right center/cover no-repeat';
    });
    pushState();
  }
  function rentGo() {
    var ch = R.ch; if (!ch) return;
    var m = R.info || {};
    S.movie = { title: m.title || ch.offer.title, min: m.runtime || 100, art: ch.art, genres: [], label: 'On Demand · rentada', sub: (m.year ? m.year + ' · ' : '') + 'la tienes 48 horas',
      bg: m.backdrop ? QV.catalog.img(m.backdrop, 'w1280') : '' };
    S.movie.ref = ch.offer && ch.offer.id ? ch.offer.id : '';
    S.content = 'movie'; setPos(0, true);
    show('player'); paintPlayer();
    toast('✓ Rentada · ' + S.movie.title, 3000);
  }
  function playAnytime(ch) {
    stopVideo();
    if (S.screen === 'player' && S.content === 'series') S.saved = curPos();
    var bg = '';
    if (ch.tmdb && TMDB[ch.tmdb] && TMDB[ch.tmdb].backdrop) bg = QV.catalog.img(TMDB[ch.tmdb].backdrop, 'w1280');
    S.movie = { title: ch.offer.title, min: ch.offer.min, art: ch.art, genres: [], label: 'Anytime · desde el inicio', sub: ch.n === 'match' ? 'Se transmitió en vivo' : 'Se transmitió en ' + ch.name, bg: bg };
    S.movie.ref = ch.offer && ch.offer.id ? ch.offer.id : '';
    S.content = 'movie'; setPos(0, true);
    if (S.screen !== 'player') show('player'); else pushState();
    paintPlayer();
    toast('Anytime · ' + ch.offer.title + ' desde el inicio', 3000);
  }

  /* ================= Nave espacial (el celular se vuelve control clásico) ================= */
  var SH = { state: 'idle', endsAt: 0, left: 0, ships: {}, rocks: [], shots: [], scores: {}, timer: null, lastSpawn: 0 };
  function shipScores() { var o = {}; for (var k in SH.scores) if (SH.scores.hasOwnProperty(k)) o[k] = SH.scores[k]; return o; }
  function newShip(i) { return { x: 25 + i * 17, y: 84, dx: 0, dy: 0, fire: false, b: false, shieldUntil: 0, cool: 0, hitUntil: 0, lastShot: 0 }; }
  function startShip() {
    closeOverlays();
    if (S.screen === 'player' && S.content === 'series') S.saved = curPos();
    if (S.screen === 'game') stopGame();
    S.content = null; S.playing = false;
    clearInterval(SH.timer);
    SH.state = 'running'; SH.endsAt = now() + C.SHIP.seconds * 1000; SH.left = 0; SH.ships = {}; SH.rocks = []; SH.shots = []; SH.scores = {}; SH.lastSpawn = 0;
    var ps = gamePlayers();
    for (var i = 0; i < ps.length; i++) { SH.ships[ps[i].id] = newShip(i); SH.scores[ps[i].id] = 0; }
    $('shipOver').hidden = true; $('shipPaused').hidden = true;
    show('ship');
    SH.timer = setInterval(shipTick, 40);
    toast('¡Despegue! Tu celular ahora es un control clásico', 3200);
    startPolling(); pushState();
  }
  function stopShip() { clearInterval(SH.timer); SH.timer = null; SH.state = 'idle'; $('shipOver').hidden = true; $('shipPaused').hidden = true; }
  function pauseShip() {
    if (SH.state === 'running') { SH.state = 'paused'; SH.left = SH.endsAt - now(); $('shipPaused').hidden = false; }
    else if (SH.state === 'paused') { SH.state = 'running'; SH.endsAt = now() + SH.left; SH.left = 0; $('shipPaused').hidden = true; }
    else if (SH.state === 'over') { startShip(); return; }
    pushState();
  }
  function shipTick() {
    var t = now(), ps = gamePlayers(), i, j;
    for (i = 0; i < ps.length; i++) if (!SH.ships[ps[i].id]) { SH.ships[ps[i].id] = newShip(i); SH.scores[ps[i].id] = SH.scores[ps[i].id] || 0; }
    if (ps.length && ps[0].id !== 'tv' && SH.ships.tv) { delete SH.ships.tv; delete SH.scores.tv; }
    if (SH.state === 'running') {
      for (var id in SH.ships) if (SH.ships.hasOwnProperty(id)) {
        var s = SH.ships[id];
        s.x = Math.max(4, Math.min(96, s.x + s.dx * 1.3)); s.y = Math.max(55, Math.min(90, s.y + s.dy * 1.1));
        if (s.fire && t - s.lastShot > 280) { s.lastShot = t; SH.shots.push({ x: s.x, y: s.y - 5, o: id }); }
      }
      if (t - SH.lastSpawn > 620) { SH.lastSpawn = t; SH.rocks.push({ x: 5 + Math.random() * 90, y: -6, v: 0.45 + Math.random() * 0.65, r: 2.2 + Math.random() * 2.6 }); }
      for (i = SH.shots.length - 1; i >= 0; i--) { SH.shots[i].y -= 2.8; if (SH.shots[i].y < -4) SH.shots.splice(i, 1); }
      for (i = SH.rocks.length - 1; i >= 0; i--) {
        var r = SH.rocks[i], gone = false; r.y += r.v;
        for (j = SH.shots.length - 1; j >= 0 && !gone; j--) {
          var sh = SH.shots[j];
          if (Math.abs(sh.x - r.x) < r.r && Math.abs(sh.y - r.y) < r.r * 1.5) { SH.scores[sh.o] = (SH.scores[sh.o] || 0) + 1; SH.shots.splice(j, 1); gone = true; }
        }
        for (var sid in SH.ships) if (!gone && SH.ships.hasOwnProperty(sid)) {
          var p = SH.ships[sid];
          if (Math.abs(p.x - r.x) < r.r + 1.8 && Math.abs(p.y - r.y) < (r.r + 1.8) * 1.5) {
            if (t < p.shieldUntil) { SH.scores[sid] = (SH.scores[sid] || 0) + 1; gone = true; }
            else if (t > p.hitUntil) { p.hitUntil = t + 1500; SH.scores[sid] = Math.max(0, (SH.scores[sid] || 0) - 2); gone = true; }
          }
        }
        if (gone || r.y > 106) SH.rocks.splice(i, 1);
      }
      if (now() >= SH.endsAt) { endShip(); return; }
    }
    /* pintar */
    var html = '', sc = '';
    for (i = 0; i < SH.rocks.length; i++) { var rk = SH.rocks[i]; html += '<div class="rock" style="left:' + (rk.x - rk.r) + '%;top:' + (rk.y - rk.r * 1.5) + '%;width:' + (rk.r * 2) + '%;height:' + (rk.r * 3) + '%"></div>'; }
    for (i = 0; i < SH.shots.length; i++) html += '<div class="shot" style="left:' + SH.shots[i].x + '%;top:' + SH.shots[i].y + '%"></div>';
    for (i = 0; i < ps.length; i++) {
      var q = SH.ships[ps[i].id]; if (!q) continue;
      html += '<div class="shp' + (t < q.shieldUntil ? ' shield' : '') + (t < q.hitUntil && Math.floor(t / 150) % 2 ? ' hit' : '') + '" style="left:' + q.x + '%;top:' + q.y + '%"><div class="hull" style="border-bottom-color:' + ps[i].color + '"></div><div class="tag">' + esc(ps[i].name.charAt(0).toUpperCase()) + '</div></div>';
      sc += '<div class="g-score"><span class="av" style="background:' + ps[i].color + '">' + esc(ps[i].name.charAt(0).toUpperCase()) + '</span>' + esc(ps[i].name) + '<span class="pts">' + (SH.scores[ps[i].id] || 0) + '</span></div>';
    }
    $('shipStage').innerHTML = html; $('shipScores').innerHTML = sc;
    var left = Math.max(0, Math.ceil((SH.state === 'paused' ? SH.left : SH.endsAt - t) / 1000));
    $('shipTime').textContent = left + ' s';
    if (t % 1000 < 40) pushState();
  }
  function endShip() {
    SH.state = 'over'; clearInterval(SH.timer); SH.timer = null;
    var ps = gamePlayers(), best = null;
    for (var i = 0; i < ps.length; i++) if (!best || (SH.scores[ps[i].id] || 0) > (SH.scores[best.id] || 0)) best = ps[i];
    $('shipWinner').textContent = best ? '¡Ganó ' + best.name + ' con ' + (SH.scores[best.id] || 0) + '!' : 'Fin';
    $('shipOver').hidden = false;
    TP.focus.setFocus(null); TP.focus.setScope($('shipOver'), '[data-action="shipAgain"]');
    pushState();
  }
  function shipInput(pid, c) {
    var s = SH.ships[pid]; if (!s) return;
    s.dx = c.dx || 0; s.dy = c.dy || 0; s.fire = !!c.a;
    if (c.b && !s.b && now() > s.cool) { s.shieldUntil = now() + 2000; s.cool = now() + 6000; }
    s.b = !!c.b;
  }

  /* --- Volumen, brillo, experiencias, reposo, encontrar el control --- */
  var volTimer = null;
  function showVol() {
    $('volIc').textContent = S.muted || !S.vol ? '🔇' : '🔊';
    $('volBar').style.width = (S.muted ? 0 : S.vol) + '%'; $('volN').textContent = S.muted ? 'Silencio' : S.vol;
    $('volHud').hidden = false; clearTimeout(volTimer); volTimer = setTimeout(function () { $('volHud').hidden = true; }, 2600);
  }
  function setVol(v) { S.vol = Math.max(0, Math.min(100, Math.round(v))); S.muted = false; showVol(); pushState(); }
  function appTitle(id) { var a = C.byId(id); return a ? a.title : ''; }

  function setOff(off) {
    if (off === S.off) return;
    S.off = off;
    if (off) { hush(); closeOverlays(); if (S.screen === 'player') { if (S.content === 'series') setPos(curPos(), false); else S.playing = false; paintPlayer(); } }
    $('standby').hidden = !off;
    pushState();
  }

  function leavePlayer() {
    if (S.content === 'recipe') { if (curPos() < C.RECIPE.dur - 1) hush(); S.rsaved = curPos() >= C.RECIPE.dur - 1 ? 0 : curPos(); S.playing = false; }
    if (S.content === 'video') stopVideo();
    if (S.content === 'series') { S.saved = curPos(); S.playing = false; }
    if (S.content === 'movie') S.movie = null;
    S.content = null; S.sceneIdx = -1;
    show('home'); renderHome();
  }
  function togglePause() {
    if (S.content === 'video') { var v = $('vid'); if (v.paused) vPlay(); else v.pause(); return; }
    if (vod()) setPos(curPos(), !S.playing);
    else { S.playing = !S.playing; if (!S.playing) sendOffer(); else S.offer = null; }
    paintPlayer(); pushState();
    toast(S.playing ? '▶ Reproduciendo' : '❚❚ En pausa', 1500);
  }
  function seek(delta) {
    if (S.content === 'video') { vSeek(delta > 0 ? 10 : -10); return; }
    if (!vod()) { toast(S.screen === 'player' ? 'En vivo no se puede adelantar' : 'No hay nada reproduciéndose', 1800); return; }
    setPos(curPos() + delta, S.playing); paintPlayer(); pushState();
    toast((delta > 0 ? 'Adelantar ' : 'Regresar ') + Math.abs(delta) + ' s', 1500);
  }
  function mClock() { return C.matchClock(now() - S.matchStart); }
  function matchMinute() { return mClock().min; }
  /* v7.35 · momentos del partido: la TV avisa en pantalla y manda el momento al celular */
  function tickMatch() {
    if (S.content !== 'match' || !S.matchStart) return;
    var ck = mClock(); S.mFired = S.mFired || {};
    if (ck.goal && !S.mFired.goal) {
      S.mFired.goal = true; S.mev = { k: 'goal', seq: now() }; moment('key', C.MATCH.goal.id); S.mShow = { k: 'goal', until: now() + 8000 }; pushState();
      if (connected().length) toast('📱 Repetición desde otro ángulo en tu celular', 4000);
    }
    if (ck.phase === 'MT' && !S.mFired.ht) {
      S.mFired.ht = true; S.mev = { k: 'ht', seq: now() }; moment('key', C.MATCH.halftime.id); pushState();
      if (connected().length) toast('📱 Resumen del primer tiempo en tu celular', 4000);
    }
    if (ck.phase === '2T' && !S.mFired.st) { S.mFired.st = true; toast('Arranca el segundo tiempo', 2500); }
    /* v8.34 · final del partido: tabla, mejores jugadas y estadísticas finales en el celular */
    if (ck.phase === 'FIN' && !S.mFired.fin) {
      S.mFired.fin = true; S.mev = { k: 'fin', seq: now() }; momentPush('fin-match', ''); pushState();
      toast(connected().length ? '📱 Final del partido · tabla y estadísticas en tu celular' : 'Final del partido', 4000);
    }
  }
  function paintMatchEvent(ck) {
    var el = $('mEvent'), m = C.MATCH, gl = m.goal;
    if (S.mShow && S.mShow.k === 'goal' && now() < S.mShow.until) {
      el.className = 'm-event goal';
      el.innerHTML = '<div class="me-k">¡GOOOL!</div><div class="me-t"><span class="sw" style="background:' + m.home.color + '"></span>' + esc(m.home.name) + ' ' + ck.score[0] + ' – ' + ck.score[1] + ' ' + esc(m.away.name) + '</div>' +
        '<div class="me-s">' + esc(gl.scorer) + ' · ' + gl.min + '\' · asistencia de ' + esc(gl.assist) + '</div>' + (connected().length ? '<div class="me-p">📱 Mira la repetición desde otro ángulo en tu celular</div>' : '');
      el.hidden = false; return;
    }
    if (ck.phase === 'MT') {
      el.className = 'm-event ht';
      el.innerHTML = '<div class="me-k">MEDIO TIEMPO</div><div class="me-t">' + esc(m.home.name) + ' ' + ck.score[0] + ' – ' + ck.score[1] + ' ' + esc(m.away.name) + '</div>' +
        '<div class="me-s">Goles: ' + esc(m.goal.scorer) + ' (' + m.goal.min + '\') · el segundo tiempo empieza en unos segundos</div>' + (connected().length ? '<div class="me-p">📱 Estadísticas, mapa de calor, mejores jugadas y encuesta en tu celular</div>' : '');
      el.hidden = false; return;
    }
    el.hidden = true;
  }
  /* v7.75 · Los Pecadores con la escena real: el video sigue al tiempo de la película (pausa, adelantar, ir al final)
     y se esconde en cuanto sales; la portada y los fondos del inicio no cambian. */
  /* ---------- v7.91 · Títulos y subtítulos + audio inteligente (Los Pecadores) ----------
     Subtítulos descriptivos (CC): describen lo que se escucha en la escena del juke joint, sin diálogos ni letras. */
  var SUBS = {
    es: [[0, 5, '[Murmullo de la gente en el juke joint]'], [5, 14, '[Suena una guitarra de blues]'], [14, 16, '[El público guarda silencio]'],
         [16, 24, '♪ Sammie empieza a cantar un blues ♪'], [24, 32, '♪ La guitarra acompaña la voz ♪'], [32, 40, '[El público escucha, conmovido]']],
    en: [[0, 5, '[Crowd murmuring in the juke joint]'], [5, 14, '[Blues guitar playing]'], [14, 16, '[The crowd falls silent]'],
         [16, 24, '♪ Sammie starts singing the blues ♪'], [24, 32, '♪ Guitar accompanies the voice ♪'], [32, 40, '[The crowd listens, moved]']]
  };
  /* v8.02 · subtítulos descriptivos también para Big Buck Bunny y Avengers */
  var SUBS_V = {
    bunny: {
      es: [[0, 10, '[Cantan los pájaros en el bosque]'], [10, 20, '[Big Buck sale de su madriguera y bosteza]'], [20, 30, '♪ Música alegre de flauta ♪'], [30, 40, '[Los roedores se ríen]'], [40, 50, '[Crujen las ramas]'], [50, 60, '♪ Música de persecución ♪']],
      en: [[0, 10, '[Birds singing in the forest]'], [10, 20, '[Big Buck leaves his burrow and yawns]'], [20, 30, '♪ Cheerful flute music ♪'], [30, 40, '[The rodents laugh]'], [40, 50, '[Branches creak]'], [50, 60, '♪ Chase music ♪']]
    },
    avengers: {
      es: [[0, 30, '♪ Tema orquestal ♪'], [30, 65, '[Retumban pasos metálicos]'], [65, 100, '[Explosiones a lo lejos]'], [100, 130, '[Los héroes se preparan]'], [130, 165, '♪ Música épica ♪'], [165, 195, '[Golpe de orquesta]']],
      en: [[0, 30, '♪ Orchestral theme ♪'], [30, 65, '[Metallic footsteps echo]'], [65, 100, '[Distant explosions]'], [100, 130, '[The heroes get ready]'], [130, 165, '♪ Epic music ♪'], [165, 195, '[Orchestral hit]']]
    },
    friends: {
      es: [[0, 14, '[Plática en Central Perk · risas del público]'], [14, 22, "♪ I'll Be There for You ♪"], [22, 38, '[Carol llega al museo con una noticia]'], [38, 54, '[Suena el timbre: llegan los papás]'], [54, 70, '[Taladro de dentista]'], [70, 90, '[Latidos en el monitor de la ecografía]']],
      en: [[0, 14, '[Chat at Central Perk · audience laughs]'], [14, 22, "♪ I'll Be There for You ♪"], [22, 38, '[Carol arrives at the museum with news]'], [38, 54, '[Doorbell rings: the parents arrive]'], [54, 70, '[Dental drill]'], [70, 90, '[Heartbeat on the sonogram monitor]']]
    }
  };
  function mvOn() { return S.screen === 'player' && !S.off && (S.content === 'series' || S.content === 'video'); }
  var AMODE = { std: 'Estándar', dialog: 'Diálogos claros', night: 'Modo noche' };
  var SUBN = { off: 'Desactivados', es: 'Español (CC)', en: 'English (CC)' };
  function paintSubs() {
    var el = $('subLine'), on = mvOn() && S.subs && S.subs !== 'off', txt = '';
    if (on) { var p = curPos(), L = (S.content === 'series' ? SUBS : (SUBS_V[S.vid] || SUBS_V.bunny || {}))[S.subs] || []; for (var i = 0; i < L.length; i++) if (p >= L[i][0] && p < L[i][1]) txt = L[i][2]; }
    if (el._t !== txt) { el._t = txt; el.textContent = txt; }
    el.hidden = !txt;
    var b = $('amBadge'), showB = mvOn() && S.amode && S.amode !== 'std';
    b.hidden = !showB; if (showB) b.textContent = (S.amode === 'night' ? '🌙 ' : '🗣️ ') + AMODE[S.amode];
  }
  setInterval(function () { if (S.content === 'video') paintSubs(); }, 500);
  function syncSin() {
    var v = $('sinVid'), on = S.screen === 'player' && S.content === 'series' && !S.off && !!C.SERIES.video;
    if (!on) { if (!v.hidden) { try { v.pause(); } catch (e) { /* ignore */ } v.hidden = true; } return; }
    if (v.getAttribute('src') !== C.SERIES.video) v.setAttribute('src', C.SERIES.video);
    v.hidden = false; $('vidShade').hidden = false;
    /* v7.91 · audio inteligente: Modo noche baja el volumen de la película; Diálogos claros es simulado (una sola pista) */
    try { v.volume = Math.max(0, Math.min(1, S.vol / 100 * (S.amode === 'night' ? 0.6 : 1))); } catch (e) { /* ignore */ }
    if (!V.sinNeedSound) v.muted = S.muted;
    paintSubs();
    var p = Math.min(curPos(), C.SERIES.duration - 0.2);
    try { if (v.readyState >= 1 && Math.abs((v.currentTime || 0) - p) > 1) v.currentTime = p; } catch (e) { /* ignore */ }
    if (S.playing && v.paused) {
      try {
        var pr = v.play();
        if (pr && pr.then) pr.then(function () {}, function () {
          V.sinNeedSound = true; v.muted = true;
          try { var p2 = v.play(); if (p2 && p2.then) p2.then(function () {}, function () {}); } catch (e) { /* ignore */ }
          toast(SOUND.ok ? 'Pulsa OK en el control para activar el sonido' : '🔇 Haz clic en la pantalla de la TV o pulsa una tecla de su control para activar el sonido', 4000);
        });
      } catch (e) { /* ignore */ }
    } else if (!S.playing && !v.paused) { try { v.pause(); } catch (e) { /* ignore */ } }
  }
  /* v7.80 · partido con la transmisión real: el video sigue al reloj en vivo (pausar no lo atrasa: al reanudar vuelve al vivo) */
  function syncMatch() {
    var v = $('matchVid'), MV0 = C.MATCH.video, on = S.screen === 'player' && S.content === 'match' && !S.off && !!MV0 && !!S.matchStart;
    if (!on) { if (!v.hidden) { try { v.pause(); } catch (e) { /* ignore */ } v.hidden = true; } return; }
    if (v.getAttribute('src') !== MV0.src) v.setAttribute('src', MV0.src);
    v.hidden = false; $('vidShade').hidden = false;
    try { v.volume = Math.max(0, Math.min(1, S.vol / 100)); } catch (e) { /* ignore */ }
    if (!V.mNeedSound) v.muted = S.muted;
    var e = (now() - S.matchStart) / 1000, t = e < MV0.len ? e : MV0.loopFrom + ((e - MV0.len) % (MV0.len - MV0.loopFrom));
    if (S.playing) {
      try { if (v.readyState >= 1 && Math.abs((v.currentTime || 0) - t) > 1) v.currentTime = t; } catch (e2) { /* ignore */ }
      if (v.paused) {
        try {
          var pr = v.play();
          if (pr && pr.then) pr.then(function () {}, function () {
            V.mNeedSound = true; v.muted = true;
            try { var p2 = v.play(); if (p2 && p2.then) p2.then(function () {}, function () {}); } catch (e3) { /* ignore */ }
            toast(SOUND.ok ? 'Pulsa OK en el control para activar el sonido' : '🔇 Haz clic en la pantalla de la TV o pulsa una tecla de su control para activar el sonido', 4000);
          });
        } catch (e4) { /* ignore */ }
      }
    } else if (!v.paused) { try { v.pause(); } catch (e5) { /* ignore */ } }
  }
  function paintPlayer() {
    var scene = $('scene');
    $('chLogo').hidden = true;
    $('vid').hidden = S.content !== 'video'; $('vidShade').hidden = S.content !== 'video';
    syncSin(); syncMatch();
    $('rShow').hidden = S.content !== 'recipe';
    $('eShow').hidden = !(S.content === 'video' && S.vid === 'friends');
    if (S.content !== 'match') $('mEvent').hidden = true;
    if (S.content === 'recipe') {
      var RC = C.RECIPE, rp = curPos();
      scene.className = 'scene';
      scene.className = 'scene img';
      scene.style.background = 'linear-gradient(180deg,rgba(10,7,16,.55) 0%,rgba(10,7,16,.25) 40%,rgba(10,7,16,.6) 100%),url(' + C.PHOTOS.recipe + '1600) center/cover no-repeat,linear-gradient(160deg,#3E6A36 0%,#1A2E18 100%)';
      $('pTag').textContent = RC.title + ' · cocina en casa'; $('pTitle').textContent = RC.dish;
      $('pSub').textContent = S.recipeSeq ? '📱 La receta y los ingredientes ya están en tu celular' : 'Receta para 4 personas · 25 min';
      $('scorebug').hidden = true; $('liveStrip').hidden = true; $('pBottom').hidden = false;
      recipeShot(rp);
      $('pState').textContent = S.playing ? '▶  Reproduciendo' : '❚❚  Pausado';
      $('pBar').style.width = (rp / RC.dur * 100) + '%';
      $('pPos').textContent = C.fmt(rp); $('pDur').textContent = '-' + C.fmt(RC.dur - rp);
      return;
    }
    if (S.content === 'video') {
      var B = vItem(), vt = $('vid').currentTime || 0, vp = $('vid').paused;
      scene.className = 'scene'; scene.style.background = '#000';
      $('pTag').textContent = S.vid === 'avengers' ? 'Estreno · tráiler oficial' : S.vid === 'friends' ? B.show + ' · Temporada ' + B.season + ' · Episodio ' + B.episode : 'Seguir viendo · corto animado'; $('pTitle').textContent = B.title;
      if (S.vid === 'friends') frnShot(vt);
      $('pSub').textContent = V.needSound ? '🔇 Pulsa OK para activar el sonido' : B.credit;
      $('scorebug').hidden = true; $('liveStrip').hidden = true; $('pBottom').hidden = false;
      $('pState').textContent = vp ? '❚❚  Pausado' : '▶  Reproduciendo';
      $('pBar').style.width = (vt / B.dur * 100) + '%';
      $('pPos').textContent = C.fmt(vt); $('pDur').textContent = '-' + C.fmt(Math.max(0, B.dur - vt));
      return;
    }
    if (S.content === 'live') {
      var ch = C.channel(S.channel);
      var tm = ch.tmdb && TMDB[ch.tmdb] && TMDB[ch.tmdb].backdrop;
      if (ch.tmdb && !TMDB[ch.tmdb]) tmdbMovie(ch.tmdb, function () { if (S.content === 'live' && S.channel === ch.n) paintPlayer(); });
      scene.className = 'scene';
      if (tm) scene.className = 'scene img';
      scene.style.background = tm ? 'linear-gradient(180deg,rgba(0,0,0,.55) 0%,rgba(0,0,0,0) 30%,rgba(0,0,0,0) 65%,rgba(0,0,0,.6) 100%),#000 url(' + QV.catalog.img(tm, 'w1280') + ') center/cover no-repeat'
        : 'linear-gradient(160deg,' + ch.art[0] + ' 0%,' + ch.art[1] + ' 100%)';
      $('pTag').textContent = 'Canal ' + ch.n + ' · ' + ch.name; $('pTitle').textContent = ch.show; $('pSub').textContent = 'A continuación: ' + ch.next;
      $('scorebug').hidden = true; $('pBottom').hidden = true; $('liveStrip').hidden = false;
      $('liveMin').textContent = S.playing ? 'Canal ' + ch.n : 'Pausado';
      $('chLogo').innerHTML = '<div class="n">' + ch.n + '</div><div class="nm">' + esc(ch.name) + '</div>'; $('chLogo').hidden = false;
      return;
    }
    if (S.content === 'match') {
      var m = C.MATCH;
      scene.className = 'scene img';
      scene.style.background = 'linear-gradient(180deg,rgba(0,0,0,.5) 0%,rgba(0,0,0,0) 30%,rgba(0,0,0,0) 60%,rgba(0,0,0,.65) 100%),url(' + C.PHOTOS.match + '1600) center/cover no-repeat,repeating-linear-gradient(90deg,#2E7D49 0 8%,#2A7243 8% 16%)';
      $('pTag').textContent = 'En vivo · ' + m.sub; $('pTitle').textContent = m.title; $('pSub').textContent = '';
      $('scorebug').hidden = false;
      var ck = mClock();
      $('scorebug').innerHTML = '<span class="tm"><span class="sw" style="background:' + m.home.color + '"></span>' + m.home.short + '</span>' + ck.score[0] + ' – ' + ck.score[1] +
        '<span class="tm">' + m.away.short + '<span class="sw" style="background:' + m.away.color + '"></span></span><span class="min">' + (ck.phase === 'MT' ? 'MT' : ck.label) + '</span>';
      $('pBottom').hidden = true; $('liveStrip').hidden = false;
      $('liveMin').textContent = !S.playing ? 'Pausado · en vivo en segundo plano' : ck.phase === 'MT' ? 'Medio tiempo' : ck.phase === 'FIN' ? 'Final del partido' : 'Minuto ' + ck.min;
      paintMatchEvent(ck);
     
      return;
    }
    if (S.content === 'movie') {
      var mv = S.movie, mp = curPos(), names = [];
      for (var gi = 0; gi < mv.genres.length; gi++) names.push(C.GENRE_NAMES[mv.genres[gi]]);
      scene.className = 'scene';
      if (mv.bg) scene.className = 'scene img';
      scene.style.background = mv.bg ? 'linear-gradient(180deg,rgba(0,0,0,.5) 0%,rgba(0,0,0,0) 30%,rgba(0,0,0,0) 65%,rgba(0,0,0,.65) 100%),#000 url(' + mv.bg + ') center/cover no-repeat'
        : 'radial-gradient(35% 45% at 65% 40%,' + (mv.art[2] || 'rgba(255,255,255,.2)') + ' 0%,rgba(0,0,0,0) 70%),linear-gradient(170deg,' + mv.art[0] + ' 0%,' + mv.art[1] + ' 100%)';
      $('pTag').textContent = mv.label || ('Película · en ' + appTitle(mv.app)); $('pTitle').textContent = mv.title;
      $('pSub').textContent = mv.label ? (mv.sub || '') : mv.year + ' · ' + names.join(' · ') + ' · ' + mv.min + ' min';
      $('scorebug').hidden = true; $('liveStrip').hidden = true; $('pBottom').hidden = false;
      $('pState').textContent = S.playing ? '▶  Reproduciendo' : '❚❚  Pausado';
      $('pBar').style.width = (mp / dur() * 100) + '%';
      $('pPos').textContent = C.fmt(mp); $('pDur').textContent = '-' + C.fmt(dur() - mp);
      return;
    }
    var p = curPos(), idx = C.sceneAt(p), sc = C.SERIES.scenes[idx];
    scene.className = 'scene';
    var sb = SIN.backdrops.length ? SIN.backdrops[idx % SIN.backdrops.length] : '';
    scene.className = sb ? 'scene img' : 'scene';
    scene.style.background = sb ? 'linear-gradient(180deg,rgba(0,0,0,.5) 0%,rgba(0,0,0,0) 30%,rgba(0,0,0,0) 60%,rgba(0,0,0,.65) 100%),#000 url(' + QV.catalog.img(sb, 'w1280') + ') center/cover no-repeat'
      : 'linear-gradient(170deg,' + sc.art[0] + ' 0%,' + sc.art[1] + ' 55%,' + sc.art[2] + ' 100%)';
    $('pTag').textContent = C.SERIES.tag; $('pTitle').textContent = C.SERIES.title; $('pSub').textContent = C.SERIES.sub;
    $('scorebug').hidden = true; $('liveStrip').hidden = true; $('pBottom').hidden = false;
    $('pState').textContent = S.playing ? '▶  Reproduciendo' : '❚❚  Pausado';
    $('pBar').style.width = (p / C.SERIES.duration * 100) + '%';
    $('pPos').textContent = C.fmt(p); $('pDur').textContent = '-' + C.fmt(C.SERIES.duration - p);
  }
  /* Los Pecadores: se lleva la escena actual (sin aviso de canción en pantalla). */
  /* v7.31 · al terminar una película el celular recibe el soundtrack y las recomendadas */
  function finished(id) { S.fin = { seq: now(), id: id }; moment('end', id === 'recipe' ? 'recipe' : 'info-' + id); MT.playing = false; pushState(); }
  function tickSeries() {
    paintSubs();
    if (S.screen !== 'player' || S.content !== 'series') return;
    if (S.playing && curPos() >= C.SERIES.duration) {
      setPos(0, false); S.saved = 0; finished('series');
      toast('Terminó Los Pecadores · 📱 el soundtrack y más películas en tu celular', 4000);
      setTimeout(function () { if (S.content === 'series' && S.screen === 'player') leavePlayer(); }, 2600);
      return;
    }
    var idx = C.sceneAt(curPos());
    if (idx !== S.sceneIdx) { S.sceneIdx = idx; pushState(); }
    var LS = C.SERIES.liveSong;   /* proto 1 · empieza a sonar la canción: momento 'during' (la TV no muestra nada) */
    if (LS && !S.songMoment && S.playing && curPos() >= LS.from && curPos() < LS.to) { S.songMoment = true; moment('during', LS.id); pushState(); }
  }
  /* --- ¿Qué vemos? (juego de match de películas, tv.html del mismo repo) ---
     La TV abre el juego; el juego muestra su propio QR y ahí se unen los demás jugadores. */
  function launchSwipe() {
    closeDialog();
    show('boot'); $('bootText').textContent = 'Abriendo ¿Qué vemos?…';
    S.screen = 'swipe'; pushState();
    setTimeout(function () { location.href = '../tv.html?back=companion&cp=' + S.code + (CP.DEMO ? '&demo=1' : '') + TP.lifecycle.returnQuery(); }, 900);
  }

  function closeDialog() {
    if (!S.dialog) return;
    S.dialog = null; TP.focus.setScope(null); TP.focus.ensure(); pushState();
  }

  /* --- C2 · juego: atrapa estrellas --- */
  function gamePlayers() {
    var on = connected(), out = [];
    for (var i = 0; i < on.length; i++) out.push({ id: on[i].id, name: on[i].name || 'Invitado', color: COLORS[playerIndex(on[i].id) % COLORS.length] });
    if (!out.length) out.push({ id: 'tv', name: 'Teclado', color: COLORS[0] });
    return out;
  }
  function startGame() {
    closeOverlays();
    if (S.screen === 'player') { if (S.content === 'series') S.saved = curPos(); S.content = null; S.playing = false; }
    var g = S.game;
    if (g.timer) clearInterval(g.timer);
    g.state = 'running'; g.endsAt = now() + C.GAME.seconds * 1000; g.scores = {}; g.baskets = {}; g.stars = []; g.lastSpawn = 0;
    $('stage').innerHTML = ''; $('gOver').hidden = true;
    show('game');
    var ps = gamePlayers();
    for (var i = 0; i < ps.length; i++) { g.scores[ps[i].id] = 0; g.baskets[ps[i].id] = { x: 20 + i * 20, dir: 0 }; }
    g.timer = setInterval(gameTick, 40);
    toast('¡A jugar! Mueve tu canasta con el celular', 3000);
    startPolling();
  }
  function gameTick() {
    var g = S.game, t = now(), stage = $('stage');
    if (g.state !== 'running') return;
    /* jugadores que se unen a media partida */
    var ps = gamePlayers(), i;
    for (i = 0; i < ps.length; i++) if (!g.baskets[ps[i].id]) { g.baskets[ps[i].id] = { x: 50, dir: 0 }; g.scores[ps[i].id] = g.scores[ps[i].id] || 0; }
    if (ps.length && ps[0].id !== 'tv' && g.baskets.tv) { delete g.baskets.tv; delete g.scores.tv; }
    for (var id in g.baskets) if (g.baskets.hasOwnProperty(id)) { var b = g.baskets[id]; b.x = Math.max(6, Math.min(94, b.x + b.dir * 1.6)); }
    if (t - g.lastSpawn > 650) { g.lastSpawn = t; g.stars.push({ x: 6 + Math.random() * 88, y: -4, v: 0.9 + Math.random() * 0.9 }); }
    for (i = g.stars.length - 1; i >= 0; i--) {
      var s = g.stars[i]; s.y += s.v;
      if (s.y >= 86 && s.y <= 94) {
        for (var bid in g.baskets) if (g.baskets.hasOwnProperty(bid) && Math.abs(g.baskets[bid].x - s.x) < 7) { g.scores[bid]++; g.stars.splice(i, 1); s = null; pushState(); break; }
      }
      if (s && s.y > 100) g.stars.splice(i, 1);
    }
    /* pintar */
    var html = '';
    for (i = 0; i < g.stars.length; i++) html += '<div class="star" style="left:' + g.stars[i].x + '%;top:' + g.stars[i].y + '%">★</div>';
    var sc = '';
    for (i = 0; i < ps.length; i++) {
      var bk = g.baskets[ps[i].id]; if (!bk) continue;
      html += '<div class="basket" style="left:' + bk.x + '%;background:' + ps[i].color + '">' + esc(ps[i].name.charAt(0).toUpperCase()) + '</div>';
      sc += '<div class="g-score"><span class="av" style="background:' + ps[i].color + '">' + esc(ps[i].name.charAt(0).toUpperCase()) + '</span>' + esc(ps[i].name) + '<span class="pts">' + (g.scores[ps[i].id] || 0) + '</span></div>';
    }
    stage.innerHTML = html; $('gScores').innerHTML = sc;
    var left = Math.max(0, Math.ceil((g.endsAt - t) / 1000));
    $('gameTime').textContent = left + ' s';
    $('gJoin').hidden = connected().length >= 4;
    if (left <= 0) endGame();
  }
  function endGame() {
    var g = S.game; g.state = 'over'; clearInterval(g.timer); g.timer = null;
    var ps = gamePlayers(), best = null;
    for (var i = 0; i < ps.length; i++) if (!best || (g.scores[ps[i].id] || 0) > (g.scores[best.id] || 0)) best = ps[i];
    $('gWinner').textContent = best ? '¡Ganó ' + best.name + ' con ' + (g.scores[best.id] || 0) + '!' : 'Fin';
    $('gOver').hidden = false;
    TP.focus.setScope($('gOver'), '[data-action="gameAgain"]');
    pushState();
  }
  function stopGame() { var g = S.game; if (g.timer) clearInterval(g.timer); g.timer = null; g.state = 'idle'; $('gOver').hidden = true; }
  function exitGame() { stopGame(); show('home'); renderHome(); }

  /* ---------------- control remoto (teclado del STB o del celular) ---------------- */
  function handleKey(k) {
    if (S.off) { if (k === 'OK' || k === 'POWER') setOff(false); return; }
    if (S.cpbPhase && k === 'BACK' && S.screen === 'home' && !S.menu && !S.guide && !S.dialog) { closeBubble(); return; }
    if (S.menu || S.guide || S.dialog) {
      if (k === 'BACK') { if (S.menu) closeMenu(); else if (S.guide) closeGuide(); else closeDialog(); return; }
      if (k === 'UP' || k === 'DOWN' || k === 'LEFT' || k === 'RIGHT') { TP.focus.move(k.toLowerCase()); return; }
      if (k === 'OK') { TP.focus.activate(); return; }
      return;
    }
    if (k === 'OK' && (V.mNeedSound || V.sinNeedSound) && S.screen === 'player' && (S.content === 'match' || S.content === 'series') && soundBlocked()) return;
    if (k === 'OK' && V.mNeedSound && S.screen === 'player' && S.content === 'match') { V.mNeedSound = false; $('matchVid').muted = S.muted; syncMatch(); toast('🔊 Sonido activado', 1500); return; }
    if (k === 'OK' && V.sinNeedSound && S.screen === 'player' && S.content === 'series') { V.sinNeedSound = false; $('sinVid').muted = S.muted; syncSin(); toast('🔊 Sonido activado', 1500); return; }
    if (k === 'REW') { seek(-30); return; }
    if (k === 'FF') { seek(30); return; }
    if (S.screen === 'player' && S.content === 'video') {
      pokeUI();
      var vv = $('vid');
      if (k === 'OK' && V.needSound && soundBlocked()) return;
      if (k === 'OK' && V.needSound) { V.needSound = false; vv.muted = S.muted; if (vv.paused) vPlay(); toast('🔊 Sonido activado', 1500); paintPlayer(); return; }
      if (k === 'OK' || k === 'PLAY') togglePause();
      else if (k === 'LEFT') vSeek(-10);
      else if (k === 'RIGHT') vSeek(10);
      else if (k === 'BACK') leavePlayer();
      return;
    }
    if (S.screen === 'ship') {
      if (SH.state === 'over') {
        if (k === 'BACK') { goHome(); return; }
        if (k === 'UP' || k === 'DOWN' || k === 'LEFT' || k === 'RIGHT') TP.focus.move(k.toLowerCase());
        else if (k === 'OK') TP.focus.activate();
        return;
      }
      if (k === 'BACK') { goHome(); return; }
      if (k === 'PLAY') { pauseShip(); return; }
      var ts = SH.ships.tv; if (!ts || SH.state !== 'running') return;
      if (k === 'LEFT') ts.x = Math.max(4, ts.x - 6); else if (k === 'RIGHT') ts.x = Math.min(96, ts.x + 6);
      else if (k === 'UP') ts.y = Math.max(55, ts.y - 5); else if (k === 'DOWN') ts.y = Math.min(90, ts.y + 5);
      else if (k === 'OK') { ts.lastShot = now(); SH.shots.push({ x: ts.x, y: ts.y - 5, o: 'tv' }); }
      return;
    }
    if (S.screen === 'player') {
      if (vod()) {
        if (k === 'OK' || k === 'PLAY') togglePause();
        else if (k === 'LEFT') seek(-30);
        else if (k === 'RIGHT') seek(30);
        else if (k === 'BACK') leavePlayer();
        return;
      }
      if (k === 'UP') stepChannel(1);
      else if (k === 'DOWN') stepChannel(-1);
      else if (k === 'OK') openGuide();
      else if (k === 'PLAY') togglePause();
      else if (k === 'LEFT' || k === 'RIGHT' || k === 'INFO') showChBanner();
      else if (k === 'BACK') leavePlayer();
      return;
    }
    if (k === 'PLAY') { toast('No hay nada reproduciéndose', 1800); return; }
    if (S.screen === 'game') {
      var g = S.game;
      if (g.state === 'running') {
        if (k === 'BACK') { endGame(); return; }
        if (g.baskets.tv && (k === 'LEFT' || k === 'RIGHT')) { g.baskets.tv.x = Math.max(6, Math.min(94, g.baskets.tv.x + (k === 'LEFT' ? -8 : 8))); }
        return;
      }
      if (k === 'BACK') { exitGame(); return; }
    }
    if (S.screen === 'app' && k === 'BACK') { goHome(); return; }
    if (S.screen === 'rent' && k === 'BACK') { if (R.ch) tune(R.ch.n); else goHome(); return; }
    if (S.screen === 'search' && k === 'BACK') { S.query = ''; show('home'); renderHome(); return; }
    /* v7.49 · inicio: tarjetas ↑ botón "Ver ahora" ↑ menú (Para ti) y de regreso hacia abajo */
    if (S.screen === 'home' && (k === 'UP' || k === 'DOWN')) {
      var fc = TP.focus.current(), firstRow = $('rows').querySelector('.cards'), hb = $('heroInfo').querySelector('.h-btn');
      if (k === 'UP' && fc && firstRow && firstRow.contains(fc) && hb) { TP.focus.setFocus(hb); return; }
      if (k === 'UP' && fc === hb) { TP.focus.setFocus(document.querySelector('.tab.on')); return; }
      if (k === 'DOWN' && fc && document.querySelector('.home .tnav').contains(fc) && hb) { TP.focus.setFocus(hb); return; }
      if (k === 'DOWN' && fc === hb) { var cur = $('rows').querySelector('[data-id="' + heroId + '"]') || firstRow.querySelector('.card'); TP.focus.setFocus(cur); return; }
    }
    if (k === 'UP' || k === 'DOWN' || k === 'LEFT' || k === 'RIGHT') TP.focus.move(k.toLowerCase());
    else if (k === 'OK') TP.focus.activate();
    /* BACK en la raíz (inicio): solo cierra el código QR si está abierto (R6) */
    else if (k === 'BACK' && S.screen === 'home' && S.pairOpen) { S.pairOpen = false; renderPairing(); }
  }
  function atRoot() { return S.screen === 'home' && !S.dialog && !S.menu && !S.guide && !S.off && !S.pairOpen; }

  TP.focus.onActivate(function (el) {
    var a = el.getAttribute('data-action');
    if (a === 'open') openContent(el.getAttribute('data-id'));
    else if (a === 'heroGo') { var hid = el.getAttribute('data-id'); if (hid.indexOf('ch') === 0) tune(Number(hid.substring(2))); else openContent(hid); }
    else if (a === 'navSearch') openSearch('');
    else if (a === 'navTab') { var tb = el.getAttribute('data-tab'); if (tb === 'canales') openContent('tv'); else if (tb !== 'parati') toast(el.textContent + ' · sección de demostración', 2200); }
    else if (a === 'navCfg') toast('Configuración de la TV · sección de demostración', 2200);
    else if (a === 'navMe') { if (S.cpbPhase === 'big') closeBubble(); else qrReveal(); }
    else if (a === 'navMe-old') toast(connected().length ? 'Escanea el código para vincular otro celular' : 'Escanea el código para vincular tu celular', 2500);
    else if (a === 'gameAgain') startGame();
    else if (a === 'shipAgain') startShip();
    else if (a === 'rentGo') rentGo();
    else if (a === 'rentBack') { if (R.ch) tune(R.ch.n); else goHome(); }
    else if (a === 'goHome') exitGame();
    else if (a === 'home') goHome();
    else if (a === 'channel' || a === 'tune') tune(Number(el.getAttribute('data-n')));
    else if (a === 'menuGo') menuGo(el.getAttribute('data-id'));
  });

  /* ---------------- comandos de los celulares ---------------- */
  function applyCommand(p, c) {
    var name = p.name || 'Alguien';
    S.lastCmdAt = now();
    if (c.t === 'power') { setOff(typeof c.on === 'boolean' ? !c.on : !S.off); return; }
    if (S.off) { if (c.t === 'key' && c.k === 'OK') setOff(false); return; }   /* en reposo solo se puede encender */
    if (c.t === 'key') handleKey(c.k);
    else if (c.t === 'search') openSearch(c.q || '');
    /* v8.20 · ir a un segundo exacto (barra de progreso del celular) */
    else if (c.t === 'seekTo' && S.screen === 'player') {
      var sp = Math.max(0, Number(c.p) || 0);
      if (S.content === 'video') { var sv = $('vid'), sB = vItem(); try { sv.currentTime = Math.min(sB.dur - 0.5, sp); } catch (e) { /* ignore */ } pokeUI(); }
      else if (vod()) { setPos(sp, S.playing); paintPlayer(); pushState(); }
    }
    else if (c.t === 'open') openContent(c.id, c.from || null);
    else if (c.t === 'app') openContent(c.id);
    else if (c.t === 'channel') tune(Number(c.n));
    else if (c.t === 'chstep') { if (S.screen === 'player' && S.content !== 'series') stepChannel(c.d); else tune(S.channel); }
    else if (c.t === 'pause') { if (S.screen === 'player' && S.playing) togglePause(); }
    else if (c.t === 'play') { if (S.screen === 'player' && !S.playing) togglePause(); }
    else if (c.t === 'home') goHome();
    else if (c.t === 'menu') { if (S.menu) closeMenu(); else openMenu(); }
    else if (c.t === 'subs' && SUBN[c.v]) { S.subs = c.v; paintSubs(); pushState(); toast('Subtítulos: ' + SUBN[c.v], 2200); }
    else if (c.t === 'amode' && AMODE[c.v]) { S.amode = c.v; syncSin(); vidVol(); paintSubs(); pushState(); toast('Audio inteligente: ' + AMODE[c.v] + (c.v === 'dialog' ? ' (simulado)' : ''), 2400); }
    else if (c.t === 'alang' && (c.v === 'es' || c.v === 'en')) { S.alang = c.v; pushState(); toast(c.v === 'es' ? 'Audio: Español (latino)' : 'Audio: Inglés (original) · simulado', 2400); }
    else if (c.t === 'vol') { if (typeof c.v === 'number') setVol(c.v); else setVol((S.muted ? S.vol : S.vol) + (c.d || 0)); }
    else if (c.t === 'mute') { S.muted = typeof c.on === 'boolean' ? c.on : !S.muted; showVol(); pushState(); }
    else if (c.t === 'pad') { var b = S.game.baskets[p.id]; if (b) b.dir = c.dir || 0; }
    else if (c.t === 'game') startGame();
    else if (c.t === 'ship') shipInput(p.id, c);
    else if (c.t === 'shipStart') { if (S.screen === 'ship') pauseShip(); else startShip(); }
    else if (c.t === 'offer') goOffer(c.ch === 'match' ? 'match' : Number(c.ch));
    else if (c.t === 'notice') toast(c.text || '', 4500);
    else if (c.t === 'toEnd') {   /* demo: adelantar al final de la película */
      if (S.content === 'series') { setPos(C.SERIES.duration - 8, true); paintPlayer(); pushState(); toast('Adelantando al final', 1500); }
      else if (S.content === 'recipe') { setPos(C.RECIPE.dur - 5, true); paintPlayer(); pushState(); toast('Adelantando al final', 1500); }
      else if (S.content === 'video') { try { var vv = $('vid'); vv.currentTime = Math.max(0, vItem().dur - 6); vPlay(); } catch (e) { /* ignore */ } }
    }
    else if (c.t === 'vote') toast(name + ' votó por ' + (c.who || '') + ' como jugador del primer tiempo', 3500);
    else if (c.t === 'peek') toast(name + ' está viendo ' + (c.what || 'más información') + ' en su celular', 3500);
    else if (c.t === 'save') toast(name + ' guardó «' + c.what + '» en su soundtrack', 3500);
    else if (c.t === 'product') toast(name + ' abrió «' + c.what + '» en su celular', 3500);
  }
  function processPlayers(list) {
    var t = now();
    S.players = list.sort(function (a, b) { return (a.joinedAt || 0) - (b.joinedAt || 0); });
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!S.known[p.id]) {
        S.known[p.id] = true;
        if (t - (p.seen || 0) < SEEN_MS) toast((p.name || 'Alguien') + ' vinculó su celular', 3000);
        if (S.lastSeq[p.id] === undefined) S.lastSeq[p.id] = (p.cmds && p.cmds.length) ? p.cmds[p.cmds.length - 1].seq : 0;
        continue;
      }
      var cmds = p.cmds || [];
      for (var j = 0; j < cmds.length; j++) {
        if (cmds[j] && cmds[j].seq > (S.lastSeq[p.id] || 0)) {
          S.lastSeq[p.id] = cmds[j].seq;
          var ok = true; try { applyCommand(p, cmds[j]); } catch (e) { ok = false; TP.debug.log('cmd ' + cmds[j].t + ': ' + e.message); }
          if (cmds[j].t !== 'pad' && cmds[j].t !== 'ship') { S.ack = { seq: cmds[j].seq, player: p.id, t: cmds[j].t, ok: ok }; pushState(); }
        }
      }
    }
    renderPairing();
  }

  /* ---------------- polling ---------------- */
  var polling = false;
  function pollInterval() {
    if (S.screen === 'game' && S.game.state === 'running') return POLL_GAME;
    if (S.screen === 'ship' && SH.state === 'running') return POLL_GAME;
    if (!anyLinked() && now() - S.lastCmdAt > 60000) return POLL_IDLE;
    return POLL_ACTIVE;
  }
  function startPolling() { stopPolling(); S.timer = setTimeout(function loop() { poll(); S.timer = setTimeout(loop, pollInterval()); }, pollInterval()); }
  function stopPolling() { if (S.timer) { clearTimeout(S.timer); S.timer = null; } }
  function poll() {
    if (!S.code || S.standby || polling) return;
    polling = true;
    var t0 = now();
    store.listPlayers(S.code, function (err, ps) {
      polling = false;
      if (!err) S.lat = S.lat ? Math.round(S.lat * 0.7 + (now() - t0) * 0.3) : now() - t0;
      if (err) {
        S.fails = (S.fails || 0) + 1;
        /* one blip doesn't count: show the banner after 2 failed checks in a row, with the reason */
        if (S.fails >= 2) { S.offline = true; $('netBanner').hidden = false; $('netBanner').textContent = 'Sin conexión con los celulares (' + (err.message || 'error') + '). Reintentando…'; }
        return;
      }
      S.fails = 0;
      if (S.offline) { S.offline = false; $('netBanner').hidden = true; }
      processPlayers(ps || []);
    });
  }

  /* ---------------- sala + QR ---------------- */
  function phoneUrl(code) {
    var base = location.href.replace(/tv\.html.*$/, '').replace(/[?#].*$/, '');
    return base + '?sala=' + code + (CP.DEMO ? '&demo=1' : '');
  }
  function qrHtml(url, sizeRem) {
    var q = qrcode(0, 'M'); q.addData(url); q.make();
    var n = q.getModuleCount(), remPx = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 28;
    var quiet = 2, m = Math.max(2, Math.floor(remPx * sizeRem / (n + quiet * 2))), html = '';
    for (var r = -quiet; r < n + quiet; r++) {
      html += '<span class="r" style="height:' + m + 'px">';
      for (var c = -quiet; c < n + quiet; c++) {
        var dark = r >= 0 && c >= 0 && r < n && c < n && q.isDark(r, c);
        html += '<span class="' + (dark ? 'd' : '') + '" style="width:' + m + 'px;height:' + m + 'px"></span>';
      }
      html += '</span>';
    }
    return html;
  }
  function renderQR() {
    var url = phoneUrl(S.code);
    $('qr').innerHTML = qrHtml(url, 7);
    $('qr2').innerHTML = qrHtml(url, 7);
  }
  function newCode() {
    var A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', s = '';
    for (var i = 0; i < 4; i++) s += A.charAt(Math.floor(Math.random() * A.length));
    return s;
  }
  function savedCode() { try { return localStorage.getItem('cp-tv-code' + (CP.DEMO ? '-demo' : '') + (S.tvName !== 'Sala' ? '-' + S.tvName : '')); } catch (e) { return null; } }
  function keepCode(c) { try { localStorage.setItem('cp-tv-code' + (CP.DEMO ? '-demo' : '') + (S.tvName !== 'Sala' ? '-' + S.tvName : ''), c); } catch (e) { /* R4: sin localStorage, sala nueva en cada carga */ } }
  /* ---------- v7.85 · burbuja de Companion: pequeña 8 s → crece con el QR → se cierra al minuto ----------
     El QR de la tarjeta lateral ya no se muestra: vive dentro de la burbuja. El avatar del menú la vuelve a abrir. */
  var CPB_SMALL = 8000, CPB_BIG = 60000;
  function cpbArc(frac) { $('cpbArc').setAttribute('stroke-dashoffset', (97.4 * Math.max(0, Math.min(1, frac))).toFixed(1)); }
  function cpbTick() {
    clearTimeout(S.cpbTimer);
    if (S.cpbPhase === 'small') { var t = now() - S.cpbT0; cpbArc(t / CPB_SMALL); if (t >= CPB_SMALL) { qrReveal(); return; } }
    else if (S.cpbPhase === 'big') { var left = CPB_BIG - (now() - S.cpbT1); $('cpbN').textContent = Math.max(0, Math.ceil(left / 1000)); cpbArc(1 - left / CPB_BIG); if (left <= 0) { closeBubble(); return; } }
    else return;
    S.cpbTimer = setTimeout(cpbTick, 200);
  }
  /* v8.12 · cerrar el aviso con la ✕, con «Ahora no» o con Regresar del control */
  function cpbWire() {
    if (S.cpbWired) return; S.cpbWired = true;
    $('cpbX').addEventListener('click', closeBubble); $('cpbNo').addEventListener('click', closeBubble);
  }
  /* v8.12 · el QR se arma con cuadritos de tamaño fijo: se recalcula para que quepa completo en el recuadro blanco */
  function cpbFitQR() {
    var box = $('cpbQr'), q = $('qr'); if (!box || !q) return;
    var rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 28;
    var inner = box.clientWidth - 2 * (parseFloat(getComputedStyle(box).paddingLeft) || 0);
    if (inner > 0) q.innerHTML = qrHtml(phoneUrl(S.code), inner / rem);
  }
  function startBubble() {
    S.cpbPhase = 'small'; S.cpbT0 = now(); cpbWire();
    var b = $('cpBubble'); b.hidden = false; b.className = 'cp-bubble cpc small in';
    cpbTick();
  }
  function qrReveal() {
    var b = $('cpBubble');
    S.cpbPhase = 'big'; S.cpbT1 = now(); S.qrShown = true;
    $('cpbQr').appendChild($('qr'));                    /* el mismo QR, ahora dentro de la burbuja */
    cpbFitQR();
    b.hidden = false; b.className = 'cp-bubble cpc big'; cpbWire();
    $('cpbN').textContent = CPB_BIG / 1000;
    cpbTick();
  }
  function closeBubble() {
    clearTimeout(S.cpbTimer); S.cpbPhase = null;
    var b = $('cpBubble'); b.className = 'cp-bubble cpc big out';
    setTimeout(function () { if (!S.cpbPhase) b.hidden = true; }, 450);
  }
  function boot() {
    show('boot'); $('bootText').textContent = 'Preparando la sala…'; $('tvName').textContent = S.tvName;
    var prev = savedCode();
    function create(tries) {
      var code = newCode();
      store.getRoom(code, function (err, existing) {
        if (err) { $('bootText').textContent = 'No se pudo crear la sala. Revisa la conexión.'; setTimeout(boot, 4000); return; }
        if (existing && tries < 6) return create(tries + 1);
        store.createRoom(code, { proto: PROTO, kind: 'companion', status: 'companion', createdAt: now(), screen: 'home', tvName: S.tvName, aliveAt: now() }, function (err2) {
          if (err2) { $('bootText').textContent = 'No se pudo crear la sala. Revisa la conexión.'; setTimeout(boot, 4000); return; }
          ready(code);
        });
      });
    }
    function ready(code) {
      S.code = code; keepCode(code); renderQR(); show('home'); renderHome(); renderPairing(); startPolling(); poll(); pushState(); loadCovers();
      if (!TP.device.isDevice()) document.body.classList.add('fx-glass');   /* desenfoque real solo fuera del decodificador (R3) */
      setTimeout(startBubble, 900);
      /* latido: los celulares ven si esta TV está encendida, en reposo o desconectada */
      setInterval(function () { if (!S.standby) store.updateRoom(S.code, { aliveAt: now(), tvLat: S.lat, off: S.off, tvName: S.tvName }, function () {}); }, 20000);
    }
    if (prev) store.getRoom(prev, function (err, room) { if (!err && room && room.kind === 'companion') ready(prev); else create(0); });
    else create(0);
  }

  /* ---------------- reloj y progreso ---------------- */
  setInterval(function () {
    var d = new Date(), h = d.getHours(), m = d.getMinutes();
    $('clock').textContent = (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
    if (S.screen === 'player') { tickMatch(); paintPlayer(); tickSeries(); }
    tickRecipe();   /* también fuera del reproductor: así se calla la narración al salir */
  }, 1000);

  /* ---------------- teclado (control remoto real o del escritorio) ---------------- */
  window.addEventListener('keydown', function (e) {
    if (TP.lifecycle.handlePlatformEvent(e)) return;
    var k = TP.keys.normalizeKey(e);
    if (!k) return;
    if (k === 'MENU' || k === 'EXIT') { TP.lifecycle.handleMenu(e); return; }
    if (e.preventDefault) e.preventDefault();
    if (k === 'BACK' && atRoot()) { TP.lifecycle.handleRootBack(e); return; }
    handleKey(k);
  });
  TP.focus.enablePointer();
  TP.lifecycle.on('standby', function () { S.standby = true; stopPolling(); });
  TP.lifecycle.on('wakeup', function () { S.standby = false; startPolling(); poll(); });

  /* cuando llegan los logos de las apps, se repinta lo que los muestra (el foco se conserva) */
  CP.logos.ready(function () { if (S.screen === 'home') renderHome(); if (S.menu) { var f = TP.focus.current(), fid = f && f.getAttribute('data-id'); openMenu(); if (fid) TP.focus.setFocus($('menu').querySelector('[data-id="' + fid + '"]')); } });
  boot();
})(window.CP, window.TP);
