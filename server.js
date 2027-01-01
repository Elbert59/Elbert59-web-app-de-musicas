'use strict';
/*
 * Web App de Músicas — servidor Node sem dependências.
 * - Serve a interface (public/)
 * - Busca de catálogo: Deezer + iTunes (APIs públicas, sem chave)
 * - Extensões Myspoti: registro com confirmação, execução isolada
 *   em processo filho (lib/runner.js), só hosts declarados, sem cookies.
 * - Resolução sequencial: Elbert — Fonte Completa (extensão própria,
 *   JioSaavn + YouTube, pacote local em extensions/) como fonte
 *   principal; Melzo — JioSaavn, Melzo — Spotify Pro, Melzo Upgrade e
 *   YouTube Music Download Helper como reserva. Sem SoundCloud,
 *   sem prévia.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { unzip } = require('./lib/zip');
const { createSpotifyAuth } = require('./lib/spotify');
const { fetchPublicProfile } = require('./lib/public-profile');
const { evaluateCandidate, buildSearchPlan, stripFeatured, featuredArtists,
  baseAlbum } = require('./lib/match');
const { SlidingWindowLimiter, rateLimitMessage } = require('./lib/rate-limit');
const { ResolveCache } = require('./lib/resolve-cache');

// Janela de pedidos por fonte: esperar um pouco antes de chamar a
// extensão de novo evita bloqueio e o falso "não encontrou".
const sourceLimiter = new SlidingWindowLimiter({
  limit: Number(process.env.SOURCE_RATE_LIMIT_PER_MINUTE || 45),
  windowMs: 60000,
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const VERSION = require('./package.json').version;
const EXT_TIMEOUT = Number(process.env.EXTENSION_TIMEOUT_MS || 12000);
// Velocidade (3.6.1): resolver ou errar em menos de 20s.
// Orçamento total 16s; fonte principal com teto curto de 12s e uma
// tentativa só (ela já busca em paralelo por dentro); reservas só
// entram se a principal falhar rápido, cada uma com uma tentativa
// curta dentro do que sobrou. Antes: 200s no total, principal 80s
// e pedidos de até 31s com retry — APT. levou 86s no Render.
const RESOLVE_BUDGET_MS = Number(process.env.RESOLVE_BUDGET_MS || 16000);
const ELBERT_TIMEOUT_MS = Number(process.env.ELBERT_TIMEOUT_MS || 12000);
const ELBERT_BUDGET_MS = Number(process.env.ELBERT_BUDGET_MS || 12000);
const FIRST_REQUEST_TIMEOUT_MS = Number(process.env.FIRST_REQUEST_TIMEOUT_MS || 4000);
const JIOSAAVN_BUDGET_MS = Number(process.env.JIOSAAVN_BUDGET_MS || 4000);
const SPOTIFY_PRO_TIMEOUT_MS = Number(process.env.SPOTIFY_PRO_TIMEOUT_MS || 5000);
const SPOTIFY_PRO_BUDGET_MS = Number(process.env.SPOTIFY_PRO_BUDGET_MS || 5000);
const MELZO_UPGRADE_TIMEOUT_MS = Number(process.env.MELZO_UPGRADE_TIMEOUT_MS || 4000);
const MELZO_UPGRADE_BUDGET_MS = Number(process.env.MELZO_UPGRADE_BUDGET_MS || 4000);
const YTM_HELPER_TIMEOUT_MS = Number(process.env.YTM_HELPER_TIMEOUT_MS || 5000);
const YTM_HELPER_BUDGET_MS = Number(process.env.YTM_HELPER_BUDGET_MS || 5000);
// Principal que consumiu mais que isto e falhou não chama reserva:
// o erro sai logo em vez de empilhar mais espera.
const RESERVE_ONLY_IF_FAST_MS = Number(process.env.RESERVE_ONLY_IF_FAST_MS || 9000);
// Acerto 10min / falha 30s, tamanho limitado (lib/resolve-cache.js).
const resolveCache = new ResolveCache({
  maxEntries: Number(process.env.RESOLVE_CACHE_MAX || 64),
});
// Preferências de reprodução vindas do aparelho, saneadas aqui:
// qualidade 320/160/96 (economia de dados força 96) e modo rigoroso.
function playbackPrefs(track) {
  const raw = (track && track.prefs) || {};
  let qualityKbps = [320, 160, 96].includes(Number(raw.qualityKbps))
    ? Number(raw.qualityKbps) : 320;
  const dataSaver = raw.dataSaver === true;
  if (dataSaver) qualityKbps = 96;
  return { qualityKbps, dataSaver, strict: raw.strict !== false };
}
const PREINSTALL_EXTENSIONS = !/^(0|false|off|nao|não)$/i.test(String(process.env.PREINSTALL_EXTENSIONS || '1').trim());
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const EXT_DIR = path.join(DATA, 'extensions');
fs.mkdirSync(EXT_DIR, { recursive: true });

const RECOMMENDED = [
  // Áudio — fonte principal própria (pacote local do projeto)
  { slug: 'elbert-fonte-completa', name: 'Elbert — Fonte Completa', category: 'Áudio',
    blurb: 'Extensão própria do Elbert: JioSaavn + YouTube Music numa fonte só, casamento rigoroso, qualidade escolhível e diagnóstico claro. Pré-instalada do pacote local.',
    repo: '', local: true },
  // Áudio — fontes de música completa
  { slug: 'aster', name: 'Aster', category: 'Áudio', blurb: 'NetEase e Qobuz, FLAC hi-res quando houver, letras sincronizadas.', repo: 'https://github.com/1llusionxD28/hi-res-lossless' },
  { slug: 'ima-flow', name: 'Ima-Flow', category: 'Áudio', blurb: 'FLAC lossless e AAC 320k verificados, em paralelo e sem espera.', repo: 'https://github.com/hunter-pkg/ima-flow' },
  { slug: 'qbz-api', name: 'Qbz API', category: 'Áudio', blurb: 'Streaming, downloads e letras do Qobuz pela sua própria API.', repo: 'https://github.com/itenai/qbz-api' },
  { slug: 'soundcloud', name: 'SoundCloud', category: 'Áudio', blurb: 'Áudio completo do SoundCloud quando há casamento próximo.', repo: 'https://github.com/y1ad/myspoti-soundcloud' },
  { slug: 'scadify-soundcloud', name: 'Scadify SoundCloud', category: 'Áudio', blurb: 'Outra fonte SoundCloud, com busca, reprodução e downloads.', repo: 'https://github.com/TScadden/scadify-soundcloud' },
  { slug: 'melzo-spotify-pro', name: 'Melzo — Spotify Pro', category: 'Áudio', blurb: 'Áudio completo do YouTube Music casando título, artista e duração.', repo: 'https://github.com/prakha194/Melzo-Extension' },
  { slug: 'melzo-upgrade', name: 'Melzo Upgrade', category: 'Áudio', blurb: 'Versão atualizada do Melzo: áudio e downloads do YouTube Music.', repo: 'https://github.com/prakha194/melzo--upgrade' },
  { slug: 'melzo-jiosaavn', name: 'Melzo — JioSaavn', category: 'Áudio', blurb: 'Toca e baixa pelo JioSaavn, AAC até 320 kbps.', repo: 'https://github.com/prakha194/Melzo-JioSaavn-Extension' },
  { slug: 'eclipse-flac-bridge', name: 'Eclipse FLAC Bridge', category: 'Áudio', blurb: 'FLAC pela sua conta Eclipse autorizada (precisa configurar o add-on).', repo: 'https://github.com/LvClFER/eclipse-flac-bridge-myspoti' },
  { slug: 'stream-bridge', name: 'Stream Bridge', category: 'Áudio', blurb: 'Ponte para até cinco add-ons Eclipse configurados nas opções dela.', repo: 'https://github.com/frasersimpson126/Stream-Bridge' },
  { slug: 'nullbeat', name: 'NullBeat', category: 'Áudio', blurb: 'Toca e baixa pelo seu add-on NullBeat do Eclipse.', repo: 'https://github.com/frasersimpson126/nullbeat' },
  { slug: 'youtube-music-download-helper', name: 'YouTube Music Download Helper', category: 'Áudio', blurb: 'Master oficial AAC do YouTube Music, casamento rigoroso; também toca pelo arquivo completo.', repo: 'https://github.com/y-exe/orpheon-youtube-music' },
  { slug: 'myspoti-lite', name: 'Myspoti Lite', category: 'Áudio', blurb: 'Áudio pequeno primeiro, downloads leves e medidor de dados.', repo: 'https://github.com/emanueltonda188-byte/myspoti-lite' },
  // Letra
  { slug: 'romanizer', name: 'Romanizer', category: 'Letra', blurb: 'Romaniza letras em japonês, coreano e cirílico, offline.', repo: 'https://github.com/Illumye/myspoti-romanizer' },
  // Descoberta
  { slug: 'fresh-home', name: 'Fresh Home', category: 'Descoberta', blurb: 'Lançamentos dos seus artistas, rádio, paradas do país e playlists de clima.', repo: 'https://github.com/VanshBhardwaj24/orpheon-fresh-home' },
  { slug: 'dj-mode', name: 'DJ Mode', category: 'Descoberta', blurb: 'Sugere as próximas músicas no mesmo BPM e comenta o que toca.', repo: 'https://github.com/y1ad/myspoti-dj-mode' },
  // Experiência
  { slug: 'never-play', name: 'Never Play', category: 'Experiência', blurb: 'Pula músicas, artistas, álbuns e palavras que você nunca quer ouvir.', repo: 'https://github.com/VanshBhardwaj24/orpheon-never-play' },
];
// Em hospedagem com disco temporário, data/extensions some a cada
// deploy/reinício. As fontes voltam sozinhas e entram na resolução,
// nesta ordem: Elbert — Fonte Completa (pacote local, sem rede),
// Melzo — JioSaavn, Melzo — Spotify Pro, Melzo Upgrade e YouTube
// Music Download Helper. Sequenciais, sem corrida e com teto por
// fonte. As outras continuam na loja para instalação manual, mas
// não são pré-instaladas nem entram na resolução. Sem SoundCloud:
// se nenhuma resolver a música inteira, o erro é mostrado.
const PREINSTALLED_SLUGS = ['elbert-fonte-completa', 'melzo-jiosaavn',
  'melzo-spotify-pro', 'melzo-upgrade', 'youtube-music-download-helper'];
// Pacote local da extensão própria: pré-instala sem rede, direto dos
// arquivos versionados no projeto (extensions/elbert-fonte-completa/).
const LOCAL_EXTENSION_DIR = path.join(ROOT, 'extensions', 'elbert-fonte-completa');
function loadLocalExtension() {
  const manifest = JSON.parse(fs.readFileSync(
    path.join(LOCAL_EXTENSION_DIR, 'manifest.json'), 'utf8'));
  const main = fs.readFileSync(path.join(LOCAL_EXTENSION_DIR, 'main.js'), 'utf8');
  if (!manifest || !main || main.length < 10)
    throw new Error('pacote local da Elbert — Fonte Completa incompleto');
  return { manifest, main };
}
const ACTIVE_SOURCE_SLUGS = PREINSTALLED_SLUGS;
function activeSourceSlug(ext) {
  if (!ext) return null;
  if (ACTIVE_SOURCE_SLUGS.includes(ext.sourceSlug)) return ext.sourceSlug;
  const name = ext.name || ''; const id = ext.id || '';
  if (/fonte completa/i.test(name) || /fonte-completa/i.test(id))
    return 'elbert-fonte-completa';
  if (/jiosaavn/i.test(name) || /jiosaavn/i.test(id)) return 'melzo-jiosaavn';
  if (/youtube music download helper/i.test(name) || /yexe\.myspoti\.youtubemusic$/i.test(id))
    return 'youtube-music-download-helper';
  if (/melzo upgrade/i.test(name) || /melzo\.upgrade$/i.test(id)) return 'melzo-upgrade';
  if (/spotify\s*pro/i.test(name) || /melzo\.stream$/i.test(id)) return 'melzo-spotify-pro';
  return null;
}
function isActiveSourceExtension(ext) { return !!activeSourceSlug(ext); }

// ---------- utilidades ----------
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https:; worker-src 'self'; frame-ancestors 'self'",
};
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(body);
}
function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) reject(new Error('Corpo muito grande')); else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { return JSON.parse((await readBody(req)).toString('utf8') || '{}'); }
const spotifyAuth = createSpotifyAuth({ sendJson, securityHeaders: SECURITY_HEADERS });
function sameOrigin(req) {
  const origin = req.headers.origin || req.headers.referer;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
async function fetchJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'WebAppDeMusicas/1.0' }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\s*\(feat\..*?\)|\s*\[.*?\]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// ---------- catálogo ----------
function itunesTrack(d) {
  return { id: 'itunes:' + d.trackId, kind: 'track', title: d.trackName, artist: d.artistName,
    artistId: d.artistId ? 'itunes-artist:' + d.artistId : null,
    album: d.collectionName, albumId: d.collectionId ? 'itunes-album:' + d.collectionId : null,
    cover: (d.artworkUrl100 || '').replace('100x100', '600x600'),
    durationSeconds: d.trackTimeMillis ? Math.round(d.trackTimeMillis / 1000) : null, isrc: d.isrc || null,
    year: d.releaseDate ? d.releaseDate.slice(0, 4) : null, source: 'Apple Music' };
}
async function searchCatalog(q) {
  const enc = encodeURIComponent(q);
  const [deezer, itunes, dzArtist, dzAlbum, dzPlaylist, itArtist, itAlbum] = await Promise.allSettled([
    fetchJson('https://api.deezer.com/search?q=' + enc + '&limit=100'),
    fetchJson('https://itunes.apple.com/search?term=' + enc + '&media=music&entity=song&limit=100&country=BR'),
    fetchJson('https://api.deezer.com/search/artist?q=' + enc + '&limit=20'),
    fetchJson('https://api.deezer.com/search/album?q=' + enc + '&limit=30'),
    fetchJson('https://api.deezer.com/search/playlist?q=' + enc + '&limit=20'),
    fetchJson('https://itunes.apple.com/search?term=' + enc + '&media=music&entity=musicArtist&limit=20&country=BR'),
    fetchJson('https://itunes.apple.com/search?term=' + enc + '&media=music&entity=album&limit=30&country=BR'),
  ]);
  const tracks = []; const seen = new Set();
  const push = (t) => {
    const key = norm(t.title) + '|' + norm(t.artist);
    if (!t.title || seen.has(key)) return;
    seen.add(key); tracks.push(t);
  };
  if (itunes.status === 'fulfilled') for (const d of itunes.value.results || []) push(itunesTrack(d));
  if (deezer.status === 'fulfilled') for (const d of deezer.value.data || []) push({
    id: 'deezer:' + d.id, kind: 'track', title: d.title, artist: d.artist && d.artist.name,
    artistId: d.artist ? 'deezer-artist:' + d.artist.id : null,
    album: d.album && d.album.title, albumId: d.album ? 'deezer-album:' + d.album.id : null,
    cover: d.album && (d.album.cover_big || d.album.cover_medium),
    durationSeconds: d.duration || null, isrc: d.isrc || null, rank: d.rank || 0, source: 'Deezer',
  });
  const artists = []; const seenA = new Set();
  const pushA = (a) => { const k = norm(a.title); if (!a.title || seenA.has(k)) return; seenA.add(k); artists.push(a); };
  if (itArtist.status === 'fulfilled') for (const d of itArtist.value.results || []) pushA({
    id: 'itunes-artist:' + d.artistId, kind: 'artist', title: d.artistName,
    subtitle: d.primaryGenreName || 'Artista', cover: null, source: 'Apple Music' });
  if (dzArtist.status === 'fulfilled') for (const d of dzArtist.value.data || []) pushA({
    id: 'deezer-artist:' + d.id, kind: 'artist', title: d.name,
    subtitle: d.nb_fan ? d.nb_fan.toLocaleString('pt-BR') + ' fãs' : 'Artista',
    cover: d.picture_big || d.picture_medium, source: 'Deezer' });
  // capa do artista a partir de uma música dele, quando faltar
  for (const a of artists) if (!a.cover) {
    const t = tracks.find((x) => norm(x.artist) === norm(a.title));
    if (t) a.cover = t.cover;
  }
  const albums = []; const seenAl = new Set();
  const pushAl = (a) => { const k = norm(a.title) + '|' + norm(a.artist); if (!a.title || seenAl.has(k)) return; seenAl.add(k); albums.push(a); };
  if (itAlbum.status === 'fulfilled') for (const d of itAlbum.value.results || []) pushAl({
    id: 'itunes-album:' + d.collectionId, kind: 'album', title: d.collectionName, artist: d.artistName,
    cover: (d.artworkUrl100 || '').replace('100x100', '600x600'),
    year: d.releaseDate ? d.releaseDate.slice(0, 4) : null, trackCount: d.trackCount || null, source: 'Apple Music' });
  if (dzAlbum.status === 'fulfilled') for (const d of dzAlbum.value.data || []) pushAl({
    id: 'deezer-album:' + d.id, kind: 'album', title: d.title, artist: d.artist && d.artist.name,
    cover: d.cover_big || d.cover_medium, trackCount: d.nb_tracks || null, source: 'Deezer' });
  const playlists = [];
  if (dzPlaylist.status === 'fulfilled') for (const d of dzPlaylist.value.data || []) playlists.push({
    id: 'deezer-playlist:' + d.id, kind: 'playlist', title: d.title,
    subtitle: (d.nb_tracks ? d.nb_tracks + ' músicas' : 'Playlist'), cover: d.picture_big || d.picture_medium, source: 'Deezer' });
  // você quis dizer: artista mais parecido quando a busca não casa exato
  let correction = null;
  const nq = norm(q);
  const exact = artists.some((a) => norm(a.title) === nq) || tracks.some((t) => norm(t.title) === nq);
  if (!exact && artists.length) {
    const cand = artists[0].title;
    if (norm(cand) !== nq && similarity(nq, norm(cand)) > 0.45) correction = cand;
  }
  const top = artists.length && (norm(artists[0].title) === nq || correction === artists[0].title)
    ? artists[0] : (tracks[0] || artists[0] || null);
  return { tracks, artists, albums, playlists, correction, top };
}
function similarity(a, b) {
  const A = new Set(a.split(' ')); const B = new Set(b.split(' '));
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  const lev = (x, y) => { const m = x.length, n = y.length; const d = Array.from({length:m+1},(_,i)=>[i,...Array(n).fill(0)]);
    for (let j=0;j<=n;j++) d[0][j]=j;
    for (let i=1;i<=m;i++) for (let j=1;j<=n;j++) d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(x[i-1]===y[j-1]?0:1));
    return 1 - d[m][n] / Math.max(m, n, 1); };
  return Math.max(inter / Math.max(A.size, B.size, 1), lev(a.replace(/ /g,''), b.replace(/ /g,'')));
}
async function trendingBrazil() {
  try {
    const d = await fetchJson('https://rss.applemarketingtools.com/api/v2/br/music/most-played/25/songs.json');
    return (d.feed.results || []).map((x) => ({
      id: 'itunes:' + x.id, kind: 'track', title: x.name, artist: x.artistName,
      artistId: x.artistId ? 'itunes-artist:' + x.artistId : null,
      cover: (x.artworkUrl100 || '').replace('100x100', '600x600'),
      year: x.releaseDate ? x.releaseDate.slice(0, 4) : null, source: 'Apple Music Brasil' }));
  } catch { return (await searchCatalog('top brasil')).tracks.slice(0, 25); }
}
async function artistPage(id, name) {
  const q = name || '';
  const [search, lookup] = await Promise.allSettled([
    q ? searchCatalog(q) : Promise.resolve({ tracks: [], albums: [] }),
    id && id.startsWith('itunes-artist:')
      ? fetchJson('https://itunes.apple.com/lookup?id=' + id.split(':')[1] + '&entity=album&limit=50&country=BR')
      : Promise.reject(new Error('sem lookup')),
  ]);
  const base = search.status === 'fulfilled' ? search.value : { tracks: [], albums: [] };
  let albums = base.albums || [];
  if (lookup.status === 'fulfilled') {
    const seen = new Set(albums.map((a) => norm(a.title)));
    for (const d of lookup.value.results || []) {
      if (d.wrapperType !== 'collection' || seen.has(norm(d.collectionName))) continue;
      albums.push({ id: 'itunes-album:' + d.collectionId, kind: 'album', title: d.collectionName,
        artist: d.artistName, cover: (d.artworkUrl100 || '').replace('100x100', '600x600'),
        year: d.releaseDate ? d.releaseDate.slice(0, 4) : null, trackCount: d.trackCount || null, source: 'Apple Music' });
    }
  }
  const popular = (base.tracks || []).filter((t) => !q || norm(t.artist).includes(norm(q)) || norm(q).includes(norm(t.artist))).slice(0, 10);
  return { artist: { id, title: q, cover: popular[0] && popular[0].cover }, popular: popular.length ? popular : (base.tracks || []).slice(0, 10), albums };
}
async function albumTracks(id, title, artist) {
  if (id && id.startsWith('itunes-album:')) {
    const d = await fetchJson('https://itunes.apple.com/lookup?id=' + id.split(':')[1] + '&entity=song&limit=200&country=BR');
    const tracks = (d.results || []).filter((x) => x.wrapperType === 'track').map(itunesTrack);
    if (tracks.length) return { album: { id, title: title || tracks[0].album, artist: artist || tracks[0].artist, cover: tracks[0].cover }, tracks };
  }
  if (id && id.startsWith('deezer-album:')) {
    try {
      const d = await fetchJson('https://api.deezer.com/album/' + id.split(':')[1]);
      const tracks = ((d.tracks && d.tracks.data) || []).map((x) => ({
        id: 'deezer:' + x.id, kind: 'track', title: x.title, artist: x.artist && x.artist.name,
        album: d.title, cover: d.cover_big || d.cover_medium, durationSeconds: x.duration || null, isrc: x.isrc || null, source: 'Deezer' }));
      if (tracks.length) return { album: { id, title: d.title, artist: d.artist && d.artist.name, cover: d.cover_big }, tracks };
    } catch { /* cai para busca */ }
  }
  const r = await searchCatalog([artist, title].filter(Boolean).join(' '));
  const tracks = r.tracks.filter((t) => norm(t.album) === norm(title));
  return { album: { id, title, artist, cover: tracks[0] && tracks[0].cover }, tracks: tracks.length ? tracks : r.tracks.slice(0, 20) };
}

