'use strict';
/* Web App de Músicas — mesma experiência do app dentro do Muse:
   início limpo estilo Spotify, busca completa, player em tela cheia,
   extensões Myspoti, sem prévia nunca. */
const $ = (id) => document.getElementById(id);
const store = {
  get(k, fallback) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* cheio */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (sec) => { if (!sec && sec !== 0) return ''; sec = Math.max(0, Math.floor(sec));
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };
const audio = $('audio');
let queue = []; let queueIndex = -1; let shuffle = false; let repeat = false;
let currentTrack = null; let currentExtension = null; let currentCandidate = null; let resolveAbort = null;
let attemptState = null; // { trackId, extensions:Set, candidates:Set, diagnostics:[], tries }
let sleepTimer = null; let trendingCache = null;
let searchState = { q: '', data: null, filter: 'all', shown: 25 };
let authState = { configured: false, missing: [], authenticated: false, profile: null };
let libFilter = 'playlists';
const resolveCache = new Map();

const dataSaver = () => store.get('dataSaver', false) ||
  (navigator.connection && /2g/.test(navigator.connection.effectiveType || ''));
function renderDataSaver() {
  const label = dataSaver() ? 'Economia de dados ligada' : 'Economia de dados';
  for (const id of ['dataSaverBtn', 'dataSaverSide']) {
    const b = $(id); if (!b) continue;
    b.textContent = label; b.classList.toggle('active', dataSaver());
  }
}
function toggleDataSaver() { store.set('dataSaver', !store.get('dataSaver', false)); renderDataSaver(); renderPlaybackPrefs(); }
$('dataSaverBtn').addEventListener('click', toggleDataSaver);
$('dataSaverSide').addEventListener('click', toggleDataSaver);

// Qualidade 320/160/96 + modo rigoroso (só gravação oficial).
// Economia de dados força 96 kbps no pedido, sem apagar a escolha.
function playbackPrefs() {
  const qualityKbps = [320, 160, 96].includes(Number(store.get('qualityKbps', 320)))
    ? Number(store.get('qualityKbps', 320)) : 320;
  return { qualityKbps, strict: store.get('strictMatch', true) !== false,
    dataSaver: Boolean(dataSaver()) };
}
function renderPlaybackPrefs() {
  const prefs = playbackPrefs();
  document.querySelectorAll('#qualityRow [data-quality]').forEach((b) => {
    const active = Number(b.dataset.quality) === prefs.qualityKbps;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
    b.textContent = b.dataset.quality + ' kbps' +
      (prefs.dataSaver && Number(b.dataset.quality) === 96 ? ' (economia)' : '');
  });
  const strictBtn = $('strictBtn');
  if (strictBtn) {
    strictBtn.textContent = prefs.strict
      ? 'Modo rigoroso ligado — só a gravação oficial'
      : 'Modo rigoroso desligado — aceita ao vivo/acústico';
    strictBtn.classList.toggle('active', prefs.strict);
    strictBtn.setAttribute('aria-pressed', String(prefs.strict));
  }
}
document.querySelectorAll('#qualityRow [data-quality]').forEach((b) =>
  b.addEventListener('click', () => {
    store.set('qualityKbps', Number(b.dataset.quality));
    resolveCache.clear(); renderPlaybackPrefs();
  }));
if ($('strictBtn')) $('strictBtn').addEventListener('click', () => {
  store.set('strictMatch', !playbackPrefs().strict);
  resolveCache.clear(); renderPlaybackPrefs();
});

// ---------- navegação ----------
let lastScreen = 'home';
function show(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
  document.querySelectorAll('[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === name));
  if (name !== 'artist' && name !== 'album') lastScreen = name;
  window.scrollTo(0, 0);
  if (name === 'library') { renderLibrary(); void maybeAutoSyncOfficial(); }
  if (name === 'extensions') loadExtensions();
  if (name === 'search') renderSearchEmpty();
  if (name === 'home') renderHome();
}
document.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => show(b.dataset.nav)));
document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => show(lastScreen)));

// ---------- componentes ----------
function trackRow(t, list, i, opts = {}) {
  const row = document.createElement('div'); row.className = 'row';
  const playing = currentTrack && currentTrack.id === t.id;
  row.innerHTML = '<img loading="lazy" alt="" src="' + esc(t.cover || '') + '">' +
    '<div class="grow"><div class="title' + (playing ? ' playing' : '') + '">' + esc(t.title) + '</div>' +
    '<div class="sub">' + esc([t.artist, t.album, t.year].filter(Boolean).join(' · ')) + '</div></div>' +
    (t.durationSeconds ? '<span class="dur">' + fmt(t.durationSeconds) + '</span>' : '') +
    (opts.save ? '<button class="savebtn">Salvar</button>' : '') +
    '<button class="playbtn" aria-label="Tocar">▶</button>';
  const play = () => { queue = list.slice(); playAt(i); };
  row.querySelector('.playbtn').addEventListener('click', (e) => { e.stopPropagation(); play(); });
  row.addEventListener('click', play);
  const save = row.querySelector('.savebtn');
  if (save) save.addEventListener('click', (e) => { e.stopPropagation(); saveToLibrary(t); save.textContent = '✓ Salvo'; });
  return row;
}
function entityRow(item) {
  const row = document.createElement('div'); row.className = 'row';
  const round = item.kind === 'artist' ? ' class="round"' : '';
  row.innerHTML = '<img loading="lazy" alt=""' + round + ' src="' + esc(item.cover || '') + '">' +
    '<div class="grow"><div class="title">' + esc(item.title) + '</div>' +
    '<div class="sub">' + esc(item.kind === 'artist' ? (item.subtitle || 'Artista')
      : [item.artist, item.year, item.trackCount ? item.trackCount + ' músicas' : ''].filter(Boolean).join(' · ') || item.subtitle || '') + '</div></div>';
  row.addEventListener('click', () => openEntity(item));
  return row;
}
function card(item, list, i) {
  const el = document.createElement('button'); el.className = 'card';
  el.innerHTML = '<img loading="lazy" alt="" src="' + esc(item.cover || '') + '">' +
    '<div class="title">' + esc(item.title) + '</div><div class="sub">' +
    esc(item.kind === 'track' ? item.artist : (item.artist || item.subtitle || '')) + '</div>';
  el.addEventListener('click', () => {
    if (item.kind === 'track') { queue = list.slice(); playAt(i); } else openEntity(item);
  });
  return el;
}
function openEntity(item) {
  if (item.kind === 'artist') openArtist(item);
  else if (item.kind === 'album') openAlbum(item);
  else if (item.kind === 'playlist') { show('search'); $('searchInput').value = item.title; doSearch(); }
  else if (item.kind === 'track') { queue = [item]; playAt(0); }
}

// ---------- início ----------
$('greeting').textContent = (() => { const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; })();
async function getTrending() {
  if (trendingCache) return trendingCache;
  const r = await fetch('/api/trending').then((x) => x.json()).catch(() => ({}));
  trendingCache = r.tracks || [];
  return trendingCache;
}
async function renderHome() {
  const recent = store.get('recent', []);
  const lib = store.get('library', []);
  const profile = store.get('profile', null);
  const shortcuts = [];
  for (const t of [...recent, ...lib]) if (!shortcuts.some((x) => x.id === t.id)) shortcuts.push(t);
  const grid = $('shortcutGrid'); grid.innerHTML = '';
  const trending = await getTrending();
  for (const t of trending) if (shortcuts.length < 6 && !shortcuts.some((x) => x.id === t.id)) shortcuts.push(t);
  shortcuts.slice(0, 6).forEach((t, i) => {
    const b = document.createElement('button'); b.className = 'shortcut';
    b.innerHTML = (t.cover ? '<img loading="lazy" alt="" src="' + esc(t.cover) + '">' : '<div class="tile-icon">♪</div>') +
      '<span>' + esc(t.title) + '</span>';
    b.addEventListener('click', () => { queue = shortcuts.slice(); playAt(i); });
    grid.appendChild(b);
  });
  const extra = [
    { icon: '▤', label: 'Playlists', bg: '#5038a0', go: () => { libFilter = 'playlists'; show('library'); } },
    { icon: '✚', label: 'Extensões', bg: '#1db954', go: () => show('extensions') },
  ];
  for (const e of extra) {
    const b = document.createElement('button'); b.className = 'shortcut';
    b.innerHTML = '<div class="tile-icon" style="background:' + e.bg + ';color:#fff">' + e.icon + '</div><span>' + e.label + '</span>';
    b.addEventListener('click', e.go);
    grid.appendChild(b);
  }
  const tRow = $('trendingRow'); tRow.innerHTML = '';
  trending.forEach((t, i) => tRow.appendChild(card(t, trending, i)));
  const artists = profile && profile.items ? profile.items.filter((x) => x.kind === 'artist').slice(0, 10) : [];
  const fy = $('forYouRow'); fy.innerHTML = '';
  if (artists.length) {
    for (const a of artists) {
      const item = { kind: 'artist', id: a.spotifyId ? 'spotify-artist:' + a.spotifyId : '', title: a.title, subtitle: a.subtitle, cover: a.imageUrl || '' };
      fy.appendChild(card(item, [], 0));
    }
  } else {
    trending.slice(10, 20).forEach((t, i) => fy.appendChild(card(t, trending.slice(10, 20), i)));
  }
  const rl = $('recentList'); rl.innerHTML = '';
  if (!recent.length) rl.innerHTML = '<p class="muted">Suas músicas recentes aparecem aqui.</p>';
  recent.slice(0, 10).forEach((t, i) => rl.appendChild(trackRow(t, recent, i)));
}

