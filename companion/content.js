/* Companion · contenido simulado (compartido por TV y celular). ES5.
   Todo es ficticio: equipos, series, actores, canciones y productos son inventados para la demo. */
(function (CP) {
  'use strict';

  /* v7.82 · mismo contenido de siempre, con los nombres de Cruz Azul y León (los equipos del video) */
  var MATCH = {
    id: 'match', kind: 'live', title: 'Cruz Azul vs. León', sub: 'Liga de la Ciudad · Jornada 12', tag: 'En vivo',
    home: { name: 'Cruz Azul', short: 'CAZ', color: '#2F6FE0' },
    away: { name: 'León', short: 'LEO', color: '#0B8A4A' },
    score: [1, 0], startMinute: 12,
    /* v7.80 · video de la transmisión (sin el marcador de la TV); el gol cae justo al 27' del reloj (22.5 s) */
    video: { src: 'video/partido.mp4?v=1', len: 95.5, loopFrom: 75 },
    lineups: {
      home: [['1', 'A. Gudiño', 'POR'], ['4', 'W. Ditta', 'DEF'], ['5', 'G. Piovi', 'DEF'], ['3', 'J. Orozco', 'DEF'], ['2', 'J. Márquez', 'DEF'],
             ['8', 'E. Lira', 'MED'], ['6', 'C. Rodríguez', 'MED'], ['10', 'A. Montaño', 'MED'], ['7', 'R. Rotondi', 'DEL'], ['9', 'C. Ebere', 'DEL'], ['21', 'G. Fernández', 'DEL']],
      away: [['12', 'O. García', 'POR'], ['3', 'J. Guevara', 'DEF'], ['4', 'J. Romaña', 'DEF'], ['5', 'P. Bellón', 'DEF'], ['2', 'E. Guerra', 'DEF'],
             ['8', 'J. Rodríguez', 'MED'], ['6', 'L. Valadez', 'MED'], ['10', 'D. Arcila', 'MED'], ['7', 'J. Lara', 'DEL'], ['9', 'J. Alvarado', 'DEL'], ['11', 'D. Cambindo', 'DEL']]
    },
    stats: [['Posesión', 56, 44, '%'], ['Tiros', 7, 3, ''], ['Tiros a gol', 3, 1, ''], ['Faltas', 6, 9, '']],
    facts: ['Cruz Azul no pierde en casa desde hace 8 partidos.', 'G. Fernández lleva 4 goles en el torneo.', 'Es el clásico número 41 entre ambos equipos.'],
    /* v7.35 · antes del partido: historial, tabla y lesionados */
    h2h: { record: [18, 11, 12], last: [['León 1 – 2 Cruz Azul', 'Jornada 5 · 2026'], ['Cruz Azul 0 – 0 León', 'Final · 2025'], ['León 3 – 1 Cruz Azul', 'Jornada 14 · 2025'], ['Cruz Azul 2 – 1 León', 'Jornada 3 · 2025'], ['León 0 – 2 Cruz Azul', 'Cuartos · 2024']] },
    table: [['Águilas', 11, 25, 12], ['Pumas', 11, 23, 9], ['Cruz Azul', 11, 22, 8], ['Venados', 11, 19, 4], ['León', 11, 18, 3], ['Lobos', 11, 15, 0], ['Coyotes', 11, 12, -4], ['Jaguares', 11, 10, -7]],
    injuries: [['home', 'R. Ortega', 'DEL', 'Desgarre en el muslo', 'Vuelve en 3 semanas'], ['home', 'S. Luna', 'DEF', 'Esguince de tobillo', 'Duda para la jornada 13'],
               ['away', 'M. Fuentes', 'MED', 'Lesión de rodilla', 'Fuera el resto del torneo'], ['away', 'E. Vidal', 'POR', 'Conmoción', 'Protocolo · vuelve la próxima semana']],
    /* v7.35 · jugada clave (gol) y medio tiempo */
    goal: { min: 27, team: 'home', scorer: 'G. Fernández', num: '21', pos: 'Delantero', assist: 'R. Rotondi', nth: 5, line: 'Su 5.º gol del torneo',
      season: [['Goles', 5], ['Asistencias', 3], ['Tiros a gol', 14]],
      desc: 'Pase filtrado de Rotondi por la derecha, Fernández controla dentro del área y define cruzado al segundo poste.',
      /* posiciones en vivo: [equipo, pts antes, pts ahora] — Cruz Azul gana y pasa del 3.º al 2.º; León cae del 5.º al 6.º */
      tableLive: [['Águilas', 25, 25], ['Cruz Azul', 22, 25], ['Pumas', 23, 23], ['Venados', 19, 19], ['Lobos', 15, 15], ['León', 18, 18]] },
    halftime: {
      stats: [['Posesión', 58, 42, '%'], ['Tiros', 9, 4, ''], ['Tiros a gol', 5, 1, ''], ['Tiros de esquina', 4, 2, ''], ['Faltas', 7, 10, ''], ['Pases completos', 212, 151, '']],
      heat: { home: [[62, 30, 1], [70, 55, .8], [50, 45, .7], [78, 70, .6], [40, 25, .5]], away: [[30, 50, 1], [22, 30, .8], [38, 70, .7], [15, 50, .6], [45, 40, .4]] },
      plays: [['27\'', 'Gol de G. Fernández', 'Definición cruzada tras pase de Rotondi'], ['33\'', 'Atajadón de A. Gudiño', 'Mano firme ante el remate de J. Alvarado'], ['41\'', 'Al poste', 'Disparo de C. Ebere desde fuera del área']],
      poll: [['G. Fernández', 'Cruz Azul · 21', 46], ['A. Gudiño', 'Cruz Azul · 1', 21], ['R. Rotondi', 'Cruz Azul · 7', 19], ['D. Arcila', 'León · 10', 14]],
      sponsors: [['🍕', 'Pizzería La Cancha', '2x1 en pizzas grandes durante el partido', 'Pedir ahora', '#E2552B'], ['🥤', 'Bebidas Brisa', 'Six pack con 20% de descuento · solo en el medio tiempo', 'Ver promo', '#1F8FD6'], ['👟', 'Deportes Meta', 'Jersey oficial de Cruz Azul con envío gratis', 'Comprar', '#2E7D49']]
    }
  };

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

  /* Película real: Los Pecadores (Sinners, 2025). Las imágenes salen del catálogo de TMDB en tiempo real.
     Elenco, lugares y canciones son los de la película; los productos son genéricos (sin marcas). */
  var SERIES = {
    id: 'series', kind: 'vod', title: 'Los Pecadores', sub: 'Película · 2025 · Ryan Coogler', tag: 'Película',
    tmdbQuery: 'Sinners', tmdbYear: 2025,
    duration: 40,   /* demo: 40 segundos para ver todas las interacciones del celular */
    video: 'video/pecadores.mp4?v=2',   /* escena «I Lied to You» (Warner Bros.), 40 s; Sammie empieza a cantar cerca del segundo 20 */
    /* v7.47 · a media película suena una canción (la de la escena del juke joint) y la ficha del celular la muestra en vivo */
    liveSong: { from: 16, to: 40, i: 1 },   /* v7.76 · en el video, Sammie empieza a cantar en el segundo 16 y sigue hasta el final */
    scenes: [
      { from: 0, to: 14, place: 'Clarksdale, Mississippi · 1932',
        cast: [['Smoke y Stack', 'Michael B. Jordan'], ['Pearline', 'Jayme Lawson']],
        song: { t: 'Pale, Pale Moon', a: 'Jayme Lawson' },
        products: [['Sombrero fedora de fieltro', '$899'], ['Traje de tres piezas', '$3,450']],
        art: ['#B07A4A', '#4A2A1A', '#140A06'] },
      { from: 14, to: 30, place: 'El juke joint, noche de apertura',
        cast: [['Sammie', 'Miles Caton'], ['Delta Slim', 'Delroy Lindo'], ['Annie', 'Wunmi Mosaku']],
        song: { t: 'I Lied to You', a: 'Miles Caton' },
        products: [['Guitarra acústica de acero', '$4,290'], ['Armónica en Do', '$399']],
        art: ['#C9873A', '#5A2A12', '#1A0A06'] },
      { from: 30, to: 40, place: 'Los visitantes de la noche',
        cast: [['Remmick', "Jack O'Connell"], ['Mary', 'Hailee Steinfeld'], ['Smoke y Stack', 'Michael B. Jordan']],
        song: { t: 'Rocky Road to Dublin', a: "Jack O'Connell y elenco" },
        products: [['Chamarra de cuero café', '$2,199'], ['Botas de trabajo', '$1,599']],
        art: ['#5A6A8A', '#1A2238', '#06080E'] }
    ]
  };


  var GAME = { id: 'game', kind: 'game', title: 'Atrapa estrellas', sub: 'Juego · 1 a 4 jugadores con tu celular', tag: 'Juego', seconds: 45 };

  var SHIP = { id: 'ship', kind: 'game', title: 'Nave espacial', sub: 'Juego · tu celular se vuelve control clásico', tag: 'Juego', seconds: 60 };

  /* Corto real con licencia abierta: Big Buck Bunny © Blender Foundation | bigbuckbunny.org · CC BY 3.0.
     Se usa un fragmento de 60 s con un corte a comerciales; durante el corte el celular muestra datos curiosos. */
  /* Recetas (no es canal: es un contenido de "Para ti"). La TV reproduce la receta paso a paso y al celular le llega
     la lista de ingredientes para comprarlos en un supermercado de Shop Totalplay sin pausar la TV. Supermercados ficticios. */
  /* Fotos reales con licencia libre de Unsplash (se cargan desde images.unsplash.com; si no cargan queda el degradado):
     receta: Jason Briscoe · unsplash.com/photos/GrdJp16CPk8 — partido: Eduard Delputte · unsplash.com/photos/65yjpk2HSlA */
  var PHOTOS = {
    recipe: 'https://images.unsplash.com/photo-1556911073-a517e752729c?fm=jpg&q=70&fit=crop&w=',
    match: 'https://images.unsplash.com/photo-1762013315117-1c8005ad2b41?fm=jpg&q=70&fit=crop&w='
  };
  var RECIPE = { id: 'recipe', kind: 'recipe', title: 'Recetas para ti', dish: 'Enchiladas verdes', sub: 'Hoy: enchiladas verdes', tag: 'Cocina en casa', dur: 150, sendAt: 1, portions: '4 personas', time: '25 min', level: 'Fácil',
    steps: [
      { t: 'Cuece los tomates y el chile', d: 'Hierve el tomate verde y los chiles serranos unos 10 minutos.', ic: '🍅' },
      { t: 'Licúa la salsa', d: 'Licúa con cebolla, ajo, cilantro y un poco del agua de cocción.', ic: '🥣' },
      { t: 'Sazona la salsa', d: 'Fríela 5 minutos en una cacerola con un poco de aceite y sal.', ic: '🍲' },
      { t: 'Calienta las tortillas', d: 'Pásalas por aceite caliente para que no se rompan al enrollar.', ic: '🔥' },
      { t: 'Rellena y enrolla', d: 'Rellena con queso fresco desmoronado y báñalas con la salsa.', ic: '🧀' },
      { t: 'Sirve', d: 'Decora con crema, cebolla en aros y cilantro. ¡Buen provecho!', ic: '🍽️' }
    ],
    /* v7.52 · el programa se ve como un video de cocina: 12 tomas en orden (2 por paso), sin textos en pantalla.
       Fotos libres: Unsplash (Unsplash License) y el platillo final de Pixabay (Pixabay License). */
    shots: [
      'https://images.unsplash.com/photo-1786317205533-035605b303d5', 'https://images.unsplash.com/photo-1771013151504-10519ebdb8cd',
      'https://images.unsplash.com/photo-1567306181708-17c7a7457192', 'https://images.unsplash.com/photo-1512203864638-f6cbb3cca374',
      'https://images.unsplash.com/photo-1758524151953-d87150127c63', 'https://images.unsplash.com/photo-1750677637369-7fae4d9e361b',
      'https://images.unsplash.com/photo-1693193433392-da83457dff20', 'https://images.unsplash.com/photo-1621494547944-5ddbc84514b2',
      'https://images.unsplash.com/photo-1722239312666-84328fce4c6f', 'https://images.unsplash.com/photo-1512058533999-106ee01bf777',
      'https://images.unsplash.com/photo-1556911073-a517e752729c', 'https://cdn.pixabay.com/photo/2014/01/14/22/08/enchilada-245236_1280.jpg'
    ],
    ingredients: [
      { n: 'Tortillas de maíz', q: '1 kg', p: 28, ic: '🌽' },
      { n: 'Tomate verde', q: '1 kg', p: 32, ic: '🍅' },
      { n: 'Chile serrano', q: '250 g', p: 14, ic: '🌶️' },
      { n: 'Cebolla blanca', q: '2 piezas', p: 16, ic: '🧅' },
      { n: 'Ajo', q: '1 cabeza', p: 10, ic: '🧄' },
      { n: 'Cilantro', q: '1 manojo', p: 9, ic: '🌿' },
      { n: 'Queso fresco', q: '400 g', p: 68, ic: '🧀' },
      { n: 'Crema', q: '250 ml', p: 32, ic: '🥛' }
    ],
    stores: [
      { id: 'valle', n: 'Súper Del Valle', eta: '45 min', f: 1 },
      { id: 'express', n: 'Mercado Express', eta: '30 min', f: 1.08 },
      { id: 'ahorro', n: 'Súper Ahorro', eta: '1 h 30 min', f: 0.92 }
    ], ship: 29 };
  function recipeStep(pos) { return Math.max(0, Math.min(RECIPE.steps.length - 1, Math.floor(pos / (RECIPE.dur / RECIPE.steps.length)))); }

  var BUNNY = { id: 'bunny', kind: 'video', title: 'Big Buck Bunny', sub: 'Corto animado · 2008', tag: 'Seguir viendo', src: 'video/big-buck-bunny.mp4?v=2',
    poster: 'video/bbb-poster.jpg', dur: 60, credit: '© Blender Foundation · bigbuckbunny.org · CC BY 3.0' };

  /* v7.65 · Avengers: Doomsday · el video es el tráiler oficial (lo pasó el equipo); portada de TMDB o un cuadro del tráiler */
  var AVENGERS = { id: 'avengers', kind: 'video', title: 'Avengers: Doomsday', sub: 'Película · 2026', tag: 'Estreno', src: 'video/avengers.mp4?v=1',
    poster: 'video/avengers-poster.jpg', dur: 195, credit: 'Tráiler oficial · Marvel Studios', tmdbQuery: 'Avengers: Doomsday', tmdbYear: 2026 };

  var SWIPE = { id: 'swipe', kind: 'game', title: '¿Qué vemos?', sub: 'Match de películas · 2 o más', tag: 'Juego' };

  /* Canales en vivo (ficticios). Se llega a ellos con el control de la TV (arriba/abajo) o por voz, nunca con una lista en el celular.
     El canal 7 transmite el partido, así que el contenido "En vivo" del inicio es ese canal. */
  var CHANNELS = [
    { n: 2, name: 'Cine 2', show: 'Beetlejuice', tmdb: 4011, next: 'Función de medianoche', art: ['#C792C9', '#3A2160'] },   /* sin sugerencia al pausar */
    { n: 5, name: 'Familia 5', show: 'Mi pobre angelito', tmdb: 771, next: 'Caricaturas clásicas', art: ['#E5484D', '#4A1420'],
      offer: { kind: 'delivery', place: 'Pizzería Rayo', eta: 35,
        menu: [
          { id: 'queso', n: 'Pizza de queso', d: 'Grande · como la de Kevin', p: 199, ic: '🍕' },
          { id: 'pep', n: 'Pizza de pepperoni', d: 'Grande · 8 rebanadas', p: 229, ic: '🍕' },
          { id: 'veg', n: 'Pizza vegetariana', d: 'Grande · pimiento, champiñón y aceituna', p: 219, ic: '🥗' },
          { id: 'ref', n: 'Refresco 2 L', d: 'Bien frío', p: 45, ic: '🥤' }
        ] } },
    { n: 7, name: 'Clásicos 7', show: 'Volver al futuro', tmdb: 105, next: 'Concierto en vivo', art: ['#7CC7A8', '#174536'],
      offer: { kind: 'facts', facts: [
        'Eric Stoltz fue el primer Marty McFly: filmó varias semanas antes de que lo reemplazara Michael J. Fox.',
        'En los primeros borradores del guion, la máquina del tiempo era un refrigerador, no un DeLorean.',
        'Michael J. Fox grababa la serie Family Ties de día y la película de noche.',
        'El DeLorean tiene que llegar a 88 millas por hora (unos 141 km/h) para viajar en el tiempo.',
        'El condensador de flujo necesita 1.21 gigawatts para funcionar.',
        'Fue la película más taquillera de 1985 en Estados Unidos.'
      ] } },
    { n: 9, name: 'Estilo 9', show: 'El diablo viste a la moda', tmdb: 350, next: 'Desfile de temporada', art: ['#F0A6C8', '#5A2440'],
      offer: { kind: 'shop', who: 'Andy', products: [
        { n: 'Abrigo largo color camel', d: 'Tallas CH a G', p: 1899, ic: '🧥', c: ['#C8A27A', '#7A5A3A'] },
        { n: 'Botas altas negras', d: 'Piel sintética · del 23 al 27', p: 1499, ic: '👢', c: ['#3A3440', '#141018'] },
        { n: 'Bolso estructurado', d: 'Color vino', p: 1299, ic: '👜', c: ['#9A2A4A', '#4A1020'] }
      ] } }
  ];
  /* El partido ya no es canal: es un evento en vivo propio (con sus estadísticas en el celular). Al pausarlo sugiere la repetición en Anytime. */
  var MATCH_SRC = { n: 'match', name: 'En vivo', show: 'Cruz Azul vs. León', art: ['#2E7D49', '#123A22'],
    offer: { kind: 'anytime', title: 'Cruz Azul vs. León', min: 110, line: 'La repetición completa del partido' } };
  function offerSource(id) { return id === 'match' ? MATCH_SRC : channel(Number(id)); }
  function channel(n) { for (var i = 0; i < CHANNELS.length; i++) if (CHANNELS[i].n === n) return CHANNELS[i]; return null; }

  /* Apps de streaming instaladas en el decodificador. Abrirlas se simula (la API de Totalplay para lanzar apps está pendiente). */
  /* orden de "Mis apps" como en el Home de Totalplay (julio 2026), después de TV en vivo */
  var APPS = [
    { id: 'netflix', kind: 'app', title: 'Netflix', sub: 'App', tag: 'App', color: '#E50914' },
    { id: 'ondemand', kind: 'app', title: 'On Demand', sub: 'App', tag: 'App', color: '#6B2BD9' },
    { id: 'disney', kind: 'app', title: 'Disney+', sub: 'App', tag: 'App', color: '#113CCF' },
    { id: 'youtube', kind: 'app', title: 'YouTube', sub: 'App', tag: 'App', color: '#FF0033' },
    { id: 'prime', kind: 'app', title: 'Prime Video', sub: 'App', tag: 'App', color: '#1A98FF' },
    { id: 'max', kind: 'app', title: 'HBO Max', sub: 'App', tag: 'App', color: '#002BE7' },
    { id: 'appletv', kind: 'app', title: 'Apple TV+', sub: 'App', tag: 'App', color: '#1C1C1E' },
    { id: 'paramount', kind: 'app', title: 'Paramount+', sub: 'App', tag: 'App', color: '#0064FF' },
    { id: 'universal', kind: 'app', title: 'Universal+', sub: 'App', tag: 'App', color: '#2A2A2A' }
  ];
  var LIVE = { id: 'tv', kind: 'live', title: 'TV en vivo', sub: 'Canales 2 · 5 · 7 · 9', tag: 'Canales' };

  /* Catálogo simulado de películas para "Noche de películas" (mismo enfoque que el modo demo del juego ¿Qué vemos?):
     títulos inventados, portadas en degradado, cada una disponible en una de las apps del decodificador. */
  var GENRE_IDS = [35, 28, 18, 27, 10749, 878, 16, 53, 12, 10751, 99, 80];
  var GENRE_NAMES = { 35: 'Comedia', 28: 'Acción', 18: 'Drama', 27: 'Terror', 10749: 'Romance', 878: 'Ciencia ficción', 16: 'Animación', 53: 'Suspenso', 12: 'Aventura', 10751: 'Familia', 99: 'Documental', 80: 'Crimen' };
  var MOVIES = (function () {
    var T = ['La última función', 'El silencio del lago', 'Noches en Coyoacán', 'Lo que queda de octubre', 'El club de los martes', 'Sombras sobre Marte',
      'Un verano en Valparaíso', 'La casa de los espejos', 'Regreso a la montaña', 'Cartas para Elena', 'El secreto de Lucía', 'Fuego en la niebla',
      'Tres bodas y un perro', 'Código Tormenta', 'La herencia del faro', 'Pasillo 9', 'Amor a destiempo', 'Órbita cero',
      'Pequeño dragón azul', 'Doble filo', 'Expedición Amazonas', 'Mi familia en apuros', 'Planeta océano', 'El robo del siglo',
      'Vecinos de terror', 'La carrera final', 'Mientras dormías', 'Café para dos', 'Línea de fuego', 'El jardín de Nora',
      'Ciudad sin luz', 'La isla de los gatos', 'Profundo', 'Cuarenta y ocho horas', 'Tierra de gigantes', 'El último tren'];
    var apps = ['netflix', 'prime', 'youtube'], seed = 11, out = [];
    function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    for (var i = 0; i < 36; i++) {
      var h = Math.floor(rnd() * 360);
      out.push({ id: 'm' + i, title: T[i], year: 2008 + Math.floor(rnd() * 18),
        genres: [GENRE_IDS[i % 12], GENRE_IDS[(i * 5 + 3) % 12]], min: 88 + Math.floor(rnd() * 50), score: Math.round((6.2 + rnd() * 2.4) * 10) / 10,
        app: apps[(i + Math.floor(i / 12)) % 3], art: ['hsl(' + h + ',48%,48%)', 'hsl(' + ((h + 50) % 360) + ',45%,14%)', 'hsla(' + ((h + 180) % 360) + ',70%,75%,.45)'] });
    }
    return out;
  })();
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
    if (id === 'recipe') return RECIPE;
    if (id === 'ship') return SHIP;
    for (var i = 0; i < APPS.length; i++) if (APPS[i].id === id) return APPS[i];
    return null;
  }
  function all() { return [SERIES, BUNNY, RECIPE, AVENGERS, MATCH, LIVE].concat(APPS).concat([GAME, SHIP, SWIPE]); }

  CP.content = { MATCH: MATCH, matchClock: matchClock, SERIES: SERIES, GAME: GAME, SWIPE: SWIPE, SHIP: SHIP, offerSource: offerSource, BUNNY: BUNNY, AVENGERS: AVENGERS, RECIPE: RECIPE, PHOTOS: PHOTOS, recipeStep: recipeStep, MOVIES: MOVIES, recommend: recommend, movieById: movieById, GENRE_NAMES: GENRE_NAMES, CHANNELS: CHANNELS, channel: channel, APPS: APPS, LIVE: LIVE, sceneAt: sceneAt, fmt: fmt, byId: byId, all: all };
})(window.CP = window.CP || {});
