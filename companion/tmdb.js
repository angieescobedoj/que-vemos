/* Companion · acceso al catálogo de películas (TMDB). ES5.
   v7.89 · Un solo lugar para la llave. Cuando exista el proxy (Cloud Function en functions/tmdb-proxy, ver PROTOCOL.md → Seguridad),
   basta con poner su URL en PROXY: entonces ninguna petición lleva la llave y se puede borrar de aquí y rotarla en TMDB. */
(function (CP) {
  'use strict';
  var PROXY = '';   /* p. ej. 'https://us-central1-peliculas-c5d08.cloudfunctions.net/tmdb' */
  var KEY = 'a7795e812c110c40515e414ceb379fac';   /* solo mientras no haya proxy */
  /* path: '/search/movie', '/movie/105', … · query: 'language=es-MX&query=…' (sin api_key) */
  CP.tmdb = function (path, query) {
    if (PROXY) return PROXY + path + (query ? '?' + query : '');
    return 'https://api.themoviedb.org/3' + path + '?api_key=' + KEY + (query ? '&' + query : '');
  };
})(window.CP = window.CP || {});