// ---------- busca ----------
const CATEGORIES = [
  ['Música', '#e13300', 'top brasil'], ['Pop', '#148a08', 'pop hits'], ['Rock', '#e8115b', 'rock'],
  ['Eletrônica', '#477d95', 'electronic dance'], ['Sertanejo', '#ba5d07', 'sertanejo'],
  ['Funk', '#8d67ab', 'funk'], ['Hip Hop', '#bc5900', 'hip hop'], ['Anos 2000', '#7358ff', 'anos 2000'],
];
async function renderSearchEmpty() {
  if (searchState.data) return;
  $('searchEmpty').hidden = false; $('searchResults').hidden = true;
  const recents = store.get('searches', []);
  const box = $('recentSearches'); box.innerHTML = '';
  if (recents.length) {
    box.innerHTML = '<h2>Buscas recentes</h2>';
    const list = document.createElement('div'); list.className = 'list';
    recents.slice(0, 6).forEach((q) => {
      const row = document.createElement('div'); row.className = 'row';
      row.innerHTML = '<div class="grow"><div class="title">↺ ' + esc(q) + '</div></div><button aria-label="Apagar">✕</button>';
      row.addEventListener('click', () => { $('searchInput').value = q; doSearch(); });
      row.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        store.set('searches', store.get('searches', []).filter((x) => x !== q));
        renderSearchEmpty();
      });
      list.appendChild(row);
    });
    box.appendChild(list);
  }
  const trending = await getTrending();
  const ts = $('trendingSearch'); ts.innerHTML = '';
  trending.slice(0, 6).forEach((t, i) => ts.appendChild(trackRow(t, trending, i)));
  const grid = $('categoryGrid'); grid.innerHTML = '';
  CATEGORIES.forEach(([label, color, q], i) => {
    const b = document.createElement('button'); b.className = 'category';
    b.style.background = color;
    const cover = trending[i * 2] && trending[i * 2].cover;
    b.innerHTML = esc(label) + (cover ? '<img loading="lazy" alt="" src="' + esc(cover) + '">' : '');
    b.addEventListener('click', () => { $('searchInput').value = q; doSearch(); });
    grid.appendChild(b);
  });
}
let suggestTimer;
$('searchInput').addEventListener('input', (e) => {
  clearTimeout(suggestTimer);
  const q = e.target.value.trim();
  if (q.length < 2) { $('suggestions').hidden = true; return; }
  suggestTimer = setTimeout(async () => {
    const r = await fetch('/api/suggest?q=' + encodeURIComponent(q)).then((x) => x.json()).catch(() => ({}));
    const box = $('suggestions'); box.innerHTML = '';
    if (r.correction) {
      const p = document.createElement('p'); p.className = 'correction';
      p.innerHTML = 'Você quis dizer <b>' + esc(r.correction) + '</b>?';
      p.querySelector('b').addEventListener('click', () => { $('searchInput').value = r.correction; doSearch(); });
      box.appendChild(p);
    }
    const tracks = (r.suggestions || []).filter((x) => x.kind === 'track');
    (r.suggestions || []).forEach((item) => {
      if (item.kind === 'track') box.appendChild(trackRow(item, tracks, tracks.indexOf(item)));
      else box.appendChild(entityRow(item));
    });
    box.hidden = !box.children.length;
  }, 280);
});
$('searchBtn').addEventListener('click', doSearch);
$('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
$('voiceBtn').addEventListener('click', () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { $('searchStatus').textContent = 'Busca por voz não suportada neste aparelho.'; return; }
  const rec = new SR(); rec.lang = 'pt-BR';
  rec.onresult = (e) => { $('searchInput').value = e.results[0][0].transcript; doSearch(); };
  rec.start();
});
async function doSearch() {
  const q = $('searchInput').value.trim();
  if (!q) return;
  $('suggestions').hidden = true;
  $('searchEmpty').hidden = true; $('searchResults').hidden = false;
  $('searchStatus').textContent = 'Buscando…';
  $('results').innerHTML = ''; $('topResult').innerHTML = ''; $('correction').innerHTML = '';
  const searches = [q, ...store.get('searches', []).filter((x) => x !== q)].slice(0, 12);
  store.set('searches', searches);
  try {
    const data = await fetch('/api/search?q=' + encodeURIComponent(q)).then((x) => x.json());
    searchState = { q, data, filter: 'all', shown: 25 };
    document.querySelectorAll('#filterRow .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
    renderResults();
    if (!dataSaver()) preResolve((data.tracks || []).slice(0, 3));
  } catch (err) { $('searchStatus').textContent = 'Erro na busca: ' + err.message; }
}
document.querySelectorAll('#filterRow .chip').forEach((c) => c.addEventListener('click', () => {
  searchState.filter = c.dataset.filter; searchState.shown = 25;
  document.querySelectorAll('#filterRow .chip').forEach((x) => x.classList.toggle('active', x === c));
  renderResults();
}));
$('sortSelect').addEventListener('change', renderResults);
$('showMore').addEventListener('click', () => { searchState.shown += 25; renderResults(); });
function sortedTracks(tracks) {
  const mode = $('sortSelect').value;
  const arr = tracks.slice();
  if (mode === 'new') arr.sort((a, b) => String(b.year || '').localeCompare(String(a.year || '')));
  if (mode === 'old') arr.sort((a, b) => String(a.year || '9999').localeCompare(String(b.year || '9999')));
  return arr;
}
function renderResults() {
  const { q, data, filter, shown } = searchState;
  if (!data) return;
  const tracks = sortedTracks(data.tracks || []);
  $('correction').innerHTML = data.correction
    ? 'Você quis dizer <b>' + esc(data.correction) + '</b>? Mostrando resultados para “' + esc(q) + '”.' : '';
  if (data.correction) $('correction').querySelector('b').addEventListener('click', () => {
    $('searchInput').value = data.correction; doSearch();
  });
  $('searchStatus').textContent = 'Resultados para “' + q + '” · ' + tracks.length + ' músicas · toque para tocar aqui dentro';
  const topBox = $('topResult'); topBox.innerHTML = '';
  if (filter === 'all' && data.top) {
    const top = data.top;
    const el = document.createElement('div');
    el.innerHTML = '<h2>Resultado principal</h2>';
    const b = document.createElement('button'); b.className = 'top-card';
    b.innerHTML = '<img alt=""' + (top.kind === 'artist' ? ' class="round"' : '') + ' src="' + esc(top.cover || '') + '">' +
      '<div><div class="title">' + esc(top.title) + '</div><div class="muted">' +
      esc(top.kind === 'artist' ? 'Artista' : [top.artist, top.album].filter(Boolean).join(' · ')) + '</div></div>';
    b.addEventListener('click', () => {
      if (top.kind === 'track') { queue = tracks; playAt(tracks.findIndex((t) => t.id === top.id)); }
      else openEntity(top);
    });
    el.appendChild(b); topBox.appendChild(el);
  }
  const box = $('results'); box.innerHTML = '';
  const section = (title, items, render) => {
    if (!items.length) return;
    const h = document.createElement('h2'); h.textContent = title; box.appendChild(h);
    const list = document.createElement('div'); list.className = 'list';
    items.forEach((item, i) => list.appendChild(render(item, i)));
    box.appendChild(list);
  };
  if (filter === 'all' || filter === 'tracks')
    section('Músicas', tracks.slice(0, shown), (t, i) => trackRow(t, tracks, i, { save: true }));
  if (filter === 'all' || filter === 'albums')
    section('Álbuns', (data.albums || []).slice(0, filter === 'all' ? 6 : shown), (a) => entityRow(a));
  if (filter === 'all' || filter === 'artists')
    section('Artistas', (data.artists || []).slice(0, filter === 'all' ? 6 : shown), (a) => entityRow(a));
  if (filter === 'all' || filter === 'playlists')
    section('Playlists', (data.playlists || []).slice(0, filter === 'all' ? 6 : shown), (a) => entityRow(a));
  $('showMore').hidden = !(filter === 'tracks' || filter === 'all') || tracks.length <= shown;
}

// ---------- artista / álbum ----------
async function openArtist(item) {
  show('artist');
  $('artistHead').innerHTML = '<p class="muted">Carregando artista…</p>';
  $('artistPopular').innerHTML = ''; $('artistAlbums').innerHTML = '';
  try {
    const r = await fetch('/api/artist?id=' + encodeURIComponent(item.id || '') +
      '&name=' + encodeURIComponent(item.title)).then((x) => x.json());
    const cover = (r.artist && r.artist.cover) || item.cover || '';
    $('artistHead').innerHTML = '<div class="head-card">' +
      (cover ? '<img class="round" alt="" src="' + esc(cover) + '">' : '') +
      '<div><div class="muted">Artista</div><div class="title">' + esc(item.title) + '</div>' +
      '<div class="muted">' + esc(item.subtitle || '') + '</div></div></div>';
    const pop = r.popular || [];
    pop.forEach((t, i) => $('artistPopular').appendChild(trackRow(t, pop, i, { save: true })));
    (r.albums || []).forEach((a) => $('artistAlbums').appendChild(card(a, [], 0)));
    if (!pop.length) $('artistPopular').innerHTML = '<p class="muted">Nenhuma música encontrada.</p>';
  } catch (err) { $('artistHead').innerHTML = '<p class="muted">Erro: ' + esc(err.message) + '</p>'; }
}
async function openAlbum(item) {
  show('album');
  $('albumHead').innerHTML = '<p class="muted">Carregando álbum…</p>';
  $('albumTracks').innerHTML = '';
  try {
    const r = await fetch('/api/album?id=' + encodeURIComponent(item.id || '') +
      '&title=' + encodeURIComponent(item.title) + '&artist=' + encodeURIComponent(item.artist || '')).then((x) => x.json());
    const a = r.album || item;
    $('albumHead').innerHTML = '<div class="head-card">' +
      (a.cover ? '<img alt="" src="' + esc(a.cover) + '">' : '') +
      '<div><div class="muted">Álbum</div><div class="title">' + esc(a.title) + '</div>' +
      '<div class="muted">' + esc([a.artist, item.year].filter(Boolean).join(' · ')) + '</div></div></div>';
    const tracks = r.tracks || [];
    tracks.forEach((t, i) => $('albumTracks').appendChild(trackRow(t, tracks, i, { save: true })));
    if (!tracks.length) $('albumTracks').innerHTML = '<p class="muted">Nenhuma faixa encontrada.</p>';
  } catch (err) { $('albumHead').innerHTML = '<p class="muted">Erro: ' + esc(err.message) + '</p>'; }
}

// ---------- player ----------
// Resolução pelo aparelho primeiro: o navegador busca o áudio
// (YouTube só áudio + JioSaavn) pelo endereço residencial do
// usuário, sem senha e sem cookies. Se o CORS ou o serviço
// barrar, cai para o servidor (reserva) com as fontes de lá.
async function resolveTrack(t, exclusions, signal, onStage) {
  const prefs = playbackPrefs();
  const diagnostics = [];
  if (window.DeviceResolver) {
    try {
      const local = await window.DeviceResolver.resolve(t, prefs,
        { exclusions, signal, budgetMs: 12000, onStage });
      diagnostics.push(...(local.diagnostics || []));
      if (local.ok) return local;
    } catch (err) {
      if (signal && signal.aborted) throw err;
      diagnostics.push({ extension: 'Aparelho',
        error: 'busca no aparelho falhou: ' + err.message });
    }
  }
  if (onStage) onStage('Etapa 2/3: servidor de reserva (fontes do servidor)');
  const payload = Object.assign({}, t, { exclusions, prefs });
  const r = await fetch('/api/resolve', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track: payload }), signal }).then((x) => x.json());
  r.diagnostics = [...diagnostics, ...(r.diagnostics || [])];
  return r;
}
function preResolve(tracks) {
  for (const t of tracks) {
    if (resolveCache.has(t.id)) continue;
    resolveTrack(t, { extensions: [], candidates: [] }, null, null)
      .then((r) => { if (r.ok) resolveCache.set(t.id, r); }).catch(() => {});
  }
}
function setPlayerState(html, isError) {
  const box = $('playerState');
  box.innerHTML = html ? '<div class="state-panel' + (isError ? ' error' : '') + '">' + html + '</div>' : '';
}
const MAX_RESOLVE_TRIES = 3; // de novo sem o candidato curto, nas fontes
async function playAt(i, opts) {
  queueIndex = i;
  const t = queue[i]; if (!t) return;
  const fresh = !opts || !opts.keepAttempt;
  if (fresh || !attemptState || attemptState.trackId !== t.id)
    attemptState = { trackId: t.id, extensions: new Set(), candidates: new Set(),
      diagnostics: [], tries: 0 };
  if (opts && opts.excludeExtension) attemptState.extensions.add(opts.excludeExtension);
  currentTrack = t;
  openPlayer();
  $('playerCover').src = t.cover || '';
  $('playerTitle').textContent = t.title;
  $('playerArtist').textContent = [t.artist, t.album, t.year].filter(Boolean).join(' · ');
  $('miniCover').src = t.cover || '';
  $('miniTitle').textContent = t.title;
  $('miniArtist').textContent = t.artist || '';
  $('miniplayer').hidden = false;
  $('playerSource').textContent = '';
  $('lyricsBox').hidden = true;
  $('lyricsBtn').classList.remove('on');
  $('shareNotice').textContent = '';
  updateLike(); updateDownloadBadge(); renderQueue();
  paintGradient(t.cover);
  audio.pause(); audio.removeAttribute('src');
  const started = Date.now();
  const note = attemptState.tries
    ? 'O áudio anterior era curto e foi descartado — tentando de novo sem ele. Sem prévia: ou toca inteira, ou mostra o erro.'
    : 'Primeiro busca no seu aparelho (seu endereço), depois no servidor de reserva. Sem prévia.';
  setPlayerState('<span class="spinner"></span><span class="state-title">Buscando áudio completo…</span>' +
    '<p class="muted"><span id="loadSecs">0</span>s · <span id="loadStage">Etapa 1/3: buscando no seu aparelho</span><br>' + esc(note) + '</p>' +
    '<div class="row-btns"><button id="cancelLoad">Cancelar</button></div>');
  let stageText = 'Etapa 1/3: buscando no seu aparelho';
  const tick = setInterval(() => {
    const secs = Math.round((Date.now() - started) / 1000);
    const el = $('loadSecs'); if (el) el.textContent = secs;
    const stage = $('loadStage');
    if (stage) stage.textContent = secs >= 18
      ? 'Etapa 3/3: finalizando (erro claro se não achar)' : stageText;
  }, 500);
  if (resolveAbort) resolveAbort.abort();
  resolveAbort = new AbortController();
  $('cancelLoad').addEventListener('click', () => {
    resolveAbort.abort(); clearInterval(tick);
    setPlayerState('<span class="state-title">Busca cancelada</span>' +
      '<div class="row-btns"><button id="retryLoad" class="primary">Tentar de novo</button></div>', true);
    $('retryLoad').addEventListener('click', () => playAt(queueIndex));
  });
  try {
    attemptState.tries++;
    const exclusions = { extensions: [...attemptState.extensions],
      candidates: [...attemptState.candidates] };
    let r = !exclusions.extensions.length && !exclusions.candidates.length &&
      resolveCache.get(t.id);
    if (!r) {
      const hardStop = setTimeout(() => resolveAbort.abort(), 30000);
      try {
        r = await resolveTrack(t, exclusions, resolveAbort.signal,
          (stage) => { stageText = stage; });
      } finally { clearTimeout(hardStop); }
    }
    clearInterval(tick);
    if (currentTrack !== t) return;
    for (const d of r.diagnostics || []) {
      const old = attemptState.diagnostics.findIndex((x) => x.extension === d.extension);
      if (old >= 0) attemptState.diagnostics[old] = d; else attemptState.diagnostics.push(d);
    }
    if (!r.ok) {
      // Erro final só depois de esgotar as fontes, com diagnóstico.
      const diag = attemptState.diagnostics.map((d) =>
        esc(d.extension) + ': ' + esc(d.error || 'ok')).join('<br>');
      setPlayerState('<span class="state-title">Não consegui tocar esta música inteira agora</span>' +
        '<p class="muted">' + esc(r.error || '') + (diag ? '<br>' + diag : '') + '</p>' +
        '<div class="row-btns"><button id="retryLoad" class="primary">Tentar de novo</button>' +
        (queue.length > 1 ? '<button id="skipLoad">Pular para a próxima</button>' : '') + '</div>', true);
      $('retryLoad').addEventListener('click', () => playAt(queueIndex));
      const skip = $('skipLoad'); if (skip) skip.addEventListener('click', next);
      return;
    }
    currentExtension = r.extension;
    currentCandidate = r.candidate || null;
    resolveCache.set(t.id, r);
    setPlayerState('');
    $('playerSource').textContent = 'Tocando inteira · ' + r.extension;
    audio.src = r.url;
    await audio.play();
    pushRecent(t);
    if (!dataSaver() && queue[queueIndex + 1]) preResolve([queue[queueIndex + 1]]);
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist,
        album: t.album || '', artwork: t.cover ? [{ src: t.cover }] : [] });
      navigator.mediaSession.setActionHandler('nexttrack', next);
      navigator.mediaSession.setActionHandler('previoustrack', prev);
    }
  } catch (err) {
    clearInterval(tick);
    if (err.name === 'AbortError') return;
    setPlayerState('<span class="state-title">Erro ao buscar o áudio</span><p class="muted">' + esc(err.message) + '</p>' +
      '<div class="row-btns"><button id="retryLoad" class="primary">Tentar de novo</button></div>', true);
    $('retryLoad').addEventListener('click', () => playAt(queueIndex));
  }
}

