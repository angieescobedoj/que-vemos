# Companion · protocolo TV ↔ celulares

Contrato entre la **TV** (`companion/tv.html`, corre en la STB o en un navegador) y sus **clientes**: el control web (`companion/index.html`) y la app iOS de Totalplay. Todo pasa por **Firestore REST** (proyecto `peliculas-c5d08`). No hay WebSocket ni servidor propio.

- Versión actual del protocolo: **`proto: 1`** (campo en la sala).
- Regla de compatibilidad: los cambios que no rompen (campos nuevos, comandos nuevos) no suben `proto`. Si un cambio rompe algo, sube `proto` y el comportamiento anterior se mantiene al menos una versión más. Todo queda anotado en **Historial**, al final.

Base REST: `https://firestore.googleapis.com/v1/projects/peliculas-c5d08/databases/(default)/documents/`

---

## 1. Documentos

| Documento | Lo escribe | Contiene |
|---|---|---|
| `rooms/{SALA}` | Solo la TV (y el juego ¿Qué vemos?, ver `swipe`) | Estado de la TV y eventos para los celulares |
| `rooms/{SALA}/players/{id}` | Solo ese celular o cliente | Nombre, latido y sus comandos |

Cada lado escribe **solo su documento**, así nadie pisa a nadie.

`{SALA}` son 4 caracteres sin 0, O, 1 ni I (p. ej. `K7MQ`). Va en el QR: `.../companion/?sala=K7MQ`. La TV lo guarda en su navegador y lo reutiliza mientras la sala exista; no caduca.

---

## 2. La sala: `rooms/{SALA}` (escribe la TV)

La TV publica **cuando algo cambia** (con agrupamiento de 250 ms) y además un **latido cada 20 s** con `aliveAt`, `tvLat`, `off` y `tvName`. Los números de tiempo son **milisegundos epoch** (enteros, `integerValue`) con el reloj de la STB, no timestamps de Firestore.

### Identidad y estado general

| Campo | Tipo | Ejemplo | Cuándo cambia |
|---|---|---|---|
| `proto` | int | `1` | Versión del protocolo (ver arriba) |
| `kind` | string | `"companion"` | Fijo |
| `status`, `createdAt` | string, ms | `"companion"`, `1796…` | Al crear la sala |
| `tvName` | string | `"Sala"` | Nombre de la TV (`?tv=` en la URL de la TV) |
| `aliveAt` | ms | `1796337896957` | Cada 20 s y en cada publicación. **La TV está viva si `ahora − aliveAt < 60 s`** |
| `tvLat` | ms | `180` | Latencia promedio de la TV a Firestore |
| `off` | bool | `false` | TV en reposo (comando `power`) |
| `screen` | string | `"player"` | Pantalla: `boot`, `home`, `player`, `search`, `app`, `rent`, `game`, `ship`, `swipe` |
| `menu` | bool | `false` | Menú de la TV abierto |
| `dialog` | string | `""` | Diálogo abierto en la TV (vacío si no hay) |
| `query` | string | `"pizza"` | Texto de búsqueda (pantalla `search`) |
| `app` | string | `"netflix"` | App abierta (pantalla `app`) |
| `vol`, `muted` | int 0–100, bool | `30`, `false` | Volumen y silencio |

### Reproducción

