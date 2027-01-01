'use strict';
/* Resolução pelo aparelho (v3.8.0).
 *
 * O navegador do usuário tenta buscar o áudio direto do YouTube
 * (normal, só formatos de áudio) e do JioSaavn, saindo pelo
 * endereço residencial dele — o mesmo casamento rigoroso da nossa
 * extensão Elbert — Fonte Completa, adaptado para fetch assíncrono.
 *
 * Sem senha e sem cookies: toda chamada vai com credentials:'omit'
 * e referrerPolicy:'no-referrer'. CORS é respeitado: onde o serviço
 * não libera leitura cross-origin, o fetch falha, o motivo entra no
 * diagnóstico e o app cai para o servidor (reserva). Nada de prévia:
 * ou entrega a música inteira validada, ou explica e não entrega.
 */
(function () {
  const JIO_API = 'https://www.jiosaavn.com/api.php';
  const JIO_KEY = '38346591'; // chave pública dos clientes web do JioSaavn
  const YT_SEARCH = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
  const YT_PLAYER = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
  const HARD_WORDS = ['cover', 'remix', 'karaoke', 'slowed', 'nightcore', 'sped up',
    'speed up', 'lofi', 'lo fi', 'reverb', 'mashup', 'medley', 'tribute',
    'instrumental', '8d', 'jhankar', 'female version', 'male version',
    'sad version', 'ringtone', 'parody', 'parodia'];
  const SOFT_WORDS = ['live', 'ao vivo', 'acoustic', 'acustico', 'unplugged',
    'demo', 'reprise', 'radio edit', 'versao acustica'];
  const INDIC_LANGS = { hi: 1, bn: 1, ta: 1, te: 1, kn: 1, ml: 1, mr: 1, gu: 1, pa: 1, ur: 1 };
  const HIT_TTL_MS = 10 * 60 * 1000;
  const MISS_TTL_MS = 30 * 1000;
  const memCache = new Map();

  // ---------------- texto / casamento (mesma lógica da extensão) ----------------
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const trim = (s) => str(s).replace(/^\s+|\s+$/g, '');
  function decodeEntities(s) {
    return str(s).replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }
  function stripAccents(s) {
    s = str(s);
    try { s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch { /* mantém */ }
    return s;
  }
  function norm(s) {
    return stripAccents(decodeEntities(s)).toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  }
  const tokens = (s) => { const n = norm(s); return n ? n.split(' ') : []; };
  function splitFeatured(title) {
    const guests = [];
    let base = str(title).replace(
      /[\(\[]\s*(?:feat|ft|featuring)\.?\s+([^\)\]]+)[\)\]]/gi,
      (m, g) => { guests.push(trim(g)); return ' '; });
    base = base.replace(/\s+(?:feat|ft|featuring)\.?\s+.+$/i, (m) => {
      guests.push(trim(m.replace(/^\s+(?:feat|ft|featuring)\.?\s+/i, '')));
      return '';
    });
    return { base: trim(base.replace(/\s+/g, ' ')), guests };
  }
  function mainArtistOf(artist) {
    const a = splitFeatured(artist).base;
    return trim(a.split(/\s*(?:&|,|;|\/|\|)\s*/)[0]) || trim(artist);
  }
  function allArtistNames(track) {
    const names = [], seen = {};
    const add = (n) => {
      n = trim(decodeEntities(n));
      const k = norm(n);
      if (n && !seen[k]) { seen[k] = true; names.push(n); }
    };
    add(mainArtistOf(track.artist));
    for (const src of [track.title, track.artist])
      splitFeatured(src).guests.forEach((g) => g.split(/\s*(?:&|,|;|\/)\s*/).forEach(add));
    (track.artists || []).forEach(add);
    add(track.artist);
    return names;
  }
  function baseAlbum(album) {
    return trim(str(album)
      .replace(/[\(\[][^\)\]]*(deluxe|expanded|anniversary|bonus|remaster|edition|version|explicit|clean)[^\)\]]*[\)\]]/gi, ' ')
      .replace(/\s+/g, ' '));
  }
  function wordsIn(text, list) {
    const n = ' ' + norm(text) + ' ';
    return list.filter((w) => n.indexOf(' ' + w + ' ') >= 0);
  }
  function overlapScore(want, got) {
    const w = tokens(want), g = new Set(tokens(got));
    if (!w.length) return 0;
    return w.filter((t) => g.has(t)).length / w.length;
  }
  function scoreCandidate(track, cand, strict) {
    const wantTitle = splitFeatured(track.title).base;
    const gotTitle = splitFeatured(cand.title).base;
    const wantNorm = ' ' + norm(track.title) + ' ';
    const gotNorm = ' ' + norm(cand.title) + ' ';
    if (track.isrc && cand.isrc) {
      return str(track.isrc).toUpperCase() === str(cand.isrc).toUpperCase()
        ? { ok: true, score: 100, reason: 'ISRC idêntico' }
        : { ok: false, score: 0, reason: 'ISRC diferente (outra gravação)' };
    }
    const hardGot = wordsIn(cand.title, HARD_WORDS);
    const hardWant = wordsIn(track.title, HARD_WORDS);
    for (const w of hardGot)
      if (!hardWant.includes(w))
        return { ok: false, score: 5, reason: 'versão diferente: "' + w + '"' };
    for (const w of hardWant)
      if (!hardGot.includes(w))
        return { ok: false, score: 5, reason: 'pediu "' + w + '", candidato é a original' };
    const softGot = wordsIn(cand.title, SOFT_WORDS);
    const softWant = wordsIn(track.title, SOFT_WORDS);
    let softPenalty = 0;
    for (const w of softGot) {
      if (softWant.includes(w)) continue;
      if (strict) return { ok: false, score: 10, reason: 'versão diferente: "' + w + '" (modo rigoroso)' };
      softPenalty += 15;
    }
    for (const w of softWant)
      if (!softGot.includes(w) && strict)
        return { ok: false, score: 10, reason: 'pediu "' + w + '", candidato é a de estúdio' };
    let titleRatio = Math.max(overlapScore(wantTitle, gotTitle),
      overlapScore(gotTitle, wantTitle) * 0.98);
    if (norm(wantTitle) === norm(gotTitle)) titleRatio = 1;
    const titleScore = 42 * titleRatio;
    const names = allArtistNames(track);
    const candArtists = cand.artists && cand.artists.length ? cand.artists : [cand.artist];
    const candArtistText = (candArtists.join(' ') + ' ' +
      splitFeatured(cand.title).guests.join(' ')).replace(/\s*-\s*topic\b/gi, ' ');
    const mainRatio = overlapScore(names[0] || track.artist, candArtistText);
    let anyRatio = 0;
    names.forEach((n) => { anyRatio = Math.max(anyRatio, overlapScore(n, candArtistText)); });
    let artistScore = 26 * Math.max(mainRatio, anyRatio * 0.92);
    if (norm(names[0]) && norm(candArtistText).indexOf(norm(names[0])) >= 0)
      artistScore = Math.max(artistScore, 24);
    const wantDur = Number(track.durationSeconds) ||
      (track.durationMs ? track.durationMs / 1000 : 0);
    const gotDur = Number(cand.durationSeconds) || 0;
    let durScore = 8;
    if (wantDur > 0 && gotDur > 0) {
      const durDiff = Math.abs(wantDur - gotDur);
      durScore = durDiff <= 2 ? 20 : durDiff <= 5 ? 16 : durDiff <= 10 ? 10 : durDiff <= 20 ? 4 : 0;
      if (strict && durDiff > 25)
        return { ok: false, score: Math.round(titleScore + artistScore),
          reason: 'duração não casa: ' + Math.round(gotDur) + 's contra ' +
            Math.round(wantDur) + 's da faixa' };
    }
    let albumScore = 6;
    if (track.album && cand.album) {
      const wa = baseAlbum(track.album), ga = baseAlbum(cand.album);
      albumScore = norm(wa) === norm(ga) ? 12
        : 12 * Math.max(overlapScore(wa, ga), overlapScore(ga, wa));
    }
    let score = titleScore + artistScore + durScore + albumScore - softPenalty;
    if (/remaster/.test(gotNorm) && !/remaster/.test(wantNorm)) score -= 7;
    if (cand.bonus) score += cand.bonus;
    score = Math.max(0, Math.min(100, Math.round(score)));
    if (titleRatio < (strict ? 0.6 : 0.45))
      return { ok: false, score, reason: 'título não casa ("' + cand.title + '")' };
    if (artistScore < (strict ? 12 : 6))
      return { ok: false, score, reason: 'artista não casa ("' + (cand.artist || '?') + '")' };
    if (score < (strict ? 72 : 58))
      return { ok: false, score, reason: 'casamento fraco: ' + score + '/100' };
    return { ok: true, score, reason: 'casamento ' + score + '/100' };
  }
  function detectLanguage(track) {
    const declared = str(track.language || '').toLowerCase().split('-')[0];
    if (declared) return declared;
    const text = str(track.title) + ' ' + str(track.artist);
    if (/[\u0900-\u097F]/.test(text)) return 'hi';
    if (/[\u0980-\u09FF]/.test(text)) return 'bn';
    if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
    if (/[\u0C00-\u0C7F]/.test(text)) return 'te';
    if (/[\u0C80-\u0CFF]/.test(text)) return 'kn';
    if (/[\u0D00-\u0D7F]/.test(text)) return 'ml';
    if (/[\uAC00-\uD7AF]/.test(text)) return 'ko';
    if (/[\u3040-\u30FF]/.test(text)) return 'ja';
    if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';
    if (/[\u0400-\u04FF]/.test(text)) return 'ru';
    if (/[ãõçáéíóúâêôà]/i.test(text) ||
        /\b(de|do|da|que|nao|você|voce|amor|saudade|ao vivo|cedo|tarde|noite|pra|meu|minha|sem|com|foi|ser)\b/i.test(norm(text)))
      return 'pt';
    return 'en';
  }
  const hlFor = (lang) => ({ pt: 'pt-BR', en: 'en', es: 'es', hi: 'hi', ko: 'ko',
    ja: 'ja', zh: 'zh-TW', ru: 'ru', bn: 'bn', ta: 'ta', te: 'te' }[lang] || 'en');
  function uniqueQueries(list) {
    const seen = {}, out = [];
    for (const q0 of list) {
      const q = trim(str(q0).replace(/\s+/g, ' '));
      const k = q.toLowerCase();
      if (q && !seen[k]) { seen[k] = true; out.push(q); }
    }
    return out;
  }

  // ---------------- DES (endereço cifrado do JioSaavn) ----------------
  const DES_IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
  const DES_FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
  const DES_E = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
  const DES_P = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
  const DES_PC1 = [57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35,27,19,11,3,60,52,44,36,63,55,47,39,31,23,15,7,62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,28,20,12,4];
  const DES_PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
  const DES_SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
  const DES_S = [
    [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
    [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
    [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
    [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
    [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
    [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
    [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
    [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
  ];
  const desPermute = (bits, table) => table.map((i) => bits[i - 1]);
  function bytesToBits(bytes) {
    const bits = [];
    for (const b of bytes) for (let j = 7; j >= 0; j--) bits.push((b >> j) & 1);
    return bits;
  }
  function bitsToBytes(bits) {
    const bytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      bytes.push(v);
    }
    return bytes;
  }
  function desSubkeys(keyBytes) {
    const k = desPermute(bytesToBits(keyBytes), DES_PC1);
    let c = k.slice(0, 28), d = k.slice(28);
    const keys = [];
    for (let round = 0; round < 16; round++) {
      const s = DES_SHIFTS[round];
      c = c.slice(s).concat(c.slice(0, s));
      d = d.slice(s).concat(d.slice(0, s));
      keys.push(desPermute(c.concat(d), DES_PC2));
    }
    return keys;
  }
  function desBlock(blockBytes, subkeys, decrypt) {
    const bits = desPermute(bytesToBits(blockBytes), DES_IP);
    let l = bits.slice(0, 32), r = bits.slice(32);
    for (let round = 0; round < 16; round++) {
      const key = subkeys[decrypt ? 15 - round : round];
      const e = desPermute(r, DES_E);
      const x = e.map((b, i) => b ^ key[i]);
      const sOut = [];
      for (let i = 0; i < 8; i++) {
        const chunk = x.slice(i * 6, i * 6 + 6);
        const row = (chunk[0] << 1) | chunk[5];
        const col = (chunk[1] << 3) | (chunk[2] << 2) | (chunk[3] << 1) | chunk[4];
        const v = DES_S[i][row * 16 + col];
        for (let j = 3; j >= 0; j--) sOut.push((v >> j) & 1);
      }
      const f = desPermute(sOut, DES_P);
      const next = l.map((b, i) => b ^ f[i]);
      l = r; r = next;
    }
    return bitsToBytes(desPermute(r.concat(l), DES_FP));
  }
  function desDecryptEcbBase64(b64, keyText) {
    const bin = atob(str(b64).replace(/[^A-Za-z0-9+/=]/g, ''));
    const data = [...bin].map((ch) => ch.charCodeAt(0));
    const key = [...keyText.slice(0, 8)].map((ch) => ch.charCodeAt(0) & 0xFF);
    const subkeys = desSubkeys(key);
    let out = [];
    for (let i = 0; i + 8 <= data.length; i += 8)
      out = out.concat(desBlock(data.slice(i, i + 8), subkeys, true));
    if (out.length) {
      const pad = out[out.length - 1];
      if (pad >= 1 && pad <= 8) out = out.slice(0, out.length - pad);
    }
    return out.map((b) => String.fromCharCode(b)).join('');
  }

  // ---------------- HTTP no aparelho ----------------
  // Sem cookies, sem senha, sem cabeçalhos proibidos (User-Agent,
  // Origin e Referer o navegador não deixa definir — e não precisa).
  // Content-Type text/plain evita o preflight; a leitura da resposta
  // continua dependendo do CORS do serviço, como deve ser.
  function makeCtx(track, prefs, opts) {
    return {
      track, prefs,
      deadline: Date.now() + (opts.budgetMs || 12000),
      signal: opts.signal || null,
      onStage: opts.onStage || (() => {}),
      excluded: new Set((opts.exclusions && opts.exclusions.candidates) || []),
      notes: [], candidates: [], visitorData: null,
    };
  }
  const leftMs = (ctx) => ctx.deadline - Date.now();
  async function fetchJson(ctx, method, url, body, capMs) {
    if (leftMs(ctx) < 1000) throw new Error('orçamento de tempo esgotado');
    const timeout = Math.max(1000, Math.min(capMs || 4500, leftMs(ctx) - 300));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    const onAbort = () => ctrl.abort();
    if (ctx.signal) {
      if (ctx.signal.aborted) ctrl.abort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const res = await fetch(url, {
        method,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: ctrl.signal,
        headers: body ? { 'Content-Type': 'text/plain;charset=UTF-8' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429) throw new Error('limite de pedidos (HTTP 429)');
      if (res.status === 401 || res.status === 403)
        throw new Error('serviço recusou o pedido (HTTP ' + res.status + ')');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (err) {
      if (ctx.signal && ctx.signal.aborted) throw err;
      if (err && err.name === 'AbortError')
        throw new Error('não respondeu a tempo');
      // TypeError de fetch cross-origin = CORS ou rede: o navegador
      // não distingue; o diagnóstico diz os dois e o app cai p/ servidor.
      if (err instanceof TypeError)
        throw new Error('navegador bloqueou a leitura (CORS) ou rede falhou');
      throw err;
    } finally {
      clearTimeout(timer);
      if (ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
    }
  }
  async function fetchJsonAll(ctx, requests) {
    const settled = await Promise.allSettled(requests.map((r) =>
      fetchJson(ctx, r.method || 'GET', r.url, r.body, r.capMs)));
    return settled.map((s) => s.status === 'fulfilled'
      ? { data: s.value }
      : { error: str(s.reason && s.reason.message || s.reason) });
  }
  // Tamanho real sem baixar a música; se o CORS barrar a leitura do
  // cabeçalho, devolve 0 (desconhecido) e a trava de duração do
  // player continua valendo — nunca inventa tamanho.
  async function probeBytes(ctx, url) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(url, {
        method: 'GET', mode: 'cors', credentials: 'omit',
        referrerPolicy: 'no-referrer', signal: ctrl.signal,
        headers: { Range: 'bytes=0-0' },
      }).finally(() => clearTimeout(timer));
      const range = res.headers.get('content-range') || '';
      const m = /\/(\d+)\s*$/.exec(range);
      if (res.body) res.body.cancel().catch(() => {});
      if (m) return Number(m[1]);
      const len = Number(res.headers.get('content-length'));
      return len > 1 ? len : 0;
    } catch { return 0; }
  }
  function bytesLookComplete(track, totalBytes) {
    const dur = Number(track.durationSeconds) ||
      (track.durationMs ? track.durationMs / 1000 : 0);
    if (!totalBytes || dur <= 60) return true;
    return totalBytes >= dur * 6000;
  }
  function noteCandidate(ctx, cand, match) {
    ctx.candidates.push({
      title: cand.title, artist: cand.artist, album: cand.album || '',
      durationSeconds: cand.durationSeconds || 0,
      score: match ? match.score : null,
      reason: match ? match.reason : '',
    });
    ctx.candidates.sort((a, b) => (b.score || 0) - (a.score || 0));
    ctx.candidates = ctx.candidates.slice(0, 5);
  }
  function loadVisitor(ctx) {
    try { ctx.visitorData = localStorage.getItem('elbert-visitor-data') || null; }
    catch { /* sem storage */ }
  }
  function saveVisitor(ctx) {
    if (!ctx.visitorData) return;
    try { localStorage.setItem('elbert-visitor-data', ctx.visitorData); } catch { /* ok */ }
  }

  // ---------------- JioSaavn ----------------
  function jioCandidate(item) {
    const info = item.more_info || {};
    const artists = [];
    const map = info.artistMap || {};
    (map.primary_artists || []).forEach((a) => { if (a && a.name) artists.push(a.name); });
    (map.featured_artists || []).forEach((a) => { if (a && a.name) artists.push(a.name); });
    if (!artists.length && item.subtitle)
      artists.push(trim(str(item.subtitle).split(' - ')[0]));
    return {
      title: decodeEntities(item.title || ''),
      artist: artists.join(', '), artists,
      album: decodeEntities(info.album || ''),
      durationSeconds: Number(info.duration) || 0,
      encrypted: info.encrypted_media_url || '',
      has320: str(info['320kbps']) === 'true',
      candidate: 'jiosaavn:' + (item.id || norm(item.title)),
      source: 'JioSaavn',
    };
  }
  async function resolveJioSaavn(ctx) {
    ctx.onStage('Etapa 1/3: buscando no seu aparelho (JioSaavn)');
    const track = ctx.track;
    const bare = splitFeatured(track.title).base;
    const main = mainArtistOf(track.artist);
    const queries = uniqueQueries([main + ' ' + bare, bare + ' ' + main, bare]).slice(0, 2);
    const pages = await fetchJsonAll(ctx, queries.map((q) => ({
      method: 'GET', capMs: 4000,
      url: JIO_API + '?__call=search.getResults&_format=json&_marker=0' +
        '&api_version=4&ctx=web6dot0&p=1&n=40&q=' + encodeURIComponent(q),
    })));
    let best = null, bestMatch = null, sawResults = false, lastError = '';
    for (const page of pages) {
      if (!page.data) { lastError = page.error || lastError; continue; }
      const results = page.data.results || [];
      if (results.length) sawResults = true;
      for (const item of results) {
        const cand = jioCandidate(item);
        if (!cand.encrypted || ctx.excluded.has(cand.candidate)) continue;
        const match = scoreCandidate(track, cand, ctx.prefs.strict);
        noteCandidate(ctx, cand, match);
        if (match.ok && (!bestMatch || match.score > bestMatch.score)) {
          best = cand; bestMatch = match;
        }
      }
      if (bestMatch && bestMatch.score >= 88) break;
    }
    if (!best) {
      ctx.notes.push('JioSaavn (aparelho): ' + (lastError && !sawResults ? lastError
        : sawResults
          ? 'a busca respondeu, mas o catálogo não tem esta gravação casando título, artista e duração'
          : 'a busca não devolveu resultados'));
      return null;
    }
    let url;
    try { url = desDecryptEcbBase64(best.encrypted, JIO_KEY); }
    catch { url = ''; }
    if (!/^https?:\/\//.test(url)) {
      ctx.notes.push('JioSaavn (aparelho): endereço do áudio não abriu (formato mudou?)');
      return null;
    }
    const want = ctx.prefs.qualityKbps;
    let kbps = 96;
    if (want >= 320 && best.has320) { url = url.replace(/_96\.mp4/, '_320.mp4'); kbps = 320; }
    else if (want >= 160) { url = url.replace(/_96\.mp4/, '_160.mp4'); kbps = 160; }
    const total = await probeBytes(ctx, url);
    if (!bytesLookComplete(track, total)) {
      ctx.notes.push('JioSaavn (aparelho): arquivo curto rejeitado pelos bytes (' +
        Math.round(total / 1024) + ' KB), prévia disfarçada não toca');
      return null;
    }
    return {
      url, source: 'JioSaavn', kbps, mimeType: 'audio/mp4',
      matchedTitle: best.title, matchedArtist: best.artist,
      album: best.album, durationSeconds: best.durationSeconds,
      score: bestMatch.score, reason: bestMatch.reason, candidate: best.candidate,
    };
  }

  // ---------------- YouTube (normal, só áudio) ----------------
  const runsText = (runs) => (runs || []).map((r) => (r && r.text) || '').join('');
  function parseDurationText(text) {
    const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(trim(text));
    if (!m) return 0;
    return m[3] !== undefined
      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      : Number(m[1]) * 60 + Number(m[2]);
  }
  function channelArtist(channel) {
    return trim(str(channel)
      .replace(/\s*-\s*topic\s*$/i, '')
      .replace(/vevo\s*$/i, '')
      .replace(/\s+(oficial|official)\s*$/i, ''));
  }
  function collectYtItems(node, out, depth) {
    if (!node || typeof node !== 'object' || depth > 16) return;
    const item = node.videoRenderer || node.compactVideoRenderer;
    if (item && item.videoId) {
      const title = runsText(item.title && item.title.runs) ||
        (item.title && item.title.simpleText) || '';
      const channel = runsText(item.ownerText && item.ownerText.runs) ||
        runsText(item.longBylineText && item.longBylineText.runs) ||
        runsText(item.shortBylineText && item.shortBylineText.runs);
      const duration = parseDurationText(
        (item.lengthText && item.lengthText.simpleText) ||
        runsText(item.lengthText && item.lengthText.runs));
      const official = /-\s*topic\s*$/i.test(channel) || /vevo\s*$/i.test(channel) ||
        /\b(official|oficial)\b/i.test(title) ||
        JSON.stringify(item.badges || []).indexOf('OFFICIAL') >= 0;
      if (title) out.push({
        title,
        artist: channelArtist(channel),
        artists: channel ? [channelArtist(channel)] : [],
        album: '',
        durationSeconds: duration,
        videoId: item.videoId,
        bonus: official ? 6 : 0,
        candidate: 'youtube:' + item.videoId,
        source: 'YouTube',
      });
    }
    for (const k in node)
      if (Object.prototype.hasOwnProperty.call(node, k))
        collectYtItems(node[k], out, depth + 1);
  }
  function parseYtSearch(data) {
    const items = [];
    collectYtItems(data, items, 0);
    const seen = {}, out = [];
    items.forEach((it) => {
      if (!seen[it.videoId]) { seen[it.videoId] = true; out.push(it); }
    });
    let continuation = '';
    (function find(node, depth) {
      if (continuation || !node || typeof node !== 'object' || depth > 14) return;
      if (typeof node.continuation === 'string' && node.continuation.length > 20) {
        continuation = node.continuation; return;
      }
      for (const k in node) {
        if (Object.prototype.hasOwnProperty.call(node, k)) find(node[k], depth + 1);
        if (continuation) return;
      }
    })(data, 0);
    return { items: out, continuation };
  }
  function ytSearchRequest(query, lang) {
    return { method: 'POST', url: YT_SEARCH, capMs: 4500, body: {
      context: { client: {
        clientName: 'WEB', clientVersion: '2.20260707.01.00',
        hl: hlFor(lang), gl: lang === 'pt' ? 'BR' : 'US',
      } },
      query,
      params: 'EgIQAQ%3D%3D', // filtro: vídeos
    } };
  }
  async function ytSearch(ctx, query, lang) {
    const req = ytSearchRequest(query, lang);
    const data = await fetchJson(ctx, 'POST', req.url, req.body, req.capMs);
    if (data && data.responseContext && data.responseContext.visitorData) {
      ctx.visitorData = data.responseContext.visitorData; saveVisitor(ctx);
    }
    return parseYtSearch(data);
  }
  async function ytSearchContinuation(ctx, token, lang) {
    const url = YT_SEARCH + '&ctoken=' + encodeURIComponent(token) +
      '&continuation=' + encodeURIComponent(token) + '&type=next';
    const data = await fetchJson(ctx, 'POST', url, {
      context: { client: {
        clientName: 'WEB', clientVersion: '2.20260707.01.00',
        hl: hlFor(lang), gl: lang === 'pt' ? 'BR' : 'US',
      } },
    }, 4000);
    return parseYtSearch(data);
  }
  const YT_PLAYER_CLIENTS = [
    { label: 'visionOS', client: {
      clientName: 'VISIONOS', clientVersion: '1.02',
      deviceMake: 'Apple', deviceModel: 'RealityDevice17,1',
      osName: 'visionOS', osVersion: '26.5.23O471' } },
    { label: 'Android VR', client: {
      clientName: 'ANDROID_VR', clientVersion: '1.71.26',
      deviceMake: 'Oculus', deviceModel: 'Quest 3',
      osName: 'Android', osVersion: '12', androidSdkVersion: 32 } },
    { label: 'iOS', client: {
      clientName: 'IOS', clientVersion: '20.10.4',
      deviceMake: 'Apple', deviceModel: 'iPhone16,2',
      osName: 'iOS', osVersion: '18.3.2.22D82' } },
    { label: 'TV incorporada', client: {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' },
      thirdParty: { embedUrl: 'https://www.youtube.com/' } },
    { label: 'web incorporada', client: {
      clientName: 'WEB_EMBEDDED_PLAYER', clientVersion: '1.20260707.01.00' },
      thirdParty: { embedUrl: 'https://www.youtube.com/' } },
    { label: 'web móvel', client: {
      clientName: 'MWEB', clientVersion: '2.20260707.01.00' } },
  ];
  function ytPlayerRequest(ctx, videoId, lang, def, useVisitor) {
    const client = Object.assign({}, def.client, {
      hl: hlFor(lang), gl: lang === 'pt' ? 'BR' : 'US',
    });
    if (useVisitor && ctx.visitorData) client.visitorData = ctx.visitorData;
    const context = { client };
    if (def.thirdParty) context.thirdParty = def.thirdParty;
    return { method: 'POST', url: YT_PLAYER, capMs: 5000, body: {
      context, videoId,
      contentCheckOk: true, racyCheckOk: true,
      playbackContext: { contentPlaybackContext: {
        html5Preference: 'HTML5_PREF_WANTS' } },
    } };
  }
  const playerStatus = (data) =>
    data && data.playabilityStatus && data.playabilityStatus.status;
  function playerHasAudio(data) {
    const formats = data && data.streamingData && data.streamingData.adaptiveFormats;
    return !!(formats && formats.some((f) => f && f.url && /^audio\//.test(str(f.mimeType))));
  }
  async function ytPlayer(ctx, videoId, lang) {
    const attempts = YT_PLAYER_CLIENTS.map((def, i) =>
      ytPlayerRequest(ctx, videoId, lang, def, i < YT_PLAYER_CLIENTS.length - 1));
    const pages = await fetchJsonAll(ctx, attempts);
    let loginRefused = false, lastError = '';
    for (const page of pages) {
      const data = page.data;
      if (!data) { lastError = page.error || lastError; continue; }
      if (data.responseContext && data.responseContext.visitorData) {
        ctx.visitorData = data.responseContext.visitorData; saveVisitor(ctx);
      }
      const status = playerStatus(data);
      if (status === 'OK' && playerHasAudio(data)) return data;
      if (/LOGIN_REQUIRED/.test(str(status))) loginRefused = true;
      else if (status && status !== 'OK') lastError = 'player recusou (' + status + ')';
      else if (status === 'OK') lastError = 'player não entregou formato de áudio direto';
    }
    const err = new Error(loginRefused
      ? 'player recusou neste aparelho (login/bot)'
      : (lastError || 'player não respondeu'));
    err.loginRefused = loginRefused;
    throw err;
  }
  async function renewVisitor(ctx, query, lang) {
    ctx.visitorData = null;
    try { localStorage.removeItem('elbert-visitor-data'); } catch { /* ok */ }
    await ytSearch(ctx, query, lang);
  }
  function chooseFormat(formats, wantKbps) {
    const audio = (formats || []).filter((f) =>
      f && f.url && /^audio\//.test(str(f.mimeType))); // só áudio, nunca vídeo
    if (!audio.length) return null;
    audio.forEach((f) => {
      f._kbps = Math.round((f.averageBitrate || f.bitrate || 0) / 1000);
      f._aac = /audio\/mp4/.test(str(f.mimeType));
    });
    audio.sort((a, b) => {
      const rank = (f) => Math.max(0, f._kbps - wantKbps) * 2 +
        Math.max(0, wantKbps - f._kbps) - (f._aac ? 12 : 0);
      return rank(a) - rank(b);
    });
    return audio[0];
  }
  async function resolveYouTube(ctx) {
    ctx.onStage('Etapa 1/3: buscando no seu aparelho (YouTube, só áudio)');
    const track = ctx.track;
    const lang = detectLanguage(track);
    const bare = splitFeatured(track.title).base;
    const main = mainArtistOf(track.artist);
    const names = allArtistNames(track);
    const withGuests = names.length > 1 ? names[0] + ' & ' + names[1] : main;
    const queries = uniqueQueries([
      track.isrc ? str(track.isrc) : '',
      main + ' ' + bare + ' official audio',
      bare + ' ' + withGuests,
      track.album ? bare + ' ' + baseAlbum(track.album) + ' ' + main : '',
    ]).slice(0, 3);
    const pool = [], seenVideo = {};
    let sawResults = false, lastError = '';
    const continuations = [];
    const absorb = (items) => {
      if (items.length) sawResults = true;
      items.forEach((cand) => {
        if (seenVideo[cand.videoId] || ctx.excluded.has(cand.candidate)) return;
        seenVideo[cand.videoId] = true;
        cand._match = scoreCandidate(track, cand, ctx.prefs.strict);
        noteCandidate(ctx, cand, cand._match);
        pool.push(cand);
      });
    };
    const bestOkScore = () => pool.reduce((best, c) =>
      c._match.ok && c._match.score > best ? c._match.score : best, 0);
    const firstPages = await fetchJsonAll(ctx,
      queries.slice(0, 2).map((q) => ytSearchRequest(q, lang)));
    for (const res of firstPages) {
      if (!res.data) { lastError = res.error || lastError; continue; }
      if (res.data.responseContext && res.data.responseContext.visitorData) {
        ctx.visitorData = res.data.responseContext.visitorData; saveVisitor(ctx);
      }
      const page = parseYtSearch(res.data);
      if (page.continuation && !continuations.includes(page.continuation))
        continuations.push(page.continuation);
      absorb(page.items);
    }
    for (let qi = 2; qi < queries.length && bestOkScore() < 88; qi++) {
      if (leftMs(ctx) < 5500) break;
      try { absorb((await ytSearch(ctx, queries[qi], lang)).items); }
      catch (err) { lastError = str(err && err.message || err); break; }
    }
    if (continuations.length && bestOkScore() < 88 && leftMs(ctx) >= 6500) {
      try {
        const next = await ytSearchContinuation(ctx, continuations.shift(), lang);
        absorb(next.items);
      } catch (err) {
        lastError = 'continuação da busca falhou: ' + str(err && err.message || err);
      }
    }
    pool.sort((a, b) => b._match.score - a._match.score);
    let tried = 0;
    for (const cand of pool) {
      if (tried >= 2 || !cand._match.ok) continue;
      if (leftMs(ctx) < 3000) break;
      tried++;
      ctx.onStage('Etapa 1/3: abrindo o áudio no seu aparelho (YouTube)');
      let data;
      try {
        data = await ytPlayer(ctx, cand.videoId, lang);
      } catch (err) {
        lastError = str(err && err.message || err);
        if (err && err.loginRefused && leftMs(ctx) > 6000) {
          try {
            await renewVisitor(ctx, queries[0], lang);
            data = await ytPlayer(ctx, cand.videoId, lang);
          } catch (err2) {
            lastError = str(err2 && err2.message || err2);
            continue;
          }
        } else continue;
      }
      const details = (data && data.videoDetails) || {};
      const realCand = {
        title: cand.title, artist: cand.artist, artists: cand.artists,
        album: cand.album,
        durationSeconds: Number(details.lengthSeconds) || cand.durationSeconds,
        bonus: cand.bonus,
      };
      const recheck = scoreCandidate(track, realCand, ctx.prefs.strict);
      if (!recheck.ok) {
        noteCandidate(ctx, realCand, recheck);
        lastError = 'gravação aberta não casou: ' + recheck.reason;
        continue;
      }
      const format = chooseFormat(
        data.streamingData && data.streamingData.adaptiveFormats,
        ctx.prefs.qualityKbps);
      if (!format) {
        lastError = 'player não entregou formato de áudio direto';
        continue;
      }
      const total = Number(format.contentLength) || await probeBytes(ctx, format.url);
      if (!bytesLookComplete(track, total)) {
        lastError = 'arquivo curto rejeitado pelos bytes (' +
          Math.round(total / 1024) + ' KB), prévia disfarçada não toca';
        continue;
      }
      return {
        url: format.url, source: 'YouTube',
        kbps: format._kbps || null,
        mimeType: str(format.mimeType).split(';')[0] || 'audio/mp4',
        matchedTitle: cand.title, matchedArtist: cand.artist,
        album: cand.album, durationSeconds: realCand.durationSeconds,
        score: recheck.score, reason: recheck.reason, candidate: cand.candidate,
      };
    }
    ctx.notes.push('YouTube (aparelho): ' + (lastError ||
      (sawResults
        ? 'a busca respondeu, mas nenhum candidato casou título, artista e duração'
        : 'a busca não devolveu resultados')));
    return null;
  }

  // ---------------- resolução pelo aparelho ----------------
  function cacheKey(track, prefs) {
    return [norm(track.title), norm(mainArtistOf(track.artist)),
      Math.round(Number(track.durationSeconds) ||
        (track.durationMs ? track.durationMs / 1000 : 0)),
      prefs.qualityKbps, prefs.strict ? 'rigoroso' : 'solto'].join('|');
  }
  async function resolve(track, prefs, opts) {
    opts = opts || {};
    prefs = Object.assign({ qualityKbps: 320, strict: true }, prefs || {});
    if (prefs.dataSaver) prefs.qualityKbps = 96;
    const excluded = (opts.exclusions && opts.exclusions.candidates) || [];
    const key = cacheKey(track, prefs);
    if (!excluded.length) {
      const hit = memCache.get(key);
      if (hit && Date.now() - hit.at <= (hit.value.ok ? HIT_TTL_MS : MISS_TTL_MS))
        return hit.value;
    }
    const started = Date.now();
    const ctx = makeCtx(track, prefs, opts);
    loadVisitor(ctx);
    const lang = detectLanguage(track);
    const order = INDIC_LANGS[lang]
      ? [['JioSaavn', resolveJioSaavn], ['YouTube', resolveYouTube]]
      : [['YouTube', resolveYouTube], ['JioSaavn', resolveJioSaavn]];
    let found = null;
    const fullDeadline = ctx.deadline;
    for (let i = 0; i < order.length && !found; i++) {
      ctx.deadline = i === 0
        ? Math.min(fullDeadline, Date.now() + 7500) : fullDeadline;
      if (leftMs(ctx) < 2500) {
        ctx.notes.push(order[i][0] + ' (aparelho): orçamento de tempo esgotado antes de tentar');
        break;
      }
      try {
        found = await order[i][1](ctx);
      } catch (err) {
        if (opts.signal && opts.signal.aborted) throw err;
        ctx.notes.push(order[i][0] + ' (aparelho): ' + str(err && err.message || err));
      }
    }
    let answer;
    if (found) {
      answer = {
        ok: true, url: found.url, mimeType: found.mimeType, kbps: found.kbps,
        extension: 'Aparelho · ' + found.source,
        candidate: found.candidate,
        matchedTitle: found.matchedTitle, matchedArtist: found.matchedArtist,
        album: found.album, durationSeconds: found.durationSeconds,
        score: found.score, elapsedMs: Date.now() - started,
        diagnostics: [{ extension: 'Aparelho · ' + found.source,
          error: 'resolveu no seu aparelho (' + found.reason + ')' }],
        candidates: ctx.candidates,
      };
    } else {
      const best = ctx.candidates[0];
      answer = {
        ok: false, elapsedMs: Date.now() - started,
        error: ('Não achei a música inteira no aparelho agora. ' +
          ctx.notes.join('; ') + '.' +
          (best && best.score < 70 ? ' Mais perto: "' + best.title + '" (' +
            best.score + '/100).' : '')).slice(0, 400),
        diagnostics: ctx.notes.map((n) => ({
          extension: 'Aparelho', error: n,
        })),
        candidates: ctx.candidates,
      };
    }
    if (!excluded.length) {
      memCache.set(key, { at: Date.now(), value: answer });
      if (memCache.size > 48) memCache.delete(memCache.keys().next().value);
    }
    return answer;
  }

  const api = { resolve, _test: { scoreCandidate, splitFeatured, baseAlbum,
    detectLanguage, desDecryptEcbBase64, chooseFormat, parseYtSearch } };
  if (typeof window !== 'undefined') window.DeviceResolver = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