// ---------- extensões ----------
function hookNames(manifest) {
  const names = new Set();
  const add = (value) => {
    if (!value) return;
    const name = String(value).trim()
      .replace(/^audio\.source$/, 'audio-source')
      .replace(/^download\.source$/, 'download-source');
    if (name && name !== 'network' && name !== 'notify') names.add(name);
  };
  const raw = manifest.hooks || manifest.provides || [];
  if (Array.isArray(raw)) raw.forEach((h) => add(typeof h === 'string' ? h : h && (h.name || h.hook || h.id)));
  else Object.keys(raw || {}).forEach(add);
  // Formato Myspoti atual: actions: [{name: "audio.source"}, {name:"network", hosts:[...]}]
  if (Array.isArray(manifest.actions)) manifest.actions.forEach((a) => add(a && a.name));
  return [...names];
}
function declaredHosts(manifest) {
  const hosts = new Set();
  const addAll = (list) => { if (Array.isArray(list)) list.forEach((h) => hosts.add(String(h))); };
  addAll(manifest.hosts);
  addAll(manifest.permissions && manifest.permissions.hosts);
  addAll(manifest.network && manifest.network.hosts);
  if (Array.isArray(manifest.actions)) manifest.actions.forEach((a) => addAll(a && a.hosts));
  return [...hosts];
}
function listExtensions() {
  if (!fs.existsSync(EXT_DIR)) return [];
  return fs.readdirSync(EXT_DIR).map((id) => {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, id, 'manifest.json'), 'utf8'));
      const meta = JSON.parse(fs.readFileSync(path.join(EXT_DIR, id, 'meta.json'), 'utf8'));
      return { id, name: manifest.name || id, version: manifest.version || '', author: manifest.author || '',
        description: manifest.description || '', active: meta.active !== false, priority: meta.priority || 99,
        preinstalled: !!meta.preinstalled, sourceSlug: meta.sourceSlug || '', sourceRef: meta.sourceRef || '',
        installedAt: meta.installedAt || null, hooks: hookNames(manifest), hosts: declaredHosts(manifest) };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => a.priority - b.priority);
}
function saveExtension(manifest, mainCode, sourceRef, options = {}) {
  const rawId = String(manifest.id || manifest.name || 'extensao');
  const id = rawId.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 80);
  const dir = path.join(EXT_DIR, id);
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch { /* nova */ }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'main.js'), mainCode);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
    active: options.active != null ? !!options.active : true,
    priority: options.priority || previous.priority || listExtensions().filter((e) => e.id !== id).length + 1,
    sourceRef: sourceRef || previous.sourceRef || '',
    sourceSlug: options.sourceSlug || previous.sourceSlug || '',
    preinstalled: options.preinstalled != null ? !!options.preinstalled : !!previous.preinstalled,
    installedAt: previous.installedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }, null, 2));
  return id;
}
function manifestSummary(manifest) {
  return {
    name: manifest.name || 'Extensão', version: manifest.version || '', author: manifest.author || '',
    description: manifest.description || '',
    hooks: hookNames(manifest),
    hosts: declaredHosts(manifest),
    permissions: manifest.permissions || {},
  };
}
async function fetchExtensionFromLink(link) {
  const u = new URL(link);
  if (!/^https:$/.test(u.protocol)) throw new Error('Use um link https');
  // Repositório GitHub -> raw main/master
  const gh = u.hostname === 'github.com' && u.pathname.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  if (gh) {
    // main e master ao mesmo tempo: custa o mais rápido, não a soma
    // dos prazos — no Render isso era parte das reservas "sumidas".
    const attempt = async (branch) => {
      const base = `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${branch}/`;
      const manifest = await fetchJson(base + 'manifest.json');
      const r = await fetch(base + 'main.js', { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('main.js HTTP ' + r.status);
      const main = await r.text();
      if (!main || main.length <= 10) throw new Error('main.js vazio');
      return { manifest, main };
    };
    try { return await Promise.any([attempt('main'), attempt('master')]); }
    catch { throw new Error('Não achei manifest.json + main.js na raiz do repositório'); }
  }
  const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('Download falhou: HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.subarray(0, 2).toString() === 'PK') return extensionFromZip(buf);
  throw new Error('Link não é repositório GitHub nem ZIP de extensão');
}
function extensionFromZip(buf) {
  const files = unzip(buf);
  const find = (name) => Object.keys(files).find((k) => k === name || k.endsWith('/' + name));
  const mKey = find('manifest.json'); const jKey = find('main.js');
  if (!mKey || !jKey) throw new Error('ZIP precisa conter manifest.json e main.js');
  return { manifest: JSON.parse(files[mKey].toString('utf8')), main: files[jKey].toString('utf8') };
}
function runExtension(id, hook, track, timeoutMs, settings) {
  return new Promise((resolve) => {
    const dir = path.join(EXT_DIR, id);
    const env = { PATH: process.env.PATH };
    for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY'])
      if (process.env[k]) env[k] = process.env[k];
    const child = spawn(process.execPath, [path.join(ROOT, 'lib', 'runner.js')],
      { stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = ''; let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ ok: false, error: 'tempo esgotado' }); }, timeoutMs || EXT_TIMEOUT);
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out)); }
      catch { resolve({ ok: false, error: err.trim().slice(0, 300) || 'extensão não respondeu' }); }
    });
    child.stdin.end(JSON.stringify({
      manifestPath: path.join(dir, 'manifest.json'), mainPath: path.join(dir, 'main.js'), hook, track,
      settings: settings || {},
    }));
  });
}
// ---------- pré-instalação automática ----------
// Não bloqueia a subida do servidor. Se a rede falhar, o estado fica
// registrado e a próxima abertura da loja tenta de novo as que faltam.
const extensionBootstrap = {
  status: PREINSTALL_EXTENSIONS ? 'idle' : 'disabled',
  attempted: false, reason: null, startedAt: null, finishedAt: null,
  results: [], message: PREINSTALL_EXTENSIONS ? '' : 'Pré-instalação automática desativada por PREINSTALL_EXTENSIONS=0.',
};
let extensionBootstrapPromise = null;
function preinstalledCatalog() {
  return PREINSTALLED_SLUGS.map((slug) => RECOMMENDED.find((e) => e.slug === slug)).filter(Boolean);
}
function installedPreinstalledSlugs(installed) {
  const slugs = new Set();
  for (const ext of installed) {
    const slug = activeSourceSlug(ext);
    if (slug) slugs.add(slug);
    else if (ext.sourceSlug) slugs.add(ext.sourceSlug);
  }
  return slugs;
}
function extensionBootstrapSnapshot() {
  const installed = listExtensions();
  const present = installedPreinstalledSlugs(installed);
  return Object.assign({}, extensionBootstrap, {
    installing: extensionBootstrap.status === 'installing',
    preinstalled: preinstalledCatalog().map((entry) => {
      const found = installed.find((e) => activeSourceSlug(e) === entry.slug);
      const result = extensionBootstrap.results.find((r) => r.slug === entry.slug);
      return { slug: entry.slug, name: entry.name, repo: entry.repo,
        state: found ? (found.active ? 'ativa' : 'desativada')
          : extensionBootstrap.status === 'installing' ? 'instalando'
          : result && !result.ok ? 'falhou' : 'não instalada',
        installedId: found ? found.id : null,
        error: !found && result ? result.error : null };
    }),
    missing: PREINSTALLED_SLUGS.filter((slug) => !present.has(slug)),
  });
}
const PREINSTALL_STATE = path.join(DATA, 'preinstall-state.json');
function readPreinstallState() {
  try { return JSON.parse(fs.readFileSync(PREINSTALL_STATE, 'utf8')); }
  catch { return { removedSlugs: [] }; }
}
function writePreinstallState(state) {
  try { fs.writeFileSync(PREINSTALL_STATE, JSON.stringify(state, null, 2)); } catch { /* disco temporário */ }
}
function markPreinstalledRemoved(slug) {
  if (!slug) return;
  const state = readPreinstallState();
  state.removedSlugs = [...new Set([...(state.removedSlugs || []), slug])];
  writePreinstallState(state);
}
// Migração 3.5.0 (uma vez): o dono mandou instalar também o
// YouTube Music Download Helper e a Melzo Upgrade junto da
// JioSaavn e da Spotify Pro. Remove do servidor todas as extensões
// instaladas que não são uma das quatro (inclusive resquícios de
// versões antigas no disco da hospedagem, ex.: SoundCloud/Aster),
// reativa as presentes com prioridades 1–4 e limpa uma eventual
// remoção antiga das quatro — assim Helper e Upgrade são
// instaladas sozinhas no Render. As outras continuam na loja para
// instalar manualmente depois; a marca no estado evita apagar uma
// instalação manual futura a cada reinício.
function migrateToActiveSources() {
  const state = readPreinstallState();
  const firstMigration = !state.fiveSourcesV360;
  const removed = [];
  for (const ext of listExtensions()) {
    const slug = activeSourceSlug(ext);
    if (slug) {
      // A cada subida, não só na migração: as cinco fontes são
      // sempre reativadas com a prioridade certa. Antes, uma
      // desativação/removal antiga sobrevivia e a tela dizia
      // "não está instalada ou está desativada" para as reservas.
      try {
        const metaPath = path.join(EXT_DIR, ext.id, 'meta.json');
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const wanted = { active: true,
          priority: PREINSTALLED_SLUGS.indexOf(slug) + 1,
          preinstalled: true, sourceSlug: slug };
        if (Object.keys(wanted).some((k) => meta[k] !== wanted[k])) {
          Object.assign(meta, wanted);
          fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
        }
      } catch { /* meta ilegível: pré-instalação reinstala */ }
      continue;
    }
    if (!firstMigration) continue; // instalação manual posterior fica
    try {
      fs.rmSync(path.join(EXT_DIR, ext.id), { recursive: true, force: true });
      removed.push(ext.name);
    } catch { /* segue: resolução ignora as outras de qualquer forma */ }
  }
  if (firstMigration) state.fiveSourcesV360 = new Date().toISOString();
  state.fiveSourcesV362 = new Date().toISOString();
  // As cinco são sempre desejadas: remoção antiga não as bloqueia.
  state.removedSlugs = (state.removedSlugs || [])
    .filter((slug) => !ACTIVE_SOURCE_SLUGS.includes(slug));
  writePreinstallState(state);
  if (removed.length)
    console.log('[extensões] Cinco fontes: removidas do servidor: ' +
      removed.join(', ') + '. Continuam na loja para instalar manualmente.');
  return removed;
}