| Campo | Tipo | Ejemplo | Notas |
|---|---|---|---|
| `content` | string | `"series"` | Qué hay en el reproductor: `live` (canal), `match`, `series` (Los Pecadores), `video` (ver `vid`), `recipe`, `movie` (rentada / Anytime) |
| `vid` | string | `"bunny"` | Con `content: "video"`: `bunny`, `avengers` o `friends` (episodio de serie) |
| `channel` | int | `5` | Canal sintonizado (2, 5, 7, 9) |
| `playing` | bool | `true` | |
| `pos`, `posAt` | s, ms | `12`, `1796…` | Posición. **Actual = `pos + (ahora − posAt)/1000` si `playing`** |
| `saved`, `vsaved` | s | `0` | Dónde se quedó Los Pecadores / Big Buck Bunny |
| `sceneIdx` | int | `1` | Escena actual de Los Pecadores (0–2) |
| `matchStart` | ms | `1796…` | Inicio del reloj del partido. Reloj: `CP.content.matchClock(ahora − matchStart)` (1 min = 1.5 s desde el 12', gol al 27', medio tiempo 40 s) |
| `recipeStep` | int | `2` | Paso actual de la receta (0–5) |
| `subs` | string | `"es"` | Películas (Los Pecadores, Big Buck Bunny, Avengers) · subtítulos descriptivos (CC) en la TV: `off`, `es`, `en` |
| `amode` | string | `"dialog"` | Películas · audio inteligente: `std` (Estándar), `dialog` (Diálogos claros, simulado), `night` (Modo noche: baja el volumen de la película al 60 %) |
| `alang` | string | `"es"` | Los Pecadores · idioma del audio: `es` (Español latino) o `en` (Inglés original, simulado: hay una sola pista) |
| `movie` | objeto o null | `{t, app, label, dur, art}` | Con `content: "movie"` |
| `game`, `ship` | objeto | `{state, endsAt, scores, colors}` | Juegos Atrapa estrellas (`game`) y Nave espacial (`ship`); `state`: `idle`, `running`, `paused`, `over` |
| `swipe` | objeto | `{code, seq, at}` | Lo escribe el juego ¿Qué vemos? al abrirse desde la Sala TV: sala del juego y latido (`at`, cada 15 s). Los celulares entran solos si `screen === "swipe"` y `ahora − at < 45 s` |

### `now` · lo que se está viendo, ya resuelto

Siempre existe mientras `screen === "player"` (y también en juegos y apps). `null` en inicio o en reposo.

```json
"now": {
  "title": "Los Pecadores",
  "subtitle": "Película · 2025 · Ryan Coogler",
  "image": "https://image.tmdb.org/t/p/w780/abc.jpg",
  "kind": "series",
  "id": "series",
  "playing": true,
  "pos": 12, "posAt": 1796338089478, "dur": 40,
  "live": false,
  "channel": null
}
```

| Campo | Notas |
|---|---|
| `kind` | `live`, `match`, `series`, `video`, `recipe`, `movie`, `game` (o `app`) |
| `id` | `series`, `match`, `recipe`, `bunny`, `avengers`, `friends`, `ch-5` (canal), `game` / `ship`, o para `movie` el id de la oferta de la que viene (`offer-anytime-match`) |
| `image` | URL https absoluta, 16:9. Puede venir vacía (p. ej. apps): usen su propio respaldo |
| `pos`, `posAt`, `dur` | Segundos / ms. En vivo: `dur: 0`, `live: true` |

### Eventos para los celulares

Cada evento trae un `seq` (ms). El cliente lo muestra **una sola vez**, cuando el `seq` cambia. Al conectarse, toma el `seq` actual como visto, para no repetir avisos viejos.

| Campo | Forma | Qué significa |
|---|---|---|
| `moment` | `{seq, phase, kind, id, ref}` | **Evento genérico (proto 1).** Ver sección 3 |
| `pushMsg` | `{seq, k, title, body}` | v8.36 · Texto del último momento para el aviso push (gol, medio tiempo, final, pausa, fin). La TV lo publica y luego llama al worker con `{sala, moment: seq}` |
| `mev` | `{k, seq}` | Partido: `k` = `pre` (empieza), `goal`, `ht` (medio tiempo), `fin` (final del partido) |
| `fin` | `{seq, id}` | Terminó un contenido: `id` = `series`, `bunny`, `avengers`, `friends`, `recipe` |
| `offer` | `{seq, ch}` o null | Al pausar un canal o el partido: sugerencia (`ch` = número de canal o `"match"`). Datos en `content.json` → `channels[].offer` / `matchSrc.offer` |
| `recipeSeq` | ms | La receta se mandó al celular (ingredientes y tiendas) |
| `songSeq` | ms | Heredado (ya no se usa) |
| `ack` | `{seq, player, t, ok}` | **Acuse (proto 1)**: la TV ejecutó el comando `seq` del jugador `player`. `ok: false` si falló. No se manda para `pad` ni `ship` (control de juegos, muchos por segundo) |

---

## 3. `moment` · eventos genéricos (proto 1)

