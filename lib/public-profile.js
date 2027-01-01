'use strict';
/*
 * Perfil público do Spotify sem login e sem Client ID.
 * Aceita somente links de usuário do open.spotify.com (ou spotify:user:<id>)
 * e lê apenas dados que a própria página pública expõe: nome, foto e
 * playlists públicas. Nada aqui usa cookies, sessão ou senha.
 */

function parseSpotifyUserUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('Cole o link do seu perfil público do Spotify.');
  let id = null;
  const uri = /^spotify:user:([A-Za-z0-9._-]{1,80})$/.exec(raw);
  if (uri) id = uri[1];
  if (!id) {
    let url;
    try { url = new URL(raw); } catch {
      throw new Error('Esse link não parece um perfil do Spotify. Use algo como https://open.spotify.com/user/seu-usuario.');
    }
    if (url.protocol !== 'https:' || url.hostname !== 'open.spotify.com') {
      throw new Error('Use o link oficial do perfil: https://open.spotify.com/user/seu-usuario.');
    }
    const parts = url.pathname.split('/').filter(Boolean).map((p) => {
      try { return decodeURIComponent(p); } catch { return p; }
    });
    const userAt = parts.indexOf('user');
    if (userAt < 0 || !parts[userAt + 1]) {
      throw new Error('Esse link não é de um perfil de usuário. Abra seu perfil no Spotify, copie o link e cole aqui.');
    }
    id = parts[userAt + 1];
  }
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) {
    throw new Error('Não consegui reconhecer o usuário nesse link do Spotify.');
  }
  return { id, url: 'https://open.spotify.com/user/' + encodeURIComponent(id) };
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim();
}
function metaContent(html, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp('<meta[^>]+property=["\']' + escaped + '["\'][^>]+content=["\']([^"\']*)["\']', 'i'),
    new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]+property=["\']' + escaped + '["\']', 'i'),
    new RegExp('<meta[^>]+name=["\']' + escaped + '["\'][^>]+content=["\']([^"\']*)["\']', 'i'),
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (m) return decodeEntities(m[1]);
  }
  return '';
}
function firstImageUrl(value) {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) { const found = firstImageUrl(item); if (found) return found; }
    return null;
  }
  if (typeof value.url === 'string' && /^https:\/\//.test(value.url)) return value.url;
  for (const key of ['sources', 'items', 'images', 'avatar', 'coverArt']) {
    const found = firstImageUrl(value[key]);
    if (found) return found;
  }
  return null;
}
function playlistFromData(data, uri) {
  if (!data || typeof data !== 'object') return null;
  const spotifyUri = data.uri || uri || '';
  const m = /^spotify:playlist:([A-Za-z0-9]+)$/.exec(String(spotifyUri));
  const id = m ? m[1] : (typeof data.id === 'string' && /^[A-Za-z0-9]+$/.test(data.id) ? data.id : null);
  const title = typeof data.name === 'string' ? data.name.trim() : '';
  if (!id || !title) return null;
  const followers = Number(data.followers);
  return {
    kind: 'playlist', spotifyId: id, title,
    subtitle: Number.isFinite(followers) && followers > 0
      ? followers.toLocaleString('pt-BR') + ' seguidores · Playlist pública'
      : 'Playlist pública',
    imageUrl: firstImageUrl(data.images || data.coverArt),
    url: 'https://open.spotify.com/playlist/' + id,
  };
}
function collectPlaylists(value, out, seen, depth) {
  if (!value || typeof value !== 'object' || depth > 12 || out.length >= 200) return;
  if (Array.isArray(value)) {
    for (const item of value) collectPlaylists(item, out, seen, depth + 1);
    return;
  }
  const candidate = playlistFromData(value.data || value, value._uri || value.uri);
  if (candidate && !seen.has(candidate.spotifyId)) {
    seen.add(candidate.spotifyId); out.push(candidate);
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'tracks' || key === 'track') continue;
    collectPlaylists(child, out, seen, depth + 1);
  }
}
function parseInitialState(html) {
  const m = /<script[^>]+id=["']initialState["'][^>]*>([^<]+)<\/script>/i.exec(html);
  if (!m) return null;
  try { return JSON.parse(Buffer.from(m[1].trim(), 'base64').toString('utf8')); }
  catch { return null; }
}

function parsePublicProfileHtml(html, user) {
  const text = String(html || '');
  const state = parseInitialState(text);
  const entities = state && state.entities && state.entities.items;
  const entity = entities && (entities['spotify:user:' + user.id] ||
    Object.values(entities).find((x) => x && x.__typename === 'User' && x.id === user.id));
  const items = [];
  const seen = new Set();
  if (entity) {
    collectPlaylists(entity.publicPlaylistsV2 || entity.publicPlaylists || [], items, seen, 0);
  }
  // Reserva: URIs de playlist expostas no HTML (sem título confiável, só
  // entram se o estado inicial não trouxe nenhuma e houver nome próximo).
  if (!items.length) {
    const re = /spotify:playlist:([A-Za-z0-9]+)/g;
    let m;
    while ((m = re.exec(text)) && items.length < 200) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      items.push({ kind: 'playlist', spotifyId: m[1], title: 'Playlist pública',
        subtitle: 'Playlist pública', imageUrl: null,
        url: 'https://open.spotify.com/playlist/' + m[1] });
    }
  }
  const displayName = (entity && typeof entity.name === 'string' && entity.name.trim()) ||
    metaContent(text, 'og:title') || user.id;
  const photoUrl = (entity && firstImageUrl(entity.avatar)) || metaContent(text, 'og:image') || null;
  return {
    displayName,
    photoUrl: photoUrl && /^https:\/\//.test(photoUrl) ? photoUrl : null,
    spotifyUserId: user.id,
    publicUrl: user.url,
    items,
  };
}

