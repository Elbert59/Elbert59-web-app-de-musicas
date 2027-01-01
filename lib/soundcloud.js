'use strict';
/*
 * Fonte reserva interna: SoundCloud público.
 * Busca na API pública que o próprio site usa (api-v2), sem login e
 * sem abrir site externo. Só aceita áudio COMPLETO:
 * - rejeita policy SNIP / transcoding "snipped" (prévia de 30s);
 * - rejeita duração muito diferente da faixa pedida;
 * - rejeita remix/slowed/sped/nightcore/cover/mashup que não estavam
 *   no título original;
 * - HLS criptografado (DRM) não é contornado: vira diagnóstico.
 * Progressive toca direto; HLS aberto é remontado pelo servidor
 * (init + segmentos) para tocar no player do app no Android.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

const CID_FILE = path.join(__dirname, '..', 'data', 'soundcloud-client-id.json');
let clientIdCache = { value: process.env.SOUNDCLOUD_CLIENT_ID || '', fetchedAt: process.env.SOUNDCLOUD_CLIENT_ID ? Date.now() : 0 };
if (!clientIdCache.value) {
  try {
    const saved = JSON.parse(fs.readFileSync(CID_FILE, 'utf8'));
    if (saved.value) clientIdCache = saved;
  } catch { /* ainda não descoberto */ }
}
const STREAM_SECRET = crypto.randomBytes(32);

async function fetchText(url, timeoutMs) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0 WebAppDeMusicas/2.9', Accept: '*/*' },
    signal: AbortSignal.timeout(timeoutMs || 15000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + new URL(url).hostname);
  return text;
}

async function discoverClientId(force) {
  if (!force && clientIdCache.value && Date.now() - clientIdCache.fetchedAt < 6 * 60 * 60 * 1000)
    return clientIdCache.value;
  const home = await fetchText('https://soundcloud.com/', 15000);
  const scripts = [...home.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  for (const src of scripts.slice().reverse()) {
    try {
      const js = await fetchText(src, 15000);
      const m = js.match(/client_id:"([A-Za-z0-9]{16,})"/);
      if (m) {
        clientIdCache = { value: m[1], fetchedAt: Date.now() };
        try { fs.mkdirSync(path.dirname(CID_FILE), { recursive: true });
          fs.writeFileSync(CID_FILE, JSON.stringify(clientIdCache)); } catch { /* disco temporário */ }
        return m[1];
      }
    } catch { /* tenta o próximo script */ }
  }
  throw new Error('não consegui obter o client_id público do SoundCloud (a página inicial respondeu desafio anti-robô para este servidor; defina SOUNDCLOUD_CLIENT_ID ou tente mais tarde)');
}

async function apiJson(pathAndQuery) {
  let lastError = null;
  for (const force of [false, true]) {
    try {
      const cid = await discoverClientId(force);
      const sep = pathAndQuery.includes('?') ? '&' : '?';
      const text = await fetchText('https://api-v2.soundcloud.com' + pathAndQuery + sep + 'client_id=' + cid, 15000);
      return JSON.parse(text);
    } catch (err) {
      lastError = err;
      if (!/HTTP (401|403)/.test(String(err.message || ''))) break;
      clientIdCache = { value: '', fetchedAt: 0 };
    }
  }
  throw lastError || new Error('SoundCloud não respondeu');
}

const BAD_WORDS = ['remix', 'slowed', 'sped up', 'speed up', 'nightcore', 'mashup', 'cover', 'reverb', 'edit', 'flip', 'bootleg', 'karaoke', 'instrumental', 'tribute'];

function scoreCandidate(track, cand) {
  const wantTitle = norm(track.title);
  const wantArtist = norm(track.artist);
  const title = norm(cand.title);
  const uploader = norm(cand.user && cand.user.username);
  const publisher = norm(cand.publisher_metadata && cand.publisher_metadata.artist);
  let score = 0;
  if (title === wantTitle) score += 50;
  else if (title === norm(track.artist + ' ' + track.title) || title === norm(track.title + ' ' + track.artist)) score += 48;
  else if (title.includes(wantTitle) && wantTitle.length > 2) score += 30;
  else return null;
  if (publisher && publisher === wantArtist) score += 25;
  else if (uploader === wantArtist) score += 25;
  else if (title.includes(wantArtist) && wantArtist) score += 15;
  else if (uploader.includes(wantArtist) || wantArtist.includes(uploader)) score += 8;
  const expected = Number(track.durationSeconds) || 0;
  const got = Math.round((cand.duration || 0) / 1000);
  if (expected > 60) {
    const diff = Math.abs(got - expected);
    if (diff > 15) return null; // outra versão ou prévia
    score += Math.max(0, 20 - diff * 2);
  }
  // Nunca aceite clipes curtos como música completa, mesmo quando o catálogo
  // não forneceu durationSeconds (caso comum em listas de tendências).
  if (got > 0 && got <= 45) return null; // prévia/trecho curto
  if (expected > 60 && got > 0 && Math.abs(got - expected) > 15) return null;
  for (const bad of BAD_WORDS) {
    if (title.includes(bad) && !wantTitle.includes(bad)) return null;
  }
  score += Math.min(10, Math.log10((cand.playback_count || 0) + 1));
  return score;
}

function pickTranscoding(cand) {
  const list = ((cand.media && cand.media.transcodings) || []).filter((t) => !t.snipped);
  const progressive = list.find((t) => t.format && t.format.protocol === 'progressive');
  if (progressive) return { kind: 'progressive', transcoding: progressive };
  const rank = (t) => t.preset === 'aac_160k' ? 3 : t.preset === 'aac_96k' ? 2 : 1;
  const hls = list.filter((t) => t.format && t.format.protocol === 'hls')
    .sort((a, b) => rank(b) - rank(a))[0];
  if (hls) return { kind: 'hls', transcoding: hls };
  return null;
}