// A fonte principal é pacote local versionado: se a instalada no
// disco for mais velha que a do projeto, atualiza no lugar (senão o
// Render continuaria rodando a 1.0.0 lenta para sempre).
function syncLocalExtension() {
  try {
    const local = loadLocalExtension();
    for (const ext of listExtensions()) {
      if (activeSourceSlug(ext) !== 'elbert-fonte-completa') continue;
      if (ext.version === local.manifest.version) return;
      fs.writeFileSync(path.join(EXT_DIR, ext.id, 'manifest.json'),
        JSON.stringify(local.manifest, null, 2));
      fs.writeFileSync(path.join(EXT_DIR, ext.id, 'main.js'), local.main);
      console.log('[extensões] Elbert — Fonte Completa atualizada: ' +
        ext.version + ' -> ' + local.manifest.version + '.');
    }
  } catch { /* pacote local ilegível: pré-instalação diagnostica */ }
}
let extensionBootstrapRetryTimer = null;
function scheduleBootstrapRetry() {
  if (extensionBootstrapRetryTimer) return;
  extensionBootstrapRetryTimer = setTimeout(() => {
    extensionBootstrapRetryTimer = null;
    void ensurePreinstalledExtensions('nova tentativa automática');
  }, 30000);
  if (extensionBootstrapRetryTimer.unref) extensionBootstrapRetryTimer.unref();
}
function ensurePreinstalledExtensions(reason) {
  migrateToActiveSources();
  syncLocalExtension();
  if (extensionBootstrapPromise) return extensionBootstrapPromise;
  const installed = listExtensions();
  const present = installedPreinstalledSlugs(installed);
  // As cinco fontes são garantidas sempre (pedido do dono, 3.6.2):
  // nem PREINSTALL_EXTENSIONS=0 nem remoção antiga as bloqueiam.
  // A principal vem do pacote local; as reservas, do GitHub.
  if (!PREINSTALL_EXTENSIONS && !extensionBootstrap.preinstallIgnoredLogged) {
    extensionBootstrap.preinstallIgnoredLogged = true;
    console.log('[extensões] PREINSTALL_EXTENSIONS=0 ignorado para as cinco fontes ativas.');
  }
  const targets = preinstalledCatalog().filter((entry) => !present.has(entry.slug));
  if (!targets.length) {
    const activeNames = preinstalledCatalog()
      .filter((entry) => installed.some((e) => activeSourceSlug(e) === entry.slug && e.active))
      .map((entry) => entry.name);
    if (activeNames.length) {
      extensionBootstrap.status = 'ready';
      extensionBootstrap.message = activeNames.join(', ') +
        (activeNames.length > 1 ? ' ativas: são as únicas fontes' : ' ativa: fonte') +
        ' de extensão, nesta ordem. As outras ficam na loja para instalar manualmente.';
    }
    return Promise.resolve(extensionBootstrapSnapshot());
  }
  extensionBootstrap.attempted = true;
  extensionBootstrap.reason = reason || 'inicialização';
  extensionBootstrap.status = 'installing';
  extensionBootstrap.startedAt = new Date().toISOString();
  extensionBootstrap.finishedAt = null;
  extensionBootstrap.message = 'Pré-instalando ' + targets.map((e) => e.name).join(', ') + '…';
  console.log('[extensões] Fontes faltando (' + extensionBootstrap.reason +
    '). Pré-instalando: ' + targets.map((e) => e.name).join(', ') + '.');
  extensionBootstrapPromise = (async () => {
    // Todas ao mesmo tempo: sequencial, quatro downloads do GitHub
    // somavam prazos e a reprodução chegava antes das reservas.
    const results = await Promise.all(targets.map(async (entry) => {
      try {
        const ext = entry.local ? loadLocalExtension()
          : await fetchExtensionFromLink(entry.repo);
        if (!ext.manifest || !ext.main) throw new Error('manifest.json/main.js incompletos');
        const priority = PREINSTALLED_SLUGS.indexOf(entry.slug) + 1;
        const id = saveExtension(ext.manifest, ext.main,
          entry.local ? 'pacote local do projeto' : entry.repo,
          { preinstalled: true, sourceSlug: entry.slug, priority, active: true });
        console.log('[extensões] Pré-instalada: ' + entry.name + ' (' + id + ').');
        return { slug: entry.slug, name: entry.name, ok: true, id, error: null };
      } catch (err) {
        const error = String((err && err.message) || err);
        console.error('[extensões] Falha ao pré-instalar ' + entry.name + ': ' + error);
        return { slug: entry.slug, name: entry.name, ok: false, id: null, error };
      }
    }));
    extensionBootstrap.results = results.slice();
    const okCount = results.filter((r) => r.ok).length;
    extensionBootstrap.status = okCount === targets.length ? 'ready' : okCount ? 'partial' : 'failed';
    extensionBootstrap.finishedAt = new Date().toISOString();
    extensionBootstrap.message = extensionBootstrap.status === 'ready'
      ? 'Elbert — Fonte Completa (principal, pacote local), Melzo — JioSaavn, Melzo — Spotify Pro, Melzo Upgrade e YouTube Music Download Helper pré-instaladas e ativas, nesta ordem. As outras ficam na loja para instalar manualmente.'
      : extensionBootstrap.status === 'partial'
        ? 'Parte das fontes foi pré-instalada; o resto falhou agora (rede). Abra a loja de novo para tentar outra vez, sem travar o app.'
        : 'Não foi possível pré-instalar as fontes agora (rede). Abra a loja de novo para tentar outra vez, sem travar o app.';
    console.log('[extensões] Pré-instalação ' + extensionBootstrap.status + ': ' +
      okCount + '/' + targets.length + ' concluída(s).');
    if (okCount < targets.length) scheduleBootstrapRetry();
    return extensionBootstrapSnapshot();
  })().catch((err) => {
    extensionBootstrap.status = 'failed';
    extensionBootstrap.finishedAt = new Date().toISOString();
    extensionBootstrap.message = 'Falha inesperada na pré-instalação; abra a loja para tentar de novo.';
    console.error('[extensões] Pré-instalação falhou: ' + String((err && err.message) || err));
    return extensionBootstrapSnapshot();
  }).finally(() => { extensionBootstrapPromise = null; });
  return extensionBootstrapPromise;
}
// Normaliza o retorno das fontes: audio-source devolve objeto com
// url; download-source (YouTube Music Download Helper) devolve uma
// lista de arquivos, { files: [...] } ou um arquivo só. Para tocar,
// o primeiro arquivo completo serve — mesma validação de casamento
// e bytes depois, sem prévia.
function normalizeExtensionResult(result) {
  if (!result) return null;
  if (Array.isArray(result)) return result.find((f) => f && (f.url || f.streamUrl)) || null;
  if (Array.isArray(result.files))
    return result.files.find((f) => f && (f.url || f.streamUrl)) || null;
  if (result.file && (result.file.url || result.file.streamUrl)) return result.file;
  return result;
}
async function testExtension(id) {
  const safeId = path.basename(String(id || ''));
  const ext = listExtensions().find((e) => e.id === safeId);
  if (!ext) return { ok: false, error: 'Extensão não encontrada.' };
  const started = Date.now();
  // Teste rápido de verdade: status primeiro (várias extensões fornecem
  // no código mesmo sem declarar no manifest). Só cai para resolver uma
  // música conhecida se não houver gancho de status.
  const status = await runExtension(ext.id, 'status', {}, Math.min(EXT_TIMEOUT, 10000));
  const statusResult = status && status.result;
  if (status.ok && statusResult !== false && !(statusResult && statusResult.ok === false)) {
    const detail = statusResult && (statusResult.message || statusResult.status || statusResult.detail);
    return { ok: true, extension: ext.name, hook: 'status', durationMs: Date.now() - started,
      message: 'Respondeu ao teste de status ✓' + (detail ? ' — ' + String(detail).slice(0, 160) : '') };
  }
  if (status.ok || !/não fornece o gancho/.test(String(status.error || ''))) {
    return { ok: false, extension: ext.name, hook: 'status', durationMs: Date.now() - started,
      message: 'Não passou no teste de status: ' +
        String((statusResult && statusResult.error) || status.error || 'sem resposta útil') };
  }
  // Helper só fornece download-source: testa esse gancho e aceita a
  // lista de arquivos como prova de resolução completa.
  const hook = ext.hooks.includes('audio-source') ? 'audio-source'
    : ext.hooks.includes('download-source') ? 'download-source' : 'audio-source';
  const r = await runExtension(ext.id, hook, {
    id: 'teste-rapido', title: 'In the End', artist: 'Linkin Park',
    artists: ['Linkin Park'], album: 'Hybrid Theory', durationMs: 216000,
    quality: 'cd',
  }, Math.min(EXT_TIMEOUT, 30000));
  const result = normalizeExtensionResult(r && r.result);
  const ok = !!(result && (result.url || result.streamUrl));
  return { ok, extension: ext.name, hook, durationMs: Date.now() - started,
    message: ok ? 'Resolveu a música de teste ✓'
      : 'Não passou no teste: ' + String((result && result.error) || r.error || 'não encontrou a música de teste completa') };
}

