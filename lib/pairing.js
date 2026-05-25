// lib/pairing.js — koppelcode-flow + token-lifecycle (WP-detail §B)
//
// State-machine: UNPAIRED → PAIRING → PAIRED → (REPAIRING) → PAIRED
// Volledig device-initiated: plugin vraagt code aan, pollt status, trekt token.
// Token wordt in plugin_state opgeslagen, scoped op één boat_id + alleen ingest.

const STATE = {
  UNPAIRED: 'UNPAIRED',
  PAIRING: 'PAIRING',
  PAIRED: 'PAIRED',
  REPAIRING: 'REPAIRING',
};

const ENDPOINTS = {
  start: 'https://api.mibato.app/pair/start',
  status: 'https://api.mibato.app/pair/status',
  // claim gebeurt vanuit de APP (user-authed), niet vanuit de plugin
};

function getState(store) {
  return store.getState('pair_state') || STATE.UNPAIRED;
}

function getToken(store) {
  return store.getState('device_token');
}

// Stap 1: code aanvragen, naar PAIRING (§B.2 POST /pair/start) — TODO
async function startPairing(_store) {
  // POST /pair/start { device_fingerprint } -> { pairing_code, poll_token, expires_at }
  // store.setState('pair_state', PAIRING); setState('pairing_code', ...); ...
  throw new Error('not implemented');
}

// Stap 3: status pollen tot 'claimed', token opslaan, naar PAIRED — TODO
async function pollStatus(_store) {
  // GET /pair/status?poll_token=... -> pending | claimed{device_token,boat_id,boat_name} | expired
  // expired → automatisch nieuwe code (ontzorg). claimed → setState(device_token...), PAIRED.
  throw new Error('not implemented');
}

// Door syncer aangeroepen bij 401/403: token wissen, naar REPAIRING (§B.3)
function onAuthFailure(store) {
  store.setState('device_token', '');
  store.setState('pair_state', STATE.REPAIRING);
}

module.exports = { STATE, ENDPOINTS, getState, getToken, startPairing, pollStatus, onAuthFailure };
