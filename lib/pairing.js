// lib/pairing.js — koppelcode-flow + token-lifecycle (WP-detail §B)
//
// State-machine: UNPAIRED → PAIRING → PAIRED → (REPAIRING) → PAIRED
// Volledig device-initiated. Endpoint-server is configureerbaar via opts.server
// (plugin-config-veld), default https://beta.mibato.app voor de beta-omgeving.

const crypto = require('node:crypto');
const os = require('node:os');

const STATE = {
  UNPAIRED: 'UNPAIRED',
  PAIRING: 'PAIRING',
  PAIRED: 'PAIRED',
  REPAIRING: 'REPAIRING',
};

const DEFAULT_SERVER = 'https://beta.mibato.app';

// --- state-readers -------------------------------------------------------

function getState(store) { return store.getState('pair_state') || STATE.UNPAIRED; }
function getToken(store) { return store.getState('device_token') || null; }
function getBoatId(store) { return store.getState('boat_id') || null; }
function getBoatName(store) { return store.getState('boat_name') || null; }
function getPairingCode(store) { return store.getState('pairing_code') || null; }

function getOrCreateFingerprint(store) {
  let fp = store.getState('device_fingerprint');
  if (!fp) {
    fp = crypto
      .createHash('sha256')
      .update(os.hostname() + ':' + crypto.randomBytes(16).toString('hex'))
      .digest('hex')
      .slice(0, 32);
    store.setState('device_fingerprint', fp);
  }
  return fp;
}

function resolveFetch(opts) {
  if (opts && typeof opts.fetch === 'function') return opts.fetch;
  if (typeof globalThis.fetch === 'function') return globalThis.fetch;
  throw new Error('no fetch implementation available (Node 18+ required, or pass opts.fetch)');
}

function resolveServer(opts) {
  return (opts && opts.server) || DEFAULT_SERVER;
}

// --- network ops ---------------------------------------------------------

async function startPairing(store, opts) {
  const fetchFn = resolveFetch(opts);
  const server = resolveServer(opts);
  const fp = getOrCreateFingerprint(store);
  const res = await fetchFn(server + '/api/pair/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ device_fingerprint: fp }),
  });
  if (!res.ok) throw new Error('pair/start HTTP ' + res.status);
  const body = await res.json();
  store.setState('pair_state', STATE.PAIRING);
  store.setState('pairing_code', body.pairing_code || '');
  store.setState('poll_token', body.poll_token || '');
  store.setState('code_expires_at', body.expires_at ? String(Date.parse(body.expires_at)) : '');
  return { code: body.pairing_code, expires_at: body.expires_at };
}

async function pollStatus(store, opts) {
  const fetchFn = resolveFetch(opts);
  const server = resolveServer(opts);
  const pollToken = store.getState('poll_token');
  if (!pollToken) {
    // Geen poll_token bekend — eerst opnieuw starten
    await startPairing(store, opts);
    return { status: 'restarted' };
  }
  const url = server + '/api/pair/status?poll_token=' + encodeURIComponent(pollToken);
  const res = await fetchFn(url);
  if (res.status === 404 || res.status === 410) {
    // poll_token onbekend of al geconsumeerd → opnieuw starten
    await startPairing(store, opts);
    return { status: 'restarted' };
  }
  if (!res.ok) throw new Error('pair/status HTTP ' + res.status);
  const body = await res.json();
  if (body.status === 'pending') return { status: 'pending' };
  if (body.status === 'expired') {
    await startPairing(store, opts);
    return { status: 'restarted' };
  }
  if (body.status === 'claimed') {
    store.setState('device_token', body.device_token || '');
    store.setState('boat_id', body.boat_id || '');
    store.setState('boat_name', body.boat_name || '');
    store.setState('pair_state', STATE.PAIRED);
    // Secret-hygiëne: korte-leef tokens wissen zodra niet meer nodig
    store.setState('pairing_code', '');
    store.setState('poll_token', '');
    store.setState('code_expires_at', '');
    return { status: 'claimed', boat_name: body.boat_name };
  }
  return { status: 'unknown', body };
}