function paintGradient(cover) {
  const root = document.documentElement;
  root.style.setProperty('--cover-rgb', '58,58,58');
  if (!cover) return;
  const img = new Image(); img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 8;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 8, 8);
      const d = ctx.getImageData(0, 0, 8, 8).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
      // capa clara não pode clarear o player: teto de luminância
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (lum > 110) { const k = 110 / lum; r = Math.round(r * k); g = Math.round(g * k); b = Math.round(b * k); }
      // cor viva p/ cartão de letra; gradiente escurece p/ preto no CSS
      root.style.setProperty('--cover-rgb', r + ',' + g + ',' + b);
    } catch { /* capa sem CORS: mantém fundo padrão */ }
  };
  img.src = cover;
}
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
const ICON_NEXT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>';
const ICON_HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.7-10-9.3C.4 8.6 2.3 5 5.7 5c2 0 3.4 1.1 4.3 2.4h4C15 6.1 16.3 5 18.3 5c3.4 0 5.3 3.6 3.7 6.7C19.5 16.3 12 21 12 21z" transform="scale(.94) translate(.8 0)"/></svg>';
function setPlayIcons() {
  const icon = audio.paused ? ICON_PLAY : ICON_PAUSE;
  $('playBtn').innerHTML = icon;
  $('miniPlay').innerHTML = icon;
}
$('miniNext').innerHTML = ICON_NEXT;
$('likeBtn').innerHTML = ICON_HEART;
setPlayIcons();
function openPlayer() { $('playerOverlay').hidden = false; }
function closePlayer() { $('playerOverlay').hidden = true; }
$('playerClose').addEventListener('click', closePlayer);
$('miniplayer').addEventListener('click', (e) => {
  if (e.target.closest('button')) return;
  openPlayer();
});
function togglePlay() { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); }
$('playBtn').addEventListener('click', togglePlay);
$('miniPlay').addEventListener('click', togglePlay);