async function fetchText(url) {
  const r = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; WebAppDeMusicas/2.8)',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
      Accept: 'text/html,application/json',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });
  return r;
}

async function fetchPublicProfile(input) {
  const user = parseSpotifyUserUrl(input);
  let oembed = null;
  try {
    const r = await fetchText('https://open.spotify.com/oembed?url=' + encodeURIComponent(user.url));
    if (r.ok) oembed = await r.json().catch(() => null);
  } catch { /* oEmbed nem sempre aceita perfil; a página pública decide */ }

  let response;
  try { response = await fetchText(user.url); }
  catch {
    throw new Error('Não deu para falar com o Spotify agora. Confira a internet e tente de novo.');
  }
  if (response.status === 404 || response.status === 403) {
    throw new Error('Não encontrei esse perfil público. Ele pode ser privado, ter mudado de link ou não existir. Confira o link no Spotify e tente de novo.');
  }
  if (!response.ok) {
    throw new Error('O Spotify respondeu HTTP ' + response.status + ' ao abrir o perfil público. Tente de novo daqui a pouco.');
  }
  const finalUrl = new URL(response.url || user.url);
  if (finalUrl.hostname !== 'open.spotify.com') {
    throw new Error('O link do perfil levou para fora do Spotify, então não importei nada.');
  }
  const html = await response.text();
  if (/page not found|página não encontrada/i.test(html) && !/og:type[^>]+profile/i.test(html)) {
    throw new Error('Não encontrei esse perfil público. Ele pode ser privado ou não existir.');
  }
  const profile = parsePublicProfileHtml(html, user);
  if (oembed) {
    if (!profile.displayName && oembed.title) profile.displayName = String(oembed.title);
    if (!profile.photoUrl && oembed.thumbnail_url) profile.photoUrl = String(oembed.thumbnail_url);
  }
  if (!profile.displayName) {
    throw new Error('O perfil abriu, mas não expôs nome nem playlists públicas. Ele pode estar privado.');
  }
  return {
    profile,
    items: profile.items,
    importedAt: new Date().toISOString(),
    source: 'public-link',
  };
}

module.exports = { parseSpotifyUserUrl, parsePublicProfileHtml, fetchPublicProfile };
