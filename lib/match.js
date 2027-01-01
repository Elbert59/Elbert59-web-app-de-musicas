'use strict';
/*
 * Casamento faixa x candidato (implementação própria do app).
 *
 * Ideias aplicadas a partir do estudo de como extensões de áudio
 * escolhem a gravação certa, sem reutilizar código de terceiros:
 * - pontuação separada de título, artista, duração e álbum;
 * - palavras duras de outra gravação (cover, remix, karaokê,
 *   slowed, nightcore, lofi...) rejeitam sempre; palavras suaves
 *   (ao vivo, acústico, demo...) rejeitam no modo rigoroso e só
 *   perdem pontos fora dele;
 * - "remaster" não rejeita (master oficial costuma trazer o selo),
 *   só perde pontos;
 * - ISRC igual é a prova mais forte; ISRC diferente é outra gravação;
 * - a busca começa no idioma provável da faixa e cai para inglês.
 */

// Palavras duras: marcam outra gravação com certeza. Divergência
// entre faixa e candidato rejeita em qualquer modo.
const HARD_VERSION_TERMS = [
  'cover', 'remix', 'instrumental', 'karaoke', 'slowed', 'sped up',
  'speed up', 'nightcore', 'reverb', '8d audio', 'mashup', 'medley',
  'bootleg', 'tribute', 'lofi', 'lo fi', 'jhankar', 'female version',
  'male version', 'sad version', 'extended mix', 'club mix', 'dance mix',
  // equivalentes frequentes em outros alfabetos/idiomas
  'カバー', 'カラオケ', '커버', '리믹스', '노래방',
  '翻唱', '混音', '卡拉ok', '伴奏',
  'кавер', 'караоке', 'ремикс', 'инструментал',
];
// Palavras suaves: outra tomada da mesma música. No modo rigoroso
// (só a gravação oficial) rejeitam; fora dele, custam pontos.
const SOFT_VERSION_TERMS = [
  'ao vivo', 'en vivo', 'live', 'acoustic', 'acustico', 'acustica',
  'unplugged', 'reprise', 'demo', 'radio edit',
  'ライブ', '라이브', '现场', '現場',
];
const VERSION_TERMS = [...HARD_VERSION_TERMS, ...SOFT_VERSION_TERMS];
const SOFT_PENALTY = 15;

function normalizeText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Participação (feat./ft./featuring/part.): o convidado pode vir no
// título ("Beauty and a Beat (feat. Nicki Minaj)"), no artista
// ("Justin Bieber feat. Nicki Minaj") ou creditado como artista
// principal pelo candidato ("Justin Bieber & Nicki Minaj"). Os três
// jeitos são a mesma gravação — o casamento trata os dois lados.
const FEAT_RE = /\b(?:feat|ft|featuring|part)\.?\s+/i;
function featuredArtists(text) {
  const raw = String(text || '');
  const match = raw.match(new RegExp(FEAT_RE.source + '([^\\])]+)', 'i'));
  if (!match) return [];
  return match[1]
    .replace(/\s+-\s+.*$/, '')
    .split(/\s*(?:,|;|\/|\||&|\be\b|\band\b|\bx\b)\s*/i)
    .map((name) => cleanArtist(name))
    .filter(Boolean);
}
function stripFeatured(text) {
  return String(text || '')
    // "(feat. X)" no meio: tira só o parêntese, mantém o resto
    // ("(feat. X) [Remix]" continua sendo remix).
    .replace(/\s*[\[(]\s*(?:feat|ft|featuring|part)\.?\s+[^\])]*[\])]/gi, ' ')
    // "feat. X" solto no fim do título/artista.
    .replace(new RegExp('\\s*' + FEAT_RE.source + '.*$', 'i'), '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTitle(value) {
  return normalizeText(stripFeatured(value)
    .replace(/\b(official|music|video|audio|lyrics?|visualizer|mv)\b/gi, ' '));
}

function cleanArtist(value) {
  return normalizeText(stripFeatured(value)
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\bvevo\b/gi, ' ')
    .replace(/\bofficial(?:\s+(?:channel|music))?$/i, ''));
}