audio.addEventListener('loadedmetadata', () => {
  const expected = Number(currentTrack && currentTrack.durationSeconds) || 0;
  const actual = Number(audio.duration) || 0;
  if (expected > 60 && actual > 0 && (actual < 60 || actual < expected * 0.8)) {
    // Áudio curto no aparelho: descarta só o candidato e pede outra
    // resolução nas fontes, até achar completo.
    audio.pause(); audio.removeAttribute('src'); audio.load();
    resolveCache.delete(currentTrack.id);
    $('playerSource').textContent = '';
    if (!attemptState || attemptState.trackId !== currentTrack.id)
      attemptState = { trackId: currentTrack.id, extensions: new Set(),
        candidates: new Set(), diagnostics: [], tries: 0 };
    if (currentCandidate) attemptState.candidates.add(currentCandidate);
    attemptState.diagnostics.push({ extension: currentExtension || 'Fonte',
      error: 'devolveu só ' + Math.round(actual) + 's de ' +
        Math.round(expected) + 's — candidato descartado' });
    if (attemptState.tries < MAX_RESOLVE_TRIES) {
      playAt(queueIndex, { keepAttempt: true });
      return;
    }
    const diag = attemptState.diagnostics.map((d) =>
      esc(d.extension) + ': ' + esc(d.error || 'ok')).join('<br>');
    setPlayerState('<span class="state-title">Não consegui tocar esta música inteira agora</span>' +
      '<p class="muted">Áudio curto rejeitado — nada foi tocado.' +
      (diag ? '<br>' + diag : '') + '</p>' +
      '<div class="row-btns"><button id="retryLoad" class="primary">Tentar de novo</button>' +
      (queue.length > 1 ? '<button id="skipLoad">Pular para a próxima</button>' : '') + '</div>', true);
    $('retryLoad').addEventListener('click', () => playAt(queueIndex));
    const skip = $('skipLoad'); if (skip) skip.addEventListener('click', next);
  }
});
audio.addEventListener('play', setPlayIcons);
audio.addEventListener('pause', setPlayIcons);
audio.addEventListener('ended', () => {
  if (repeat) { audio.currentTime = 0; audio.play(); } else next();
});
audio.addEventListener('timeupdate', () => {
  const dur = audio.duration || (currentTrack && currentTrack.durationSeconds) || 0;
  if (dur) {
    const pct = Math.min(100, audio.currentTime / dur * 100);
    $('progress').value = Math.round(pct * 10);
    $('progress').style.setProperty('--fill', pct + '%');
    $('miniProgressFill').style.width = pct + '%';
  }
  $('timeNow').textContent = fmt(audio.currentTime);
  $('timeLeft').textContent = '-' + fmt(Math.max(0, dur - audio.currentTime));
  syncLyrics();
});
$('progress').addEventListener('input', (e) => {
  e.target.style.setProperty('--fill', (e.target.value / 10) + '%');
  if (audio.duration) audio.currentTime = (e.target.value / 1000) * audio.duration;
});
function next() {
  if (!queue.length) return;
  playAt(shuffle ? Math.floor(Math.random() * queue.length) : (queueIndex + 1) % queue.length);
}
function prev() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  if (queue.length) playAt((queueIndex - 1 + queue.length) % queue.length);
}
$('nextBtn').addEventListener('click', next);
$('miniNext').addEventListener('click', next);
$('prevBtn').addEventListener('click', prev);
$('shuffleBtn').addEventListener('click', (e) => { shuffle = !shuffle; e.currentTarget.classList.toggle('on', shuffle); e.currentTarget.setAttribute('aria-pressed', shuffle); });
$('repeatBtn').addEventListener('click', (e) => { repeat = !repeat; e.currentTarget.classList.toggle('on', repeat); e.currentTarget.setAttribute('aria-pressed', repeat); });
document.querySelectorAll('#speedRow .chip').forEach((c) => c.addEventListener('click', () => {
  audio.playbackRate = Number(c.dataset.speed);
  document.querySelectorAll('#speedRow .chip').forEach((x) => x.classList.toggle('active', x === c));
}));
document.querySelectorAll('#sleepRow .chip').forEach((c) => c.addEventListener('click', () => {
  clearTimeout(sleepTimer);
  const active = c.classList.contains('active');
  document.querySelectorAll('#sleepRow .chip').forEach((x) => x.classList.remove('active'));
  if (!active) {
    c.classList.add('active');
    sleepTimer = setTimeout(() => { audio.pause(); c.classList.remove('active'); }, Number(c.dataset.sleep) * 60000);
  }
}));
// fila
$('playerQueueBtn').addEventListener('click', () => {
  $('queueBox').hidden = !$('queueBox').hidden; renderQueue();
});
function renderQueue() {
  const box = $('queueList'); if (!box) return;
  box.innerHTML = '';
  queue.forEach((t, i) => {
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = '<img loading="lazy" alt="" src="' + esc(t.cover || '') + '">' +
      '<div class="grow"><div class="title' + (i === queueIndex ? ' playing' : '') + '">' + esc(t.title) + '</div>' +
      '<div class="sub">' + esc(t.artist || '') + '</div></div>' +
      '<button data-move="-1" aria-label="Subir">↑</button><button data-move="1" aria-label="Descer">↓</button>';
    row.addEventListener('click', (e) => { if (!e.target.closest('[data-move]')) playAt(i); });
    row.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const j = i + Number(b.dataset.move);
      if (j < 0 || j >= queue.length) return;
      [queue[i], queue[j]] = [queue[j], queue[i]];
      if (queueIndex === i) queueIndex = j; else if (queueIndex === j) queueIndex = i;
      renderQueue();
    }));
    box.appendChild(row);
  });
}
// curtir / adicionar / baixar / letra
function liked() { return store.get('liked', []); }
function updateLike() {
  const on = currentTrack && liked().some((x) => x.id === currentTrack.id);
  $('likeBtn').innerHTML = ICON_HEART;
  $('likeBtn').classList.toggle('on', !!on);
  $('likeBtn').setAttribute('aria-pressed', !!on);
}
$('likeBtn').addEventListener('click', () => {
  if (!currentTrack) return;
  let list = liked();
  list = list.some((x) => x.id === currentTrack.id)
    ? list.filter((x) => x.id !== currentTrack.id) : [currentTrack, ...list];
  store.set('liked', list); updateLike();
});
$('addBtn').addEventListener('click', () => { if (currentTrack) { saveToLibrary(currentTrack); $('addBtn').classList.add('on'); } });
function updateDownloadBadge() {
  $('downloadBadge').hidden = !(currentTrack && store.get('downloaded', []).includes(currentTrack.id));
}
$('downloadBtn').addEventListener('click', async () => {
  if (!audio.src || !currentTrack) return;
  try {
    const cache = await caches.open('musicas-offline');
    await cache.add(audio.src);
    const list = store.get('downloaded', []);
    if (!list.includes(currentTrack.id)) { list.push(currentTrack.id); store.set('downloaded', list); }
    saveToLibrary(currentTrack); updateDownloadBadge();
  } catch { setPlayerState('<span class="state-title">Não deu para baixar agora</span>', true); }
});
let lyricLines = [];
$('lyricsBtn').addEventListener('click', async () => {
  const box = $('lyricsBox');
  box.hidden = !box.hidden;
  $('lyricsBtn').classList.toggle('on', !box.hidden);
  if (box.hidden || !currentTrack) return;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  box.innerHTML = '<h3>Letra</h3><p class="muted">Buscando letra…</p>';
  const r = await fetch('/api/lyrics', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track: currentTrack }) }).then((x) => x.json()).catch(() => ({}));
  if (!r.ok) { box.innerHTML = '<h3>Letra</h3><p class="muted">' + esc(r.error || 'Sem letra.') + '</p>'; lyricLines = []; return; }
  lyricLines = (Array.isArray(r.lines) ? r.lines : []).map((l) =>
    typeof l === 'string' ? { text: l, time: null } : { text: l.text || l.line || '', time: l.time ?? l.start ?? null });
  box.innerHTML = '<h3>Letra</h3>' + (lyricLines.map((l) => '<div class="line">' + esc(l.text) + '</div>').join('') ||
    '<p class="muted">Letra vazia.</p>');
});
function syncLyrics() {
  if (!lyricLines.length || $('lyricsBox').hidden) return;
  let idx = -1;
  lyricLines.forEach((l, i) => { if (l.time != null && audio.currentTime >= l.time) idx = i; });
  [...$('lyricsBox').querySelectorAll('.line')].forEach((el, i) => el.classList.toggle('now', i === idx));
}
// mais opções (adicionar/baixar/dormir/velocidade) e compartilhar
$('playerMoreBtn').addEventListener('click', () => {
  const box = $('playerMore');
  box.hidden = !box.hidden;
  $('playerMoreBtn').setAttribute('aria-expanded', !box.hidden);
  if (!box.hidden) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('shareBtn').addEventListener('click', async () => {
  if (!currentTrack) return;
  const text = currentTrack.title + (currentTrack.artist ? ' — ' + currentTrack.artist : '');
  const url = currentTrack.url || location.href;
  try {
    if (navigator.share) { await navigator.share({ title: text, text, url }); return; }
    throw new Error('sem compartilhamento nativo');
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    try {
      await navigator.clipboard.writeText(text + ' ' + url);
      $('shareNotice').textContent = 'Link copiado ✓';
    } catch { $('shareNotice').textContent = text; }
    setTimeout(() => { $('shareNotice').textContent = ''; }, 3000);
  }
});
// gestos
let touchStart = null;
$('playerOverlay').addEventListener('touchstart', (e) => {
  touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
}, { passive: true });
$('playerOverlay').addEventListener('touchend', (e) => {
  if (!touchStart) return;
  const dx = e.changedTouches[0].clientX - touchStart.x;
  const dy = e.changedTouches[0].clientY - touchStart.y;
  if (dy > 90 && Math.abs(dy) > Math.abs(dx)) closePlayer();
  else if (dx < -80) next();
  else if (dx > 80) prev();
  touchStart = null;
}, { passive: true });
document.addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  if (e.code === 'Space' && currentTrack) { e.preventDefault(); togglePlay(); }
  if (e.code === 'ArrowRight' && currentTrack) next();
  if (e.code === 'ArrowLeft' && currentTrack) prev();
});

