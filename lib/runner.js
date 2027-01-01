'use strict';
/*
 * Executor isolado de extensão Myspoti.
 * Roda como processo filho separado, sem acesso a require/process/fs.
 * A extensão só enxerga o objeto `myspoti` documentado.
 * myspoti.http é síncrono (como na API Myspoti) via curl, restrito
 * aos hosts declarados no manifest e sem cookies.
 */
const fs = require('fs');
const vm = require('vm');
const { spawnSync } = require('child_process');
const os = require('os');
const path = require('path');

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const httpTraceRef = { list: [] };
  try {
    const { manifestPath, mainPath, hook, track, settings } = JSON.parse(input);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const code = fs.readFileSync(mainPath, 'utf8');
    const declaredHosts = collectHosts(manifest);
    const hooks = {};
    const httpTrace = httpTraceRef.list; // diagnóstico real: host, status HTTP e erro de cada pedido

    function hostAllowed(hostname) {
      const host = String(hostname || '').toLowerCase();
      if (!host || host === 'localhost' || host.endsWith('.local')) return false;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        const [a, b] = host.split('.').map(Number);
        if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) || (a === 169 && b === 254)) return false;
      }
      if (host.includes(':')) return false; // IPv6 literal bloqueado
      return declaredHosts.some((pattern) => {
        const p = pattern.toLowerCase();
        if (p.startsWith('*.')) return host.endsWith(p.slice(1)) && host !== p.slice(2);
        return host === p;
      });
    }

    // Monta os argumentos do curl de um pedido. Prazo curto por
    // pedido (options.timeoutMs, padrão 8s), conexão 3s e SEM
    // retry: retry somava até 31s num pedido só e era a maior
    // causa da busca de 86s no Render.
    function curlArgs(method, url, options) {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) throw new Error('http: protocolo não permitido');
      if (!hostAllowed(u.hostname)) throw new Error('http: host não declarado no manifest: ' + u.hostname);
      const maxMs = Math.max(1000, Math.min(15000,
        Number(options && options.timeoutMs) || 8000));
      const args = ['-sS', '-L', '--max-redirs', '3', '--connect-timeout', '3',
        '--max-time', String(Math.ceil(maxMs / 1000)), '--compressed',
        '-X', method];
      const headers = Object.assign({}, (options && options.headers) || {});
      const bodyValue = options ? options.body : undefined;
      if (bodyValue != null && typeof bodyValue === 'object' &&
          !Object.keys(headers).some((k) => /^content-type$/i.test(k)))
        headers['Content-Type'] = 'application/json';
      let hasUserAgent = false;
      for (const [k, v] of Object.entries(headers)) {
        if (/^(cookie|authorization|host)$/i.test(k)) continue;
        if (/^user-agent$/i.test(k)) hasUserAgent = true;
        args.push('-H', k + ': ' + v);
      }
      if (!hasUserAgent) args.push('-A', 'WebAppDeMusicas/3.6.1');
      if (bodyValue != null)
        args.push('--data-binary', typeof bodyValue === 'string' ? bodyValue : JSON.stringify(bodyValue));
      args.push(u.toString());
      return { args, hostname: u.hostname, maxMs };
    }

    function finishResponse(method, hostname, startedAt, status, responseHeaders, body, errorText) {
      const trace = { method, host: hostname, status: status || null,
        ms: Date.now() - startedAt, bytes: body.length };
      const retryAfter = responseHeaders['retry-after'];
      if (retryAfter) {
        const seconds = Number(retryAfter);
        trace.retryAfterMs = Number.isFinite(seconds)
          ? Math.round(seconds * 1000)
          : Math.max(0, Date.parse(retryAfter) - Date.now());
      }
      if (status === 429) trace.note = 'limite de pedidos';
      const low = body.slice(0, 20000).toLowerCase();
      if (/captcha|are you a robot|unusual traffic|verify you are human/.test(low)) trace.note = 'resposta de captcha/robô';
      else if (/sign in to confirm|login required|consent\.youtube/.test(low)) trace.note = 'pediu login/confirmação';
      else if (/not available in your country|region|geo.?block/.test(low)) trace.note = 'bloqueio por região';
      else if (!trace.note && /rate limit|too many requests|quota/.test(low)) trace.note = 'limite de pedidos';
      if (errorText || !status) {
        trace.error = errorText || 'sem resposta';
        httpTrace.push(trace);
        const err = new Error('http: ' + trace.error + ' [' + hostname + ']');
        err.trace = trace;
        throw err;
      }
      httpTrace.push(trace);
      return {
        status, headers: responseHeaders, body, ok: status >= 200 && status < 300,
        json() { return JSON.parse(body); },
        text() { return body; },
      };
    }

    function parseHeaderBlocks(rest) {
      const responseHeaders = {};
      while (/^HTTP\//.test(rest)) {
        const splitAt = rest.indexOf('\r\n\r\n');
        const splitLf = rest.indexOf('\n\n');
        const at = splitAt >= 0 ? splitAt : splitLf;
        if (at < 0) break;
        const block = rest.slice(0, at);
        rest = rest.slice(at + (splitAt >= 0 ? 4 : 2));
        for (const line of block.split(/\r?\n/).slice(1)) {
          const colon = line.indexOf(':');
          if (colon <= 0) continue;
          const name = line.slice(0, colon).trim().toLowerCase();
          if (name === 'set-cookie') continue;
          responseHeaders[name] = line.slice(colon + 1).trim();
        }
        if (!/^HTTP\//.test(rest)) break;
      }
      return { headers: responseHeaders, body: rest };
    }

    function httpRequest(method, url, options) {
      const startedAt = Date.now();
      const { args, hostname, maxMs } = curlArgs(method, url, options);
      args.splice(1, 0, '-D', '-');
      args.push('-w', '\n__STATUS__:%{http_code} %{content_type}');
      const r = spawnSync('curl', args,
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: maxMs + 3000 });
      const out = r.stdout || '';
      const m = out.match(/\n__STATUS__:(\d+) ([^\n]*)$/);
      const status = m ? Number(m[1]) : 0;
      const parsed = parseHeaderBlocks(m ? out.slice(0, m.index) : out);
      const errorText = (r.error || !status)
        ? String((r.error && r.error.message) || (r.stderr || '').trim().slice(0, 200) ||
            'sem resposta (curl saiu com código ' + r.status + ')')
        : null;
      return finishResponse(method, hostname, startedAt, status,
        parsed.headers, parsed.body, errorText);
    }

    // http.all de verdade em paralelo: um curl só, --parallel com
    // --next por pedido, corpo/cabeçalhos em arquivos temporários.
    // Duas buscas custam a mais lenta, não a soma.
    function httpAll(requests) {
      const list = (requests || []).slice(0, 4);
      if (!list.length) return [];
      if (list.length === 1) {
        try { return [httpRequest(list[0].method || 'GET', list[0].url, list[0])]; }
        catch (err) { return [failedResponse(err)]; }
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myspoti-all-'));
      const startedAt = Date.now();
      try {
        const built = list.map((r, i) => {
          try { return { ...curlArgs(r.method || 'GET', r.url, r), index: i }; }
          catch (err) { return { error: err, index: i }; }
        });
        const runnable = built.filter((b) => !b.error);
        const results = new Array(list.length);
        built.filter((b) => b.error).forEach((b) => { results[b.index] = failedResponse(b.error); });
        if (runnable.length) {
          const args = ['--parallel', '--parallel-max', String(runnable.length)];
          runnable.forEach((b, j) => {
            if (j > 0) args.push('--next');
            args.push(...b.args.slice(0, -1),
              '-D', path.join(dir, 'h' + b.index),
              '-o', path.join(dir, 'b' + b.index),
              '-w', '__STATUS__' + b.index + ':%{http_code}\n',
              b.args[b.args.length - 1]);
          });
          const maxMs = Math.max(...runnable.map((b) => b.maxMs));
          const r = spawnSync('curl', args,
            { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: maxMs + 3000 });
          const statuses = {};
          for (const m of String(r.stdout || '').matchAll(/__STATUS__(\d+):(\d+)/g))
            statuses[Number(m[1])] = Number(m[2]);
          for (const b of runnable) {
            const status = statuses[b.index] || 0;
            let headers = {}, body = '';
            try { headers = parseHeaderBlocks(
              fs.readFileSync(path.join(dir, 'h' + b.index), 'utf8') + '\r\n\r\n').headers; } catch {}
            try { body = fs.readFileSync(path.join(dir, 'b' + b.index), 'utf8'); } catch {}
            try {
              results[b.index] = finishResponse(list[b.index].method || 'GET',
                b.hostname, startedAt, status, headers, body,
                status ? null : 'sem resposta (paralelo)');
            } catch (err) { results[b.index] = failedResponse(err); }
          }
        }
        return results;
      } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      }
    }
    function failedResponse(err) {
      return { status: 0, headers: {}, body: '', ok: false,
        error: String((err && err.message) || err),
        json() { throw err; }, text() { return ''; } };
    }

    // Superfície Myspoti completa o bastante para as extensões reais:
    // sem on/settings/query/storage/work, extensões reais quebravam
    // na carga ("myspoti.on is not a function") e nunca resolviam.
    const storageMap = new Map();
    const eventHandlers = {};
    const myspoti = {
      provide(name, fn) { hooks[name] = fn; },
      on(event, fn) { (eventHandlers[event] = eventHandlers[event] || []).push(fn); },
      http: {
        get(url, options) { return httpRequest('GET', url, options); },
        // API Myspoti: post(url, body, opts). Sem isto o corpo era
        // tratado como opções e o POST ia vazio (YouTube Music
        // respondia HTTP 411 e a Melzo — Spotify Pro nunca achava).
        // Também aceita post(url, { body, headers }).
        post(url, body, opts) {
          const looksLikeOptions = body && typeof body === 'object' &&
            ('headers' in body || 'body' in body || 'timeout' in body) && !opts;
          const options = looksLikeOptions ? body
            : Object.assign({}, opts || {}, { body });
          return httpRequest('POST', url, options);
        },
        request(options) { return httpRequest((options && options.method) || 'GET', options && options.url, options); },
        all(requests) { return httpAll(requests); },
      },
      query(params) {
        return Object.entries(params || {})
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
      },
      log() {}, debug() {}, notify() {},
      locale: 'pt-BR',
      features: ['http.all', 'audio-source', 'download-source', 'lyrics', 'status', 'results'],
      extension: { id: manifest.id || '', version: manifest.version || '', name: manifest.name || '' },
      // Configurações do app (qualidade/rigoroso) chegam à extensão
      // como ela espera ler: myspoti.settings.get('quality'|'strict').
      settings: {
        get(key) { return settings && key in settings ? settings[key] : undefined; },
        set(key, value) { if (settings) settings[key] = value; },
      },
      storage: {
        get(key) { return storageMap.has(key) ? storageMap.get(key) : null; },
        set(key, value) { storageMap.set(key, value); },
        remove(key) { storageMap.delete(key); },
      },
      work: { whenOnline() {}, schedule() {} },
      page: { post() {} },
      util: { sleep(ms) {
        // Espera de verdade (a extensão pede para respeitar o limite
        // da fonte), com teto para não estourar o tempo do gancho.
        const wait = Math.max(0, Math.min(Number(ms) || 0, 5000));
        if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
      } },
    };

    const sandbox = { myspoti, console: { log() {}, warn() {}, error() {} },
      setTimeout, clearTimeout, URL, URLSearchParams, TextEncoder, TextDecoder };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    new vm.Script(code, { filename: 'main.js' }).runInContext(sandbox, { timeout: 5000 });

    const fn = hooks[hook];
    if (typeof fn !== 'function') {
      process.stdout.write(JSON.stringify({ ok: false, error: 'Extensão não fornece o gancho ' + hook, http: httpTrace }));
      return;
    }
    const result = fn(track);
    process.stdout.write(JSON.stringify({ ok: true, result: result == null ? null : result, http: httpTrace }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String((err && err.message) || err), http: httpTraceRef.list }));
  }
});

function collectHosts(manifest) {
  const hosts = new Set();
  const walk = (v) => {
    if (typeof v === 'string') {
      const m = v.match(/^(?:https?:\/\/)?(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/:].*)?$/i);
      if (m && /host|domain|url|permission/i.test(currentKey)) hosts.add((m[1] || '') + m[2]);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) { currentKey = k; walk(val); }
  };
  let currentKey = '';
  walk(manifest);
  // Formatos conhecidos: manifest.hosts, manifest.permissions.hosts, manifest.network.hosts
  for (const list of [manifest.hosts, manifest.permissions && manifest.permissions.hosts,
                      manifest.network && manifest.network.hosts]) {
    if (Array.isArray(list)) list.forEach((h) => hosts.add(String(h).replace(/^https?:\/\//, '').split('/')[0]));
  }
  return [...hosts];
}
