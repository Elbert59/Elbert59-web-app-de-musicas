'use strict';
/*
 * Limite de pedidos por fonte (janela deslizante, implementação
 * própria). Quem chama espera um pouco quando a janela está cheia;
 * se a espera passaria do teto, recebe o tempo que falta para o
 * diagnóstico dizer "aguarde Xs" em vez de fingir "não encontrou".
 * Um HTTP 429 da fonte bloqueia a chave pelo Retry-After dela.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function parseRetryAfterMs(value, now = Date.now()) {
  if (value == null || value === '') return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

class SlidingWindowLimiter {
  constructor(options = {}) {
    this.limit = Math.max(1, Number(options.limit) || 60);
    this.windowMs = Math.max(1000, Number(options.windowMs) || 60000);
    this.buckets = new Map(); // chave -> { stamps: [], blockedUntil: 0 }
    this.queues = new Map(); // chave -> Promise (serializa a decisão)
  }

  bucket(key) {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { stamps: [], blockedUntil: 0 };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  prune(bucket, now) {
    while (bucket.stamps.length && now - bucket.stamps[0] >= this.windowMs)
      bucket.stamps.shift();
  }

  retryAfterMs(key, now = Date.now()) {
    const bucket = this.bucket(key);
    this.prune(bucket, now);
    let wait = Math.max(0, bucket.blockedUntil - now);
    if (bucket.stamps.length >= this.limit)
      wait = Math.max(wait, bucket.stamps[0] + this.windowMs - now);
    return wait;
  }

  tryAcquire(key, now = Date.now()) {
    const wait = this.retryAfterMs(key, now);
    if (wait > 0) return { ok: false, retryAfterMs: wait };
    this.bucket(key).stamps.push(now);
    return { ok: true, retryAfterMs: 0 };
  }

  penalize(key, retryAfterMs, now = Date.now()) {
    const bucket = this.bucket(key);
    const until = now + Math.max(0, Number(retryAfterMs) || 0);
    if (until > bucket.blockedUntil) bucket.blockedUntil = until;
    return Math.max(0, bucket.blockedUntil - now);
  }

  /*
   * Espera até liberar ou até `maxWaitMs`. A decisão é serializada
   * por chave: várias fontes em paralelo não furam a janela juntas
   * ao acordar no mesmo instante.
   */
  acquire(key, options = {}) {
    const maxWaitMs = Math.max(0, Number(options.maxWaitMs) || 0);
    const previous = this.queues.get(key) || Promise.resolve();
    const run = previous.then(async () => {
      const started = Date.now();
      for (;;) {
        const attempt = this.tryAcquire(key);
        if (attempt.ok) return { ok: true, waitedMs: Date.now() - started, retryAfterMs: 0 };
        const remaining = maxWaitMs - (Date.now() - started);
        if (remaining <= 0)
          return { ok: false, waitedMs: Date.now() - started, retryAfterMs: attempt.retryAfterMs };
        await sleep(Math.min(attempt.retryAfterMs, remaining, 1000));
      }
    });
    // A fila nunca rejeita: o próximo da chave sempre roda.
    this.queues.set(key, run.catch(() => {}));
    return run;
  }
}

function rateLimitMessage(sourceName, retryAfterMs) {
  const seconds = Math.max(1, Math.ceil((Number(retryAfterMs) || 0) / 1000));
  return 'limite de pedidos de ' + sourceName + ' atingido — aguarde ' + seconds +
    's e tente de novo (não é "não encontrou", é espera para não ser bloqueado)';
}

module.exports = { SlidingWindowLimiter, parseRetryAfterMs, rateLimitMessage, sleep };