function describeHttpTrace(http) {
  if (!Array.isArray(http) || !http.length) return '';
  const seen = new Map();
  for (const h of http) {
    const key = h.host + '|' + (h.status || h.error || '') + '|' + (h.note || '');
    if (!seen.has(key)) seen.set(key, h);
  }
  return [...seen.values()].slice(0, 4).map((h) =>
    h.host + ' ' + (h.status ? 'HTTP ' + h.status : 'sem resposta') +
    (h.note ? ' (' + h.note + ')' : '') +
    (!h.status && h.error ? ' (' + String(h.error).slice(0, 120) + ')' : '')).join('; ');
}
function rateLimitRetryMs(r) {
  const result = r && r.result;
  if (result && (result.outcome === 'rate-limited' || result.type === 'rate-limited'))
    return Number(result.retryAfterMs) || 60000;
  const trace = Array.isArray(r && r.http) ? r.http : [];
  const limited = trace.find((h) => h.status === 429 || h.note === 'limite de pedidos');
  if (limited) return Number(limited.retryAfterMs) || 60000;
  const text = String((result && (result.error || result.message || result.detail)) || (r && r.error) || '');
  if (/rate.?limit|too many requests|limite de pedidos|requests in a minute/i.test(text)) return 60000;
  return 0;
}
function describeExtensionFailure(r, extensionName) {
  const result = r && r.result;
  const retryMs = rateLimitRetryMs(r);
  if (retryMs) return rateLimitMessage(extensionName || 'a fonte', retryMs);
  let own = (result && (result.error || result.message || result.reason || result.detail)) || (r && r.error) || '';
  if (!own && result && result.type === 'wait')
    own = 'pediu para aguardar rede/online (não resolveu nesta chamada)';
  if (!own && result && result.type && result.type !== 'ok')
    own = 'retornou "' + result.type + '"' + (result.code ? ' (' + result.code + ')' : '');
  const trace = describeHttpTrace(r && r.http);
  const blocked = Array.isArray(r && r.http) && r.http.some((h) => [401, 403].includes(h.status) || h.note);
  const text = String(own || '');
  // A extensão própria já devolve diagnóstico completo por fonte
  // interna (JioSaavn/YouTube Music) e melhor candidato: mostra ele.
  if (/fonte completa/i.test(extensionName || '') && text.length > 40)
    return text.slice(0, 240);
  // Diagnóstico curto e claro: uma frase por fonte, sem despejar
  // host/status de cada pedido na tela.
  const isJio = /jiosaavn/i.test(extensionName || '');
  if (/tempo esgotado|timeout/i.test(text)) return 'não respondeu a tempo';
  if (blocked) return 'o serviço recusou o pedido do servidor (provável bloqueio de IP da hospedagem)';
  if (/no jiosaavn song matched|não encontrou|not.?found|no match/i.test(text) || trace)
    return isJio
      ? 'a busca respondeu, mas o catálogo do JioSaavn não tem esta gravação ' +
        '(ele é forte em repertório indiano e fraco em brasileiro/ocidental)'
      : 'a busca respondeu, mas não achou esta gravação casando título, artista e duração';
  if (text) return text.slice(0, 140);
  return isJio ? 'o catálogo do JioSaavn não tem esta gravação'
    : 'não achou esta gravação casando título, artista e duração';
}

