// lib/runtime-config.js — centrale plek voor server-bepaalde cadens-instellingen.
//
// Vier velden die door de Mibato-server worden bepaald (per boot) en via de
// ingest-response naar de plugin gepushed worden. Plugin persisteert de laatste
// waarden in plugin_state zodat ze restart-bestendig zijn (en als de boot
// offline restart, gewoon doorgaat op de laatst-bekende config).

const DEFAULTS = {
  pushIntervalSec: 300,        // hoe vaak Syncer pusht
  positionMinM: 25,            // min verplaatsing voor positie-emit
  positionMinTurnDeg: 15,      // min koersverandering voor positie-emit
  instrumentWindowSec: 60,     // lengte van instrument-aggregatie-venster
};

const BOUNDS = {
  pushIntervalSec: [30, 3600],
  positionMinM: [1, 500],
  positionMinTurnDeg: [1, 90],
  instrumentWindowSec: [5, 600],
};

const STATE_KEY = 'runtime_config';

function isInBounds(k, v) {
  if (!Number.isFinite(v)) return false;
  const b = BOUNDS[k];
  if (!b) return false;
  return v >= b[0] && v <= b[1];
}

class RuntimeConfig {
  constructor(store) {
    this.store = store;
    this._values = { ...DEFAULTS };
    this._listeners = [];

    const raw = store.getState(STATE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        for (const k of Object.keys(DEFAULTS)) {
          if (isInBounds(k, parsed[k])) this._values[k] = parsed[k];
        }
      } catch (_) {
        // ongeldige JSON in state — defaults gebruiken
      }
    }
  }

  get values() { return this._values; }

  // Returns true als er daadwerkelijk iets veranderde (en dan ook notified).
  update(partial) {
    if (!partial || typeof partial !== 'object') return false;
    const next = { ...this._values };
    let changed = false;
    for (const k of Object.keys(DEFAULTS)) {
      const v = partial[k];
      if (v === undefined) continue;
      if (!isInBounds(k, v)) continue;
      if (v === this._values[k]) continue;
      next[k] = v;
      changed = true;
    }
    if (!changed) return false;
    this._values = next;
    this.store.setState(STATE_KEY, JSON.stringify(this._values));
    for (const l of this._listeners) {
      try { l(this._values); } catch (_) { /* listener-fout mag andere niet stoppen */ }
    }
    return true;
  }

  subscribe(listener) {
    this._listeners.push(listener);
    return () => { this._listeners = this._listeners.filter((l) => l !== listener); };
  }
}

module.exports = { RuntimeConfig, DEFAULTS, BOUNDS };
