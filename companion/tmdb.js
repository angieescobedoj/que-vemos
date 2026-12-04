/* Companion · acceso al catálogo de películas (TMDB). ES5.
   v7.90 · Todas las peticiones pasan por un proxy (Cloudflare Worker de Angie, código en functions/tmdb-worker/worker.js).
   La llave vive como secreto TMDB_KEY en Cloudflare; ya no está en el código. Ver PROTOCOL.md → Seguridad. */
(function (CP) {
  'use strict';
  var PROXY = 'https://companion-tmdb.angieescobedoj.workers.dev';
  /* path: '/search/movie', '/movie/105', … · query: 'language=es-MX&query=…' */
  CP.tmdb = function (path, query) { return PROXY + path + (query ? '?' + query : ''); };
})(window.CP = window.CP || {});