// ---------- biblioteca / perfil ----------
function saveToLibrary(t) {
  const lib = store.get('library', []);
  if (!lib.some((x) => x.id === t.id)) { lib.unshift(t); store.set('library', lib); }
}
function pushRecent(t) {
  const rec = [t, ...store.get('recent', []).filter((x) => x.id !== t.id)].slice(0, 20);
  store.set('recent', rec);
}
document.querySelectorAll('#libraryFilters .chip').forEach((c) => c.addEventListener('click', () => {
  libFilter = c.dataset.lib;
  document.querySelectorAll('#libraryFilters .chip').forEach((x) => x.classList.toggle('active', x === c));
  renderLibrary();
}));
function renderLibrary() {
  document.querySelectorAll('#libraryFilters .chip')
    .forEach((x) => x.classList.toggle('active', x.dataset.lib === libFilter));
  const profile = store.get('profile', null);
  const items = profile && profile.items ? profile.items : [];
  const counts = { playlist: 0, artist: 0, album: 0, track: 0 };
  items.forEach((x) => { if (counts[x.kind] != null) counts[x.kind]++; });
  const card = $('profileCard');
  renderYouTubeAccount();
  const loginConfirmedAt = store.get('spotifyLoginConfirmedAt', null);
  if (!profile && loginConfirmedAt) {
    card.innerHTML = '<div class="profile-card"><div class="avatar">✓</div><div>' +
      '<div class="title">Conta confirmada</div><div class="muted">Você entrou no Spotify em ' +
      esc(new Date(loginConfirmedAt).toLocaleString('pt-BR')) +
      '. Para trazer playlists, artistas, álbuns e curtidas, toque em “Sincronizar com Spotify” abaixo.</div></div></div>';
  } else if (profile) {
    card.innerHTML = '<div class="profile-card">' +
      (profile.photoUrl ? '<img alt="" src="' + esc(profile.photoUrl) + '">'
        : '<div class="avatar">' + esc((profile.displayName || '?').slice(0, 1).toUpperCase()) + '</div>') +
      '<div><div class="title">' + esc(profile.displayName) + '</div>' +
       '<div class="muted">' + (profile.email ? esc(profile.email) + '<br>' : '') + (profile.plan ? 'Spotify ' + esc(profile.plan) + ' · ' : '') +
      counts.playlist + ' playlists · ' + counts.artist + ' artistas · ' +
      counts.album + ' álbuns · ' + counts.track + ' curtidas' +
      (profile.importedAt ? '<br>Sincronizado em ' + new Date(profile.importedAt).toLocaleString('pt-BR') +
        (profile.syncOrigin ? ' · origem: ' + esc(syncOriginLabel(profile.syncOrigin)) : '') : '') +
      '</div></div></div>';
  } else {
    card.innerHTML = '<div class="profile-card"><div class="avatar">♪</div><div>' +
      '<div class="title">Sua conta</div><div class="muted">Entre na página oficial do Spotify e volte para cá para liberar automaticamente, ou toque em “Sincronizar com Spotify” abaixo.</div></div></div>';
  }
  const box = $('libraryList'); box.innerHTML = '';
  if (libFilter === 'saved') {
    const lib = store.get('library', []);
    if (!lib.length) box.innerHTML = '<p class="muted">Nada salvo ainda. Busque e toque em Salvar.</p>';
    lib.forEach((t, i) => box.appendChild(trackRow(t, lib, i)));
    return;
  }
  if (libFilter === 'tracks') {
    const list = [...liked(), ...items.filter((x) => x.kind === 'track')
      .map((x) => ({ id: 'imported:' + x.title, kind: 'track', title: x.title, artist: x.subtitle || '', cover: x.imageUrl || '' }))];
    if (!list.length) box.innerHTML = '<p class="muted">Nenhuma curtida ainda. Toque no coração no player.</p>';
    list.forEach((t, i) => box.appendChild(trackRow(t, list, i)));
    return;
  }
  const kind = { playlists: 'playlist', artists: 'artist', albums: 'album' }[libFilter];
  const list = items.filter((x) => x.kind === kind);
  if (!list.length) box.innerHTML = '<p class="muted">Nada aqui ainda. Toque em “Sincronizar dados do Spotify” abaixo.</p>';
  list.forEach((x) => box.appendChild(entityRow({
    kind, id: x.spotifyId ? 'spotify-' + kind + ':' + x.spotifyId : '',
    title: x.title, subtitle: x.subtitle, artist: x.subtitle, cover: x.imageUrl || '',
  })));
}
// Sincronização do perfil sem Client ID: arquivo, área de transferência
// ou colar manualmente — a página de login sozinha não libera a leitura
// dos dados, por segurança do Spotify.
function setProfileStatus(message, kind) {
  const status = $('profileStatus');
  if (status) { status.textContent = message; status.className = kind || 'muted'; }
  const notice = $('syncNotice');
  if (notice && message) {
    notice.hidden = false;
    notice.textContent = message;
    notice.className = 'sync-notice' + (kind === 'error' ? ' error' : '');
  }
}
function setSyncNoticeHtml(html, isError) {
  const notice = $('syncNotice');
  if (!notice) return;
  notice.hidden = false;
  notice.innerHTML = html;
  notice.className = 'sync-notice' + (isError ? ' error' : '');
}

const SYNC_ORIGIN_LABELS = { oficial: 'oficial', publico: 'link público', link: 'link', aparelho: 'aparelho' };
function syncOriginLabel(origin) { return SYNC_ORIGIN_LABELS[origin] || origin || 'link'; }
function profileCounts(profile) {
  const counts = { playlist: 0, artist: 0, album: 0, track: 0 };
  ((profile && profile.items) || []).forEach((x) => { if (counts[x.kind] != null) counts[x.kind]++; });
  return counts;
}
// Reserva: a última sincronização fica no aparelho, separada do perfil
// ativo. Reinício/deploy da hospedagem não apaga nada daqui; se o perfil
// ativo sumir, a reserva volta sozinha na abertura.
function saveSyncReserve(profile, origin) {
  if (!profile || !profile.displayName) return;
  const syncedAt = profile.syncedAt || profile.importedAt || new Date().toISOString();
  store.set('syncReserve', {
    profile: { ...profile, syncOrigin: origin || profile.syncOrigin || 'link', syncedAt },
    syncedAt, origin: origin || profile.syncOrigin || 'link',
    counts: profileCounts(profile),
  });
  store.set('profileClearedAt', null);
  renderSyncWays();
}
function restoreSyncReserve(manual) {
  const reserve = store.get('syncReserve', null);
  if (!reserve || !reserve.profile) return false;
  if (!manual && store.get('profile', null)) return false;
  const clearedAt = store.get('profileClearedAt', null);
  if (!manual && clearedAt && clearedAt >= reserve.syncedAt) return false;
  store.set('profile', reserve.profile);
  store.set('guest', false);
  store.set('profileClearedAt', null);
  hideLogin(); renderLibrary(); renderProfileBox(); renderHome(); renderAuthActions(); renderSyncWays();
  setProfileStatus('Reserva restaurada ✓ Perfil de ' + reserve.profile.displayName +
    ' (sincronizado em ' + new Date(reserve.syncedAt).toLocaleString('pt-BR') +
    ', origem: ' + syncOriginLabel(reserve.origin) + ').', 'ok');
  return true;
}
function renderSyncWays() {
  const official = $('officialSyncState');
  if (official) {
    official.textContent = authState.authenticated
      ? 'Autorizado ✓ Abrir a Biblioteca sincroniza automaticamente; o botão força uma atualização agora.'
      : authState.configured
        ? 'Pronto para autorizar: toque no botão, permita na página oficial do Spotify e volte já sincronizado.'
        : 'Ainda não ligado neste servidor. O dono faz a configuração única em /configurar-sincronizacao; enquanto isso use o link público ou a reserva.';
  }
  const pub = $('publicSyncState');
  const profile = store.get('profile', null);
  if (pub && profile && profile.publicUrl) {
    pub.textContent = 'Último link público: ' + profile.publicUrl +
      ' — cole outro link para trocar, sem duplicar o que já está aqui.';
    const input = $('publicProfileUrl');
    if (input && !input.value) input.value = profile.publicUrl;
  }
  const reserve = store.get('syncReserve', null);
  const reserveEl = $('reserveSyncState');
  const restoreBtn = $('restoreReserveBtn');
  if (reserveEl) {
    reserveEl.textContent = reserve && reserve.profile
      ? 'Guardada ✓ ' + reserve.profile.displayName + ' · ' +
        window.ProfileSync.countsText(reserve.counts || profileCounts(reserve.profile)) +
        ' · sincronizado em ' + new Date(reserve.syncedAt).toLocaleString('pt-BR') +
        ' · origem: ' + syncOriginLabel(reserve.origin) +
        '. Fica neste aparelho e volta sozinha se o perfil ativo sumir.'
      : 'Nenhuma sincronização guardada ainda. A primeira que você fizer fica aqui como reserva.';
  }
  if (restoreBtn) restoreBtn.hidden = !(reserve && reserve.profile);
}
function applyImportedProfile(incoming, opts) {
  const options = opts || {};
  const result = window.ProfileSync.mergeProfile(store.get('profile', null), incoming, null, options);
  store.set('profile', result.profile);
  saveSyncReserve(result.profile, options.origin || 'link');
  store.set('guest', false);
  const when = new Date(result.profile.importedAt).toLocaleString('pt-BR');
  setProfileStatus('Sincronizado ✓ Perfil de ' + result.profile.displayName + ' em ' + when + ': ' +
    window.ProfileSync.countsText(result.counts) + ' (' + result.total + ' itens no total, ' +
    result.added + ' novos' +
    (result.duplicates ? ', ' + result.duplicates + ' repetidos ignorados' : '') + ').', 'ok');
  hideLogin(); show('library');
  renderLibrary(); renderProfileBox(); renderHome(); renderAuthActions(); renderSyncWays();
  return result;
}
function importProfileText(text) {
  try {
    applyImportedProfile(window.ProfileSync.parseProfileJson(text), { origin: 'link', source: 'profile-file' });
  } catch (err) {
    setProfileStatus('Não deu para sincronizar: ' + err.message, 'error');
  }
}
// Link de perfil: abrir o app com #perfil=<base64url> (ou gz.<base64url>)
// importa sozinho, sem arquivo nem colar nada, e limpa o hash da URL.
let profileLinkImporting = false;
async function importProfileFromHash() {
  const match = /(?:^#|&)perfil=([^&]+)/.exec(location.hash || '');
  if (!match || profileLinkImporting) return false;
  profileLinkImporting = true;
  const data = decodeURIComponent(match[1]);
  history.replaceState({}, '', location.pathname + location.search);
  setProfileStatus('Sincronizando seu perfil…', 'ok');
  try {
    const incoming = await window.ProfileSync.decodeProfileLink(data);
    applyImportedProfile(incoming, { origin: 'link', source: 'profile-link' });
  } catch (err) {
    hideLogin(); show('library');
    setProfileStatus('Não deu para sincronizar pelo link: ' + err.message, 'error');
  } finally {
    profileLinkImporting = false;
  }
  return true;
}
window.addEventListener('hashchange', importProfileFromHash);
$('syncProfileBtn').addEventListener('click', async () => {
  // Botão principal: OAuth oficial na mesma guia quando configurado;
  // volta já sincronizado, sem JSON e sem clique extra.
  setProfileStatus('Conectando com o Spotify…', 'ok');
  try {
    const status = await fetch('/api/auth/status').then((x) => x.json());
    authState = status; renderSyncWays();
    if (status.authenticated) { await syncSpotify(); return; }
    if (status.configured) {
      armSpotifyLoginWait();
      location.href = '/auth/spotify/login';
      return;
    }
    setSyncNoticeHtml('A sincronização automática ainda não foi ligada neste app. ' +
      'O dono só precisa fazer a <a href="/configurar-sincronizacao">configuração única em 3 passos</a> ' +
      'e depois este botão sincroniza sozinho. Enquanto isso, um link de perfil importa automaticamente ao abrir.', false);
  } catch {
    setProfileStatus('Não deu para conectar agora. Confira a internet e tente de novo.', 'error');
  }
});

async function syncPublicProfile() {
  const input = $('publicProfileUrl');
  const btn = $('publicProfileBtn');
  const url = input.value.trim();
  if (!url) {
    setProfileStatus('Cole o link do seu perfil público do Spotify, por exemplo https://open.spotify.com/user/seu-usuario.', 'error');
    input.focus(); return;
  }
  btn.disabled = true;
  setProfileStatus('Buscando seu perfil público no Spotify…', 'ok');
  try {
    const r = await fetch('/api/profile/public', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) throw new Error(data.error || 'Não deu para ler o perfil público.');
    const incoming = window.ProfileSync.validateProfile({ ...data.profile, items: data.items || [] });
    applyImportedProfile(incoming, { origin: 'publico', source: 'public-link' });
    if (!incoming.items.length) {
      setProfileStatus('Sincronizado pelo link público ✓ ' + incoming.displayName +
        ' entrou, mas nenhuma playlist pública foi exposta. Artistas seguidos e curtidas privadas só vêm pela autorização oficial.', 'ok');
    }
  } catch (err) {
    setProfileStatus('Não deu para sincronizar pelo link público: ' + err.message, 'error');
  } finally { btn.disabled = false; }
}
$('publicProfileBtn').addEventListener('click', syncPublicProfile);
$('publicProfileUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') syncPublicProfile(); });
$('restoreReserveBtn').addEventListener('click', () => restoreSyncReserve(true));
$('profileFile').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    importProfileText(await file.text());
  } catch {
    setProfileStatus('Não deu para ler esse arquivo. Escolha o arquivo JSON do perfil e tente de novo.', 'error');
  }
});
$('pasteProfileBtn').addEventListener('click', async () => {
  try {
    if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('sem acesso');
    const text = await navigator.clipboard.readText();
    if (!text || !text.trim()) {
      setProfileStatus('A área de transferência está vazia. Copie o JSON do perfil e toque de novo, ou cole manualmente abaixo.', 'error');
      return;
    }
    $('profileJson').value = text;
    importProfileText(text);
  } catch {
    setProfileStatus('O navegador não liberou a área de transferência. Cole o JSON manualmente no campo abaixo.', 'error');
    $('profileJson').focus();
  }
});
$('importProfileBtn').addEventListener('click', () => importProfileText($('profileJson').value));
function renderProfileBox() {
  const p = store.get('profile', null);
  $('profileBox').innerHTML = p ? '<div class="muted">👤 ' + esc(p.displayName) + '</div>' : '';
}

