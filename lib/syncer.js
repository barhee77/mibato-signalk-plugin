// lib/syncer.js — device-initiated batch-push naar Mibato (WP-detail §A.3)
//
// Idempotent (per-seq) + resumable (high-water ack). Geen inbound; de plugin
// initieert alles. Opportunistisch: alleen pushen als er internet is.

const DEFAULTS = {
  ingestUrl: 'https://api.mibato.app/ingest', // vast, niet user-editbaar
  pushIntervalMs: 5 * 60 * 1000,              // elke 5 min ...
  maxBatchRows: 5000,                          // ... of 5000 samples
  retentionMs: 14 * 24 * 60 * 60 * 1000,       // §A.4
};

class Syncer {
  constructor({ app, store, getToken, cfg }) {
    this.app = app;
    this.store = store;
    this.getToken = getToken;
    this.cfg = { ...DEFAULTS, ...(cfg || {}) };
    this._timer = null;
  }

  start() {
    this._timer = setInterval(() => this.tick().catch(() => {}), this.cfg.pushIntervalMs);
  }

  async tick() {
    const token = this.getToken();
    if (!token) return; // nog niet gekoppeld

    // 1. connectiviteit (lichte check) — TODO
    // 2. batch bouwen vanaf acked high-water — TODO(§A.3 stap 2)
    // 3. POST /ingest met token, gzip JSON-lines — TODO
    //    bij 401/403 → token wissen → pairing REPAIRING (zie pairing.js)
    // 4. ack verwerken, setState(acked_*_seq) — TODO
    // 5. store.pruneAcked(ackedSeq, retentionMs) — TODO
    throw new Error('not implemented');
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }
}

module.exports = { Syncer, DEFAULTS };