Se publican **además** de `mev`, `fin`, `offer` y `recipeSeq` (que siguen igual).

```json
"moment": { "seq": 1796337986620, "phase": "key", "kind": "match", "id": "match", "ref": "goal-27" }
```

| `phase` | Cuándo | `ref` (bloque en `content.json`) |
|---|---|---|
| `start` | Empieza un contenido o un juego | `info-series`, `info-bunny`, `info-avengers`, `info-friends`, `match`, `recipe`, `ch-5`, `game`, `ship`, `offer-…` (películas rentadas / Anytime) |
| `during` | Algo pasa sin pausar | `song-scene-2` (empieza a sonar la canción en Los Pecadores, s 16), `song-friends-intro` (tema de Friends en la entrada, s 14), `recipe` (llega la receta al celular) |
| `key` | Jugada clave del partido | `goal-27`, `halftime` |
| `pause` | Pausa (no cerca del final) | Los Pecadores: `scene-1`…`scene-3`; videos: `info-…`; partido: `offer-anytime-match`; canales: `offer-delivery-5`, `offer-facts-7`, `offer-shop-9` (o `ch-2` sin oferta) |
| `end` | Terminó | `info-series`, `info-bunny`, `info-avengers`, `info-friends`, `recipe` |

Ejemplo de secuencia real (partido y luego Los Pecadores):
`start match/match` → `key match/goal-27` → `pause match/offer-anytime-match` → `key match/halftime` → `start series/info-series` → `during series/song-scene-2` → `end series/info-series`.

---

## 4. Los clientes: `rooms/{SALA}/players/{id}`

`{id}` lo inventa el cliente y lo reutiliza siempre (el control web lo guarda en el navegador).

```json
{ "name": "iPhone", "kind": "companion", "joinedAt": 1796…, "seen": 1796…, "cmds": [ {"t": "key", "k": "OK", "seq": 1796337896957} ] }
```

- **Alta**: PATCH con `name`, `kind: "companion"`, `joinedAt`, `seen`, `cmds: []`.
- **Latido**: PATCH `seen` cada **15 s**. La TV considera conectado a un cliente si `ahora − seen < 45 s`.
- **Comandos**: el cliente agrega cada comando a `cmds` (guarda **los últimos 10**) y hace PATCH de `cmds` y `seen`.
- **`seq`**: ms, **siempre creciente** por cliente (si dos comandos caen en el mismo ms, el segundo es +1). La TV ejecuta solo los `seq` mayores al último que procesó de ese cliente. Cuando ve a un cliente por primera vez, toma su último `seq` como ya visto y no ejecuta comandos viejos.
- La TV lee la lista de jugadores cada **0.6 s** (2 s si no hay nadie, 0.3 s en juegos). El control web lee la sala cada **0.9 s**.
- Un cliente llamado **`"App Totalplay"`** no cuenta como celular en la TV (no aparece en la lista ni en los juegos), pero sus comandos sí se ejecutan.
- **`push`** (opcional, v8.06): `{endpoint, keys: {p256dh, auth}, url}`, la suscripción Web Push del control web cuando la persona activa «Avisos de la TV». `url` es la dirección del control que se abre al tocar el aviso. `null` si los desactiva o si la suscripción ya no sirve.

### Avisos push (v8.06)

1. La TV empieza a reproducir algo (`moment` `start` con `screen: "player"`). Si 5 s después sigue lo mismo y algún cliente tiene `push`, hace `POST https://companion-tmdb.angieescobedoj.workers.dev/push/notify` con `{"sala": "ABCD"}`. Máximo uno cada 30 s y el mismo contenido una vez cada 10 min.
2. El worker lee la sala y sus clientes en Firestore. El texto sale de `now` (no de quien llama): «Estás viendo «título» en tu TV · subtítulo · Toca para abrir el control».
3. Lo manda (Web Push, VAPID) a cada cliente con `push` que **no** tiene el control abierto (`ahora − seen ≥ 30 s`). Si el servicio responde 404/410, borra su `push`.
4. Al tocar el aviso se abre `url?sala=ABCD&from=push`.
5. **App iOS**: si el secreto `NATIVE_HOOK` (una URL) existe en el worker, recibe el mismo evento `{event: "tv-now", sala, tvName, now}` para que su servidor mande la Live Activity o su notificación por APNs. Así hay un solo punto de detección para los dos.

