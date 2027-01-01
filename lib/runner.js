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

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', async () => {
  const httpTraceRef = { list: [] };
  try {
    const { manifestPath, mainPath, hook, track } = JSON.parse(input);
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

    function httpRequest(method, url, options) {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) throw new Error('http: protocolo não permitido');
      if (!hostAllowed(u.hostname)) throw new Error('http: host não declarado no manifest: ' + u.hostname);
      const startedAt = Date.now();
      const args = ['-sS', '-L', '--max-redirs', '3', '--max-time', '15',
        '-A', 'WebAppDeMusicas/1.0', '-X', method, '-w', '\n__STATUS__:%{http_code} %{content_type}'];
      const headers = (options && options.headers) || {};
      for (const [k, v] of Object.entries(headers)) {
        if (/^(cookie|authorization|host)$/i.test(k)) continue; // nunca envia credenciais
        args.push('-H', k + ': ' + v);
      }
      if (options && options.body != null) {
        args.push('--data-binary', typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
      }
      args.push(u.toString());
      const r = spawnSync('curl', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 20000 });
      const out = r.stdout || '';
      const m = out.match(/\n__STATUS__:(\d+) ([^\n]*)$/);
      const status = m ? Number(m[1]) : 0;
      const body = m ? out.slice(0, m.index) : out;
      const trace = { method, host: u.hostname, status: status || null,
        ms: Date.now() - startedAt, bytes: body.length };
      // Sinais de bloqueio comuns em IP de datacenter, sem despejar o corpo.
      const low = body.slice(0, 20000).toLowerCase();
      if (/captcha|are you a robot|unusual traffic|verify you are human/.test(low)) trace.note = 'resposta de captcha/robô';
      else if (/sign in to confirm|login required|consent\.youtube/.test(low)) trace.note = 'pediu login/confirmação';
      else if (/not available in your country|region|geo.?block/.test(low)) trace.note = 'bloqueio por região';
      else if (/rate limit|too many requests|quota/.test(low)) trace.note = 'limite de pedidos';
      if (r.error || !status) {
        trace.error = String((r.error && r.error.message) || (r.stderr || '').trim().slice(0, 200) ||
          'sem resposta (curl saiu com código ' + r.status + ')');
        httpTrace.push(trace);
        throw new Error('http: ' + trace.error + ' [' + u.hostname + ']');
      }
      httpTrace.push(trace);
      return {
        status, headers: {}, body, ok: status >= 200 && status < 300,
        json() { return JSON.parse(body); },
        text() { return body; },
      };
    }

    // Superfície Myspoti completa o bastante para as extensões reais:
    // sem on/settings/query/storage/work, Aster e SoundCloud quebravam
    // na carga ("myspoti.on is not a function") e nunca resolviam.
    const storageMap = new Map();
    const eventHandlers = {};
    const myspoti = {
      provide(name, fn) { hooks[name] = fn; },
      on(event, fn) { (eventHandlers[event] = eventHandlers[event] || []).push(fn); },
      http: {
        get(url, options) { return httpRequest('GET', url, options); },
        post(url, options) { return httpRequest('POST', url, options); },
        request(options) { return httpRequest((options && options.method) || 'GET', options && options.url, options); },
        all(requests) {
          return (requests || []).map((r) => {
            try { return httpRequest((r && r.method) || 'GET', r && r.url, r); }
            catch (err) { return { status: 0, headers: {}, body: '', ok: false,
              error: String((err && err.message) || err),
              json() { throw err; }, text() { return ''; } }; }
          });
        },
      },
      query(params) {
        return Object.entries(params || {})
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
      },
      log() {}, debug() {}, notify() {},
      locale: 'pt-BR',
      features: ['http.all', 'audio-source', 'download-source', 'lyrics', 'status'],
      extension: { id: manifest.id || '', version: manifest.version || '', name: manifest.name || '' },
      settings: { get() { return undefined; }, set() {} },
      storage: {
        get(key) { return storageMap.has(key) ? storageMap.get(key) : null; },
        set(key, value) { storageMap.set(key, value); },
        remove(key) { storageMap.delete(key); },
      },
      work: { whenOnline() {}, schedule() {} },
      page: { post() {} },
      util: { sleep() {} },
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
    // Hooks de áudio Myspoti podem ser assíncronos. Aguarde a Promise
    // antes de serializar o resultado; sem isso o runner devolve {} e
    // o servidor descarta streams válidos como se não houvesse faixa.
    const result = await Promise.resolve(fn(track));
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