// ---------- extensões ----------
let extensionPollTimer = null;
async function loadExtensions() {
  const r = await fetch('/api/extensions').then((x) => x.json()).catch(() => ({}));
  const installed = r.installed || [];
  const bootstrap = r.bootstrap || {};
  const preBySlug = new Map((bootstrap.preinstalled || []).map((e) => [e.slug, e]));
  const bySlug = new Map(installed.filter((e) => e.sourceSlug).map((e) => [e.sourceSlug, e]));
  const byName = new Map(installed.map((e) => [e.name, e]));

  const panel = $('extensionBootstrap');
  if (panel) {
    const states = (bootstrap.preinstalled || []).map((e) =>
      esc(e.name) + ': <strong>' + esc(e.state) + '</strong>' +
      (e.error ? ' (' + esc(e.error) + ')' : '')).join('<br>');
    panel.className = 'state-panel' + (bootstrap.status === 'failed' ? ' error' : '');
    panel.innerHTML = '<span class="state-title">' +
      (bootstrap.status === 'installing' ? 'Pré-instalando extensões…' :
       bootstrap.status === 'ready' ? 'Extensões principais prontas ✓' :
       bootstrap.status === 'disabled' ? 'Pré-instalação desativada' :
       bootstrap.status === 'partial' || bootstrap.status === 'failed' ? 'Pré-instalação incompleta' :
       'Diagnóstico das extensões') + '</span>' +
      '<p class="muted">' + esc(bootstrap.message || 'Elbert — Fonte Completa (principal, pacote local), Melzo — JioSaavn, Melzo — Spotify Pro, Melzo Upgrade e YouTube Music Download Helper são pré-instaladas e usadas na reprodução, nesta ordem. As outras ficam na loja para instalar manualmente.') + '</p>' +
      (states ? '<p class="muted">' + states + '</p>' : '') +
      '<p class="muted">Instalar outra extensão não muda as fontes de reprodução: Elbert — Fonte Completa primeiro, depois as reservas JioSaavn, Spotify Pro, Melzo Upgrade e YouTube Music Download Helper.</p>';
  }
  clearTimeout(extensionPollTimer);
  if (bootstrap.status === 'installing') {
    extensionPollTimer = setTimeout(loadExtensions, 2000);
  }

  const rec = $('recommendedList'); rec.innerHTML = '';
  const query = (($('extSearch') && $('extSearch').value) || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const categories = ['Áudio', 'Letra', 'Descoberta', 'Experiência'];
  let shown = 0;
  categories.forEach((category) => {
    const items = (r.recommended || []).filter((e) => (e.category || 'Áudio') === category &&
      (!query || (e.name + ' ' + e.blurb + ' ' + category).toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(query)));
    if (!items.length) return;
    const head = document.createElement('h3'); head.className = 'ext-category';
    head.textContent = category; rec.appendChild(head);
    const grid = document.createElement('div'); grid.className = 'ext-grid';
    items.forEach((e) => {
      shown++;
      const found = bySlug.get(e.slug) || byName.get(e.name);
      const pre = preBySlug.get(e.slug);
      const state = found
        ? (found.preinstalled ? 'Pré-instalada · ' : 'Instalada · ') + (found.active ? 'ativa ✓' : 'desativada')
        : pre ? 'Estado: ' + pre.state + (pre.error ? ' — ' + pre.error : '') : 'Não instalada';
      const el = document.createElement('div'); el.className = 'ext-card';
      el.innerHTML = '<div class="title">' + esc(e.name) + '</div><div class="sub">' + esc(e.blurb) + '</div>' +
        '<div class="sub">' + esc(state) + '</div>' +
        '<button class="primary">' + (found ? 'Reinstalar' : 'Instalar') + '</button>';
      el.querySelector('button').addEventListener('click', () => previewExtension(e.local ? { localSlug: e.slug } : { link: e.repo }));
      grid.appendChild(el);
    });
    rec.appendChild(grid);
  });
  if (!shown) rec.innerHTML = '<p class="muted">Nenhuma extensão encontrada para essa busca.</p>';
  const inst = $('installedList'); inst.innerHTML = '';
  installed.forEach((e) => {
    const row = document.createElement('div'); row.className = 'row';
    const detail = [e.preinstalled ? 'Pré-instalada' : 'Manual', e.active ? 'ativa ✓' : 'desativada',
      e.hooks && e.hooks.length ? 'ganchos: ' + e.hooks.join(', ') : '',
      e.hosts && e.hosts.length ? 'hosts: ' + e.hosts.join(', ') : ''].filter(Boolean).join(' · ');
    row.innerHTML = '<div class="grow"><div class="title">' + esc(e.name) +
      (e.version ? ' v' + esc(e.version) : '') + '</div><div class="sub">' +
      esc(e.description || e.author || '') + '</div><div class="sub">' + esc(detail) +
      '</div><div class="sub test-result" role="status" aria-live="polite"></div></div>' +
      '<button class="test">Testar</button><button class="toggle"></button><button class="remove">Remover</button>';
    const tg = row.querySelector('.toggle');
    tg.textContent = e.active ? 'Desativar' : 'Ativar';
    row.querySelector('.test').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; const out = row.querySelector('.test-result');
      btn.disabled = true; btn.textContent = 'Testando…'; out.textContent = '';
      try {
        const res = await fetch('/api/extensions/test', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: e.id }) })
          .then((x) => x.json());
        out.textContent = (res.message || res.error || 'Sem resposta') +
          (res.durationMs != null ? ' (' + Math.round(res.durationMs / 100) / 10 + 's)' : '');
      } catch (err) { out.textContent = 'Erro no teste: ' + err.message; }
      btn.disabled = false; btn.textContent = 'Testar';
    });
    tg.addEventListener('click', async () => {
      await fetch('/api/extensions/toggle', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: e.id, active: !e.active }) });
      loadExtensions();
    });
    row.querySelector('.remove').addEventListener('click', async () => {
      await fetch('/api/extensions/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: e.id }) });
      loadExtensions();
    });
    inst.appendChild(row);
  });
  if (!installed.length) {
    inst.innerHTML = '<p class="muted">' + (bootstrap.status === 'installing'
      ? 'Pré-instalando as extensões principais… esta tela atualiza sozinha.'
      : 'Nenhuma instalada ainda. Abra esta loja de novo para tentar a pré-instalação ou instale uma acima.') + '</p>';
  }
}
async function previewExtension(payload) {
  $('extPreview').innerHTML = '<p class="muted">Lendo manifest…</p>';
  try {
    const r = await fetch('/api/extensions/preview', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    const s = r.summary;
    $('extPreview').innerHTML =
      '<div class="state-panel"><span class="state-title"></span><p class="muted desc"></p>' +
      '<p class="muted hosts"></p><p class="muted">Ela roda isolada no servidor, só nesses hosts, sem sua conta nem cookies.</p>' +
      '<div class="row-btns"><button class="primary">Confirmar e instalar</button><button class="cancel">Cancelar</button></div></div>';
    $('extPreview').querySelector('.state-title').textContent = s.name + (s.version ? ' v' + s.version : '');
    $('extPreview').querySelector('.desc').textContent = s.description || '';
    $('extPreview').querySelector('.hosts').textContent =
      'Hosts declarados: ' + ((s.hosts && s.hosts.length) ? s.hosts.join(', ') : '(ver manifest)');
    $('extPreview').querySelector('.cancel').addEventListener('click', () => { $('extPreview').innerHTML = ''; });
    $('extPreview').querySelector('.primary').addEventListener('click', async () => {
      const res = await fetch('/api/extensions/install', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: r.token, confirmed: true }) }).then((x) => x.json());
      $('extPreview').innerHTML = res.error ? '<p class="muted">' + esc(res.error) + '</p>'
        : '<p class="muted">Instalada e ativa ✓</p>';
      loadExtensions();
    });
  } catch (err) { $('extPreview').innerHTML = '<p class="muted">Erro: ' + esc(err.message) + '</p>'; }
}
if ($('extSearch')) $('extSearch').addEventListener('input', loadExtensions);
$('extLinkBtn').addEventListener('click', () => previewExtension({ link: $('extLink').value.trim() }));
$('extZip').addEventListener('change', (e) => {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = () => previewExtension({ zipBase64: String(reader.result).split(',')[1] });
  reader.readAsDataURL(file);
});

