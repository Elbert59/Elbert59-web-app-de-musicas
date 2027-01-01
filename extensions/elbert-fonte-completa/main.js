/* Elbert — Fonte Completa v1.0.0
 * Extensão Myspoti de áudio + download, código próprio (MIT).
 *
 * Duas fontes numa extensão só:
 *   - JioSaavn: AAC até 320 kbps, forte em repertório indiano.
 *   - YouTube Music: gravação oficial, forte em brasileiro/ocidental.
 * A ordem segue o idioma/escrita da faixa. Casamento rigoroso de
 * título (com e sem feat.), artista principal e convidado, álbum
 * base, duração e ISRC quando houver; versões duras (cover, remix,
 * karaokê, slowed, nightcore...) rejeitam sempre, versões suaves
 * (ao vivo, acústico, demo) rejeitam no modo rigoroso. Qualidade
 * escolhível, cache de acerto/falha, orçamento de tempo e
 * diagnóstico claro por fonte. Sem prévia: ou entrega a música
 * inteira validada, ou explica o motivo e não entrega nada.
 */
(function () {
  'use strict';

  var VERSION = '1.0.0';
  var JIO_API = 'https://www.jiosaavn.com/api.php';
  var JIO_KEY = '38346591'; // chave pública dos clientes web do JioSaavn
  var YTM_SEARCH = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
  var YT_PLAYER = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
  var UA_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 ' +
    '(KHTML, like Gecko) Version/26.0 Safari/605.1.15';
  var UA_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
  var HIT_TTL_MS = 10 * 60 * 1000;
  var MISS_TTL_MS = 90 * 1000;
  var CACHE_MAX = 48;
  var DEFAULT_BUDGET_MS = 50000;

  var HARD_WORDS = ['cover', 'remix', 'karaoke', 'slowed', 'nightcore', 'sped up',
    'speed up', 'lofi', 'lo fi', 'reverb', 'mashup', 'medley', 'tribute',
    'instrumental', '8d', 'jhankar', 'female version', 'male version',
    'sad version', 'ringtone', 'parody', 'parodia'];
  var SOFT_WORDS = ['live', 'ao vivo', 'acoustic', 'acustico', 'unplugged',
    'demo', 'reprise', 'radio edit', 'versao acustica'];
  var INDIC_LANGS = { hi: 1, bn: 1, ta: 1, te: 1, kn: 1, ml: 1, mr: 1, gu: 1, pa: 1, ur: 1 };

  // ---------------- utilidades de texto ----------------
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function trim(s) { return str(s).replace(/^\s+|\s+$/g, ''); }
  function decodeEntities(s) {
    return str(s).replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }
  function stripAccents(s) {
    s = str(s);
    if (typeof s.normalize === 'function') {
      try { s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* mantém */ }
    }
    return s;
  }
  function norm(s) {
    return stripAccents(decodeEntities(s)).toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  }
  function tokens(s) {
    var n = norm(s);
    return n ? n.split(' ') : [];
  }
  function tokenSet(s) {
    var set = {}, list = tokens(s), i;
    for (i = 0; i < list.length; i++) set[list[i]] = true;
    return set;
  }
  // "Beauty and a Beat (feat. Nicki Minaj)" -> título base + convidados
  function splitFeatured(title) {
    var guests = [];
    var base = str(title).replace(
      /[\(\[]\s*(?:feat|ft|featuring)\.?\s+([^\)\]]+)[\)\]]/gi,
      function (m, g) { guests.push(trim(g)); return ' '; });
    base = base.replace(/\s+(?:feat|ft|featuring)\.?\s+.+$/i, function (m) {
      guests.push(trim(m.replace(/^\s+(?:feat|ft|featuring)\.?\s+/i, '')));
      return '';
    });
    return { base: trim(base.replace(/\s+/g, ' ')), guests: guests };
  }
  function mainArtistOf(artist) {
    var a = splitFeatured(artist).base;
    return trim(a.split(/\s*(?:&|,|;|\/|\|)\s*/)[0]) || trim(artist);
  }
  function allArtistNames(track) {
    var names = [], seen = {};
    function add(n) {
      n = trim(decodeEntities(n));
      var k = norm(n);
      if (n && !seen[k]) { seen[k] = true; names.push(n); }
    }
    add(mainArtistOf(track.artist));
    splitFeatured(track.title).guests.forEach(function (g) {
      g.split(/\s*(?:&|,|;|\/)\s*/).forEach(add);
    });
    splitFeatured(track.artist).guests.forEach(function (g) {
      g.split(/\s*(?:&|,|;|\/)\s*/).forEach(add);
    });
    (track.artists || []).forEach(add);
    add(track.artist);
    return names;
  }
  // "Believe (Deluxe Edition)" e "Believe" são o mesmo álbum-base.
  function baseAlbum(album) {
    return trim(str(album)
      .replace(/[\(\[][^\)\]]*(deluxe|expanded|anniversary|bonus|remaster|edition|version|explicit|clean)[^\)\]]*[\)\]]/gi, ' ')
      .replace(/\s+/g, ' '));
  }
  function wordsIn(text, list) {
    var n = ' ' + norm(text) + ' ', found = [], i;
    for (i = 0; i < list.length; i++) {
      if (n.indexOf(' ' + list[i] + ' ') >= 0) found.push(list[i]);
    }
    return found;
  }
  function overlapScore(want, got) {
    var w = tokens(want), g = tokenSet(got), hit = 0, i;
    if (!w.length) return 0;
    for (i = 0; i < w.length; i++) if (g[w[i]]) hit++;
    return hit / w.length;
  }

  // ---------------- casamento rigoroso ----------------
  // Pontuação 0..100: título 42, artista 26, duração 20, álbum 12.
  // Rejeição dura devolve ok=false com motivo em português.
  function scoreCandidate(track, cand, strict) {
    var wantTitle = splitFeatured(track.title).base;
    var gotTitle = splitFeatured(cand.title).base;
    var wantNorm = ' ' + norm(track.title) + ' ';
    var gotNorm = ' ' + norm(cand.title) + ' ';

    if (track.isrc && cand.isrc) {
      if (str(track.isrc).toUpperCase() === str(cand.isrc).toUpperCase())
        return { ok: true, score: 100, reason: 'ISRC idêntico' };
      return { ok: false, score: 0, reason: 'ISRC diferente (outra gravação)' };
    }
    var hardGot = wordsIn(cand.title, HARD_WORDS);
    var hardWant = wordsIn(track.title, HARD_WORDS);
    var i, w;
    for (i = 0; i < hardGot.length; i++) {
      if (hardWant.indexOf(hardGot[i]) < 0)
        return { ok: false, score: 5, reason: 'versão diferente: "' + hardGot[i] + '"' };
    }
    for (i = 0; i < hardWant.length; i++) {
      if (hardGot.indexOf(hardWant[i]) < 0)
        return { ok: false, score: 5, reason: 'pediu "' + hardWant[i] + '", candidato é a original' };
    }
    var softGot = wordsIn(cand.title, SOFT_WORDS);
    var softWant = wordsIn(track.title, SOFT_WORDS);
    var softPenalty = 0;
    for (i = 0; i < softGot.length; i++) {
      w = softGot[i];
      if (softWant.indexOf(w) < 0) {
        if (strict) return { ok: false, score: 10, reason: 'versão diferente: "' + w + '" (modo rigoroso)' };
        softPenalty += 15;
      }
    }
    for (i = 0; i < softWant.length; i++) {
      if (softGot.indexOf(softWant[i]) < 0 && strict)
        return { ok: false, score: 10, reason: 'pediu "' + softWant[i] + '", candidato é a de estúdio' };
    }

    var titleRatio = Math.max(overlapScore(wantTitle, gotTitle),
      overlapScore(gotTitle, wantTitle) * 0.98);
    if (norm(wantTitle) === norm(gotTitle)) titleRatio = 1;
    var titleScore = 42 * titleRatio;

    var names = allArtistNames(track);
    var candArtists = cand.artists && cand.artists.length ? cand.artists : [cand.artist];
    var candArtistText = candArtists.join(' ') + ' ' + splitFeatured(cand.title).guests.join(' ');
    candArtistText = candArtistText.replace(/\s*-\s*topic\b/gi, ' ');
    var mainRatio = overlapScore(names[0] || track.artist, candArtistText);
    var anyRatio = 0;
    names.forEach(function (n) {
      anyRatio = Math.max(anyRatio, overlapScore(n, candArtistText));
    });
    var artistScore = 26 * Math.max(mainRatio, anyRatio * 0.92);
    if (norm(names[0]) && norm(candArtistText).indexOf(norm(names[0])) >= 0)
      artistScore = Math.max(artistScore, 24);

    var wantDur = Number(track.durationSeconds) ||
      (track.durationMs ? track.durationMs / 1000 : 0);
    var gotDur = Number(cand.durationSeconds) || 0;
    var durScore = 8, durDiff = null;
    if (wantDur > 0 && gotDur > 0) {
      durDiff = Math.abs(wantDur - gotDur);
      if (durDiff <= 2) durScore = 20;
      else if (durDiff <= 5) durScore = 16;
      else if (durDiff <= 10) durScore = 10;
      else if (durDiff <= 20) durScore = 4;
      else durScore = 0;
      if (strict && durDiff > 25)
        return { ok: false, score: Math.round(titleScore + artistScore),
          reason: 'duração não casa: ' + Math.round(gotDur) + 's contra ' +
            Math.round(wantDur) + 's da faixa' };
    }

    var albumScore = 6;
    if (track.album && cand.album) {
      var wa = baseAlbum(track.album), ga = baseAlbum(cand.album);
      albumScore = norm(wa) === norm(ga) ? 12
        : 12 * Math.max(overlapScore(wa, ga), overlapScore(ga, wa));
    }

    var score = titleScore + artistScore + durScore + albumScore - softPenalty;
    if (/remaster/.test(gotNorm) && !/remaster/.test(wantNorm)) score -= 7;
    if (cand.bonus) score += cand.bonus;
    score = Math.max(0, Math.min(100, Math.round(score)));

    var threshold = strict ? 72 : 58;
    if (titleRatio < (strict ? 0.6 : 0.45))
      return { ok: false, score: score, reason: 'título não casa ("' + cand.title + '")' };
    if (artistScore < (strict ? 12 : 6))
      return { ok: false, score: score, reason: 'artista não casa ("' + (cand.artist || '?') + '")' };
    if (score < threshold)
      return { ok: false, score: score, reason: 'casamento fraco: ' + score + '/100' };
    return { ok: true, score: score, reason: 'casamento ' + score + '/100' };
  }

  // ---------------- idioma / ordem das fontes ----------------
  function detectLanguage(track) {
    var declared = str(track.language || '').toLowerCase().split('-')[0];
    if (declared) return declared;
    var text = str(track.title) + ' ' + str(track.artist);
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
        /\b(de|do|da|que|nao|você|voce|amor|saudade|ao vivo)\b/i.test(norm(text)))
      return 'pt';
    return 'en';
  }
  function hlFor(lang) {
    var map = { pt: 'pt-BR', en: 'en', es: 'es', hi: 'hi', ko: 'ko', ja: 'ja',
      zh: 'zh-TW', ru: 'ru', bn: 'bn', ta: 'ta', te: 'te' };
    return map[lang] || 'en';
  }

  // ---------------- configurações e cache ----------------
  function settings() {
    var quality = 320, strict = true;
    try {
      var q = myspoti.settings.get('quality');
      var qn = parseInt(str(q).replace(/[^0-9]/g, ''), 10);
      if (qn === 96 || qn === 160 || qn === 320) quality = qn;
      var s = myspoti.settings.get('strict');
      if (s === false || s === 'false' || s === 'off') strict = false;
    } catch (e) { /* padrão */ }
    return { qualityKbps: quality, strict: strict };
  }
  var memCache = {};
  function cacheGet(key) {
    var now = Date.now(), hit = memCache[key];
    if (!hit) {
      try {
        var raw = myspoti.storage.get('elbert-cache:' + key);
        if (raw) hit = JSON.parse(raw);
      } catch (e) { /* sem storage persistente */ }
    }
    if (!hit) return null;
    var ttl = hit.ok ? HIT_TTL_MS : MISS_TTL_MS;
    if (now - hit.at > ttl) return null;
    return hit;
  }
  function cacheSet(key, value) {
    var entry = { at: Date.now(), ok: !!value.ok, value: value };
    memCache[key] = entry;
    var keys = Object.keys(memCache);
    if (keys.length > CACHE_MAX) delete memCache[keys[0]];
    try { myspoti.storage.set('elbert-cache:' + key, JSON.stringify(entry)); }
    catch (e) { /* cache só em memória */ }
  }
  function cacheKey(track, prefs) {
    return [norm(track.title), norm(mainArtistOf(track.artist)),
      Math.round(Number(track.durationSeconds) ||
        (track.durationMs ? track.durationMs / 1000 : 0)),
      prefs.qualityKbps, prefs.strict ? 'rigoroso' : 'solto'].join('|');
  }

  // ---------------- HTTP com orçamento ----------------
  function makeCtx(track, prefs) {
    return {
      track: track, prefs: prefs,
      deadline: Date.now() + (Number(track.budgetMs) || DEFAULT_BUDGET_MS),
      notes: [], candidates: [], visitorData: null,
    };
  }
  function leftMs(ctx) { return ctx.deadline - Date.now(); }
  function httpJson(ctx, method, url, body, headers) {
    if (leftMs(ctx) < 1200) throw new Error('orçamento de tempo esgotado');
    var res = method === 'POST'
      ? myspoti.http.post(url, body, { headers: headers })
      : myspoti.http.get(url, { headers: headers });
    if (res.status === 429) throw new Error('limite de pedidos (HTTP 429)');
    if (res.status === 401 || res.status === 403)
      throw new Error('serviço recusou o pedido (HTTP ' + res.status +
        ', provável bloqueio de IP da hospedagem)');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  // Confere o tamanho real sem baixar a música: Range de 1 byte.
  // Devolve total em bytes, ou 0 quando não dá para saber.
  function probeBytes(url) {
    try {
      var res = myspoti.http.get(url, { headers: {
        Range: 'bytes=0-0', 'User-Agent': UA_SAFARI } });
      var range = res.headers && (res.headers['content-range'] || '');
      var m = /\/(\d+)\s*$/.exec(range);
      if (m) return Number(m[1]);
      var len = res.headers && Number(res.headers['content-length']);
      return len > 1 ? len : 0;
    } catch (e) { return 0; }
  }
  function bytesLookComplete(track, totalBytes) {
    var dur = Number(track.durationSeconds) ||
      (track.durationMs ? track.durationMs / 1000 : 0);
    if (!totalBytes || dur <= 60) return true;
    return totalBytes >= dur * 6000; // < ~48 kbps médios = prévia disfarçada
  }
  function noteCandidate(ctx, cand, match) {
    ctx.candidates.push({
      title: cand.title, artist: cand.artist, album: cand.album || '',
      durationSeconds: cand.durationSeconds || 0,
      score: match ? match.score : null,
      reason: match ? match.reason : '',
    });
    ctx.candidates.sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
    ctx.candidates = ctx.candidates.slice(0, 5);
  }

  // ---------------- DES (para o endereço cifrado do JioSaavn) ----------------
  // Implementação própria do DES clássico (FIPS 46-3), só descriptografia ECB.
  var DES_IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,
    64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,
    61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
  var DES_FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,
    37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,
    34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
  var DES_E = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,
    16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
  var DES_P = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,
    2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
  var DES_PC1 = [57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35,27,19,11,3,
    60,52,44,36,63,55,47,39,31,23,15,7,62,54,46,38,30,22,14,6,61,53,45,37,
    29,21,13,5,28,20,12,4];
  var DES_PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,
    41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
  var DES_SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
  var DES_S = [
    [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,
     4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
    [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,
     0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
    [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,
     13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
    [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,
     10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
    [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,
     4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
    [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,
     9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
    [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,
     1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
    [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,
     7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11]
  ];
  function desPermute(bits, table) {
    var out = [], i;
    for (i = 0; i < table.length; i++) out.push(bits[table[i] - 1]);
    return out;
  }
  function bytesToBits(bytes) {
    var bits = [], i, j;
    for (i = 0; i < bytes.length; i++)
      for (j = 7; j >= 0; j--) bits.push((bytes[i] >> j) & 1);
    return bits;
  }
  function bitsToBytes(bits) {
    var bytes = [], i, j, v;
    for (i = 0; i < bits.length; i += 8) {
      v = 0;
      for (j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      bytes.push(v);
    }
    return bytes;
  }
  function desSubkeys(keyBytes) {
    var k = desPermute(bytesToBits(keyBytes), DES_PC1);
    var c = k.slice(0, 28), d = k.slice(28), keys = [], round, s;
    for (round = 0; round < 16; round++) {
      s = DES_SHIFTS[round];
      c = c.slice(s).concat(c.slice(0, s));
      d = d.slice(s).concat(d.slice(0, s));
      keys.push(desPermute(c.concat(d), DES_PC2));
    }
    return keys;
  }
  function desBlock(blockBytes, subkeys, decrypt) {
    var bits = desPermute(bytesToBits(blockBytes), DES_IP);
    var l = bits.slice(0, 32), r = bits.slice(32), round, i, j;
    for (round = 0; round < 16; round++) {
      var key = subkeys[decrypt ? 15 - round : round];
      var e = desPermute(r, DES_E);
      var x = [];
      for (i = 0; i < 48; i++) x.push(e[i] ^ key[i]);
      var sOut = [];
      for (i = 0; i < 8; i++) {
        var chunk = x.slice(i * 6, i * 6 + 6);
        var row = (chunk[0] << 1) | chunk[5];
        var col = (chunk[1] << 3) | (chunk[2] << 2) | (chunk[3] << 1) | chunk[4];
        var v = DES_S[i][row * 16 + col];
        for (j = 3; j >= 0; j--) sOut.push((v >> j) & 1);
      }
      var f = desPermute(sOut, DES_P);
      var next = [];
      for (i = 0; i < 32; i++) next.push(l[i] ^ f[i]);
      l = r; r = next;
    }
    return bitsToBytes(desPermute(r.concat(l), DES_FP));
  }
  function base64Decode(text) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var clean = str(text).replace(/[^A-Za-z0-9+/=]/g, '');
    var bytes = [], i, acc = 0, bits = 0;
    for (i = 0; i < clean.length; i++) {
      if (clean[i] === '=') break;
      var v = chars.indexOf(clean[i]);
      if (v < 0) continue;
      acc = (acc << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xFF); }
    }
    return bytes;
  }
  function desDecryptEcbBase64(b64, keyText) {
    var data = base64Decode(b64);
    var key = [], i;
    for (i = 0; i < 8; i++) key.push(keyText.charCodeAt(i) & 0xFF);
    var subkeys = desSubkeys(key);
    var out = [];
    for (i = 0; i + 8 <= data.length; i += 8)
      out = out.concat(desBlock(data.slice(i, i + 8), subkeys, true));
    // remove preenchimento PKCS#5
    if (out.length) {
      var pad = out[out.length - 1];
      if (pad >= 1 && pad <= 8) out = out.slice(0, out.length - pad);
    }
    var text = '';
    for (i = 0; i < out.length; i++) text += String.fromCharCode(out[i]);
    return text;
  }

  // ---------------- JioSaavn ----------------
  function jioQueries(ctx) {
    var track = ctx.track;
    var bare = splitFeatured(track.title).base;
    var main = mainArtistOf(track.artist);
    var qs = [main + ' ' + bare, bare + ' ' + main, bare];
    if (track.album) qs.push(bare + ' ' + baseAlbum(track.album));
    return uniqueQueries(qs).slice(0, 3);
  }
  function uniqueQueries(list) {
    var seen = {}, out = [];
    list.forEach(function (q) {
      q = trim(str(q).replace(/\s+/g, ' '));
      var k = q.toLowerCase();
      if (q && !seen[k]) { seen[k] = true; out.push(q); }
    });
    return out;
  }
  function jioSearch(ctx, query) {
    var url = JIO_API + '?__call=search.getResults&_format=json&_marker=0' +
      '&api_version=4&ctx=web6dot0&p=1&n=40&q=' + encodeURIComponent(query);
    var data = httpJson(ctx, 'GET', url, null, {
      'User-Agent': UA_CHROME, Accept: 'application/json',
      'Accept-Language': 'en-IN,en;q=0.9',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: 'https://www.jiosaavn.com/', Origin: 'https://www.jiosaavn.com',
    });
    return (data && data.results) || [];
  }
  function jioCandidate(item) {
    var info = item.more_info || {};
    var artists = [];
    var map = info.artistMap || {};
    (map.primary_artists || []).forEach(function (a) { if (a && a.name) artists.push(a.name); });
    (map.featured_artists || []).forEach(function (a) { if (a && a.name) artists.push(a.name); });
    if (!artists.length && item.subtitle)
      artists = [trim(str(item.subtitle).split(' - ')[0])];
    return {
      title: decodeEntities(item.title || ''),
      artist: artists.join(', '), artists: artists,
      album: decodeEntities(info.album || ''),
      durationSeconds: Number(info.duration) || 0,
      encrypted: info.encrypted_media_url || '',
      has320: str(info['320kbps']) === 'true',
      source: 'JioSaavn',
    };
  }
  function resolveJioSaavn(ctx) {
    var best = null, bestMatch = null, sawResults = false;
    var queries = jioQueries(ctx);
    for (var qi = 0; qi < queries.length; qi++) {
      if (leftMs(ctx) < 4000) break;
      var results = jioSearch(ctx, queries[qi]);
      if (results.length) sawResults = true;
      for (var i = 0; i < results.length; i++) {
        var cand = jioCandidate(results[i]);
        if (!cand.encrypted) continue;
        var match = scoreCandidate(ctx.track, cand, ctx.prefs.strict);
        noteCandidate(ctx, cand, match);
        if (match.ok && (!bestMatch || match.score > bestMatch.score)) {
          best = cand; bestMatch = match;
        }
      }
      if (bestMatch && bestMatch.score >= 92) break;
      if (best && qi >= 1) break;
    }
    if (!best) {
      ctx.notes.push('JioSaavn: ' + (sawResults
        ? 'a busca respondeu, mas o catálogo não tem esta gravação casando ' +
          'título, artista e duração (forte em repertório indiano)'
        : 'a busca não devolveu resultados'));
      return null;
    }
    var url = desDecryptEcbBase64(best.encrypted, JIO_KEY);
    if (!/^https?:\/\//.test(url)) {
      ctx.notes.push('JioSaavn: endereço do áudio não abriu (formato mudou?)');
      return null;
    }
    // O endereço decifrado vem em _96; troca pelo teto pedido quando há.
    var want = ctx.prefs.qualityKbps;
    var kbps = 96;
    if (want >= 320 && best.has320) { url = url.replace(/_96\.mp4/, '_320.mp4'); kbps = 320; }
    else if (want >= 160) { url = url.replace(/_96\.mp4/, '_160.mp4'); kbps = 160; }
    var total = probeBytes(url);
    if (!bytesLookComplete(ctx.track, total)) {
      ctx.notes.push('JioSaavn: arquivo curto rejeitado pelos bytes (' +
        Math.round(total / 1024) + ' KB), prévia disfarçada não toca');
      return null;
    }
    return {
      url: url, source: 'JioSaavn', kbps: kbps, mimeType: 'audio/mp4',
      matchedTitle: best.title, matchedArtist: best.artist,
      album: best.album, durationSeconds: best.durationSeconds,
      score: bestMatch.score, reason: bestMatch.reason,
    };
  }

  // ---------------- YouTube Music ----------------
  function ytmQueries(ctx) {
    var track = ctx.track;
    var bare = splitFeatured(track.title).base;
    var main = mainArtistOf(track.artist);
    var names = allArtistNames(track);
    var withGuests = names.length > 1 ? names[0] + ' & ' + names[1] : main;
    var qs = [];
    if (track.isrc) qs.push(str(track.isrc));
    qs.push(main + ' ' + bare);
    qs.push(bare + ' ' + withGuests);
    if (track.album) qs.push(bare + ' ' + baseAlbum(track.album) + ' ' + main);
    qs.push(bare);
    return uniqueQueries(qs).slice(0, 4);
  }
  function runsText(runs) {
    return (runs || []).map(function (r) { return r && r.text ? r.text : ''; }).join('');
  }
  function parseDurationText(text) {
    var m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(trim(text));
    if (!m) return 0;
    return m[3] !== undefined
      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      : Number(m[1]) * 60 + Number(m[2]);
  }
  function collectYtmItems(node, out, depth) {
    if (!node || typeof node !== 'object' || depth > 14) return;
    if (node.musicResponsiveListItemRenderer) {
      var item = node.musicResponsiveListItemRenderer;
      var cols = item.flexColumns || [];
      function colRuns(i) {
        var col = cols[i] && cols[i].musicResponsiveListItemFlexColumnRenderer;
        return col && col.text ? col.text.runs : [];
      }
      var title = runsText(colRuns(0));
      var metaRuns = colRuns(1) || [];
      var parts = runsText(metaRuns).split(/\s+•\s+/).map(trim).filter(Boolean);
      var duration = 0;
      if (parts.length && parseDurationText(parts[parts.length - 1])) {
        duration = parseDurationText(parts[parts.length - 1]);
        parts = parts.slice(0, parts.length - 1);
      }
      // tipo da faixa: ATV = áudio oficial do álbum; OMV = clipe; UGC = envio de usuário
      var raw = JSON.stringify(item);
      var type = /MUSIC_VIDEO_TYPE_ATV/.test(raw) ? 'ATV'
        : /MUSIC_VIDEO_TYPE_OMV/.test(raw) ? 'OMV'
        : /MUSIC_VIDEO_TYPE_UGC/.test(raw) ? 'UGC' : '';
      var videoId = '';
      var m = /"videoId"\s*:\s*"([\w-]{11})"/.exec(raw);
      if (m) videoId = m[1];
      if (!duration && item.fixedColumns && item.fixedColumns.length) {
        var fixed = item.fixedColumns[0] &&
          item.fixedColumns[0].musicResponsiveListItemFixedColumnRenderer;
        duration = parseDurationText(runsText(fixed && fixed.text && fixed.text.runs));
      }
      var browse = /"browseId"\s*:\s*"(MPREb[^"]+)"/.exec(raw);
      if (title && (videoId || browse)) {
        out.push({
          title: title,
          artist: parts[0] || '',
          artists: parts[0] ? [parts[0]] : [],
          album: parts.length > 1 ? parts[1] : '',
          durationSeconds: duration,
          videoId: videoId, videoType: type,
          browseId: browse ? browse[1] : '',
          bonus: type === 'ATV' ? 6 : type === 'OMV' ? -6 : type === 'UGC' ? -12 : 0,
          source: 'YouTube Music',
        });
      }
    }
    for (var k in node) {
      if (Object.prototype.hasOwnProperty.call(node, k))
        collectYtmItems(node[k], out, depth + 1);
    }
  }
  function ytmSearch(ctx, query, lang, params) {
    var body = {
      context: { client: {
        clientName: 'WEB_REMIX', clientVersion: '1.20260707.12.00',
        hl: hlFor(lang), gl: lang === 'pt' ? 'BR' : 'US',
      } },
      query: query,
      params: params || 'EgWKAQIIAWoMEA4QChADEAQQCRAF', // filtro: músicas
    };
    var data = httpJson(ctx, 'POST', YTM_SEARCH, body, {
      'User-Agent': UA_SAFARI, 'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '67',
      'X-YouTube-Client-Version': '1.20260707.12.00',
      Origin: 'https://music.youtube.com',
    });
    if (data && data.responseContext && data.responseContext.visitorData)
      ctx.visitorData = data.responseContext.visitorData;
    return parseYtmSearch(data);
  }
  function parseYtmSearch(data) {
    var items = [];
    collectYtmItems(data, items, 0);
    // sem duplicar o mesmo vídeo
    var seen = {}, out = [];
    items.forEach(function (it) {
      if (!seen[it.videoId]) { seen[it.videoId] = true; out.push(it); }
    });
    // token para a próxima página de resultados: a gravação certa
    // às vezes só aparece na continuação (ex.: repertório brasileiro
    // antigo, fora da primeira prateleira)
    var continuation = '';
    (function find(node, depth) {
      if (continuation || !node || typeof node !== 'object' || depth > 14) return;
      if (typeof node.continuation === 'string' && node.continuation.length > 20) {
        continuation = node.continuation; return;
      }
      for (var k in node) {
        if (Object.prototype.hasOwnProperty.call(node, k)) find(node[k], depth + 1);
        if (continuation) return;
      }
    })(data, 0);
    return { items: out, continuation: continuation };
  }
  function ytmSearchContinuation(ctx, token, lang) {
    var url = YTM_SEARCH + '&ctoken=' + encodeURIComponent(token) +
      '&continuation=' + encodeURIComponent(token) + '&type=next';
    var data = httpJson(ctx, 'POST', url, {
      context: { client: {
        clientName: 'WEB_REMIX', clientVersion: '1.20260707.12.00',
        hl: hlFor(lang), gl: lang === 'pt' ? 'BR' : 'US',
      } },
    }, {
      'User-Agent': UA_SAFARI, 'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '67',
      'X-YouTube-Client-Version': '1.20260707.12.00',
      Origin: 'https://music.youtube.com',
    });
    return parseYtmSearch(data);
  }
  function ytmPlayer(ctx, videoId, lang) {
    var client = {
      clientName: 'VISIONOS', clientVersion: '1.02',
      hl: hlFor(lang), gl: lang === 'pt' ? 'BR' : 'US',
      deviceMake: 'Apple', deviceModel: 'RealityDevice17,1',
      osName: 'visionOS', osVersion: '26.5.23O471',
    };
    if (ctx.visitorData) client.visitorData = ctx.visitorData;
    var headers = {
      'User-Agent': UA_SAFARI, 'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '101', 'X-YouTube-Client-Version': '1.02',
      Origin: 'https://www.youtube.com',
    };
    if (ctx.visitorData) headers['X-Goog-Visitor-Id'] = ctx.visitorData;
    return httpJson(ctx, 'POST', YT_PLAYER, {
      context: { client: client }, videoId: videoId,
      contentCheckOk: true, racyCheckOk: true,
      playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } },
    }, headers);
  }
  function chooseFormat(formats, wantKbps, preferAac) {
    var audio = (formats || []).filter(function (f) {
      return f && f.url && /audio\//.test(str(f.mimeType));
    });
    if (!audio.length) return null;
    audio.forEach(function (f) {
      f._kbps = Math.round((f.averageBitrate || f.bitrate || 0) / 1000);
      f._aac = /audio\/mp4/.test(str(f.mimeType));
    });
    audio.sort(function (a, b) {
      function rank(f) {
        var over = Math.max(0, f._kbps - wantKbps);
        var under = Math.max(0, wantKbps - f._kbps);
        // passar do teto custa mais que ficar um pouco abaixo;
        // AAC ganha desempate pela compatibilidade (download .m4a)
        return over * 2 + under - (f._aac ? (preferAac ? 45 : 12) : 0);
      }
      return rank(a) - rank(b);
    });
    return audio[0];
  }
  // Caminho pelo álbum oficial: quando a busca de músicas oscila e
  // não mostra a gravação, procura o álbum, abre a lista de faixas
  // dele e casa a música lá dentro (é onde o áudio oficial mora).
  function ytmAlbumTracks(ctx, lang) {
    var track = ctx.track;
    if (!track.album) return [];
    var main = mainArtistOf(track.artist);
    var page = ytmSearch(ctx, main + ' ' + baseAlbum(track.album), lang,
      'EgWKAQIYAWoMEA4QChADEAQQCRAF'); // filtro: álbuns
    var albums = page.items.filter(function (it) { return it.browseId; });
    albums.forEach(function (al) {
      // meta do álbum: "Álbum • Artista • Ano" (ou "Album • ...")
      var parts = [al.artist, al.album].filter(Boolean);
      al._albumArtist = parts.length > 1 ? parts[1] : parts[0] || '';
      var titleOk = norm(baseAlbum(al.title)) === norm(baseAlbum(track.album)) ? 60
        : 60 * overlapScore(baseAlbum(track.album), baseAlbum(al.title));
      var artistOk = 40 * overlapScore(main, al._albumArtist + ' ' + al.title);
      al._albumScore = titleOk + artistOk;
    });
    albums.sort(function (a, b) { return b._albumScore - a._albumScore; });
    var out = [];
    for (var i = 0; i < Math.min(2, albums.length); i++) {
      if (albums[i]._albumScore < 55 || leftMs(ctx) < 6000) break;
      var data = httpJson(ctx, 'POST',
        'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', {
          context: { client: {
            clientName: 'WEB_REMIX', clientVersion: '1.20260707.12.00',
            hl: hlFor(lang), gl: lang === 'pt' ? 'BR' : 'US',
          } },
          browseId: albums[i].browseId,
        }, {
          'User-Agent': UA_SAFARI, 'Content-Type': 'application/json',
          'X-YouTube-Client-Name': '67',
          'X-YouTube-Client-Version': '1.20260707.12.00',
          Origin: 'https://music.youtube.com',
        });
      if (data && data.responseContext && data.responseContext.visitorData)
        ctx.visitorData = data.responseContext.visitorData;
      var parsed = parseYtmSearch(data);
      parsed.items.forEach(function (cand) {
        if (!cand.album) cand.album = albums[i].title;
        if (!cand.artist) {
          cand.artist = albums[i]._albumArtist || main;
          cand.artists = [cand.artist];
        }
        if (!cand.videoType) { cand.videoType = 'ATV'; cand.bonus = 6; }
        out.push(cand);
      });
      if (out.length) break;
    }
    return out;
  }
  function resolveYouTubeMusic(ctx) {
    var lang = detectLanguage(ctx.track);
    var langs = [lang];
    if (lang !== 'en') langs.push('en');
    var pool = [], sawResults = false, lastError = '';
    var queries = ytmQueries(ctx);
    var seenVideo = {};
    function absorb(items) {
      if (items.length) sawResults = true;
      items.forEach(function (cand) {
        if (seenVideo[cand.videoId]) return;
        seenVideo[cand.videoId] = true;
        var match = scoreCandidate(ctx.track, cand, ctx.prefs.strict);
        cand._match = match;
        noteCandidate(ctx, cand, match);
        pool.push(cand);
      });
    }
    function bestOkScore() {
      var best = 0;
      pool.forEach(function (c) {
        if (c._match.ok && c._match.score > best) best = c._match.score;
      });
      return best;
    }
    var continuations = [];
    for (var qi = 0; qi < queries.length; qi++) {
      if (leftMs(ctx) < 5000) break;
      var page = ytmSearch(ctx, queries[qi], langs[0]);
      if (page.continuation && continuations.indexOf(page.continuation) < 0)
        continuations.push(page.continuation);
      absorb(page.items);
      if (bestOkScore() >= 90) break;
      if (bestOkScore() > 0 && qi >= 1) break;
    }
    // Sem candidato bom: anda até três páginas de continuação das
    // buscas (a gravação certa às vezes só aparece depois da
    // primeira prateleira, e a ordem dos resultados oscila).
    for (var pageNo = 0; pageNo < 3 && continuations.length && bestOkScore() < 90; pageNo++) {
      if (leftMs(ctx) < 6000) break;
      try {
        var next = ytmSearchContinuation(ctx, continuations.shift(), langs[0]);
        if (next.continuation && continuations.indexOf(next.continuation) < 0)
          continuations.push(next.continuation);
        absorb(next.items);
      } catch (err) {
        lastError = 'continuação da busca falhou: ' + str(err && err.message || err);
        break;
      }
    }
    if (bestOkScore() < 90 && leftMs(ctx) > 7000) {
      try { absorb(ytmAlbumTracks(ctx, langs[0])); }
      catch (err) {
        lastError = 'caminho pelo álbum falhou: ' + str(err && err.message || err);
      }
    }
    pool.sort(function (a, b) { return b._match.score - a._match.score; });
    var tried = 0;
    for (var i = 0; i < pool.length && tried < 3; i++) {
      var cand = pool[i];
      if (!cand._match.ok) continue;
      if (leftMs(ctx) < 4000) break;
      tried++;
      var data;
      try {
        data = ytmPlayer(ctx, cand.videoId, langs[0]);
      } catch (err) {
        lastError = str(err && err.message || err);
        continue;
      }
      var status = data && data.playabilityStatus && data.playabilityStatus.status;
      if (status !== 'OK') {
        var reason = data && data.playabilityStatus && data.playabilityStatus.reason;
        lastError = 'player recusou (' + (status || 'sem status') +
          (reason ? ': ' + reason : '') + ')';
        // sessão velha: renova o visitorData com uma busca e tenta de novo
        if (/LOGIN_REQUIRED|UNPLAYABLE/.test(str(status)) && leftMs(ctx) > 8000) {
          try {
            ytmSearch(ctx, queries[0], langs[0]);
            data = ytmPlayer(ctx, cand.videoId, langs[0]);
            status = data && data.playabilityStatus && data.playabilityStatus.status;
          } catch (err2) { lastError = str(err2 && err2.message || err2); }
        }
        if (status !== 'OK') continue;
      }
      var details = (data && data.videoDetails) || {};
      var realCand = {
        title: cand.title, artist: cand.artist, artists: cand.artists,
        album: cand.album,
        durationSeconds: Number(details.lengthSeconds) || cand.durationSeconds,
        bonus: cand.bonus,
      };
      var recheck = scoreCandidate(ctx.track, realCand, ctx.prefs.strict);
      if (!recheck.ok) {
        noteCandidate(ctx, realCand, recheck);
        lastError = 'gravação aberta não casou: ' + recheck.reason;
        continue;
      }
      var formats = data.streamingData && data.streamingData.adaptiveFormats;
      var format = chooseFormat(formats, ctx.prefs.qualityKbps, ctx.forDownload);
      if (!format) {
        lastError = 'player não entregou formato de áudio direto';
        continue;
      }
      var total = Number(format.contentLength) || probeBytes(format.url);
      if (!bytesLookComplete(ctx.track, total)) {
        lastError = 'arquivo curto rejeitado pelos bytes (' +
          Math.round(total / 1024) + ' KB), prévia disfarçada não toca';
        continue;
      }
      return {
        url: format.url, source: 'YouTube Music',
        kbps: format._kbps || null,
        mimeType: str(format.mimeType).split(';')[0] || 'audio/mp4',
        matchedTitle: cand.title, matchedArtist: cand.artist,
        album: cand.album, durationSeconds: realCand.durationSeconds,
        score: recheck.score, reason: recheck.reason,
      };
    }
    ctx.notes.push('YouTube Music: ' + (lastError ||
      (sawResults
        ? 'a busca respondeu, mas nenhum candidato casou título, artista e duração'
        : 'a busca não devolveu resultados')));
    return null;
  }

  // ---------------- resolução ----------------
  function resolve(track, forDownload) {
    var prefs = settings();
    if (forDownload && str(track.quality) === 'small') prefs.qualityKbps = 96;
    if (track.qualityKbps && [96, 160, 320].indexOf(Number(track.qualityKbps)) >= 0)
      prefs.qualityKbps = Number(track.qualityKbps);
    if (track.strict === false) prefs.strict = false;
    if (track.dataSaver) prefs.qualityKbps = 96;

    var key = cacheKey(track, prefs);
    var cached = cacheGet(key);
    if (cached) return cached.value;

    var ctx = makeCtx(track, prefs);
    ctx.forDownload = !!forDownload;
    var lang = detectLanguage(track);
    var order = INDIC_LANGS[lang]
      ? [['JioSaavn', resolveJioSaavn], ['YouTube Music', resolveYouTubeMusic]]
      : [['YouTube Music', resolveYouTubeMusic], ['JioSaavn', resolveJioSaavn]];

    var found = null;
    for (var i = 0; i < order.length && !found; i++) {
      if (leftMs(ctx) < 3000) {
        ctx.notes.push(order[i][0] + ': orçamento de tempo esgotado antes de tentar');
        break;
      }
      try {
        found = order[i][1](ctx);
      } catch (err) {
        ctx.notes.push(order[i][0] + ': ' + str(err && err.message || err));
      }
    }

    var answer;
    if (found) {
      answer = {
        ok: true, url: found.url, mimeType: found.mimeType,
        kbps: found.kbps, source: found.source,
        matchedTitle: found.matchedTitle, matchedArtist: found.matchedArtist,
        album: found.album, durationSeconds: found.durationSeconds,
        durationMs: found.durationSeconds ? found.durationSeconds * 1000 : undefined,
        score: found.score,
        message: 'Tocando inteira · ' + found.source + ' (' + found.reason + ')',
        candidates: ctx.candidates,
      };
    } else {
      var best = ctx.candidates[0];
      answer = {
        ok: false,
        error: 'Não achei a música inteira agora — nada de prévia foi tocado. ' +
          ctx.notes.join('; ') + '.' +
          (best ? ' Melhor candidato rejeitado: "' + best.title + ' — ' +
            best.artist + '" (' + best.score + '/100): ' + best.reason + '.' : ''),
        candidates: ctx.candidates,
        diagnostics: ctx.notes,
      };
    }
    cacheSet(key, answer);
    return answer;
  }

  myspoti.provide('audio-source', function (track) {
    return resolve(track || {}, false);
  });
  myspoti.provide('download-source', function (track) {
    var r = resolve(track || {}, true);
    if (!r.ok) return r;
    var ext = /webm|opus/.test(str(r.mimeType)) ? 'webm' : 'm4a';
    return {
      ok: true,
      files: [{
        url: r.url, format: ext, mimeType: r.mimeType, kbps: r.kbps,
        title: r.matchedTitle, artist: r.matchedArtist, album: r.album,
        durationSeconds: r.durationSeconds, source: r.source,
      }],
      matchedTitle: r.matchedTitle, matchedArtist: r.matchedArtist,
      album: r.album, durationSeconds: r.durationSeconds,
      candidates: r.candidates,
    };
  });
  myspoti.provide('status', function () {
    var prefs = settings();
    return {
      ok: true,
      message: 'Elbert — Fonte Completa v' + VERSION + ' pronta: JioSaavn + ' +
        'YouTube Music, qualidade ' + prefs.qualityKbps + ' kbps, modo ' +
        (prefs.strict ? 'rigoroso (só gravação oficial)' : 'solto') + '.',
    };
  });
})();