function onAuthFailure(store) {
  store.setState('device_token', '');
  store.setState('boat_id', '');
  store.setState('boat_name', '');
  store.setState('pair_state', STATE.REPAIRING);
}

function unpair(store) {
  store.setState('device_token', '');
  store.setState('boat_id', '');
  store.setState('boat_name', '');
  store.setState('pairing_code', '');
  store.setState('poll_token', '');
  store.setState('code_expires_at', '');
  store.setState('pair_state', STATE.UNPAIRED);
}

// --- runner --------------------------------------------------------------

const POLL_INTERVAL_MS = 3000;
const MAX_BACKOFF_MS = 30000;

class PairingRunner {
  constructor({ app, store, server, fetch }) {
    this.app = app;
    this.store = store;
    this.opts = { server: server || DEFAULT_SERVER, fetch };
    this._timer = null;
    this._backoffMs = POLL_INTERVAL_MS;
    this._stopped = false;
  }

  async start() {
    this._stopped = false;
    const state = getState(this.store);
    if (state === STATE.UNPAIRED || state === STATE.REPAIRING) {
      await this._startPair();
    } else if (state === STATE.PAIRING) {
      this._publishStatus();
      this._schedulePoll();
    } else {
      // PAIRED
      this._publishStatus();
    }
  }

  async _startPair() {
    try {
      await startPairing(this.store, this.opts);
      this._backoffMs = POLL_INTERVAL_MS;
      this._publishStatus();
      this._schedulePoll();
    } catch (e) {
      this.app && this.app.error && this.app.error('mibato pair/start failed: ' + e.message);
      this._backoffMs = Math.min(this._backoffMs * 2, MAX_BACKOFF_MS);
      this._publishStatus();
      this._schedulePoll();
    }
  }

  _schedulePoll() {
    if (this._stopped) return;
    if (this._timer) { clearTimeout(this._timer); }
    this._timer = setTimeout(() => this._tick(), this._backoffMs);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  async _tick() {
    if (this._stopped) return;
    const state = getState(this.store);
    if (state === STATE.PAIRED) {
      this._publishStatus();
      return;
    }
    if (state === STATE.UNPAIRED) {
      return this._startPair();
    }
    try {
      const r = await pollStatus(this.store, this.opts);
      this._backoffMs = POLL_INTERVAL_MS;
      this._publishStatus();
      if (r.status === 'claimed') return; // done, geen verdere polls
    } catch (e) {
      this.app && this.app.error && this.app.error('mibato pair/status failed: ' + e.message);
      this._backoffMs = Math.min(this._backoffMs * 2, MAX_BACKOFF_MS);
    }
    if (!this._stopped) this._schedulePoll();
  }

  _publishStatus() {
    if (!this.app || typeof this.app.setPluginStatus !== 'function') return;
    const state = getState(this.store);
    if (state === STATE.UNPAIRED) {
      this.app.setPluginStatus('Niet gekoppeld — koppelcode wordt aangevraagd');
    } else if (state === STATE.PAIRING) {
      const code = getPairingCode(this.store);
      this.app.setPluginStatus('Wacht op koppeling — code: MIB-' + (code || '????'));
    } else if (state === STATE.REPAIRING) {
      const code = getPairingCode(this.store);
      this.app.setPluginStatus('Opnieuw koppelen vereist — code: MIB-' + (code || '????'));
    } else if (state === STATE.PAIRED) {
      const boat = getBoatName(this.store);
      this.app.setPluginStatus('Gekoppeld aan: ' + (boat || '<onbekend>'));
    }
  }

  stop() {
    this._stopped = true;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
  }
}

module.exports = {
  STATE,
  DEFAULT_SERVER,
  getState,
  getToken,
  getBoatId,
  getBoatName,
  getPairingCode,
  startPairing,
  pollStatus,
  onAuthFailure,
  unpair,
  PairingRunner,
};
