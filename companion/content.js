/* Companion · contenido del prototipo (compartido por TV y celular). ES5.
   v7.89 · Los datos viven en content.json (fuente única para la TV, el control web y la app iOS).
   Este archivo lo carga al arrancar y deja la misma API de siempre en CP.content (MATCH, SERIES, CHANNELS, …),
   más las funciones que calculan cosas a partir de esos datos (reloj del partido, escena actual, recomendaciones…).
   Respaldo: guarda la última copia buena en el navegador; si un día no se puede descargar, usa esa. */
(function (CP) {
  'use strict';

  var LS_KEY = 'cp-content-json';
  function version() {
    var s = document.getElementsByTagName('script');
    for (var i = 0; i < s.length; i++) { var m = /content\.js\?v=([^&"']+)/.exec(s[i].getAttribute('src') || ''); if (m) return m[1]; }
    return String(new Date().getTime());
  }
  function fetchSync(url) {
    try {
      var x = new XMLHttpRequest(); x.open('GET', url, false); x.send(null);
      if ((x.status === 200 || x.status === 0) && x.responseText) return JSON.parse(x.responseText);
    } catch (e) { /* ignore */ }
    return null;
  }
  function load() {
    var url = 'content.json?v=' + version(), d = fetchSync(url) || fetchSync(url + '&r=1');
    if (d) { try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch (e) { /* ignore */ } return d; }
    try { d = JSON.parse(localStorage.getItem(LS_KEY)); } catch (e) { d = null; }
    if (d) return d;
    throw new Error('No se pudo cargar content.json');
  }
  var D = load();

  var MATCH = D.match, SERIES = D.series, GAME = D.game, SHIP = D.ship, SWIPE = D.swipe, PHOTOS = D.photos, RECIPE = D.recipe,
    BUNNY = D.bunny, AVENGERS = D.avengers, FRIENDS = D.friends, CHANNELS = D.channels, MATCH_SRC = D.matchSrc, APPS = D.apps, LIVE = D.live,
    GENRE_NAMES = D.genreNames, MOVIES = D.movies;

  /* Reloj simulado del partido (TV y celular lo calculan igual a partir de matchStart):
     primer tiempo acelerado (1 minuto = 1.5 s) desde el minuto 12, gol al 27', medio tiempo 40 s y luego el segundo tiempo. */
  var M_SPM = 1.5, M_HT_AT = (45 - 12) * 1.5, M_HT_LEN = 40;
  function matchClock(ms) {
    var e = Math.max(0, ms / 1000), min, phase;
    if (e < M_HT_AT) { phase = '1T'; min = 12 + Math.floor(e / M_SPM); }
    else if (e < M_HT_AT + M_HT_LEN) { phase = 'MT'; min = 45; }
    else { min = 46 + Math.floor((e - M_HT_AT - M_HT_LEN) / M_SPM); phase = min >= 90 ? 'FIN' : '2T'; if (min > 90) min = 90; }
    var goal = phase !== '1T' || min >= MATCH.goal.min;
    return { min: min, phase: phase, goal: goal, score: goal ? [2, 0] : [1, 0], label: phase === 'MT' ? 'Medio tiempo' : phase === 'FIN' ? 'Final' : min + '\'' };
  }

  function recipeStep(pos) { return Math.max(0, Math.min(RECIPE.steps.length - 1, Math.floor(pos / (RECIPE.dur / RECIPE.steps.length)))); }
  function offerSource(id) { return id === 'match' ? MATCH_SRC : channel(Number(id)); }
  function channel(n) { for (var i = 0; i < CHANNELS.length; i++) if (CHANNELS[i].n === n) return CHANNELS[i]; return null; }

  /* Las 6 que mejor coinciden con los géneros elegidos (con un poco de azar para que no salgan siempre las mismas) */
  function recommend(genres, n) {
    var list = MOVIES.slice(), g = genres || [];
    for (var i = 0; i < list.length; i++) {
      var hit = 0; for (var j = 0; j < g.length; j++) if (list[i].genres[0] === g[j] || list[i].genres[1] === g[j]) hit++;
      list[i]._rank = hit * 10 + list[i].score + Math.random() * 2.5;
    }
    list.sort(function (a, b) { return b._rank - a._rank; });
    return list.slice(0, n || 6);
  }
  function movieById(id) { for (var i = 0; i < MOVIES.length; i++) if (MOVIES[i].id === id) return MOVIES[i]; return null; }

  function sceneAt(pos) {
    var s = SERIES.scenes;
    for (var i = 0; i < s.length; i++) if (pos >= s[i].from && pos < s[i].to) return i;
    return s.length - 1;
  }
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec)); var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function byId(id) {
    if (id === 'match') return MATCH; if (id === 'series') return SERIES; if (id === 'game') return GAME; if (id === 'swipe') return SWIPE;
    if (id === 'tv') return LIVE;
    if (id === 'bunny') return BUNNY;
    if (id === 'avengers') return AVENGERS;
    if (id === 'friends') return FRIENDS;
    if (id === 'recipe') return RECIPE;
    if (id === 'ship') return SHIP;
    for (var i = 0; i < APPS.length; i++) if (APPS[i].id === id) return APPS[i];
    return null;
  }
  function all() { return [SERIES, BUNNY, RECIPE, AVENGERS, FRIENDS, MATCH, LIVE].concat(APPS).concat([GAME, SHIP, SWIPE]); }

  CP.content = { DATA: D, MOVIE_INFO: D.movieInfo, MATCH_SRC: MATCH_SRC,
    MATCH: MATCH, matchClock: matchClock, SERIES: SERIES, GAME: GAME, SWIPE: SWIPE, SHIP: SHIP, offerSource: offerSource, BUNNY: BUNNY, AVENGERS: AVENGERS, FRIENDS: FRIENDS, RECIPE: RECIPE, PHOTOS: PHOTOS, recipeStep: recipeStep, MOVIES: MOVIES, recommend: recommend, movieById: movieById, GENRE_NAMES: GENRE_NAMES, CHANNELS: CHANNELS, channel: channel, APPS: APPS, LIVE: LIVE, sceneAt: sceneAt, fmt: fmt, byId: byId, all: all };
})(window.CP = window.CP || {});
