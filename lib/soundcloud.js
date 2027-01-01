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
const { evaluateCandidate, buildSearchPlan } = require('./match');
const { SlidingWindowLimiter, parseRetryAfterMs, rateLimitMessage, sleep } =
  require('./rate-limit');

// Pedidos à reserva contam numa janela própria: esperar um pouco é
// melhor que tomar bloqueio e responder "não encontrou" sem ser verdade.
const soundcloudLimiter = new SlidingWindowLimiter({
  limit: Number(process.env.SOUNDCLOUD_RATE_LIMIT_PER_MINUTE || 60),
  windowMs: 60000,
});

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

async function fetchText(url, timeoutMs, attempt = 0) {
  const host = new URL(url).hostname;
  const slot = await soundcloudLimiter.acquire(host, { maxWaitMs: attempt ? 6000 : 2500 });
  if (!slot.ok) throw new Error(rateLimitMessage('SoundCloud', slot.retryAfterMs));
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0 WebAppDeMusicas/3.2.0', Accept: '*/*' },
    signal: AbortSignal.timeout(timeoutMs || 15000),
  });
  const text = await r.text();
  if (r.status === 429) {
    const retryAfterMs = parseRetryAfterMs(r.headers.get('retry-after')) || 60000;
    soundcloudLimiter.penalize(host, retryAfterMs);
    // Espera curta pedida pela fonte: respeita e tenta uma vez mais.
    if (attempt === 0 && retryAfterMs <= 5000) {
      await sleep(retryAfterMs);
      return fetchText(url, timeoutMs, attempt + 1);
    }
    throw new Error(rateLimitMessage('SoundCloud', retryAfterMs) + ' (HTTP 429 em ' + host + ')');
  }
  if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + host);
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

// Pontuação compartilhada (lib/match.js): título/artista/duração/
// álbum, rejeição de outra versão, penalidade de remaster e ISRC.
// Popularidade só desempata, nunca salva candidato que não casou.
function evaluateSoundCloudCandidate(track, cand, options) {
  const meta = cand.publisher_metadata || {};
  const evaluation = evaluateCandidate(track, {
    title: cand.title,
    artist: meta.artist || (cand.user && cand.user.username),
    artists: [meta.artist, cand.user && cand.user.username].filter(Boolean),
    album: meta.album_title || cand.album,
    durationSeconds: cand.duration ? cand.duration / 1000 : 0,
    isrc: cand.isrc || meta.isrc,
  }, options);
  const expected = Number(track.durationSeconds) || 0;
  const got = Math.round((cand.duration || 0) / 1000);
  if (evaluation.ok && expected > 60 && !isCompleteDuration(expected, got)) {
    return { ...evaluation, ok: false, score: 0,
      reason: 'metadado curto/prévia: ' + got + 's para uma faixa de ' + Math.round(expected) + 's' };
  }
  if (evaluation.ok) {
    evaluation.score = Math.min(100, Math.round(
      (evaluation.score + Math.min(3, Math.log10((cand.playback_count || 0) + 1))) * 10) / 10);
  }
  return evaluation;
}

function scoreCandidate(track, cand, options) {
  const evaluation = evaluateSoundCloudCandidate(track, cand, options);
  return evaluation.ok ? evaluation.score : null;
}

function presetKbps(preset) {
  const m = String(preset || '').match(/(\d+)k/);
  return m ? Number(m[1]) : 0;
}
// Qualidade escolhida (320/160/96): pega a maior que não passa do
// pedido; se só houver acima, a menor delas. Economia de dados pede
// 96 e a reserva não entrega 160 disfarçado de econômico.
function pickTranscoding(cand, qualityKbps) {
  const list = ((cand.media && cand.media.transcodings) || []).filter((t) => !t.snipped);
  const target = [320, 160, 96].includes(Number(qualityKbps)) ? Number(qualityKbps) : 320;
  const progressive = list.find((t) => t.format && t.format.protocol === 'progressive');
  const hls = list.filter((t) => t.format && t.format.protocol === 'hls')
    .map((t) => ({ t, kbps: presetKbps(t.preset) || 96 }))
    .sort((a, b) => a.kbps - b.kbps);
  if (target <= 96 && hls.length) {
    const under = hls.filter((x) => x.kbps <= target).pop() || hls[0];
    return { kind: 'hls', transcoding: under.t, kbps: under.kbps };
  }
  if (progressive) return { kind: 'progressive', transcoding: progressive, kbps: 128 };
  if (hls.length) {
    const under = hls.filter((x) => x.kbps <= target).pop() || hls[0];
    return { kind: 'hls', transcoding: under.t, kbps: under.kbps };
  }
  return null;
}


// Duração REAL do stream: metadado pode dizer 2:48 e o HLS vir só
// com ~9s (prévia disfarçada, caso POP! da NAYEON no Render).
function playlistDurationSeconds(text) {
  let total = 0;
  for (const m of String(text || '').matchAll(/#EXTINF:([0-9.]+)/g)) total += Number(m[1]) || 0;
  return total;
}
function isCompleteDuration(expectedSeconds, actualSeconds) {
  const expected = Number(expectedSeconds) || 0;
  const actual = Number(actualSeconds) || 0;
  if (!actual) return false;
  if (expected > 60 && actual < 60) return false;
  if (expected > 0 && actual < expected * 0.8) return false;
  return true;
}
function parseHlsSegments(text, baseUrl) {
  const segments = [];
  const map = String(text || '').match(/#EXT-X-MAP:URI="([^"]+)"/);
  if (map) segments.push(new URL(map[1], baseUrl).toString());
  for (const line of String(text || '').split('\n')) {
    const t = line.trim();
    if (t && !t.startsWith('#')) segments.push(new URL(t, baseUrl).toString());
  }
  return segments;
}
function nominalBytesPerSecond(preset) {
  const kbps = Number((String(preset || '').match(/(\d+)\s*k/) || [])[1]) || 96;
  return kbps * 1000 / 8;
}
// Duração estimada pelos BYTES reais: EXTINF pode mentir (soma 2:48
// com segmentos que só têm ~9s de áudio). Bytes não mentem.
function estimateDurationFromBytes(totalBytes, preset) {
  return totalBytes / nominalBytesPerSecond(preset);
}
function isCompleteBytes(expectedSeconds, totalBytes, preset) {
  const expected = Number(expectedSeconds) || 0;
  if (expected <= 60) return true;
  // Aceita até metade do bitrate nominal (VBR); 9s p/ 168s é ~5%.
  return totalBytes >= expected * nominalBytesPerSecond(preset) * 0.5;
}
async function remoteSize(url) {
  const headers = { 'User-Agent': 'Mozilla/5.0 WebAppDeMusicas/3.2.0' };
  try {
    const r = await fetch(url, { method: 'HEAD', headers, signal: AbortSignal.timeout(10000) });
    const len = Number(r.headers.get('content-length')) || 0;
    if (r.ok && len > 0) return len;
  } catch { /* tenta Range */ }
  const r = await fetch(url, { headers: { ...headers, Range: 'bytes=0-0' },
    signal: AbortSignal.timeout(10000) });
  const total = Number(((r.headers.get('content-range') || '').match(/\/(\d+)\s*$/) || [])[1]) ||
    Number(r.headers.get('content-length')) || 0;
  try { await r.body.cancel(); } catch { /* ok */ }
  if (total > 0) return total;
  // Sem tamanho nos cabeçalhos: baixa e conta os bytes de verdade.
  const full = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!full.ok) throw new Error('segmento HTTP ' + full.status);
  return (await full.arrayBuffer()).byteLength;
}
async function totalSegmentBytes(segments) {
  let total = 0;
  for (let i = 0; i < segments.length; i += 8) {
    const sizes = await Promise.all(segments.slice(i, i + 8).map(remoteSize));
    total += sizes.reduce((a, b) => a + b, 0);
  }
  return total;
}
async function validateHlsDuration(playlistUrl, expectedSeconds, preset) {
  let text = await fetchText(playlistUrl, 15000);
  if (/#EXT-X-KEY/.test(text)) throw new Error('stream criptografado (DRM), não dá para tocar fora do player oficial');
  let base = playlistUrl;
  if (/#EXT-X-STREAM-INF/.test(text)) {
    const variant = text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (!variant) throw new Error('playlist HLS sem variante tocável');
    base = new URL(variant, playlistUrl).toString();
    text = await fetchText(base, 15000);
    if (/#EXT-X-KEY/.test(text)) throw new Error('stream criptografado (DRM), não dá para tocar fora do player oficial');
  }
  const actual = playlistDurationSeconds(text);
  if (!isCompleteDuration(expectedSeconds, actual)) {
    throw new Error('stream curto rejeitado: só ' + Math.round(actual) + 's para uma faixa de ' +
      Math.round(expectedSeconds || 0) + 's (prévia disfarçada, não toco)');
  }
  const expected = Number(expectedSeconds) || 0;
  if (expected > 60) {
    const segments = parseHlsSegments(text, base);
    if (!segments.length) throw new Error('playlist HLS sem segmentos');
    const bytes = await totalSegmentBytes(segments);
    if (!isCompleteBytes(expected, bytes, preset)) {
      throw new Error('stream curto rejeitado pelos bytes reais: ' + Math.round(bytes / 1024) +
        ' KB ≈ ' + Math.round(estimateDurationFromBytes(bytes, preset)) + 's para uma faixa de ' +
        Math.round(expected) + 's (EXTINF dizia ' + Math.round(actual) + 's; prévia disfarçada, não toco)');
    }
  }
  return actual;
}
async function validateProgressiveSize(url, expectedSeconds) {
  const expected = Number(expectedSeconds) || 0;
  if (expected <= 60) return;
  try {
    const r = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-0',
      'User-Agent': 'Mozilla/5.0 WebAppDeMusicas/3.2.0' }, signal: AbortSignal.timeout(15000) });
    const range = r.headers.get('content-range') || '';
    const total = Number((range.match(/\/(\d+)\s*$/) || [])[1]) ||
      Number(r.headers.get('content-length')) || 0;
    try { await r.body.cancel(); } catch { /* ok */ }
    // <48 kbps médios p/ a duração esperada = arquivo curto demais.
    if (total > 0 && total < expected * 6000) {
      throw new Error('arquivo curto rejeitado: ' + Math.round(total / 1024) +
        ' KB para uma faixa de ' + Math.round(expected) + 's (prévia disfarçada, não toco)');
    }
  } catch (err) {
    if (/curto rejeitado/.test(String(err.message || ''))) throw err;
    // Sem tamanho conhecido, quem barra é a trava do player no aparelho.
  }
}