// ---------- login Spotify: primeiro o login, depois o perfil ----------
function mergeSpotifyProfile(data) {
  if (!data || !data.profile) return;
  const current = store.get('profile', null);
  const localOnly = current && current.items
    ? current.items.filter((x) => !x.spotifyId) : [];
  const seen = new Set();
  const items = [];
  for (const x of [...(data.items || []), ...localOnly]) {
    const key = x.kind + ':' + (x.spotifyId || String(x.title || '').toLowerCase());
    if (seen.has(key)) continue;
    seen.add(key); items.push(x);
  }
  const when = data.importedAt || new Date().toISOString();
  const profile = {
    displayName: data.profile.displayName, photoUrl: data.profile.photoUrl || null,
    plan: data.profile.plan || null, items,
    importedAt: when, syncedAt: when, source: 'spotify', syncOrigin: 'oficial',
  };
  store.set('profile', profile);
  saveSyncReserve(profile, 'oficial');
  store.set('guest', false);
}
let spotifyLoginStartedAt = 0;
let spotifyLoginWaiting = false;
let spotifyLoginLeftApp = false;
let spotifyLoginChecking = false;
let spotifyLoginCheckTimer = null;

function setLoginWaiting(message, checking) {
  const waiting = $('loginWaiting');
  if (!waiting) return;
  waiting.hidden = !message;
  waiting.innerHTML = message
    ? (checking ? '<span class="spinner" aria-hidden="true"></span>' : '') + esc(message)
    : '';
}
function resetSpotifyLoginWait(hideManual) {
  store.set('spotifyLoginPendingAt', null);
  spotifyLoginStartedAt = 0;
  spotifyLoginWaiting = false;
  spotifyLoginLeftApp = false;
  spotifyLoginChecking = false;
  if (spotifyLoginCheckTimer) clearTimeout(spotifyLoginCheckTimer);
  spotifyLoginCheckTimer = null;
  setLoginWaiting('');
  if (hideManual) $('confirmedLoginBtn').hidden = true;
}
function completeSpotifyLogin() {
  resetSpotifyLoginWait(true);
  $('loginError').hidden = true;
  store.set('spotifyLoginConfirmedAt', new Date().toISOString());
  store.set('guest', false);
  hideLogin();
  show('library');
  renderAuthActions(); renderLibrary();
}
function armSpotifyLoginWait() {
  if (spotifyLoginCheckTimer) clearTimeout(spotifyLoginCheckTimer);
  spotifyLoginStartedAt = Date.now();
  // Mesma guia: ao sair para o Spotify e voltar, esta marca libera sozinha.
  store.set('spotifyLoginPendingAt', spotifyLoginStartedAt);
  spotifyLoginWaiting = true;
  spotifyLoginLeftApp = false;
  spotifyLoginChecking = false;
  spotifyLoginCheckTimer = null;
  $('loginError').hidden = true;
  setLoginWaiting('Aguardando você voltar do Spotify…');
}
function goSpotifyLogin() {
  armSpotifyLoginWait();
  // Botão + navegação direta: nunca link que o navegador possa
  // transformar em outra guia. Sai e volta nesta mesma guia.
  location.href = '/auth/spotify/login';
}
function handleSpotifyLoginReturn() {
  if (spotifyLoginChecking) return;
  const pendingAt = store.get('spotifyLoginPendingAt', null);
  if (!spotifyLoginWaiting && pendingAt) {
    // Voltou na mesma guia (botão voltar / retorno do redirect oficial).
    spotifyLoginWaiting = true;
    spotifyLoginLeftApp = true;
    spotifyLoginStartedAt = Number(pendingAt) || Date.now();
    showLogin();
  }
  if (!spotifyLoginWaiting || $('loginScreen').hidden) return;
  if (!spotifyLoginLeftApp) return;

  const elapsed = Date.now() - spotifyLoginStartedAt;
  if (elapsed < 3000) {
    spotifyLoginWaiting = false;
    spotifyLoginLeftApp = false;
    setLoginWaiting('');
    const err = $('loginError');
    err.textContent = 'Parece que você voltou muito rápido e talvez ainda não tenha entrado. ' +
      'Toque em “Entrar no Spotify” para tentar de novo; quando voltar, a liberação é automática.';
    err.hidden = false;
    $('confirmedLoginBtn').hidden = false;
    return;
  }

  spotifyLoginWaiting = false;
  spotifyLoginChecking = true;
  $('loginError').hidden = true;
  setLoginWaiting('Verificando seu login…', true);
  spotifyLoginCheckTimer = setTimeout(completeSpotifyLogin, 700);
}
// ---------- login YouTube/Google: página oficial, mesma guia ----------
// Igual ao fluxo do Spotify: o app só marca o início neste aparelho e,
// quando a pessoa volta, registra a conta como adicionada localmente.
// Nenhuma senha é pedida aqui e nenhum cookie/sessão é capturado ou
// enviado ao servidor — o login continua pertencendo ao navegador.
let youtubeLoginStartedAt = 0;
let youtubeLoginWaiting = false;
let youtubeLoginLeftApp = false;
let youtubeLoginChecking = false;
let youtubeLoginCheckTimer = null;

function setYouTubeLoginWaiting(message, checking) {
  const waiting = $('youtubeLoginWaiting');
  if (!waiting) return;
  waiting.hidden = !message;
  waiting.innerHTML = message
    ? (checking ? '<span class="spinner" aria-hidden="true"></span>' : '') + esc(message)
    : '';
}
function resetYouTubeLoginWait(hideManual) {
  store.set('youtubeLoginPendingAt', null);
  youtubeLoginStartedAt = 0;
  youtubeLoginWaiting = false;
  youtubeLoginLeftApp = false;
  youtubeLoginChecking = false;
  if (youtubeLoginCheckTimer) clearTimeout(youtubeLoginCheckTimer);
  youtubeLoginCheckTimer = null;
  setYouTubeLoginWaiting('');
  if (hideManual && $('youtubeConfirmedLoginBtn')) $('youtubeConfirmedLoginBtn').hidden = true;
}
function renderYouTubeAccount() {
  const state = $('youtubeAccountState');
  if (!state) return;
  const addedAt = store.get('youtubeAccountAddedAt', null);
  const undo = $('youtubeUndoBtn');
  const loginBtn = $('youtubeLibraryLoginBtn');
  if (undo) undo.hidden = !addedAt;
  if (loginBtn) loginBtn.textContent = addedAt ? 'Entrar novamente no YouTube' : 'Entrar no YouTube';
  state.innerHTML = addedAt
    ? '<div class="youtube-account-state"><div class="avatar">▶</div><div>' +
      '<div class="title">Conta adicionada neste aparelho ✓</div>' +
      '<div class="muted">Você voltou do login oficial em ' +
      esc(new Date(addedAt).toLocaleString('pt-BR')) +
      '. A sessão continua só no seu navegador; ela não foi transferida ao servidor. “Desfazer” apaga apenas esta marca local e não sai da sua conta do Google.</div></div></div>'
    : '<div class="youtube-account-state"><div class="avatar">▶</div><div>' +
      '<div class="title">Nenhuma conta adicionada</div>' +
      '<div class="muted">Toque em “Entrar no YouTube” para abrir o login oficial do Google nesta mesma guia e voltar para cá.</div></div></div>';
}
function showYouTubeLogin() {
  const screen = $('youtubeLoginScreen');
  if (screen) screen.hidden = false;
  window.scrollTo(0, 0);
}
function hideYouTubeLogin() {
  const screen = $('youtubeLoginScreen');
  if (screen) screen.hidden = true;
}
function completeYouTubeLogin() {
  resetYouTubeLoginWait(true);
  const err = $('youtubeLoginError');
  if (err) err.hidden = true;
  store.set('youtubeAccountAddedAt', new Date().toISOString());
  store.set('guest', false);
  hideYouTubeLogin();
  hideLogin();
  show('library');
  renderYouTubeAccount(); renderAuthActions(); renderLibrary();
}
function armYouTubeLoginWait() {
  if (youtubeLoginCheckTimer) clearTimeout(youtubeLoginCheckTimer);
  youtubeLoginStartedAt = Date.now();
  // Mesma guia: ao sair para o Google/YouTube e voltar, esta marca
  // permite reconhecer o retorno sem capturar cookie nem sessão.
  store.set('youtubeLoginPendingAt', youtubeLoginStartedAt);
  youtubeLoginWaiting = true;
  youtubeLoginLeftApp = false;
  youtubeLoginChecking = false;
  youtubeLoginCheckTimer = null;
  const err = $('youtubeLoginError');
  if (err) err.hidden = true;
  setYouTubeLoginWaiting('Aguardando você voltar do YouTube…');
}
function goYouTubeLogin() {
  armYouTubeLoginWait();
  // Botão + navegação direta na mesma guia, sem nova aba/guia.
  location.href = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F';
}
function handleYouTubeLoginReturn(restored) {
  if (youtubeLoginChecking) return;
  const pendingAt = store.get('youtubeLoginPendingAt', null);
  if (!youtubeLoginWaiting && pendingAt) {
    // Voltou na mesma guia (botão voltar) ou a página recarregou no retorno.
    youtubeLoginWaiting = true;
    youtubeLoginLeftApp = true;
    youtubeLoginStartedAt = Number(pendingAt) || Date.now();
    showYouTubeLogin();
  }
  const screen = $('youtubeLoginScreen');
  if (!youtubeLoginWaiting || !screen || screen.hidden) return;
  if (!youtubeLoginLeftApp && !restored) return;

  const elapsed = Date.now() - youtubeLoginStartedAt;
  if (elapsed < 3000) {
    resetYouTubeLoginWait(false);
    const err = $('youtubeLoginError');
    if (err) {
      err.textContent = 'Parece que você voltou muito rápido e talvez ainda não tenha entrado. ' +
        'Toque em “Entrar no YouTube” para tentar de novo; quando voltar, a conta é marcada automaticamente neste aparelho.';
      err.hidden = false;
    }
    if ($('youtubeConfirmedLoginBtn')) $('youtubeConfirmedLoginBtn').hidden = false;
    return;
  }

  youtubeLoginWaiting = false;
  youtubeLoginChecking = true;
  const err = $('youtubeLoginError');
  if (err) err.hidden = true;
  setYouTubeLoginWaiting('Confirmando seu retorno…', true);
  youtubeLoginCheckTimer = setTimeout(completeYouTubeLogin, 700);
}
function undoYouTubeAccount() {
  resetYouTubeLoginWait(true);
  store.set('youtubeAccountAddedAt', null);
  renderYouTubeAccount();
}

