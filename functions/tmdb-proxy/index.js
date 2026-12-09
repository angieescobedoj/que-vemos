/* Proxy de TMDB para el prototipo Companion (Firebase Cloud Functions v2, Node 20).
   La llave vive como secreto de Firebase (TMDB_KEY), nunca en el repo ni en el navegador.
   Solo deja pasar las rutas que usa el prototipo y solo GET.
   Desplegar (alguien con acceso al proyecto peliculas-c5d08):
     cd functions/tmdb-proxy && npm install
     firebase functions:secrets:set TMDB_KEY --project peliculas-c5d08
     firebase deploy --only functions --project peliculas-c5d08
   Luego poner la URL que imprime el deploy en companion/tmdb.js (PROXY), quitar KEY de ese archivo y rotar la llave en TMDB. */
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');

const TMDB_KEY = defineSecret('TMDB_KEY');
const ALLOWED = /^\/(search\/movie|movie\/\d+(\/images)?|tv\/\d+(\/season\/\d+(\/episode\/\d+)?)?(\/images)?|watch\/providers\/(movie|tv))$/;

exports.tmdb = onRequest({ secrets: [TMDB_KEY], cors: true, region: 'us-central1', maxInstances: 5 }, async (req, res) => {
  if (req.method !== 'GET') { res.status(405).send(''); return; }
  if (!ALLOWED.test(req.path)) { res.status(404).send(''); return; }
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query)) if (k !== 'api_key' && typeof v === 'string') qs.set(k, v);
  qs.set('api_key', TMDB_KEY.value());
  try {
    const r = await fetch('https://api.themoviedb.org/3' + req.path + '?' + qs.toString());
    res.set('Cache-Control', 'public, max-age=3600');
    res.status(r.status).type('application/json').send(await r.text());
  } catch (e) {
    res.status(502).json({ error: 'tmdb' });
  }
});