// Metadados do candidato que a fonte informou (quando informa):
// título/artista/álbum/duração/ISRC passam pela mesma pontuação da
// pontuação. Sem metadado, quem valida é bytes + trava do player.
function extensionCandidate(track, result) {
  if (!result || typeof result !== 'object') return null;
  const title = result.matchedTitle || result.title || result.name || '';
  const artist = result.matchedArtist || result.artist || result.channel || result.uploader || '';
  const hasMeta = Boolean(title || artist || result.album || result.isrc || result.isrcMatched);
  if (!hasMeta) return null;
  return {
    title: title || track.title,
    artist,
    artists: result.artists || (artist ? [artist] : []),
    album: result.album || '',
    durationSeconds: result.durationSeconds || (result.durationMs ? result.durationMs / 1000 : 0),
    isrc: result.isrc || (result.isrcMatched ? track.isrc : ''),
  };
}
function evaluateExtensionResult(track, result, prefs) {
  const candidate = extensionCandidate(track, result);
  if (!candidate) return null;
  return evaluateCandidate(track, candidate, prefs);
}
// Melhor candidato rejeitado para o diagnóstico: quando a fonte
// informa candidatos (no resultado ou em listas de resultados) ou
// devolve um áudio que o casamento/bytes rejeitam, guardamos o de
// maior pontuação com o motivo — a tela mostra o que chegou mais
// perto e por que caiu, em vez de só "não achou".
function candidateSummary(candidate, match, reason) {
  if (!candidate) return null;
  const title = String(candidate.title || candidate.name || '').trim();
  const artist = String(candidate.artist || candidate.channel ||
    (Array.isArray(candidate.artists) ? candidate.artists.join(', ') : '') || '').trim();
  if (!title && !artist) return null;
  return { title, artist, album: String(candidate.album || '').trim(),
    score: match ? match.score : null,
    reason: reason || (match ? match.reason : '') };
}
function bestRejectedFromResult(track, result, prefs) {
  if (!result || typeof result !== 'object') return null;
  const pools = [result.candidates, result.results, result.hits,
    result.rejected, result.bestCandidate, result.closest]
    .flatMap((pool) => (Array.isArray(pool) ? pool : pool ? [pool] : []));
  let best = null;
  for (const item of pools) {
    if (!item || typeof item !== 'object') continue;
    const candidate = extensionCandidate(track, item) ||
      (item.title || item.name ? item : null);
    if (!candidate) continue;
    const match = evaluateCandidate(track, candidate, prefs);
    const summary = candidateSummary(candidate, match,
      match.ok ? 'casou, mas a fonte não entregou o áudio completo' : match.reason);
    if (summary && (!best || (summary.score || 0) > (best.score || 0))) best = summary;
  }
  return best;
}
function describeBestRejected(best, alreadyDescribed) {
  if (!best || alreadyDescribed) return '';
  const label = [best.title, best.artist].filter(Boolean).join(' — ');
  return ' Melhor candidato rejeitado: “' + label + '”' +
    (best.score !== null && best.score !== undefined
      ? ' (' + Math.round(best.score) + '/100)' : '') +
    (best.reason ? ': ' + best.reason : '') + '.';
}
// Qualidade informada pela fonte: prefere a maior que não passa do
// pedido; acima do pedido perde, principalmente economizando dados.
function qualityFit(result, prefs) {
  const kbps = Number(result && (result.kbps || result.bitrateKbps ||
    (result.bitrate ? result.bitrate / 1000 : 0))) || 0;
  if (!kbps) return 0;
  if (kbps <= prefs.qualityKbps) return kbps / prefs.qualityKbps * 4;
  return -Math.min(8, (kbps - prefs.qualityKbps) / 32);
}

