/* Companion · acceso al catálogo de películas (TMDB). ES5.
   v7.90 · Todas las peticiones pasan por un proxy (Cloudflare Worker de Angie, código en functions/tmdb-worker/worker.js).
   La llave vive como secreto TMDB_KEY en Cloudflare; ya no está en el código. Ver PROTOCOL.md → Seguridad. */
(function (CP) {
  'use strict';
  var PROXY = 'https://companion-tmdb.angieescobedoj.workers.dev';
  /* path: '/search/movie', '/movie/105', … · query: 'language=es-MX&query=…' */
  CP.tmdb = function (path, query) { return PROXY + path + (query ? '?' + query : ''); };
  /* v8.06 · el mismo worker manda los avisos push (POST /push/notify). La llave pública VAPID no es secreta. */
  CP.push = { notifyUrl: PROXY + '/push/notify', vapidPublic: 'BMY-dIZbpoozVlEa4ssssMgkoAS7dBkijYZe-3KXbQllsQyYLKOnYt42x3iwG_bEUgcJTxYICQ8WqHz8M8XgUlc' };
})(window.CP = window.CP || {});
