// Validação e mesclagem do arquivo de perfil do Spotify.
// Formato esperado:
// { "displayName": "Nome", "items": [
//   { "kind": "playlist|artist|album|track", "spotifyId": "...",
//     "title": "...", "subtitle": "...", "url": "https://open.spotify.com/..." } ] }
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ProfileSync = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const KINDS = ['playlist', 'artist', 'album', 'track'];
  const KIND_LABEL = { playlist: 'playlist', artist: 'artista', album: 'álbum', track: 'curtida' };

  function fail(message) { throw new Error(message); }
  function cleanString(value, field, index, required) {
    if (value == null || value === '') {
      if (required) fail('Item ' + (index + 1) + ': falta o campo "' + field + '".');
      return '';
    }
    if (typeof value !== 'string') {
      fail('Item ' + (index + 1) + ': o campo "' + field + '" precisa ser texto.');
    }
    return value.trim();
  }

  function parseProfileJson(text) {
    if (typeof text !== 'string' || !text.trim()) {
      fail('Nenhum JSON foi informado. Escolha o arquivo, cole da área de transferência ou cole manualmente.');
    }
    let data;
    try { data = JSON.parse(text); }
    catch { fail('Isso não é um JSON válido. Confira se copiou o arquivo de perfil inteiro, do primeiro "{" até o último "}".'); }
    return validateProfile(data);
  }

  function validateProfile(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      fail('Formato errado: o perfil precisa ser um objeto JSON com "displayName" e "items".');
    }
    if (typeof data.displayName !== 'string' || !data.displayName.trim()) {
      fail('Formato errado: falta o campo "displayName" com o nome do perfil.');
    }
    if (!Array.isArray(data.items)) {
      fail('Formato errado: falta a lista "items" com playlists, artistas, álbuns e curtidas.');
    }
    if (data.items.length > 2000) {
      fail('Perfil grande demais para sincronizar por link (máximo de 2000 itens).');
    }
    const items = data.items.map((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        fail('Item ' + (index + 1) + ': precisa ser um objeto com kind, spotifyId, title, subtitle e url.');
      }
      const kind = cleanString(raw.kind, 'kind', index, true);
      if (!KINDS.includes(kind)) {
        fail('Item ' + (index + 1) + ': "kind" precisa ser playlist, artist, album ou track (veio "' + kind + '").');
      }
      const item = {
        kind,
        spotifyId: cleanString(raw.spotifyId, 'spotifyId', index, true),
        title: cleanString(raw.title, 'title', index, true),
        subtitle: cleanString(raw.subtitle, 'subtitle', index, false),
        url: cleanString(raw.url, 'url', index, true),
      };
      if (typeof raw.imageUrl === 'string' && raw.imageUrl.trim()) item.imageUrl = raw.imageUrl.trim();
      if (Number.isFinite(raw.durationSeconds) && raw.durationSeconds > 0) {
        item.durationSeconds = Math.round(raw.durationSeconds);
      }
      return item;
    });
    const profile = { displayName: data.displayName.trim(), items };
    if (typeof data.photoUrl === 'string' && data.photoUrl.trim()) profile.photoUrl = data.photoUrl.trim();
    if (typeof data.plan === 'string' && data.plan.trim()) profile.plan = data.plan.trim();
    if (typeof data.email === 'string' && data.email.trim()) profile.email = data.email.trim();
    if (typeof data.spotifyUserId === 'string' && data.spotifyUserId.trim()) profile.spotifyUserId = data.spotifyUserId.trim();
    if (typeof data.publicUrl === 'string' && /^https:\/\/open\.spotify\.com\//.test(data.publicUrl.trim())) {
      profile.publicUrl = data.publicUrl.trim();
    }
    return profile;
  }

  function itemKey(item) {
    return item.kind + ':' + (item.spotifyId || String(item.title || '').trim().toLowerCase());
  }

  // Mescla sem duplicar: itens novos entram, repetidos são ignorados
  // (o que já estava na biblioteca permanece).
  function mergeProfile(current, incoming, importedAt, options) {
    const seen = new Set();
    const items = [];
    let added = 0;
    let duplicates = 0;
    const push = (item, isNew) => {
      const key = itemKey(item);
      if (seen.has(key)) { if (isNew) duplicates++; return; }
      seen.add(key); items.push(item); if (isNew) added++;
    };
    ((current && current.items) || []).forEach((item) => push(item, false));
    incoming.items.forEach((item) => push(item, true));
    const counts = { playlist: 0, artist: 0, album: 0, track: 0 };
    items.forEach((item) => { if (counts[item.kind] != null) counts[item.kind]++; });
    const opts = options || {};
    const when = importedAt || new Date().toISOString();
    return {
      profile: {
        displayName: incoming.displayName,
        photoUrl: incoming.photoUrl || (current && current.photoUrl) || null,
        plan: incoming.plan || (current && current.plan) || null,
        email: incoming.email || (current && current.email) || null,
        spotifyUserId: incoming.spotifyUserId || (current && current.spotifyUserId) || null,
        publicUrl: incoming.publicUrl || (current && current.publicUrl) || null,
        items,
        importedAt: when,
        syncedAt: when,
        source: opts.source || incoming.source || 'profile-file',
        syncOrigin: opts.origin || incoming.syncOrigin || 'link',
      },
      added,
      duplicates,
      counts,
      total: items.length,
    };
  }

  function countsText(counts) {
    return counts.playlist + ' playlists · ' + counts.artist + ' artistas · ' +
      counts.album + ' álbuns · ' + counts.track + ' curtidas';
  }

  // ---- link de perfil: #perfil=<base64url> ou #perfil=gz.<base64url gzip> ----
  function base64UrlToBytes(text) {
    const clean = String(text || '').trim().replace(/\s+/g, '');
    if (!/^[A-Za-z0-9_-]+={0,2}$/.test(clean)) fail('Link de perfil inválido.');
    let b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    let binary;
    try { binary = atob(b64); } catch { fail('Link de perfil inválido.'); }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  function bytesToBase64Url(bytes) {
    let binary = '';
    bytes.forEach((b) => { binary += String.fromCharCode(b); });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // Passa bytes por um (De)CompressionStream lendo/escrevendo manualmente.
  // Sem fetch, sem Blob.stream() e sem new Response(stream): em navegadores
  // Android essa combinação falhava com "Failed to fetch" ao abrir o link.
  async function pipeBytes(bytes, transform) {
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();
    const chunks = [];
    let total = 0;
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) { chunks.push(value); total += value.length; }
        if (total > 4000000) fail('Perfil grande demais para sincronizar por link.');
      }
    })();
    reading.catch(() => {}); // erro tratado abaixo, sem rejeição solta
    try {
      await writer.write(bytes);
      await writer.close();
      await reading;
    } catch (error) {
      try { await reader.cancel(); } catch { /* já fechado */ }
      throw error;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    chunks.forEach((chunk) => { out.set(chunk, offset); offset += chunk.length; });
    return out;
  }
  async function gunzipBytes(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      fail('Este navegador não abre link de perfil compactado. Peça um link sem compactação.');
    }
    try {
      return await pipeBytes(bytes, new DecompressionStream('gzip'));
    } catch (error) {
      if (error && /grande demais/.test(error.message || '')) throw error;
      fail('Não deu para descompactar esse link de perfil. Ele pode ter sido cortado ao copiar — peça o link de novo e abra direto, sem editar.');
    }
  }
  async function decodeProfileLink(data) {
    const raw = String(data || '').trim();
    if (!raw) fail('Link de perfil vazio.');
    if (raw.length > 1500000) fail('Link de perfil grande demais.');
    const gzipped = raw.startsWith('gz.');
    const bytes = base64UrlToBytes(gzipped ? raw.slice(3) : raw);
    let text;
    if (gzipped) {
      text = new TextDecoder().decode(await gunzipBytes(bytes));
    } else {
      // Reserva: formato sem gzip (JSON direto em base64url).
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { fail('Link de perfil inválido: não deu para ler o conteúdo. Peça o link de novo.'); }
    }
    if (text.length > 2000000) fail('Perfil grande demais para sincronizar por link.');
    return parseProfileJson(text);
  }
  async function encodeProfileLink(profile, gzip) {
    const valid = validateProfile(profile);
    const bytes = new TextEncoder().encode(JSON.stringify(valid));
    if (gzip && typeof CompressionStream !== 'undefined') {
      const packed = await pipeBytes(bytes, new CompressionStream('gzip'));
      return 'gz.' + bytesToBase64Url(packed);
    }
    return bytesToBase64Url(bytes);
  }

  return { KINDS, KIND_LABEL, parseProfileJson, validateProfile, mergeProfile, countsText,
    decodeProfileLink, encodeProfileLink };
});