---

## 5. Comandos (`cmds[]`)

Todos llevan `t` y `seq`. Con la TV en reposo (`off`) solo funcionan `power` y `key OK` (enciende).

| `t` | Parámetros | Efecto | Se ignora si… |
|---|---|---|---|
| `key` | `k`: `UP` `DOWN` `LEFT` `RIGHT` `OK` `BACK` `PLAY` `REW` `FF` | Tecla del control remoto | — |
| `pad` | `dir`: −1, 0, 1 | Mueve la canasta en Atrapa estrellas | no hay juego |
| `ship` | `dx`, `dy` (−1..1), `a` (disparo), `b` (escudo) | Control clásico en Nave espacial | no hay juego |
| `shipStart` | — | Empieza / pausa / reanuda Nave espacial | — |
| `game` | — | Empieza Atrapa estrellas | — |
| `home` | — | Va al inicio | — |
| `menu` | — | Abre o cierra el menú de la TV | — |
| `play` / `pause` | — | Reanuda / pausa | no hay reproductor, o ya está en ese estado |
| `toEnd` | — | Demo: adelanta al final (Los Pecadores, receta, videos) | otro contenido |
| `subs` | `v`: `off` `es` `en` | Subtítulos (CC) de la película en curso | valor desconocido |
| `amode` | `v`: `std` `dialog` `night` | Audio inteligente de la película en curso | valor desconocido |
| `alang` | `v`: `es` `en` | Idioma del audio de Los Pecadores | valor desconocido |
| `vol` | `v` (0–100) o `d` (±1) | Volumen | — |
| `mute` | `on` (bool, opcional) | Silencio (sin `on`, alterna) | — |
| `power` | `on` (bool, opcional) | Enciende o pone en reposo (sin `on`, alterna) | — |
| `chstep` | `d` (±1) | Canal arriba / abajo | en Los Pecadores |
| `channel` | `n` | Sintoniza el canal `n` | — |
| `app` | `id` | Abre una app (`netflix`, `prime`, `youtube`, `ondemand`…) | — |
| `open` | `id`, `from` (opcional: `"start"`) | Abre contenido: `series`, `bunny`, `avengers`, `friends`, `recipe`, `match`, `tv`, `game`, `ship`, `swipe`, o una app | id desconocido |
| `search` | `q` | Busca en la TV | — |
| `seekTo` | `p` (segundos) | Va a un segundo exacto del video o película en curso (barra de progreso del celular) | — |
| `offer` | `ch` (canal o `"match"`) | Abre la oferta en la TV (renta On Demand / Anytime) | canal sin oferta |
| `notice` | `text` | Muestra un aviso en la TV | — |
| `vote` | `who` | Aviso en la TV: votó por el jugador del primer tiempo | — |
| `peek` | `what` | Aviso en la TV: alguien está viendo `what` en su celular | — |
| `save` | `what` | Aviso en la TV: guardó una canción en su soundtrack | — |
| `product` | `what` | Aviso en la TV: abrió un producto en su celular | — |

---

## 6. Contenido: `companion/content.json`

**Fuente única** del contenido del prototipo. La TV y el control web lo cargan al arrancar (`content.js` lo lee y expone la misma API de siempre en `CP.content`). La app iOS puede leerlo directo:
`https://angieescobedoj.github.io/que-vemos/companion/content.json`

