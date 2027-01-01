'use strict';
/*
 * Login Spotify — Authorization Code com PKCE (sem client secret).
 * - A senha é digitada só na página oficial do Spotify; nunca passa aqui.
 * - Tokens ficam só na memória do servidor; o navegador guarda apenas
 *   um cookie httpOnly assinado com o id da sessão.
 * Configuração por ambiente: SPOTIFY_CLIENT_ID, SPOTIFY_REDIRECT_URI
 * e, recomendado, SESSION_SECRET (senão gera um temporário por processo).
 */
const crypto = require('crypto');

const CLIENT_ID = (process.env.SPOTIFY_CLIENT_ID || '').trim();
const REDIRECT_URI = (process.env.SPOTIFY_REDIRECT_URI || '').trim();
const SCOPES = 'user-read-private user-read-email user-library-read user-follow-read playlist-read-private';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_COOKIE = 'wam_session';
const STATE_COOKIE = 'wam_oauth_state';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // 30 dias

const sessions = new Map(); // sid -> { accessToken, refreshToken, expiresAt, profile, items, importedAt }

function missingConfig() {
  const missing = [];
  if (!CLIENT_ID) missing.push('SPOTIFY_CLIENT_ID');
  if (!REDIRECT_URI) missing.push('SPOTIFY_REDIRECT_URI');
  return missing;
}
const isConfigured = () => missingConfig().length === 0;