// Edição do álbum não muda a gravação: "Believe (Deluxe Edition)",
// "Believe (Deluxe)" e "Believe" são o mesmo álbum para casar.
// Tira o selo de edição (deluxe/expanded/anniversary/bonus/remaster)
// dos dois lados antes de comparar — e também serve para mandar o
// álbum-base para as extensões, cujo casamento interno penaliza
// "Deluxe Edition" quando o catálogo credita só "Believe".
const ALBUM_EDITION_RE = /\s*[\[(]?\s*(?:deluxe|expanded|anniversary|special|collector'?s|limited|platinum|gold|bonus\s+track|remaster(?:ed)?|edi[çc][ãa]o\s+(?:deluxe|especial|comemorativa))(?:\s+(?:edition|version|vers[ãa]o))?\s*[\])]?\s*$/i;
function baseAlbum(value) {
  let album = String(value || '').trim();
  let previous = '';
  while (album && album !== previous) {
    previous = album;
    album = album.replace(ALBUM_EDITION_RE, '').replace(/\s*-\s*(?:single|ep)\s*$/i, '').trim();
  }
  return album || String(value || '').trim();
}
function cleanAlbum(value) {
  return normalizeText(baseAlbum(value));
}

function normalizeIsrc(value) {
  const compact = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(compact) ? compact : '';
}

function levenshteinRatio(a, b) {
  const x = String(a || '').slice(0, 240);
  const y = String(b || '').slice(0, 240);
  if (!x || !y) return 0;
  if (x === y) return 1;
  let previous = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const current = [i];
    for (let j = 1; j <= y.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return 1 - previous[y.length] / Math.max(x.length, y.length, 1);
}

function similarity(a, b) {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const xTokens = new Set(x.split(' '));
  const yTokens = new Set(y.split(' '));
  let common = 0;
  for (const token of xTokens) if (yTokens.has(token)) common++;
  const tokenScore = (2 * common) / Math.max(1, xTokens.size + yTokens.size);
  const compactScore = levenshteinRatio(x.replace(/ /g, ''), y.replace(/ /g, ''));
  let score = Math.max(tokenScore, compactScore);
  // Título pedido contido inteiro no candidato ("Artista - Título")
  // é casamento forte; o contrário pode ser uma faixa curta diferente.
  if (x.length >= 3 && (' ' + y + ' ').includes(' ' + x + ' ')) score = Math.max(score, 0.92);
  return score;
}

function asNameList(value) {
  const raw = [];
  const push = (item) => {
    if (!item) return;
    if (typeof item === 'string') raw.push(item);
    else if (item.name) raw.push(item.name);
    else if (item.username) raw.push(item.username);
  };
  if (Array.isArray(value)) value.forEach(push);
  else push(value);
  const names = [];
  for (const name of raw) {
    const whole = cleanArtist(name);
    if (whole && !names.includes(whole)) names.push(whole);
    for (const part of String(name).split(/\s*(?:,|;|\/|\||&|\be\b|\band\b)\s*/i)) {
      const cleaned = cleanArtist(part);
      if (cleaned && !names.includes(cleaned)) names.push(cleaned);
    }
  }
  return names;
}

function trackArtists(track) {
  return asNameList([track && track.artist, track && track.artists].flat());
}

function candidateArtists(candidate) {
  return asNameList([
    candidate && candidate.artist,
    candidate && candidate.artists,
    candidate && candidate.channel,
    candidate && candidate.uploader,
    candidate && candidate.publisherArtist,
  ].flat());
}

// Principal x convidado: quem vem depois de feat. é convidado; o
// resto (inclusive "A & B") é principal. Vale para faixa e candidato.
function splitArtists(names, titles) {
  const guests = [];
  for (const title of titles || [])
    for (const guest of featuredArtists(title))
      if (!guests.includes(guest)) guests.push(guest);
  const primary = [];
  for (const name of names || []) {
    for (const guest of featuredArtists(name))
      if (!guests.includes(guest)) guests.push(guest);
    const cleaned = cleanArtist(name);
    if (cleaned && !primary.includes(cleaned)) primary.push(cleaned);
  }
  // Convidado também creditado como principal pelo outro lado não é
  // divergência: sai da lista de convidados para não penalizar.
  return { primary, guests: guests.filter((g) => !primary.includes(g)) };
}
function trackArtistParts(track) {
  return splitArtists(
    [track && track.artist, ...((track && track.artists) || [])].filter(Boolean)
      .flatMap((name) => asNameList(name)),
    [track && track.title]);
}
function candidateArtistParts(candidate) {
  return splitArtists(candidateArtists(candidate),
    [candidate && (candidate.title || candidate.name)]);
}

function termsIn(text, terms) {
  const normalized = ' ' + normalizeText(text) + ' ';
  return terms.filter((term) => {
    const needle = normalizeText(term);
    return needle && normalized.includes(' ' + needle + ' ');
  });
}
function versionTermsIn(text) { return termsIn(text, VERSION_TERMS); }
function hardTermsIn(text) { return termsIn(text, HARD_VERSION_TERMS); }
function softTermsIn(text) { return termsIn(text, SOFT_VERSION_TERMS); }

function remasterCount(text) {
  const matches = normalizeText(text).match(/\bremaster(?:ed|izado|izada)?\b/g);
  return matches ? matches.length : 0;
}

function durationOf(item) {
  if (!item) return 0;
  if (Number(item.durationSeconds) > 0) return Number(item.durationSeconds);
  if (Number(item.durationMs) > 0) return Number(item.durationMs) / 1000;
  if (Number(item.duration) > 0) {
    // Algumas fontes entregam milissegundos; catálogos, segundos.
    return Number(item.duration) > 10000 ? Number(item.duration) / 1000 : Number(item.duration);
  }
  return 0;
}

function titleVariants(track, candidate) {
  const raw = String((candidate && (candidate.title || candidate.name)) || '');
  const variants = new Set([cleanTitle(raw)]);
  for (const artist of [...trackArtists(track), ...featuredArtists(track && track.title)]) {
    const normalized = cleanTitle(raw);
    if (artist && normalized.startsWith(artist + ' ')) variants.add(normalized.slice(artist.length + 1));
    if (artist && normalized.endsWith(' ' + artist)) variants.add(normalized.slice(0, -(artist.length + 1)));
  }
  return [...variants].filter(Boolean);
}

/*
 * Avalia um candidato. Retorna sempre um objeto (nunca lança):
 * { ok, score (0-100), reason, breakdown, isrcMatched, ... }.
 * `ok:false` traz o motivo em português para o diagnóstico da fonte.
 */
function evaluateCandidate(track, candidate, options) {
  // Modo rigoroso (padrão): só a gravação oficial. Desligado, aceita
  // casamento mais solto e tomada suave (ao vivo/acústico) com multa.
  const strict = !options || options.strict !== false;
  const wantedTitle = cleanTitle(track && track.title);
  const candidateTitleRaw = String((candidate && (candidate.title || candidate.name)) || '');
  const breakdown = { title: 0, artist: 0, duration: 0, album: 0, remasterPenalty: 0, softPenalty: 0 };
  // score parcial na rejeição: serve para o diagnóstico mostrar o
  // melhor candidato rejeitado (o mais perto de casar), não só o motivo.
  const fail = (reason, score) => ({
    ok: false, score: Math.max(0, Math.min(100, Math.round((score || 0) * 10) / 10)),
    reason, breakdown, isrcMatched: false,
    versionTerms: [], remasterPenalty: breakdown.remasterPenalty,
  });
  if (!wantedTitle || !candidateTitleRaw.trim()) return fail('candidato sem título para conferir');

  const wantedIsrc = normalizeIsrc(track.isrc);
  const candidateIsrc = normalizeIsrc(candidate.isrc);
  const isrcMatched = Boolean(wantedIsrc && candidateIsrc && wantedIsrc === candidateIsrc);
  if (wantedIsrc && candidateIsrc && !isrcMatched)
    return fail('ISRC diferente do pedido (outra gravação)', 5);

  // Título sem feat. dos dois lados: "Beauty and a Beat (feat.
  // Nicki Minaj)" casa com "Beauty and a Beat" e vice-versa; o
  // convidado entra na pontuação de artista, não na de título.
  const titleScore = Math.max(...titleVariants(track, candidate)
    .map((variant) => similarity(wantedTitle, variant)), 0);
  breakdown.title = Math.round(titleScore * 42 * 10) / 10;

  // Outra versão: divergência de palavra dura rejeita sempre (nos
  // dois sentidos: pedir remix e receber a original também é outra
  // gravação). Palavra suave rejeita no rigoroso; fora dele, multa.
  const wantedHard = new Set([...hardTermsIn(track.title), ...hardTermsIn(track.album)]);
  const gotHard = new Set([...hardTermsIn(candidateTitleRaw), ...hardTermsIn(candidate.album)]);
  const hardMismatch = [...new Set([
    ...[...gotHard].filter((term) => !wantedHard.has(term)),
    ...[...wantedHard].filter((term) => !gotHard.has(term)),
  ])];
  if (hardMismatch.length && !isrcMatched)
    return { ...fail('outra gravação rejeitada: "' + hardMismatch.join('", "') +
      '" diverge da faixa original', breakdown.title), versionTerms: hardMismatch };
  const wantedSoft = new Set([...softTermsIn(track.title), ...softTermsIn(track.album)]);
  const gotSoft = new Set([...softTermsIn(candidateTitleRaw), ...softTermsIn(candidate.album)]);
  const softMismatch = [...new Set([
    ...[...gotSoft].filter((term) => !wantedSoft.has(term)),
    ...[...wantedSoft].filter((term) => !gotSoft.has(term)),
  ])];
  if (softMismatch.length && strict && !isrcMatched)
    return { ...fail('modo rigoroso: só a gravação oficial — "' +
      softMismatch.join('", "') + '" é outra tomada', breakdown.title),
      versionTerms: softMismatch };
  if (softMismatch.length && !isrcMatched) breakdown.softPenalty = SOFT_PENALTY;

  if (titleScore < (strict ? 0.78 : 0.62) && !isrcMatched)
    return fail('título não casou o bastante (' + Math.round(titleScore * 100) + '%)',
      breakdown.title);

  // Artista principal manda; convidado confirma. Convidado ausente no
  // candidato (catálogo credita só o principal) custa pouco; convidado
  // diferente custa mais; convidado creditado como principal pelo
  // candidato ("Justin Bieber & Nicki Minaj") confirma igual.
  const wantedParts = trackArtistParts(track);
  const gotParts = candidateArtistParts(candidate);
  const wantedArtists = [...wantedParts.primary, ...wantedParts.guests];
  const gotArtists = [...gotParts.primary, ...gotParts.guests];
  const bestSimilarity = (wanted, pool) => Math.max(0,
    ...wanted.flatMap((w) => pool.map((g) => similarity(w, g))));
  let artistScore = bestSimilarity(wantedParts.primary, gotArtists);
  const guestScore = wantedParts.guests.length
    ? bestSimilarity(wantedParts.guests, gotArtists) : null;
  if (guestScore !== null && artistScore > 0) {
    if (guestScore >= 0.8) artistScore = Math.min(1, artistScore + 0.08);
    else if (gotParts.guests.length) artistScore *= 0.82; // outro convidado
    else artistScore *= 0.94; // convidado não creditado: quase nada
  }
  const normalizedCandidateTitle = ' ' + normalizeText(candidateTitleRaw) + ' ';
  const artistInTitle = wantedArtists.some((artist) =>
    artist.length >= 3 && normalizedCandidateTitle.includes(' ' + artist + ' '));
  if (artistInTitle) artistScore = Math.max(artistScore, 0.88);
  if (!gotArtists.length && !artistInTitle) artistScore = 0.55; // sem dado: neutro
  breakdown.artist = Math.round(artistScore * 26 * 10) / 10;
  breakdown.featured = guestScore === null ? null : Math.round(guestScore * 100);
  if (gotArtists.length && artistScore < (strict ? 0.45 : 0.3) && !isrcMatched)
    return fail('artista não casou (' + Math.round(artistScore * 100) + '%)',
      breakdown.title + breakdown.artist);

  const expected = durationOf(track);
  const actual = durationOf(candidate);
  let durationScore = 0.6; // duração desconhecida: neutro, bytes/player conferem
  if (expected > 0 && actual > 0) {
    const diff = Math.abs(actual - expected);
    if (diff > Math.max(strict ? 25 : 40, expected * (strict ? 0.15 : 0.25)))
      return fail('duração muito diferente: ' + Math.round(actual) + 's para uma faixa de ' +
        Math.round(expected) + 's', breakdown.title + breakdown.artist);
    durationScore = Math.max(0, 1 - diff / 30);
  }
  breakdown.duration = Math.round(durationScore * 20 * 10) / 10;

  const wantedAlbum = cleanAlbum(track.album);
  const gotAlbum = cleanAlbum(candidate.album);
  const albumScore = wantedAlbum && gotAlbum ? similarity(wantedAlbum, gotAlbum) : 0.55;
  breakdown.album = Math.round(albumScore * 12 * 10) / 10;

  const extraRemasters = Math.max(0,
    remasterCount(candidateTitleRaw) + remasterCount(candidate.album) -
    remasterCount(track.title) - remasterCount(track.album));
  breakdown.remasterPenalty = Math.min(14, extraRemasters * 7);

  let score = breakdown.title + breakdown.artist + breakdown.duration +
    breakdown.album - breakdown.remasterPenalty - breakdown.softPenalty;
  if (isrcMatched) score = Math.max(score, 96);
  score = Math.max(0, Math.min(100, Math.round(score * 10) / 10));
  if (score < (strict ? 62 : 48) && !isrcMatched)
    return { ok: false, score, breakdown, isrcMatched, versionTerms: [],
      remasterPenalty: breakdown.remasterPenalty,
      reason: 'casamento fraco demais (' + Math.round(score) + '/100: título ' +
        Math.round(titleScore * 100) + '%, artista ' + Math.round(artistScore * 100) +
        '%, duração ' + Math.round(durationScore * 100) + '%, álbum ' +
        Math.round(albumScore * 100) + '%)' };
  return {
    ok: true, score, breakdown, isrcMatched, versionTerms: [],
    remasterPenalty: breakdown.remasterPenalty,
    reason: (isrcMatched ? 'ISRC igual ao pedido; ' : '') +
      'casamento ' + Math.round(score) + '/100 (título ' + Math.round(titleScore * 100) +
      '%, artista ' + Math.round(artistScore * 100) + '%, duração ' +
      Math.round(durationScore * 100) + '%, álbum ' + Math.round(albumScore * 100) + '%' +
      (breakdown.remasterPenalty ? ', remaster -' + breakdown.remasterPenalty : '') +
      (breakdown.softPenalty ? ', outra tomada -' + breakdown.softPenalty : '') + ')',
  };
}

function detectTrackLanguage(track) {
  const declared = String((track && (track.language || track.locale)) || '').trim();
  if (declared) return declared;
  const text = [track && track.title, track && track.artist, track && track.album]
    .filter(Boolean).join(' ');
  const scripts = [
    [/[\u3040-\u30ff]/, 'ja'], [/[\uac00-\ud7af]/, 'ko'],
    [/[\u3400-\u9fff\uf900-\ufaff]/, 'zh'], [/[\u0400-\u04ff]/, 'ru'],
    [/[\u0370-\u03ff]/, 'el'], [/[\u0590-\u05ff]/, 'he'],
    [/[\u0530-\u058f]/, 'hy'], [/[\u10a0-\u10ff]/, 'ka'],
    [/[\u0900-\u097f]/, 'hi'], [/[\u0980-\u09ff]/, 'bn'],
    [/[\u0a80-\u0aff]/, 'gu'], [/[\u0b80-\u0bff]/, 'ta'],
    [/[\u0c00-\u0c7f]/, 'te'], [/[\u0c80-\u0cff]/, 'kn'],
    [/[\u0d00-\u0d7f]/, 'ml'], [/[\u0e00-\u0e7f]/, 'th'],
    [/[\u1780-\u17ff]/, 'km'], [/[\u1000-\u109f]/, 'my'],
    [/[\u0600-\u06ff]/, 'ar'],
  ];
  for (const [pattern, language] of scripts) if (pattern.test(text)) return language;
  if (/[ãõç]/i.test(text)) return 'pt-BR';
  if (/ñ/i.test(text)) return 'es';
  const words = ' ' + normalizeText(text) + ' ';
  if (/\b(voce|coracao|saudade|nao|meu|minha|noite|cedo|tarde|quero|agora|sempre|nunca|ceu|chao)\b/.test(words))
    return 'pt-BR';
  if (/\b(corazon|noche|quiero|amor|vida|nunca|siempre)\b/.test(words) &&
      /\b(corazon|noche|quiero)\b/.test(words)) return 'es';
  return 'en';
}

function languagesForTrack(track) {
  const primary = detectTrackLanguage(track);
  return [...new Set([primary, 'en'])];
}

/*
 * Plano de busca: ISRC primeiro (quando válido), depois consultas no
 * idioma da faixa e, por fim, as mesmas em inglês como reserva.
 * `queries` é a lista deduplicada para fontes sem parâmetro de idioma.
 */
function buildSearchPlan(track) {
  const title = String((track && track.title) || '').trim();
  const artist = String((track && track.artist) || '').trim();
  const album = String((track && track.album) || '').trim();
  const bareTitle = stripFeatured(title).trim();
  const plain = (value) => value.replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  const language = detectTrackLanguage(track);
  const languages = languagesForTrack(track);
  // Principal e convidado separados: a busca que o catálogo entende
  // costuma ser "principal título-sem-feat." ou "principal convidado
  // título"; álbum entra na forma base, sem "Deluxe Edition".
  const parts = trackArtistParts(track);
  const mainArtist = stripFeatured(artist).split(/\s*(?:&|,|;|\/|\|)\s*/)[0].trim() || artist;
  const guests = parts.guests;
  const albumBase = baseAlbum(album);
  const base = [
    [mainArtist, bareTitle].filter(Boolean).join(' '),
    [artist, title].filter(Boolean).join(' '),
    [title, artist].filter(Boolean).join(' '),
    guests.length ? [mainArtist, ...guests, bareTitle].join(' ') : '',
    guests.length ? [bareTitle, ...guests].join(' ') : '',
    plain([mainArtist, bareTitle].filter(Boolean).join(' ')),
    plain(bareTitle),
    albumBase ? [mainArtist, bareTitle, albumBase].filter(Boolean).join(' ') : '',
    album ? [artist, title, album].filter(Boolean).join(' ') : '',
    albumBase ? [bareTitle, albumBase].filter(Boolean).join(' ') : '',
  ];
  if (language.startsWith('pt')) {
    base.push([artist, title, 'completa'].filter(Boolean).join(' '));
    base.push([artist, title, 'oficial'].filter(Boolean).join(' '));
  }
  base.push(title);
  const plan = [];
  const isrc = normalizeIsrc(track && track.isrc);
  if (isrc) plan.push({ query: isrc, language, kind: 'isrc' });
  for (const lang of languages)
    for (const query of base) {
      const trimmed = String(query || '').trim();
      if (trimmed) plan.push({ query: trimmed, language: lang, kind: 'texto' });
    }
  const queries = [...new Set(plan.map((item) => item.query))];
  return { language, languages, isrc: isrc || null, plan, queries };
}

module.exports = {
  VERSION_TERMS,
  HARD_VERSION_TERMS,
  SOFT_VERSION_TERMS,
  SOFT_PENALTY,
  normalizeText,
  cleanTitle,
  cleanArtist,
  cleanAlbum,
  baseAlbum,
  stripFeatured,
  featuredArtists,
  trackArtistParts,
  candidateArtistParts,
  normalizeIsrc,
  similarity,
  versionTermsIn,
  hardTermsIn,
  softTermsIn,
  remasterCount,
  evaluateCandidate,
  detectTrackLanguage,
  languagesForTrack,
  buildSearchPlan,
};