| Clave | Qué es |
|---|---|
| `match` | Partido (equipos, alineaciones, estadísticas, historial, tabla, lesionados, `goal` (`id: goal-27`), `halftime` (`id: halftime`), video) |
| `matchSrc` | Oferta al pausar el partido (`offer.id: offer-anytime-match`) |
| `series` | Los Pecadores: `scenes[]` (`scene-1`…`scene-3`, con elenco, canción y productos), `liveSong` (`song-scene-2`) |
| `movieInfo` | Ficha por película (`info-series`, `info-bunny`, `info-avengers`): sinopsis de respaldo, reparto, datos curiosos, soundtrack y recomendadas. `info-friends` es la ficha de un **episodio** (`kind: "episode"`, `tv: {id, season, episode}`): sinopsis, guion, invitados, datos curiosos y escenas del episodio, no de la serie |
| `recipe` | Receta: pasos, ingredientes, tiendas, fotos (`id: recipe`) |
| `channels` | Canales 2, 5, 7, 9 (`ch-2`…`ch-9`) y sus ofertas (`offer-delivery-5`, `offer-facts-7`, `offer-shop-9`) |
| `bunny`, `avengers` | Videos |
| `friends` | Episodio de serie (Friends T1 E2). `kind: "video"`; el video de la demo es solo el reloj (90 s sin imagen ni sonido) y la TV muestra fotos del episodio de TMDB por escena |
| `game`, `ship`, `swipe` | Juegos |
| `apps`, `live`, `photos`, `genreNames`, `movies` | Apps del decodificador, TV en vivo, fotos, catálogo de "Noche de películas" |

Reglas: JSON puro; **todo bloque al que apunte `moment.ref` tiene un `id` único** en el archivo. Para editar contenido se edita `content.json` (no `content.js`). Si un día no se puede descargar, la TV y el control usan la última copia buena guardada en el navegador.

---

## 7. Seguridad

- **Firebase**: la llave web de Firebase va en el código del cliente (es normal en Firebase); lo que protege son las **reglas de Firestore**, que hoy están **abiertas para el prototipo**: cualquiera con el código de sala puede escribir. Antes de usuarios reales: reglas + autenticación, y códigos más largos o con caducidad.
- **TMDB** (catálogo de películas): desde v7.90 el companion pide todo a un **proxy** (`https://companion-tmdb.angieescobedoj.workers.dev`, Cloudflare Worker; código en `functions/tmdb-worker/worker.js`). La llave vive ahí como secreto `TMDB_KEY` y **ya no está en el código del companion**. El proxy solo acepta GET a `/search/movie`, `/movie/{id}`, `/movie/{id}/images`, `/tv/{id}`, `/tv/{id}/images`, `/tv/{id}/season/{n}`, `/tv/{id}/season/{n}/episode/{n}` (+ `/images`) y `/watch/providers/{movie|tv}`; los parámetros son los mismos que en TMDB, sin `api_key`. Todas las URLs se arman en `companion/tmdb.js` (`CP.tmdb(path, query)`).
  - Queda pendiente: el juego de matches (`index.html` de la raíz y `src/services/catalog.js`) todavía usa la llave directa, y la llave sigue en el historial del repo. Antes de **rotarla** en TMDB hay que pasar también el juego al proxy; si no, el juego deja de cargar películas.
  - Alternativa preparada (no desplegada): `functions/tmdb-proxy`, la misma idea como Cloud Function de Firebase.

---

## Historial

| Versión | Fecha | Cambios |
|---|---|---|
| — (v8.06) | 9 dic 2026 | Avisos push: campo opcional `push` en los clientes, `POST /push/notify` en el worker y `NATIVE_HOOK` opcional para la app iOS. Nada cambió de forma. |
| — (v8.04) | 9 dic 2026 | Nuevo contenido `friends` (episodio de serie): `now.kind` = `video`, `now.id` = `friends`, título del episodio y subtítulo `Friends · T1 E2`. Momentos `info-friends` y `song-friends-intro`. El proxy acepta también las rutas `/tv/…`. Campos nuevos, nada cambió de forma. |
| — (v7.90) | 3 dic 2026 | El companion pide el catálogo de TMDB por el proxy de Cloudflare; la llave salió del código del companion. Sin cambios en el protocolo. |
| proto 1 (v7.89) | 3 dic 2026 | Nuevo: `proto`, `now` completo (`kind`, `id`, `posAt`, `live`, `channel`, y siempre presente en `player`), `moment`, `ack`. Contenido movido a `content.json` (misma API en `CP.content`; la ficha de películas pasó de `phone.js` a `movieInfo`, con el id de TMDB en `tmdbId`). Llave de TMDB centralizada en `tmdb.js` y proxy preparado. Nada de lo anterior cambió de forma ni de significado. |