async function validateExtensionAudio(url, track, timeoutMs) {
  const expected = Number(track.durationSeconds) || 0;
  if (expected <= 60 || !/^https?:\/\//.test(String(url || ''))) return null;
  try {
    const r = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-0',
      'User-Agent': 'Mozilla/5.0 WebAppDeMusicas/' + VERSION },
      signal: AbortSignal.timeout(Math.max(1500, Math.min(6000, timeoutMs || 6000))) });
    const total = Number(((r.headers.get('content-range') || '').match(/\/(\d+)\s*$/) || [])[1]) ||
      Number(r.headers.get('content-length')) || 0;
    try { await r.body.cancel(); } catch { /* ok */ }
    if (total > 0 && total < expected * 6000)
      return 'áudio curto rejeitado pelos bytes: ' + Math.round(total / 1024) +
        ' KB para uma faixa de ' + Math.round(expected) + 's (prévia disfarçada, não toco)';
  } catch { /* sem tamanho conhecido: trava do player barra */ }
  return null;
}

// Cache de candidatos curtos rejeitados por faixa: uma fonte que
// devolveu prévia disfarçada nunca é repetida para a mesma música.
const rejectedCandidates = new Map(); // trackKey -> Map(candidateKey -> ts)
const REJECTED_TTL_MS = 6 * 60 * 60 * 1000;
function trackKey(track) {
  return [track.id || '', String(track.title || '').toLowerCase().trim(),
    String(track.artist || '').toLowerCase().trim(),
    Math.round(Number(track.durationSeconds) || 0)].join('|');
}
function rejectedSet(track) {
  const key = trackKey(track);
  const now = Date.now();
  let set = rejectedCandidates.get(key);
  if (!set) { set = new Map(); rejectedCandidates.set(key, set); }
  for (const [candidate, ts] of set) if (now - ts > REJECTED_TTL_MS) set.delete(candidate);
  return set;
}
function candidateKeyFor(extensionName, url) {
  let hostPath = String(url || '');
  try { const u = new URL(hostPath); hostPath = u.hostname + u.pathname; } catch { /* mantém cru */ }
  return extensionName + '|' + hostPath;
}
async function resolveAudio(track, exclude) {
  const prefs = playbackPrefs(track);
  await ensurePreinstalledExtensions('primeira reprodução');
  // O orçamento conta depois do bootstrap: instalar as fontes não
  // pode roubar o tempo de tocar.
  const deadline = Date.now() + RESOLVE_BUDGET_MS;
  const leftMs = () => deadline - Date.now();
  // Exclusões vindas do aparelho: só o candidato que devolveu áudio
  // curto é pulado; as fontes continuam sendo tentadas na ordem.
  // Nomes de outras fontes vindos de clientes antigos são ignorados
  // por completo — não entram na resolução nem no diagnóstico.
  const rejected = rejectedSet(track);
  const excludedCandidates = new Set(rejected.keys());
  let hasExclusions = false;
  if (exclude && typeof exclude === 'object') {
    if ((exclude.extensions || []).length) hasExclusions = true;
    for (const candidate of exclude.candidates || []) if (candidate) {
      hasExclusions = true;
      excludedCandidates.add(String(candidate));
      rejected.set(String(candidate), Date.now());
    }
  } else if (typeof exclude === 'string' && exclude) hasExclusions = true;
  // Cache de resolução: acerto recente (10min) toca sem gastar rede;
  // falha recente (30s) responde na hora em vez de martelar a fonte.
  // Com exclusões (candidato curto pulado) o cache nunca entra.
  const cacheKey = trackKey(track) + '|' + prefs.qualityKbps + '|' +
    (prefs.strict ? 'rigoroso' : 'solto');
  const useCache = !hasExclusions;
  if (useCache) {
    const cached = resolveCache.get(cacheKey);
    if (cached && cached.kind === 'hit')
      return Object.assign({}, cached.value, { cached: true, prefs });
    if (cached && cached.kind === 'miss')
      return Object.assign({}, cached.value, { cached: true, prefs,
        error: cached.value.error + ' (falha recente, guardada por 30s; tente de novo já já)' });
  }
  // Fontes sequenciais e sem conflito: Elbert — Fonte Completa
  // primeiro; Melzo — JioSaavn, Melzo — Spotify Pro, Melzo Upgrade e
  // YouTube Music Download Helper como reserva. Outra extensão
  // instalada manualmente não entra na resolução. Cada fonte tem
  // teto próprio dentro do orçamento total. Sem corrida, sem
  // SoundCloud: se nenhuma resolver, o erro é mostrado.
  const bySlug = new Map();
  for (const e of listExtensions()) {
    const slug = activeSourceSlug(e);
    if (e.active && slug && !bySlug.has(slug)) bySlug.set(slug, e);
  }
  const exts = ACTIVE_SOURCE_SLUGS.map((slug) => bySlug.get(slug)).filter(Boolean);
  const cleanTitle = String(track.title || '').replace(/\s*\[.*?\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  // Participação: "Beauty and a Beat (feat. Nicki Minaj)" precisa ser
  // tentada sem feat. (como o YouTube Music credita a gravação), com
  // feat. e com principal+convidado — o casamento interno das
  // extensões rejeitava a forma única com feat./Deluxe. Álbum vai na
  // forma base ("Believe") primeiro e na original depois.
  const bareTitle = stripFeatured(cleanTitle);
  const plainTitle = bareTitle.replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const guestNames = [...new Set([
    ...featuredArtists(cleanTitle), ...featuredArtists(track.artist),
  ])];
  // Convidado com a grafia original, quando dá para recuperar do título.
  const guestLabel = (cleanTitle.match(/\b(?:feat|ft|featuring)\.?\s+([^)\]]+)/i) || [])[1];
  const mainArtist = stripFeatured(track.artist || '')
    .split(/\s*(?:&|,|;|\/|\|)\s*/)[0].trim() || track.artist;
  const withGuests = guestLabel
    ? mainArtist + ' & ' + guestLabel.trim()
    : guestNames.length ? mainArtist + ' & ' + guestNames.join(' & ') : track.artist;
  const allArtists = [...new Set([mainArtist, ...(guestLabel
    ? [guestLabel.trim()] : guestNames), track.artist].filter(Boolean))];
  const albumBase = baseAlbum(track.album || '');
  const combos = [];
  const addCombo = (title, artist, album) => {
    const combo = { title, artist, album: album || track.album, artists: allArtists };
    const key = [combo.title, combo.artist, combo.album].join('|').toLowerCase();
    if (combo.title && !combos.some((c) =>
      [c.title, c.artist, c.album].join('|').toLowerCase() === key)) combos.push(combo);
  };
  addCombo(bareTitle, mainArtist, albumBase);
  addCombo(cleanTitle, withGuests, track.album);
  addCombo(bareTitle, withGuests, albumBase);
  addCombo(plainTitle, mainArtist, albumBase);
  addCombo(cleanTitle, track.artist, albumBase);
  // Plano de busca: ISRC primeiro, idioma da faixa e inglês de reserva.
  const searchPlan = buildSearchPlan(Object.assign({}, track, { title: cleanTitle }));
  // Tentativas por fonte: as quatro ganham as variantes (sem feat.,
  // com feat., principal+convidado), mas só após resposta rápida sem
  // achar — a primeira tentativa é curta e fonte lenta é abandonada
  // para sobrar tempo às outras. A Helper vai pelo gancho
  // download-source, que é o único que ela fornece. Tempo esgotado
  // ou limite de pedidos passa direto para a próxima fonte.
  const sourcePlan = (ext) => {
    const slug = activeSourceSlug(ext);
    const plan = (budgetMs, hook, timeouts) => ({ slug, budgetMs, hook,
      attempts: combos.slice(0, timeouts.length).map((combo, i) =>
        ({ ...combo, timeoutMs: timeouts[i] })) });
    // Uma tentativa por fonte: variantes sequenciais eram espera
    // empilhada; a principal já varia a consulta por dentro.
    if (slug === 'elbert-fonte-completa') return plan(ELBERT_BUDGET_MS, 'audio-source',
      [ELBERT_TIMEOUT_MS]);
    if (slug === 'melzo-jiosaavn') return plan(JIOSAAVN_BUDGET_MS, 'audio-source',
      [FIRST_REQUEST_TIMEOUT_MS]);
    if (slug === 'melzo-spotify-pro') return plan(SPOTIFY_PRO_BUDGET_MS, 'audio-source',
      [SPOTIFY_PRO_TIMEOUT_MS]);
    if (slug === 'melzo-upgrade') return plan(MELZO_UPGRADE_BUDGET_MS, 'audio-source',
      [MELZO_UPGRADE_TIMEOUT_MS]);
    return plan(YTM_HELPER_BUDGET_MS, 'download-source',
      [YTM_HELPER_TIMEOUT_MS]);
  };
  // Configurações no formato que cada fonte espera ler.
  const settingsFor = (slug) => {
    if (slug === 'melzo-upgrade') return {
      quality: prefs.qualityKbps >= 320 ? 'High' : prefs.qualityKbps >= 160 ? 'Medium' : 'Low',
      qualityKbps: prefs.qualityKbps, searchMode: 'Auto',
      strict: prefs.strict, dataSaver: prefs.dataSaver };
    return { quality: prefs.qualityKbps + ' kbps', qualityKbps: prefs.qualityKbps,
      strict: prefs.strict, dataSaver: prefs.dataSaver };
  };
  const diagByExtension = new Map();
  const bestRejectedByExtension = new Map();
  const rateLimitedSources = new Set(); // descansa pelo resto desta resolução
  const resolveStartedAt = Date.now();
  let principalMs = null;
  for (const ext of exts) {
    const isPrincipal = activeSourceSlug(ext) === 'elbert-fonte-completa';
    if (!isPrincipal && principalMs !== null && principalMs > RESERVE_ONLY_IF_FAST_MS) {
      diagByExtension.set(ext.name, { extension: ext.name, ok: false,
        error: 'reserva não chamada: a fonte principal já consumiu ' +
          Math.round(principalMs / 1000) + 's (meta: resolver ou errar em <20s)',
        http: [] });
      continue;
    }
    const sourceStartedAt = Date.now();
    const plan = sourcePlan(ext);
    const sourceDeadline = Date.now() + plan.budgetMs;
    for (const attempt of plan.attempts) {
      // Teto da fonte + orçamento total: nunca rouba a próxima.
      const capMs = Math.min(leftMs(), sourceDeadline - Date.now());
      if (capMs < 2000) break;
      if (rateLimitedSources.has(ext.name)) break;
      const timeoutMs = Math.max(2000, Math.min(attempt.timeoutMs, capMs));
      // Respeita a janela da fonte: espera curta ou diagnóstico claro.
      const slot = await sourceLimiter.acquire(ext.name, { maxWaitMs: 400 });
      if (!slot.ok) {
        rateLimitedSources.add(ext.name);
        diagByExtension.set(ext.name, { extension: ext.name, ok: false,
          error: rateLimitMessage(ext.name, slot.retryAfterMs), http: [] });
        break;
      }
      const r = await runExtension(ext.id, plan.hook, {
        id: track.id, title: attempt.title, artist: attempt.artist || track.artist,
        artists: attempt.artists && attempt.artists.length ? attempt.artists
          : track.artists && track.artists.length ? track.artists : [track.artist],
        album: attempt.album || track.album,
        durationMs: track.durationSeconds ? track.durationSeconds * 1000 : undefined,
        cover: track.cover, isrc: searchPlan.isrc || undefined,
        language: searchPlan.language, languages: searchPlan.languages,
        searchQueries: searchPlan.queries,
        quality: prefs.qualityKbps <= 96 ? 'small' : 'cd',
        qualityKbps: prefs.qualityKbps, dataSaver: prefs.dataSaver,
        strict: prefs.strict,
        budgetMs: Math.max(3000, timeoutMs - 1000),
      }, timeoutMs, settingsFor(plan.slug));
      const retryMs = rateLimitRetryMs(r);
      if (retryMs) { sourceLimiter.penalize(ext.name, retryMs); rateLimitedSources.add(ext.name); }
      const file = normalizeExtensionResult(r.ok ? r.result : null);
      const url = file && (file.url || file.streamUrl);
      // Melhor candidato rejeitado desta fonte, entre todas as
      // tentativas: entra no diagnóstico com pontuação e motivo.
      const noteRejected = (summary) => {
        if (!summary) return;
        const previous = bestRejectedByExtension.get(ext.name);
        if (!previous || (summary.score || 0) > (previous.score || 0))
          bestRejectedByExtension.set(ext.name, summary);
      };
      noteRejected(bestRejectedFromResult(track, r.result, prefs));
      if (!url) {
        const best = bestRejectedByExtension.get(ext.name);
        const failureText = describeExtensionFailure(r, ext.name);
        diagByExtension.set(ext.name, { extension: ext.name, ok: false,
          // A principal já traz diagnóstico curto próprio: não
          // anexa o melhor candidato de novo.
          error: failureText + describeBestRejected(best,
            /Melhor candidato rejeitado|Mais perto/.test(failureText) ||
            /fonte completa/i.test(ext.name)),
          bestCandidate: best || null,
          http: Array.isArray(r.http) ? r.http.slice(0, 8) : [] });
        // Tempo esgotado/limite: não repete nesta fonte; a próxima
        // fonte (ou o erro final) assume com o orçamento que sobrou.
        if (retryMs || /não respondeu a tempo|aguarde/i
          .test(diagByExtension.get(ext.name).error || '')) break;
        continue;
      }
      const candidate = candidateKeyFor(ext.name, url);
      if (excludedCandidates.has(candidate)) {
        diagByExtension.set(ext.name, { extension: ext.name, ok: false,
          error: 'candidato curto já rejeitado nesta faixa, pulado', http: [] });
        continue;
      }
      // Pontuação de casamento para o candidato informado:
      // outra versão (live/cover/remix...) não toca disfarçada.
      const match = evaluateExtensionResult(track, file, prefs);
      if (match && !match.ok) {
        rejected.set(candidate, Date.now());
        excludedCandidates.add(candidate);
        noteRejected(candidateSummary(extensionCandidate(track, file), match));
        const best = bestRejectedByExtension.get(ext.name);
        diagByExtension.set(ext.name, { extension: ext.name, ok: false,
          error: 'candidato rejeitado pelo casamento: ' + match.reason +
            describeBestRejected(best),
          bestCandidate: best || null, http: [] });
        continue;
      }
      const short = await validateExtensionAudio(url, track, Math.min(2500, leftMs()));
      if (short) {
        rejected.set(candidate, Date.now());
        excludedCandidates.add(candidate);
        noteRejected(candidateSummary(extensionCandidate(track, file) ||
          { title: attempt.title, artist: attempt.artist }, match, short));
        const best = bestRejectedByExtension.get(ext.name);
        diagByExtension.set(ext.name, { extension: ext.name, ok: false,
          error: short + describeBestRejected(best),
          bestCandidate: best || null, http: [] });
        continue;
      }
      diagByExtension.set(ext.name, { extension: ext.name, ok: true, error: null, http: [] });
      const answer = { ok: true, url, extension: ext.name, candidate,
        mimeType: file.mimeType || (file.format === 'm4a' ? 'audio/mp4' : null),
        match: match || null,
        kbps: Number(file.kbps || file.bitrateKbps) || null,
        diagnostics: [...diagByExtension.values()], prefs,
        elapsedMs: Date.now() - resolveStartedAt };
      if (useCache) resolveCache.setHit(cacheKey, answer);
      return answer;
    }
    if (isPrincipal) principalMs = Date.now() - sourceStartedAt;
    const diag = diagByExtension.get(ext.name);
    if (diag) diag.ms = Date.now() - sourceStartedAt;
  }
  const elapsedMs = Date.now() - resolveStartedAt;
  for (const slug of ACTIVE_SOURCE_SLUGS) {
    if (!bySlug.has(slug)) {
      const entry = RECOMMENDED.find((e) => e.slug === slug);
      const name = entry ? entry.name : slug;
      if (!diagByExtension.has(name))
        diagByExtension.set(name, { extension: name, ok: false,
          error: 'não instalou agora (rede); nova tentativa automática em 30s', http: [] });
    }
  }
  const failure = { ok: false,
    error: 'Não achei a música inteira agora — nada de prévia foi tocado.',
    diagnostics: [...diagByExtension.values()].slice(0, 5), prefs, elapsedMs };
  if (useCache) resolveCache.setMiss(cacheKey, failure);
  return failure;
}