function signStreamUrl(playlistUrl) {
  const exp = Date.now() + 30 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ u: playlistUrl, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', STREAM_SECRET).update(payload).digest('base64url');
  return '/api/fallback/soundcloud/stream?t=' + payload + '.' + sig;
}

async function resolveSoundCloud(track) {
  const q = [track.artist, track.title].filter(Boolean).join(' ');
  const searches = await Promise.allSettled([
    apiJson('/search/tracks?q=' + encodeURIComponent(q) + '&limit=30'),
    apiJson('/search/tracks?q=' + encodeURIComponent(track.title) + '&limit=30'),
  ]);
  const byId = new Map();
  for (const r of searches) if (r.status === 'fulfilled')
    for (const c of r.value.collection || []) if (c && c.id) byId.set(c.id, c);
  if (!byId.size && searches.every((r) => r.status === 'rejected')) throw searches[0].reason;
  const collection = [...byId.values()];
  if (!collection.length) throw new Error('busca pública não retornou faixas para "' + q + '"');
  const scored = collection
    .filter((c) => c && c.streamable !== false && c.policy !== 'SNIP')
    .map((c) => ({ cand: c, score: scoreCandidate(track, c) }))
    .filter((x) => x.score != null)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) {
    const snip = collection.some((c) => c.policy === 'SNIP' && norm(c.title).includes(norm(track.title)));
    throw new Error(snip
      ? 'só achei a prévia de 30s da faixa oficial (rejeitada) e nenhuma versão completa que casasse título/artista/duração'
      : 'nenhuma faixa pública casou título, artista e duração sem ser remix/versão alterada');
  }
  const reasons = [];
  for (const { cand } of scored.slice(0, 8)) {
    const picked = pickTranscoding(cand);
    if (!picked) {
      const protos = [...new Set(((cand.media && cand.media.transcodings) || []).map((t) => t.format && t.format.protocol))].join('/');
      reasons.push('"' + cand.title + '" só tem stream criptografado (' + (protos || 'sem transcoding') + '), que não dá para tocar fora do player oficial');
      continue;
    }
    try {
      const cid = await discoverClientId(false);
      const sep = picked.transcoding.url.includes('?') ? '&' : '?';
      const auth = cand.track_authorization ? '&track_authorization=' + encodeURIComponent(cand.track_authorization) : '';
      const resolved = JSON.parse(await fetchText(picked.transcoding.url + sep + 'client_id=' + cid + auth, 15000));
      if (!resolved.url) throw new Error('resposta sem URL de áudio');
      if (picked.kind === 'progressive') {
        return { ok: true, url: resolved.url, extension: 'SoundCloud (reserva interna)',
          mimeType: 'audio/mpeg', matchedTitle: cand.title, matchedArtist: cand.user && cand.user.username };
      }
      return { ok: true, url: signStreamUrl(resolved.url), extension: 'SoundCloud (reserva interna)',
        mimeType: 'audio/mp4', matchedTitle: cand.title, matchedArtist: cand.user && cand.user.username };
    } catch (err) {
      reasons.push('"' + cand.title + '": ' + String((err && err.message) || err));
    }
  }
  throw new Error(reasons[0] || 'nenhum candidato tocável');
}

// Remonta HLS aberto (fMP4: init + segmentos .m4s) num fluxo só,
// para o <audio> do Android tocar sem suporte nativo a HLS.
async function streamSoundCloudHls(token, res, securityHeaders) {
  const [payload, sig] = String(token || '').split('.');
  const expected = crypto.createHmac('sha256', STREAM_SECRET).update(payload || '').digest('base64url');
  if (!payload || !sig || sig.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    res.writeHead(403, { 'Content-Type': 'application/json', ...securityHeaders });
    return res.end(JSON.stringify({ error: 'Link de áudio inválido ou expirado. Toque a música de novo.' }));
  }
  let playlistUrl;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.u || data.exp < Date.now()) throw new Error('expirado');
    playlistUrl = new URL(data.u);
  } catch {
    res.writeHead(410, { 'Content-Type': 'application/json', ...securityHeaders });
    return res.end(JSON.stringify({ error: 'Link de áudio expirado. Toque a música de novo.' }));
  }
  if (!/(^|\.)soundcloud\.cloud$|(^|\.)sndcdn\.com$/.test(playlistUrl.hostname)) {
    res.writeHead(403, { 'Content-Type': 'application/json', ...securityHeaders });
    return res.end(JSON.stringify({ error: 'Host de áudio não permitido.' }));
  }
  const playlist = await fetchText(playlistUrl.toString(), 15000);
  if (/#EXT-X-KEY/.test(playlist)) throw new Error('stream criptografado não é remontado');
  const parts = [];
  const map = playlist.match(/#EXT-X-MAP:URI="([^"]+)"/);
  if (map) parts.push(new URL(map[1], playlistUrl).toString());
  for (const line of playlist.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) parts.push(new URL(trimmed, playlistUrl).toString());
  }
  if (!parts.length || parts.length > 200) throw new Error('playlist HLS vazia ou grande demais');
  res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Cache-Control': 'no-store', ...securityHeaders });
  for (const part of parts) {
    const host = new URL(part).hostname;
    if (!/(^|\.)soundcloud\.cloud$|(^|\.)sndcdn\.com$/.test(host)) continue;
    const r = await fetch(part, { headers: { 'User-Agent': 'Mozilla/5.0 WebAppDeMusicas/2.9' },
      signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error('segmento HTTP ' + r.status);
    res.write(Buffer.from(await r.arrayBuffer()));
  }
  res.end();
}

module.exports = { resolveSoundCloud, streamSoundCloudHls };