// ---------- cookies assinados ----------
const b64url = (buf) => Buffer.from(buf).toString('base64url');
function sign(value) {
  const mac = crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url');
  return value + '.' + mac;
}
function unsign(signed) {
  if (!signed || typeof signed !== 'string') return null;
  const i = signed.lastIndexOf('.');
  if (i < 1) return null;
  const value = signed.slice(0, i);
  const expected = sign(value);
  const a = Buffer.from(signed); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return value;
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function isHttps(req) {
  return req.headers['x-forwarded-proto'] === 'https' || REDIRECT_URI.startsWith('https://');
}
function cookieHeader(req, name, value, maxAge) {
  return name + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge +
    (isHttps(req) ? '; Secure' : '');
}
function getSession(req) {
  const sid = unsign(parseCookies(req)[SESSION_COOKIE]);
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  return { sid, session };
}

// ---------- PKCE ----------
function pkcePair() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

// ---------- API do Spotify ----------
async function spotifyFetch(url, accessToken) {
  const r = await fetch(url, {
    headers: { Authorization: 'Bearer ' + accessToken, 'User-Agent': 'WebAppDeMusicas/2.5' },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error('Spotify respondeu HTTP ' + r.status + ' em ' + new URL(url).pathname);
  return r.json();
}
async function fetchAllPages(firstUrl, accessToken, pick, cap = 500) {
  const out = [];
  let url = firstUrl;
  while (url && out.length < cap) {
    const u = new URL(url);
    if (u.hostname !== 'api.spotify.com') break; // nunca segue para fora da API oficial
    const page = await spotifyFetch(url, accessToken);
    const { items, next } = pick(page);
    out.push(...items);
    url = next;
  }
  return out.slice(0, cap);
}
const img = (images) => (images && images.length ? images[0].url : null);
const artists = (list) => (list || []).map((a) => a.name).filter(Boolean).join(', ');

async function fetchProfileAndLibrary(accessToken) {
  const me = await spotifyFetch('https://api.spotify.com/v1/me', accessToken);
  const [playlists, followed, albums, tracks] = await Promise.all([
    fetchAllPages('https://api.spotify.com/v1/me/playlists?limit=50', accessToken,
      (p) => ({ items: p.items || [], next: p.next })),
    fetchAllPages('https://api.spotify.com/v1/me/following?type=artist&limit=50', accessToken,
      (p) => ({ items: (p.artists && p.artists.items) || [], next: p.artists && p.artists.next })),
    fetchAllPages('https://api.spotify.com/v1/me/albums?limit=50', accessToken,
      (p) => ({ items: p.items || [], next: p.next })),
    fetchAllPages('https://api.spotify.com/v1/me/tracks?limit=50', accessToken,
      (p) => ({ items: p.items || [], next: p.next })),
  ]);
  const items = [];
  for (const p of playlists) if (p && p.id) items.push({
    kind: 'playlist', spotifyId: p.id, title: p.name,
    subtitle: (p.tracks && p.tracks.total != null ? p.tracks.total + ' músicas' : 'Playlist') +
      (p.owner && p.owner.display_name ? ' · ' + p.owner.display_name : ''),
    imageUrl: img(p.images), url: p.external_urls && p.external_urls.spotify });
  for (const a of followed) if (a && a.id) items.push({
    kind: 'artist', spotifyId: a.id, title: a.name,
    subtitle: a.followers && a.followers.total != null
      ? a.followers.total.toLocaleString('pt-BR') + ' seguidores' : 'Artista',
    imageUrl: img(a.images), url: a.external_urls && a.external_urls.spotify });
  for (const entry of albums) { const a = entry && entry.album; if (a && a.id) items.push({
    kind: 'album', spotifyId: a.id, title: a.name,
    subtitle: [artists(a.artists), (a.release_date || '').slice(0, 4)].filter(Boolean).join(' · '),
    imageUrl: img(a.images), url: a.external_urls && a.external_urls.spotify }); }
  for (const entry of tracks) { const t = entry && entry.track; if (t && t.id) items.push({
    kind: 'track', spotifyId: t.id, title: t.name,
    subtitle: [artists(t.artists), t.album && t.album.name].filter(Boolean).join(' · '),
    artist: artists(t.artists), album: t.album && t.album.name,
    durationSeconds: t.duration_ms ? Math.round(t.duration_ms / 1000) : null,
    imageUrl: img(t.album && t.album.images), url: t.external_urls && t.external_urls.spotify }); }
  // sem duplicar: kind + id do Spotify
  const seen = new Set();
  const unique = items.filter((x) => {
    const k = x.kind + ':' + x.spotifyId;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
  return {
    profile: {
      spotifyId: me.id || null,
      displayName: me.display_name || me.id || 'Sua conta',
      email: me.email || null,
      photoUrl: img(me.images),
      profileUrl: me.external_urls && me.external_urls.spotify || null,
      followers: me.followers && Number.isFinite(me.followers.total) ? me.followers.total : null,
      plan: me.product || null,
      country: me.country || null,
    },
    items: unique,
    importedAt: new Date().toISOString(),
  };
}

async function exchangeCode(code, verifier) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID, code_verifier: verifier,
  });
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body, signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token)
    throw new Error('Troca do código falhou (HTTP ' + r.status + '). Confira o redirect cadastrado no Spotify for Developers.');
  return data;
}
async function refreshIfNeeded(session) {
  if (Date.now() < session.expiresAt - 60000) return;
  if (!session.refreshToken) throw new Error('Sessão expirada. Entre de novo com o Spotify.');
  const body = new URLSearchParams({
    grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: CLIENT_ID,
  });
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body, signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error('Sessão expirada. Entre de novo com o Spotify.');
  session.accessToken = data.access_token;
  if (data.refresh_token) session.refreshToken = data.refresh_token;
  session.expiresAt = Date.now() + (data.expires_in || 3600) * 1000;
}

// ---------- páginas / respostas ----------
function instructionPage() {
  return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Login Spotify</title>' +
    '<style>body{background:#000;color:#fff;font-family:system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;padding:24px}' +
    'main{max-width:560px;background:#121212;border-radius:16px;padding:28px;text-align:center}h1{margin-top:0}p{color:#ddd;line-height:1.5}' +
    '.btn{display:inline-block;background:#1ed760;color:#000;font-weight:700;border-radius:999px;padding:.8rem 1.4rem;text-decoration:none;margin:.5rem}' +
    '.ghost{background:transparent;color:#fff;border:1px solid #555}</style></head><body><main>' +
    '<h1>🎧 Entrar no Spotify</h1>' +
    '<p>Faça o login na página oficial do Spotify. Sua senha fica só no Spotify e nunca passa por este app.</p>' +
    '<a class="btn" href="https://accounts.spotify.com/pt-BR/login?continue=https%3A%2F%2Fopen.spotify.com%2F__noul__%2Fintl-pt">Entrar no Spotify</a>' +
    '<a class="btn ghost" href="/">Voltar ao app</a>' +
    '<p>Depois de entrar, volte para esta guia: a liberação acontece automaticamente.</p>' +
    '</main></body></html>';
}

function createSpotifyAuth({ sendJson, securityHeaders }) {
  function status(req, res) {
    const found = getSession(req);
    return sendJson(res, 200, {
      configured: isConfigured(),
      authenticated: !!found,
      profile: found ? found.session.profile : null,
      importedAt: found ? found.session.importedAt : null,
      counts: found ? countKinds(found.session.items) : null,
    });
  }
  function countKinds(items) {
    const c = { playlist: 0, artist: 0, album: 0, track: 0 };
    for (const x of items || []) if (c[x.kind] != null) c[x.kind]++;
    return c;
  }
  function login(req, res) {
    if (!isConfigured()) {
      // Sem configuração: mesma guia para a página oficial de login.
      // Ao voltar (botão voltar do navegador), o app libera sozinho.
      res.writeHead(302, {
        Location: 'https://accounts.spotify.com/pt-BR/login?continue=https%3A%2F%2Fopen.spotify.com%2F__noul__%2Fintl-pt',
        'Cache-Control': 'no-store', ...securityHeaders,
      });
      return res.end();
    }
    const { verifier, challenge } = pkcePair();
    const state = b64url(crypto.randomBytes(24));
    const stateValue = b64url(JSON.stringify({ state, verifier, exp: Date.now() + 10 * 60 * 1000 }));
    const params = new URLSearchParams({
      response_type: 'code', client_id: CLIENT_ID, scope: SCOPES,
      redirect_uri: REDIRECT_URI, state,
      code_challenge_method: 'S256', code_challenge: challenge, show_dialog: 'true',
    });
    res.writeHead(302, {
      Location: 'https://accounts.spotify.com/authorize?' + params.toString(),
      'Set-Cookie': cookieHeader(req, STATE_COOKIE, sign(stateValue), 600),
      'Cache-Control': 'no-store', ...securityHeaders,
    });
    return res.end();
  }
  async function callback(req, res, url) {
    const fail = (msg) => {
      res.writeHead(302, { Location: '/?auth=error&message=' + encodeURIComponent(msg),
        'Set-Cookie': cookieHeader(req, STATE_COOKIE, '', 0), 'Cache-Control': 'no-store', ...securityHeaders });
      res.end();
    };
    if (!isConfigured()) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders });
      return res.end(instructionPage());
    }
    if (url.searchParams.get('error')) return fail('Login cancelado no Spotify. Você pode continuar sem conta.');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    let saved = null;
    try { saved = JSON.parse(Buffer.from(unsign(parseCookies(req)[STATE_COOKIE]) || '', 'base64url').toString('utf8')); }
    catch { saved = null; }
    if (!code || !saved || saved.state !== state || saved.exp < Date.now())
      return fail('O retorno do login expirou ou não confere. Tente entrar de novo.');
    try {
      const tokens = await exchangeCode(code, saved.verifier);
      const data = await fetchProfileAndLibrary(tokens.access_token);
      const sid = b64url(crypto.randomBytes(32));
      sessions.set(sid, {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || null,
        expiresAt: Date.now() + (tokens.expires_in || 3600) * 1000,
        profile: data.profile, items: data.items, importedAt: data.importedAt,
      });
      res.writeHead(302, {
        Location: '/?auth=success',
        'Set-Cookie': [cookieHeader(req, SESSION_COOKIE, sign(sid), SESSION_MAX_AGE),
                       cookieHeader(req, STATE_COOKIE, '', 0)],
        'Cache-Control': 'no-store', ...securityHeaders,
      });
      return res.end();
    } catch (err) { return fail(err.message || 'Não deu para concluir o login.'); }
  }
  function me(req, res) {
    const found = getSession(req);
    if (!found) return sendJson(res, 401, { authenticated: false, error: 'Não conectado ao Spotify.' });
    const s = found.session;
    return sendJson(res, 200, { authenticated: true, profile: s.profile, items: s.items,
      importedAt: s.importedAt, counts: countKinds(s.items) });
  }
  async function sync(req, res) {
    const found = getSession(req);
    if (!found) return sendJson(res, 401, { authenticated: false, error: 'Entre com o Spotify primeiro.' });
    try {
      await refreshIfNeeded(found.session);
      const data = await fetchProfileAndLibrary(found.session.accessToken);
      found.session.profile = data.profile;
      found.session.items = data.items;
      found.session.importedAt = data.importedAt;
      return sendJson(res, 200, { authenticated: true, profile: data.profile, items: data.items,
        importedAt: data.importedAt, counts: countKinds(data.items) });
    } catch (err) { return sendJson(res, 502, { error: err.message || 'Falha ao sincronizar.' }); }
  }
  function logout(req, res) {
    const found = getSession(req);
    if (found) sessions.delete(found.sid);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Set-Cookie': cookieHeader(req, SESSION_COOKIE, '', 0), ...securityHeaders });
    return res.end(JSON.stringify({ ok: true, authenticated: false }));
  }
  return { status, login, callback, me, sync, logout, isConfigured, missingConfig };
}

module.exports = { createSpotifyAuth, SCOPES };