function syncLocalAccount() {
  const p = store.get('profile', null);
  if (!p) return;
  p.syncedAt = new Date().toISOString();
  p.importedAt = p.syncedAt;
  store.set('profile', p);
  saveSyncReserve(p, p.syncOrigin || 'aparelho');
  const status = $('profileStatus');
  if (status) status.textContent = 'Conta sincronizada neste aparelho em ' +
    new Date(p.syncedAt).toLocaleString('pt-BR') + '.';
  renderLibrary(); renderProfileBox(); renderHome(); renderAuthActions();
}
function logoutLocalAccount() {
  resetSpotifyLoginWait(true);
  $('loginError').hidden = true;
  const p = store.get('profile', null);
  if (p && p.source === 'local') store.set('profile', null);
  store.set('profileClearedAt', new Date().toISOString());
  store.set('guest', false); store.set('spotifyLoginConfirmedAt', null);
  renderLibrary(); renderProfileBox(); renderAuthActions(); renderSyncWays(); showLogin(true);
}
function addLocalAccount(event) {
  event.preventDefault();
  const name = $('accountName').value.trim();
  const email = $('accountEmail').value.trim().toLowerCase();
  const err = $('loginError');
  if (name.length < 2) {
    err.textContent = 'Digite seu nome para adicionar a conta.'; err.hidden = false;
    $('accountName').focus(); return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    err.textContent = 'Digite um e-mail válido para adicionar a conta.'; err.hidden = false;
    $('accountEmail').focus(); return;
  }
  err.hidden = true;
  const current = store.get('profile', null);
  const now = new Date().toISOString();
  store.set('profile', {
    displayName: name, email, photoUrl: current && current.photoUrl || null,
    plan: current && current.plan || null,
    items: current && current.items ? current.items : [],
    importedAt: now, syncedAt: now, source: 'local', syncOrigin: 'aparelho',
  });
  saveSyncReserve(store.get('profile', null), 'aparelho');
  store.set('guest', false);
  resetSpotifyLoginWait(true);
  hideLogin(); show('library');
  renderAuthActions(); renderLibrary(); renderProfileBox(); renderHome();
}
function renderAuthActions() {
  const box = $('authActions');
  if (!box) return;
  box.innerHTML = '';
  const mk = (label, cls, fn) => {
    const b = document.createElement('button');
    b.textContent = label; if (cls) b.className = cls;
    b.addEventListener('click', fn); box.appendChild(b); return b;
  };
  const profile = store.get('profile', null);
  if (authState.authenticated) {
    mk('Sincronizar com Spotify', 'primary', syncSpotify);
    mk('Sair', '', logoutSpotify);
  } else if (profile && profile.source === 'local') {
    mk('Sincronizar', 'primary', syncLocalAccount);
    mk('Sair', '', logoutLocalAccount);
  } else if (store.get('spotifyLoginConfirmedAt', null)) {
    mk('Sincronizar com Spotify', 'primary', () => $('syncProfileBtn').click());
    mk('Sair', '', () => {
      resetSpotifyLoginWait(true); $('loginError').hidden = true;
      store.set('spotifyLoginConfirmedAt', null); store.set('guest', false);
      renderLibrary(); renderAuthActions(); showLogin(true);
    });
  } else {
    mk('Entrar no Spotify', 'primary', () => showLogin(true));
  }
}
function showLogin(force) {
  $('loginScreen').hidden = false;
  if (force) window.scrollTo(0, 0);
}
function hideLogin() { $('loginScreen').hidden = true; }
$('spotifyLoginBtn').addEventListener('click', goSpotifyLogin);
if ($('youtubeLoginOpenBtn')) $('youtubeLoginOpenBtn').addEventListener('click', showYouTubeLogin);
if ($('youtubeLibraryLoginBtn')) $('youtubeLibraryLoginBtn').addEventListener('click', showYouTubeLogin);
if ($('youtubeLoginBtn')) $('youtubeLoginBtn').addEventListener('click', goYouTubeLogin);
if ($('youtubeConfirmedLoginBtn')) $('youtubeConfirmedLoginBtn').addEventListener('click', completeYouTubeLogin);
if ($('youtubeUndoBtn')) $('youtubeUndoBtn').addEventListener('click', undoYouTubeAccount);
if ($('youtubeLoginBackBtn')) $('youtubeLoginBackBtn').addEventListener('click', () => {
  resetYouTubeLoginWait(true);
  const err = $('youtubeLoginError');
  if (err) err.hidden = true;
  hideYouTubeLogin();
});
$('localAccountForm').addEventListener('submit', addLocalAccount);
$('confirmedLoginBtn').addEventListener('click', completeSpotifyLogin);
$('guestBtn').addEventListener('click', () => {
  resetSpotifyLoginWait(true);
  $('loginError').hidden = true;
  store.set('guest', true);
  hideLogin();
});
window.addEventListener('blur', () => {
  if (spotifyLoginWaiting) spotifyLoginLeftApp = true;
  if (youtubeLoginWaiting) youtubeLoginLeftApp = true;
});
window.addEventListener('focus', () => {
  handleSpotifyLoginReturn();
  handleYouTubeLoginReturn();
});
window.addEventListener('pageshow', () => {
  handleSpotifyLoginReturn();
  handleYouTubeLoginReturn();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (spotifyLoginWaiting) spotifyLoginLeftApp = true;
    if (youtubeLoginWaiting) youtubeLoginLeftApp = true;
  } else if (document.visibilityState === 'visible') {
    handleSpotifyLoginReturn();
    handleYouTubeLoginReturn();
  }
});
let officialSyncInFlight = false;
let lastOfficialSyncAt = 0;
async function syncSpotify() {
  if (officialSyncInFlight) return;
  officialSyncInFlight = true;
  setProfileStatus('Sincronizando com o Spotify…', 'ok');
  const status = $('profileStatus');
  try {
    const r = await fetch('/api/auth/sync', { method: 'POST' }).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    mergeSpotifyProfile(r);
    authState.authenticated = true; authState.profile = r.profile;
    lastOfficialSyncAt = Date.now();
    setProfileStatus('Sincronizado ✓ Perfil oficial atualizado: ' + (r.items || []).length +
      ' itens, sem duplicar. Reserva guardada neste aparelho.', 'ok');
    renderLibrary(); renderProfileBox(); renderHome(); renderAuthActions(); renderSyncWays();
  } catch (err) {
    setProfileStatus('Não deu para sincronizar agora: ' + err.message +
      ' Sua reserva neste aparelho continua valendo.', 'error');
  } finally { officialSyncInFlight = false; }
}
// Já autorizado: abrir a Biblioteca sincroniza sozinho (no máximo uma
// vez por minuto, para não martelar a API ao trocar de aba).
async function maybeAutoSyncOfficial() {
  renderSyncWays();
  if (officialSyncInFlight || Date.now() - lastOfficialSyncAt < 60000) return;
  try {
    if (!authState.authenticated) {
      authState = await fetch('/api/auth/status').then((x) => x.json());
      renderSyncWays(); renderAuthActions();
    }
    if (authState.authenticated) await syncSpotify();
  } catch { /* reserva local continua na tela */ }
}
async function logoutSpotify() {
  resetSpotifyLoginWait(true);
  $('loginError').hidden = true;
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  authState.authenticated = false; authState.profile = null;
  const p = store.get('profile', null);
  if (p && p.source === 'spotify') store.set('profile', null);
  // A reserva continua guardada neste aparelho; só não volta sozinha
  // logo após sair — dá para restaurar pelo botão na Biblioteca.
  store.set('profileClearedAt', new Date().toISOString());
  store.set('guest', false); store.set('spotifyLoginConfirmedAt', null);
  renderLibrary(); renderProfileBox(); renderAuthActions(); renderSyncWays(); showLogin(true);
}
async function initAuth() {
  restoreSyncReserve(false);
  await importProfileFromHash();
  const params = new URLSearchParams(location.search);
  const authParam = params.get('auth');
  if (authParam) history.replaceState({}, '', location.pathname);
  try {
    authState = await fetch('/api/auth/status').then((x) => x.json());
  } catch { authState = { configured: false, missing: [], authenticated: false }; }
  if (authState.authenticated) {
    try {
      const me = await fetch('/api/auth/me').then((x) => x.json());
      if (!me.error) mergeSpotifyProfile(me);
    } catch { /* mantém o perfil salvo no aparelho */ }
    hideLogin();
    if (authParam === 'success') show('library');
  } else if (authParam === 'error') {
    const err = $('loginError');
    err.textContent = params.get('message') || 'Não deu para concluir o login.';
    err.hidden = false;
    showLogin(true);
  } else if (!store.get('guest', false) && !store.get('profile', null) &&
      !store.get('spotifyLoginConfirmedAt', null)) {
    showLogin();
  }
  const savedProfile = store.get('profile', null);
  if (savedProfile) {
    $('accountName').value = savedProfile.displayName || '';
    $('accountEmail').value = savedProfile.email || '';
  }
  renderAuthActions(); renderLibrary(); renderProfileBox(); renderSyncWays(); renderYouTubeAccount();
  if (!authState.authenticated && store.get('spotifyLoginPendingAt', null)) handleSpotifyLoginReturn();
  if (store.get('youtubeLoginPendingAt', null)) handleYouTubeLoginReturn(true);
}

// ---------- início ----------
function updateOffline() { $('offlineBar').hidden = navigator.onLine; }
window.addEventListener('online', updateOffline);
window.addEventListener('offline', updateOffline);
updateOffline(); renderDataSaver(); renderPlaybackPrefs(); renderProfileBox(); renderHome(); initAuth();
if ('serviceWorker' in navigator) {
  let swReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloaded) return; swReloaded = true; location.reload();
  });
  navigator.serviceWorker.register('/sw.js?v=3.8.0', { updateViaCache: 'none' })
    .then((reg) => reg.update()).catch(() => {});
}