// Página simples do dono: configuração única para sincronização automática.
function setupSyncPage(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req.headers.host || 'localhost:3000';
  const redirect = proto + '://' + host + '/auth/spotify/callback';
  const configured = spotifyAuth.isConfigured();
  return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Configurar sincronização com Spotify</title><style>' +
    'body{background:#000;color:#fff;font-family:system-ui,sans-serif;margin:0;padding:24px;line-height:1.6}' +
    'main{max-width:680px;margin:0 auto}h1{font-size:1.7rem}.card{background:#181818;border:1px solid #2a2a2a;border-radius:16px;padding:1.1rem;margin:1rem 0}' +
    'code{background:#282828;padding:.15rem .4rem;border-radius:6px;word-break:break-all}a{color:#1db954;font-weight:700}' +
    '.ok{color:#1db954}.btn{display:inline-block;background:#1db954;color:#000;padding:.8rem 1.4rem;border-radius:999px;text-decoration:none;margin-top:.6rem}' +
    '</style></head><body><main>' +
    '<h1>🎧 Sincronização automática com Spotify</h1>' +
    (configured
      ? '<p class="ok"><strong>Já está configurado ✓</strong> O botão “Sincronizar com Spotify” da Biblioteca já funciona sozinho.</p>'
      : '<p>Falta só esta configuração única do dono. Depois dela, ninguém precisa de arquivo JSON: o botão sincroniza sozinho.</p>') +
    '<div class="card"><h2>1. Criar o app no Spotify</h2>' +
    '<p>Entre em <a href="https://developer.spotify.com/dashboard">developer.spotify.com/dashboard</a>, ' +
    'crie um app marcando <strong>Web API</strong> e cadastre este Redirect URI exato:</p>' +
    '<p><code>' + redirect + '</code></p>' +
    '<p>Se o app ficar em modo de desenvolvimento, adicione seu e-mail em Settings → User Management.</p></div>' +
    '<div class="card"><h2>2. Copiar o Client ID</h2>' +
    '<p>No app criado, copie o <strong>Client ID</strong>. Não precisa do Client Secret — o fluxo usa PKCE e ele nunca deve ser compartilhado.</p></div>' +
    '<div class="card"><h2>3. Colar na hospedagem e republicar</h2>' +
    '<p>No Render/Railway, em Environment, defina:</p>' +
    '<p><code>SPOTIFY_CLIENT_ID</code> = o Client ID copiado<br>' +
    '<code>SPOTIFY_REDIRECT_URI</code> = <code>' + redirect + '</code></p>' +
    '<p>Salve e faça redeploy. Pronto: “Sincronizar com Spotify” abre a autorização oficial na mesma guia e volta já sincronizado.</p></div>' +
    '<p><a class="btn" href="/">Voltar para o app</a></p>' +
    '</main></body></html>';
}

