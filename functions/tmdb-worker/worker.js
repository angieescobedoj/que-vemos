// Proxy del catálogo de películas (TMDB) para el prototipo Companion · Cloudflare Worker
// La llave va como secreto TMDB_KEY en Cloudflare (Settings → Variables and Secrets), nunca en el código.
const ALLOWED = /^\/(search\/movie|movie\/\d+(\/images)?|tv\/\d+(\/season\/\d+(\/episode\/\d+)?)?(\/images)?|watch\/providers\/(movie|tv))$/;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': '*' };

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (request.method !== 'GET') return new Response('', { status: 405, headers: CORS });
    const url = new URL(request.url);
    if (!ALLOWED.test(url.pathname)) return new Response('', { status: 404, headers: CORS });
    const qs = new URLSearchParams(url.search);
    qs.delete('api_key');
    qs.set('api_key', env.TMDB_KEY);
    const r = await fetch('https://api.themoviedb.org/3' + url.pathname + '?' + qs.toString(), { cf: { cacheTtl: 3600, cacheEverything: true } });
    const headers = new Headers(CORS);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'public, max-age=3600');
    return new Response(r.body, { status: r.status, headers });
  }
};
