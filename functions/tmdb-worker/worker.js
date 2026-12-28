// Proxy del prototipo Companion · Cloudflare Worker
// 1) Catálogo de películas y series (TMDB): la llave va como secreto TMDB_KEY, nunca en el código.
// 2) v8.06 · Avisos push: la TV avisa aquí cuando empieza a reproducir algo y este worker manda una
//    notificación (Web Push con VAPID) a los celulares de esa sala que activaron los avisos.
//    La llave privada VAPID va como secreto VAPID_PRIVATE. La pública está abajo (no es secreta).
//    Opcional: NATIVE_HOOK (URL) recibe el mismo evento para que el servidor de la app iOS mande su Live Activity.
const ALLOWED = /^\/(search\/movie|movie\/\d+(\/images)?|tv\/\d+(\/season\/\d+(\/episode\/\d+)?)?(\/images)?|watch\/providers\/(movie|tv))$/;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*' };
const VAPID_PUBLIC = 'BMY-dIZbpoozVlEa4ssssMgkoAS7dBkijYZe-3KXbQllsQyYLKOnYt42x3iwG_bEUgcJTxYICQ8WqHz8M8XgUlc';
const VAPID_SUBJECT = 'https://angieescobedoj.github.io/que-vemos/';
// Firestore del prototipo (la misma configuración pública que ya usan la TV y el celular)
const FS = 'https://firestore.googleapis.com/v1/projects/peliculas-c5d08/databases/(default)/documents';
const FS_KEY = 'AIzaSyB6FroqAF_jNE8Mr7fmMGbwClLfex2iM34';
const AWAY_MS = 30000;   // solo se avisa a celulares que no tienen el control abierto en este momento

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    if (url.pathname === '/push/notify' && request.method === 'POST') return json(await notify(request, env));
    if (url.pathname === '/push/status') return json(await status(url, env));
    if (request.method !== 'GET') return new Response('', { status: 405, headers: CORS });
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

function json(o, status) {
  const headers = new Headers(CORS); headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(o), { status: status || 200, headers });
}

/* ---------- avisos: el texto sale de lo que la TV publicó en la sala (no del que llama) ---------- */
async function notify(request, env) {
  let body = {}; try { body = await request.json(); } catch (e) { /* vacío */ }
  const sala = String(body.sala || '').toUpperCase();
  if (!/^[A-Z0-9]{3,8}$/.test(sala)) return { ok: false, why: 'sala' };
  if (!env.VAPID_PRIVATE) return { ok: false, why: 'falta el secreto VAPID_PRIVATE' };
  const room = await fsGet('/rooms/' + sala);
  const now = room && room.now;
  if (!room) return { ok: false, why: 'no existe la sala ' + sala };
  const test = body.test === true && typeof body.pid === 'string';
  // v8.36 · momentos (gol, medio tiempo, final, pausa, fin de película o receta): el texto lo dejó la TV en room.pushMsg
  const pm = room.pushMsg, mom = !test && body.moment != null && pm && String(pm.seq) === String(body.moment) && pm.title ? pm : null;
  if (body.moment != null && !mom) return { ok: true, sent: 0, why: 'el momento ya no coincide con la sala' };
  if (!test && !mom && (!now || !now.title || room.screen !== 'player')) return { ok: true, sent: 0, why: 'no se está reproduciendo nada' };
  const players = (await fsList('/rooms/' + sala + '/players')).filter(p => !test || p.id === body.pid);
  const t = Date.now(), out = { ok: true, sent: 0, away: 0, gone: 0, failed: 0, test };
  const where = room.tvName && room.tvName !== 'Sala' ? 'en ' + room.tvName : 'en tu TV';
  for (const p of players) {
    const sub = p.push;
    if (!sub || !sub.endpoint || !sub.keys) continue;
    if (!test && t - (p.seen || 0) < AWAY_MS) { out.away++; continue; }   // tiene el control abierto: ya lo está viendo
    const link = (sub.url || 'https://angieescobedoj.github.io/que-vemos/companion/') + '?sala=' + sala + '&from=push';
    const msg = mom ? { title: String(mom.title).slice(0, 120), body: String(mom.body || '').slice(0, 200) + ' · Toca para verlo', url: link + '&m=' + encodeURIComponent(mom.k || ''), tag: 'tv-mom-' + sala, image: (now && now.image) || '' } : test ? { title: '🔔 Así te avisaremos', body: 'Cuando alguien empiece a ver algo ' + where + ' te llegará un aviso como este.', url: link, tag: 'tv-test-' + sala } : { title: 'Estás viendo «' + now.title + '» ' + where, body: (now.subtitle ? now.subtitle + ' · ' : '') + 'Toca para abrir el control', url: link, tag: 'tv-now-' + sala, image: now.image || '' };
    try {
      const r = await webPush(sub, JSON.stringify(msg), env.VAPID_PRIVATE);
      if (r.status === 404 || r.status === 410) { out.gone++; await fsPatch('/rooms/' + sala + '/players/' + p.id, { push: null }); }
      else if (r.status >= 200 && r.status < 300) out.sent++;
      else { out.failed++; out.last = r.status + ' ' + (await r.text()).slice(0, 160); }
    } catch (e) { out.failed++; out.last = String(e && e.message || e).slice(0, 160); }
  }
  if (env.NATIVE_HOOK && !test) { try { await fetch(env.NATIVE_HOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: mom ? 'tv-moment' : 'tv-now', sala, tvName: room.tvName || 'Sala', now, moment: mom || null }) }); out.hook = true; } catch (e) { out.hook = false; } }
  return out;
}

