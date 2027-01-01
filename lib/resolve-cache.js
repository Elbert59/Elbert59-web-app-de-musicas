'use strict';
/*
 * Cache de resolução (implementação própria do app).
 *
 * Ideia aplicada a partir do estudo de extensões de áudio: repetir a
 * mesma busca segundos depois só gasta rede e aproxima o limite da
 * fonte. Acerto vale 10 minutos (URL de áudio costuma expirar, então
 * não vale guardar por mais); falha vale só 30 segundos, para uma
 * fonte que tropeçou poder ser tentada de novo logo em seguida.
 * Tamanho limitado: entradas velhas saem primeiro.
 */

const HIT_TTL_MS = 10 * 60 * 1000;
const MISS_TTL_MS = 30 * 1000;
const MAX_ENTRIES = 64;

class ResolveCache {
  constructor(options) {
    const opts = options || {};
    this.hitTtlMs = opts.hitTtlMs || HIT_TTL_MS;
    this.missTtlMs = opts.missTtlMs || MISS_TTL_MS;
    this.maxEntries = opts.maxEntries || MAX_ENTRIES;
    this.now = opts.now || (() => Date.now());
    this.entries = new Map(); // key -> { kind:'hit'|'miss', value, at }
  }

  prune() {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      const ttl = entry.kind === 'hit' ? this.hitTtlMs : this.missTtlMs;
      if (now - entry.at >= ttl) this.entries.delete(key);
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      this.entries.delete(oldest);
    }
  }

  // Retorna { kind, value, ageMs } ou null (ausente/expirado).
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    const ageMs = this.now() - entry.at;
    const ttl = entry.kind === 'hit' ? this.hitTtlMs : this.missTtlMs;
    if (ageMs >= ttl) { this.entries.delete(key); return null; }
    // Acerto recente vira o mais novo: sobrevive ao corte por tamanho.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { kind: entry.kind, value: entry.value, ageMs };
  }

  setHit(key, value) { this.set(key, 'hit', value); }
  setMiss(key, value) { this.set(key, 'miss', value); }

  set(key, kind, value) {
    this.entries.delete(key);
    this.entries.set(key, { kind, value, at: this.now() });
    this.prune();
  }

  get size() { this.prune(); return this.entries.size; }
}

module.exports = { ResolveCache, HIT_TTL_MS, MISS_TTL_MS, MAX_ENTRIES };