function signStreamUrl(playlistUrl) {
  const exp = Date.now() + 30 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ u: playlistUrl, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', STREAM_SECRET).update(payload).digest('base64url');
  return '/api/fallback/soundcloud/stream?t=' + payload + '.' + sig;
}

function buildQueries(track) {
  // ISRC primeiro; depois idioma da faixa, com inglês de reserva.
  return buildSearchPlan(track).queries;
}

function candidateKey(cand, picked) {
  return 'soundcloud:' + cand.id + ':' + ((picked && picked.transcoding && picked.transcoding.preset) || '');
}
async function resolveSoundCloud(track, excludeCandidates, options) {
  const opts = options || {};
  const deadline = Number(opts.deadline) || 0;
  const leftMs = () => deadline ? deadline - Date.now() : Infinity;
  const excluded = new Set(excludeCandidates || []);
  const plan = buildSearchPlan(track);
  const queries = plan.queries;
  const q = queries[0] || track.title;
  const requests = [];
  for (const query of queries) requests.push('/search/tracks?q=' + encodeURIComponent(query) + '&limit=50');
  // Segunda página das consultas principais: mais candidatos por fonte.
  for (const query of queries.slice(0, 3))
    requests.push('/search/tracks?q=' + encodeURIComponent(query) + '&limit=50&offset=50');
  // Buscas em lotes pequenos, parando cedo quando já há candidato
  // forte: menos pedidos, menos chance de limite/bloqueio da fonte.
  const byId = new Map();
  const searchErrors = [];
  const evaluateAll = () => [...byId.values()]
    .filter((c) => c && c.streamable !== false && c.policy !== 'SNIP')
    .map((c) => ({ cand: c, evaluation: evaluateSoundCloudCandidate(track, c, opts) }))
    .sort((a, b) => (b.evaluation.score || 0) - (a.evaluation.score || 0));
  for (let i = 0; i < requests.length && leftMs() > 4000; i += 3) {
    const batch = await Promise.allSettled(requests.slice(i, i + 3).map((r) => apiJson(r)));
    for (const r of batch) {
      if (r.status === 'fulfilled')
        for (const c of r.value.collection || []) if (c && c.id) byId.set(c.id, c);
      else searchErrors.push(r.reason);
    }
    const best = evaluateAll().find((x) => x.evaluation.ok);
    if (best && (best.evaluation.isrcMatched || best.evaluation.score >= 92)) break;
    // Limite de pedidos não melhora insistindo no mesmo instante.
    if (batch.every((r) => r.status === 'rejected') &&
        searchErrors.some((e) => /limite de pedidos/.test(String((e && e.message) || e)))) break;
  }
  if (!byId.size && searchErrors.length) throw searchErrors[0];
  const collection = [...byId.values()];
  if (!collection.length) throw new Error('busca pública não retornou faixas para "' + q + '"');
  const evaluated = evaluateAll();
  const scored = evaluated.filter((x) => x.evaluation.ok)
    .map((x) => ({ cand: x.cand, score: x.evaluation.score, evaluation: x.evaluation }));
  if (!scored.length) {
    const snip = collection.some((c) => c.policy === 'SNIP' && norm(c.title).includes(norm(track.title)));
    const near = evaluated
      .filter((x) => norm(x.cand.title).includes(norm(track.title)))
      .slice(0, 3)
      .map((x) => '"' + x.cand.title + '": ' + x.evaluation.reason);
    const err = new Error(snip
      ? 'só achei a prévia de 30s da faixa oficial (rejeitada) e nenhuma versão completa que casasse título/artista/duração'
      : 'nenhuma faixa pública casou título, artista, álbum e duração sem ser outra versão');
    err.reasons = near;
    throw err;
  }
  const reasons = [];
  let tried = 0;
  for (const { cand, evaluation } of scored) {
    if (leftMs() < 2500) { reasons.push('orçamento de tempo da resolução esgotado na reserva'); break; }
    const picked = pickTranscoding(cand, opts.qualityKbps);
    const key = candidateKey(cand, picked);
    if (excluded.has(key) || excluded.has('soundcloud:' + cand.id)) {
      reasons.push('"' + cand.title + '": candidato curto já rejeitado nesta faixa, pulado');
      continue;
    }
    if (++tried > 25) break;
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
        await validateProgressiveSize(resolved.url, track.durationSeconds);
        return { ok: true, url: resolved.url, extension: 'SoundCloud (reserva interna)', candidate: key,
          mimeType: 'audio/mpeg', matchedTitle: cand.title, matchedArtist: cand.user && cand.user.username,
          match: evaluation };
      }
      await validateHlsDuration(resolved.url, track.durationSeconds, picked.transcoding.preset);
      return { ok: true, url: signStreamUrl(resolved.url), extension: 'SoundCloud (reserva interna)', candidate: key,
        mimeType: 'audio/mp4', matchedTitle: cand.title, matchedArtist: cand.user && cand.user.username,
        match: evaluation };
    } catch (err) {
      reasons.push('"' + cand.title + '": ' + String((err && err.message) || err));
    }
  }
  const err = new Error(reasons[0] || 'nenhum candidato tocável');
  err.reasons = reasons.slice(0, 6);
  throw err;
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
    const r = await fetch(part, { headers: { 'User-Agent': 'Mozilla/5.0 WebAppDeMusicas/3.2.0' },
      signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error('segmento HTTP ' + r.status);
    res.write(Buffer.from(await r.arrayBuffer()));
  }
  res.end();
}

module.exports = { resolveSoundCloud, pickTranscoding, presetKbps, candidateKey, buildQueries, scoreCandidate, evaluateSoundCloudCandidate, streamSoundCloudHls, playlistDurationSeconds, isCompleteDuration, validateHlsDuration, parseHlsSegments, estimateDurationFromBytes, isCompleteBytes, nominalBytesPerSecond };