/* ---------- diagnóstico: GET /push/status?sala=ABCD (no muestra llaves ni suscripciones) ---------- */
async function status(url, env) {
  const sala = String(url.searchParams.get('sala') || '').toUpperCase();
  const out = { worker: 'v8.09', secretoVAPID: !!env.VAPID_PRIVATE, secretoTMDB: !!env.TMDB_KEY, avisoNativo: !!env.NATIVE_HOOK };
  if (!/^[A-Z0-9]{3,8}$/.test(sala)) return out;
  const room = await fsGet('/rooms/' + sala);
  out.sala = sala; out.existe = !!room;
  if (!room) return out;
  out.pantalla = room.screen; out.reproduciendo = room.now && room.now.title ? room.now.title : null;
  const t = Date.now();
  out.celulares = (await fsList('/rooms/' + sala + '/players')).map(p => ({ nombre: p.name || '', avisosActivados: !!(p.push && p.push.endpoint),
    controlCerradoHace: p.seen ? Math.round((t - p.seen) / 1000) + ' s' : '—', recibiriaAviso: !!(p.push && p.push.endpoint) && t - (p.seen || 0) >= AWAY_MS }));
  return out;
}

/* ---------- Firestore REST (lectura de la sala y de los celulares) ---------- */
function dec(v) {
  if (!v) return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) return decF(v.mapValue.fields || {});
  return null;
}
function decF(f) { const o = {}; for (const k in f) o[k] = dec(f[k]); return o; }
async function fsGet(path) {
  const r = await fetch(FS + path + '?key=' + FS_KEY); if (!r.ok) return null;
  const d = await r.json(); return decF(d.fields || {});
}
async function fsList(path) {
  const r = await fetch(FS + path + '?pageSize=200&key=' + FS_KEY); if (!r.ok) return [];
  const d = await r.json();
  return (d.documents || []).map(x => { const o = decF(x.fields || {}); o.id = x.name.substring(x.name.lastIndexOf('/') + 1); return o; });
}
async function fsPatch(path, patch) {
  const fields = {}, mask = [];
  for (const k in patch) { mask.push('updateMask.fieldPaths=' + encodeURIComponent(k)); fields[k] = patch[k] === null ? { nullValue: null } : { stringValue: String(patch[k]) }; }
  await fetch(FS + path + '?key=' + FS_KEY + '&' + mask.join('&'), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
}

/* ---------- Web Push: VAPID (RFC 8292) + cifrado aes128gcm (RFC 8291), solo con WebCrypto ---------- */
const enc = new TextEncoder();
function b64u(buf) { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64u(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - s.length % 4) % 4); const b = atob(s), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
function cat(...parts) { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; }
async function hkdf(salt, ikm, info, bytes) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
}
async function vapidAuth(endpoint, privateD) {
  const pub = unb64u(VAPID_PUBLIC);
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: privateD, x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + claims));
  return 'vapid t=' + head + '.' + claims + '.' + b64u(sig) + ', k=' + VAPID_PUBLIC;
}
async function encrypt(sub, text) {
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, cat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);   // 4096
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
async function webPush(sub, text, privateD) {
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: { 'Authorization': await vapidAuth(sub.endpoint, privateD), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'TTL': '600', 'Urgency': 'high' },
    body: await encrypt(sub, text)
  });
}