// ---------- rotas ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/api/health') return sendJson(res, 200, { ok: true, version: VERSION, extensions: listExtensions().length, extensionBootstrap: extensionBootstrap.status });
    if (p === '/configurar-sincronizacao' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      return res.end(setupSyncPage(req));
    }
    // login Spotify: primeiro o login oficial, depois o perfil entra no app
    if (p === '/auth/spotify/login' && req.method === 'GET') return spotifyAuth.login(req, res);
    if (p === '/auth/spotify/callback' && req.method === 'GET') return spotifyAuth.callback(req, res, url);
    if (p === '/api/auth/status' && req.method === 'GET') return spotifyAuth.status(req, res);
    if (p === '/api/auth/me' && req.method === 'GET') return spotifyAuth.me(req, res);
    if (p === '/api/auth/sync' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Origem não confere.' });
      return spotifyAuth.sync(req, res);
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Origem não confere.' });
      return spotifyAuth.logout(req, res);
    }
    if (p === '/api/profile/public' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Origem não confere.' });
      const { url } = await readJson(req);
      try {
        const data = await fetchPublicProfile(String(url || ''));
        const counts = { playlist: data.items.length, artist: 0, album: 0, track: 0 };
        return sendJson(res, 200, { ok: true, profile: data.profile, items: data.items,
          importedAt: data.importedAt, source: data.source, counts });
      } catch (err) {
        const message = String((err && err.message) || 'Não deu para ler o perfil público.');
        const status = /não encontrei|privado|não existir/i.test(message) ? 404
          : /link|perfil de usuário|reconhecer|cole/i.test(message) ? 400 : 502;
        return sendJson(res, status, { ok: false, error: message });
      }
    }
    if (p === '/api/search') {
      const q = url.searchParams.get('q') || '';
      if (!q.trim()) return sendJson(res, 200, { tracks: [], artists: [], albums: [], playlists: [], correction: null, top: null });
      return sendJson(res, 200, await searchCatalog(q));
    }
    if (p === '/api/suggest') {
      const q = url.searchParams.get('q') || '';
      if (q.trim().length < 2) return sendJson(res, 200, { suggestions: [], correction: null });
      const r = await searchCatalog(q);
      const suggestions = [...(r.artists || []).slice(0, 2), ...(r.tracks || []).slice(0, 6), ...(r.albums || []).slice(0, 2)];
      return sendJson(res, 200, { suggestions, correction: r.correction });
    }
    if (p === '/api/trending') return sendJson(res, 200, { tracks: await trendingBrazil() });
    if (p === '/api/artist') return sendJson(res, 200, await artistPage(url.searchParams.get('id') || '', url.searchParams.get('name') || ''));
    if (p === '/api/album') return sendJson(res, 200, await albumTracks(url.searchParams.get('id') || '', url.searchParams.get('title') || '', url.searchParams.get('artist') || ''));
    if (p === '/api/lyrics' && req.method === 'POST') {
      const { track } = await readJson(req);
      await ensurePreinstalledExtensions('letra');
      for (const ext of listExtensions().filter((e) => e.active && e.hooks.includes('lyrics'))) {
        const plan = buildSearchPlan(track);
        const r = await runExtension(ext.id, 'lyrics', { title: track.title, artist: track.artist, album: track.album,
          durationMs: track.durationSeconds ? track.durationSeconds * 1000 : undefined,
          isrc: plan.isrc || undefined, language: plan.language, languages: plan.languages,
          searchQueries: plan.queries });
        const lines = r.ok && r.result && (r.result.lines || r.result.synced || r.result.lyrics);
        if (lines) return sendJson(res, 200, { ok: true, extension: ext.name, lines });
      }
      return sendJson(res, 200, { ok: false, error: 'Nenhuma extensão forneceu letra para esta música.' });
    }
    if (p === '/api/extensions' && req.method === 'GET') {
      // Abrir a loja é o momento de tentar de novo se a rede falhou
      // na inicialização; roda em segundo plano e a tela acompanha.
      void ensurePreinstalledExtensions('abertura da loja');
      return sendJson(res, 200, { recommended: RECOMMENDED, installed: listExtensions(),
        bootstrap: extensionBootstrapSnapshot() });
    }
    if (p === '/api/extensions/test' && req.method === 'POST') {
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Origem não confere.' });
      const { id } = await readJson(req);
      return sendJson(res, 200, await testExtension(id));
    }

    if (p === '/api/extensions/preview' && req.method === 'POST') {
      const { link, zipBase64, localSlug } = await readJson(req);
      const ext = localSlug === 'elbert-fonte-completa' ? loadLocalExtension()
        : zipBase64 ? extensionFromZip(Buffer.from(zipBase64, 'base64'))
                            : await fetchExtensionFromLink(String(link || ''));
      // Guarda temporariamente para instalar após confirmação (sem executar nada)
      const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
      pending.set(token, ext);
      setTimeout(() => pending.delete(token), 10 * 60 * 1000);
      return sendJson(res, 200, { token, summary: manifestSummary(ext.manifest) });
    }
    if (p === '/api/extensions/install' && req.method === 'POST') {
      const { token, confirmed } = await readJson(req);
      if (!confirmed) return sendJson(res, 400, { error: 'Confirmação de permissões é obrigatória' });
      const ext = pending.get(token);
      if (!ext) return sendJson(res, 400, { error: 'Pré-visualização expirada, tente de novo' });
      pending.delete(token);
      const id = saveExtension(ext.manifest, ext.main, '');
      return sendJson(res, 200, { ok: true, id, installed: listExtensions(), bootstrap: extensionBootstrapSnapshot() });
    }
    if (p === '/api/extensions/toggle' && req.method === 'POST') {
      const { id, active } = await readJson(req);
      const metaPath = path.join(EXT_DIR, path.basename(String(id)), 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      meta.active = !!active;
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
      return sendJson(res, 200, { ok: true, installed: listExtensions() });
    }
    if (p === '/api/extensions/remove' && req.method === 'POST') {
      const { id } = await readJson(req);
      const removing = listExtensions().find((e) => e.id === path.basename(String(id)));
      if (removing) markPreinstalledRemoved(removing.sourceSlug ||
        (RECOMMENDED.find((e) => e.name === removing.name) || {}).slug);
      fs.rmSync(path.join(EXT_DIR, path.basename(String(id))), { recursive: true, force: true });
      return sendJson(res, 200, { ok: true, installed: listExtensions() });
    }
    if (p === '/api/resolve' && req.method === 'POST') {
      const { track } = await readJson(req);
      if (!track || !track.title) return sendJson(res, 400, { error: 'track.title é obrigatório' });
      const body2 = await Promise.resolve({}); return sendJson(res, 200, await resolveAudio(track, track.exclusions || track.excludeExtension));
    }
    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Rota não encontrada' });

    // arquivos estáticos
    let file = p === '/' ? '/index.html' : p;
    const full = path.normalize(path.join(PUBLIC, file));
    if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
      return res.end('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Página não encontrada</title><style>body{background:#121212;color:#fff;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px}a{color:#1db954}</style></head><body><main><h1>🎧 Ops, essa página não existe</h1><p>A música que você procura não está aqui.</p><p><a href="/">Voltar para o início</a></p></main></body></html>');
    }
    const ext = path.extname(full);
    const versioned = url.searchParams.get('v') === VERSION;
    // HTML e service worker NUNCA em cache; asset com ?v=versão é
    // imutável; sem versão, revalida sempre (mata cache antigo).
    const cacheControl = (ext === '.html' || file === '/sw.js')
      ? 'no-cache, no-store, must-revalidate'
      : versioned ? 'public, max-age=31536000, immutable' : 'no-cache, must-revalidate';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cacheControl, ...SECURITY_HEADERS });
    fs.createReadStream(full).pipe(res);
  } catch (err) {
    sendJson(res, 500, { error: String((err && err.message) || err) });
  }
});
const pending = new Map();
server.listen(PORT, HOST, () => {
  console.log('Web App de Músicas v' + VERSION + ' em http://' + HOST + ':' + PORT);
  void ensurePreinstalledExtensions('inicialização do servidor');
});
