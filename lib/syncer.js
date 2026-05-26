// lib/syncer.js — device-initiated batch-push naar Mibato (WP-detail §A.3)
//
// Idempotent (per-seq) + resumable (high-water ack). Geen inbound; de plugin
// initieert alles. Bij 401/403 → token wissen via pairing.onAuthFailure.
//
// V1 stuurt NDJSON zonder gzip — eenvoud boven minimale overhead. Volume is
// laag dankzij A.2-downsample; gzip kan later toegevoegd als nodig.
//
// Cadens komt uit RuntimeConfig (server-bepaald). Server kan in de ingest-
// response een `config`-blok meesturen dat de plugin direct toepast (piggyback).

const pairing = require('./pairing');

const STATIC_DEFAULTS = {
  server: pairing.DEFAULT_SERVER,
  maxBatchRows: 5000,                              // max samples per type per push
  retentionMs: 14 * 24 * 60 * 60 * 1000,           // §A.4 — 14 dagen lokale cache
  pushIntervalMsFallback: 5 * 60 * 1000,           // gebruikt als runtimeConfig ontbreekt
};

const INGEST_PATH = '/api/ingest';

function omitNullish(obj) {
  const out = {};
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}

function positionLine(row) {
  return JSON.stringify(omitNullish({
    t: 'pos',
    seq: row.seq,
    ts: row.ts_utc,
    lat: row.lat,
    lon: row.lon,
    sog: row.sog_ms,
    cog: row.cog_rad,
    hdg: row.hdg_rad,
    hdg_mag: row.hdg_mag_rad,
    stw: row.stw_ms,
    src: row.src,
  }));
}

function instrumentLine(row) {
  return JSON.stringify(omitNullish({
    t: 'inst',
    seq: row.seq,
    ws: row.window_start,
    wl: row.window_len_ms,
    path: row.path,
    min: row.v_min,
    max: row.v_max,
    avg: row.v_avg,
    last: row.v_last,
    n: row.n,
    src: row.src,
  }));
}

function buildBody(positions, instruments) {
  const lines = [];
  for (const p of positions) lines.push(positionLine(p));
  for (const i of instruments) lines.push(instrumentLine(i));
  return lines.join('\n');
}

class Syncer {
  constructor({ app, store, getToken, server, cfg, fetch, runtimeConfig } = {}) {
    this.app = app;
    this.store = store;
    this.getToken = getToken;
    this.server = server || STATIC_DEFAULTS.server;
    this.cfg = { ...STATIC_DEFAULTS, ...(cfg || {}) };
    this.runtimeConfig = runtimeConfig;
    this._fetch = fetch || ((u, i) => globalThis.fetch(u, i));
    this._timer = null;
    this._configUnsub = null;
  }

  _pushIntervalMs() {
    if (this.runtimeConfig) return this.runtimeConfig.values.pushIntervalSec * 1000;
    return this.cfg.pushIntervalMsFallback;
  }

  start() {
    if (this._timer) clearInterval(this._timer);
    this._scheduleTick();
    if (this.runtimeConfig) {
      this._configUnsub = this.runtimeConfig.subscribe(() => this._reschedule());
    }
  }

  _scheduleTick() {
    this._timer = setInterval(
      () => this.tick().catch((e) => this._error('tick error: ' + e.message)),
      this._pushIntervalMs(),
    );
    if (this._timer && typeof this._timer.unref === 'function') this._timer.unref();
  }

  _reschedule() {
    if (this._timer) clearInterval(this._timer);
    this._scheduleTick();
  }

  stop() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._configUnsub) { this._configUnsub(); this._configUnsub = null; }
  }

  async tick() {
    const token = this.getToken && this.getToken();
    if (!token) return; // UNPAIRED / REPAIRING — niets doen

    const posSeq = parseInt(this.store.getState('acked_position_seq') || '0', 10);
    const instrSeq = parseInt(this.store.getState('acked_instrument_seq') || '0', 10);

    const { positions, instruments } = this.store.unsyncedSince({
      posSeq, instrSeq, limit: this.cfg.maxBatchRows,
    });
    if (positions.length === 0 && instruments.length === 0) return;

    const body = buildBody(positions, instruments);
    let res;
    try {
      res = await this._fetch(this.server + INGEST_PATH, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/x-ndjson',
        },
        body,
      });
    } catch (e) {
      this._error('ingest POST failed: ' + e.message);
      return;
    }

    if (res.status === 401 || res.status === 403) {
      this._error('ingest unauthorized (status ' + res.status + ') → REPAIRING');
      pairing.onAuthFailure(this.store);
      return;
    }
    if (!res.ok) {
      this._error('ingest HTTP ' + res.status);
      return;
    }

    let ack;
    try {
      ack = await res.json();
    } catch (e) {
      this._error('ingest response not JSON: ' + e.message);
      return;
    }

    // Ack mag NOOIT regresseren: server returnt max-in-deze-batch, dus bij
    // een batch zonder posities returnt 'ie 0 voor acked_position_seq. Plugin
    // moet z'n eigen high-water vasthouden in dat geval.
    const ackPos = Number.isFinite(ack.acked_position_seq) ? ack.acked_position_seq : 0;
    const ackInstr = Number.isFinite(ack.acked_instrument_seq) ? ack.acked_instrument_seq : 0;
    const newPosAck = Math.max(posSeq, ackPos);
    const newInstrAck = Math.max(instrSeq, ackInstr);

    this.store.setState('acked_position_seq', String(newPosAck));
    this.store.setState('acked_instrument_seq', String(newInstrAck));

    // Piggyback: server kan een verse config meesturen. RuntimeConfig.update
    // valideert + persisteert + notify't subscribers (recorder/syncer reschedule).
    if (ack.config && this.runtimeConfig) {
      this.runtimeConfig.update(ack.config);
    }

    try {
      this.store.pruneAcked({
        posSeq: newPosAck,
        instrSeq: newInstrAck,
        retentionMs: this.cfg.retentionMs,
      });
    } catch (e) {
      this._error('pruneAcked failed: ' + e.message);
    }
  }

  _error(msg) {
    if (this.app && this.app.error) this.app.error('mibato sync: ' + msg);
  }
}

module.exports = { Syncer, STATIC_DEFAULTS, INGEST_PATH, buildBody, positionLine, instrumentLine };
