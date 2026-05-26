// test/pairing.test.js — pairing state-machine + runner.
// fetch wordt geïnjecteerd zodat we niets monkey-patchen op globalThis.

const { test } = require('node:test');
const assert = require('node:assert');
const {
  STATE,
  startPairing,
  pollStatus,
  onAuthFailure,
  PairingRunner,
  getState,
  getToken,
} = require('../lib/pairing');

function fakeStore() {
  const m = new Map();
  return {
    getState: (k) => (m.has(k) ? m.get(k) : null),
    setState: (k, v) => { m.set(k, v); },
    _map: m,
  };
}

function fakeResponse(body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

test('startPairing: success → PAIRING + code/poll_token/expires opgeslagen', async () => {
  const store = fakeStore();
  let captured;
  const fetchFn = (url, init) => {
    captured = { url, init };
    return fakeResponse({
      pairing_code: 'ABCD2345',
      poll_token: 'pt_hex',
      expires_at: '2026-05-25T13:00:00Z',
    });
  };
  const r = await startPairing(store, { server: 'http://test', fetch: fetchFn });
  assert.equal(r.code, 'ABCD2345');
  assert.equal(store.getState('pair_state'), STATE.PAIRING);
  assert.equal(store.getState('pairing_code'), 'ABCD2345');
  assert.equal(store.getState('poll_token'), 'pt_hex');
  assert.ok(captured.url.endsWith('/api/pair/start'));
  assert.equal(captured.init.method, 'POST');
  const sent = JSON.parse(captured.init.body);
  assert.ok(sent.device_fingerprint && sent.device_fingerprint.length >= 16);
});

test('startPairing: hergebruikt device_fingerprint over meerdere calls', async () => {
  const store = fakeStore();
  const fetchFn = () =>
    fakeResponse({ pairing_code: 'X', poll_token: 'p', expires_at: '2026-05-25T13:00:00Z' });
  await startPairing(store, { server: 'http://t', fetch: fetchFn });
  const fp1 = store.getState('device_fingerprint');
  await startPairing(store, { server: 'http://t', fetch: fetchFn });
  const fp2 = store.getState('device_fingerprint');
  assert.equal(fp1, fp2);
});

test('pollStatus: pending → state ongewijzigd', async () => {
  const store = fakeStore();
  store.setState('pair_state', STATE.PAIRING);
  store.setState('poll_token', 'pt');
  const fetchFn = () => fakeResponse({ status: 'pending' });
  const r = await pollStatus(store, { server: 'http://t', fetch: fetchFn });
  assert.equal(r.status, 'pending');
  assert.equal(store.getState('pair_state'), STATE.PAIRING);
});

test('pollStatus: claimed → PAIRED, token opgeslagen, code/poll_token gewist', async () => {
  const store = fakeStore();
  store.setState('pair_state', STATE.PAIRING);
  store.setState('poll_token', 'pt');
  store.setState('pairing_code', 'ABCD2345');
  const fetchFn = () =>
    fakeResponse({ status: 'claimed', device_token: 'dt_hex', boat_id: 'uuid-abc', boat_name: 'Tulipe' });
  const r = await pollStatus(store, { server: 'http://t', fetch: fetchFn });
  assert.equal(r.status, 'claimed');
  assert.equal(getState(store), STATE.PAIRED);
  assert.equal(getToken(store), 'dt_hex');
  assert.equal(store.getState('boat_name'), 'Tulipe');
  assert.equal(store.getState('boat_id'), 'uuid-abc');
  assert.equal(store.getState('pairing_code'), '');
  assert.equal(store.getState('poll_token'), '');
});

test('pollStatus: expired → triggert opnieuw startPairing met nieuwe code', async () => {
  const store = fakeStore();
  store.setState('pair_state', STATE.PAIRING);
  store.setState('poll_token', 'pt_old');
  const urls = [];
  const fetchFn = (url) => {
    urls.push(url);
    if (url.includes('/pair/status')) return fakeResponse({ status: 'expired' });
    if (url.includes('/pair/start'))
      return fakeResponse({ pairing_code: 'NEW12345', poll_token: 'pt_new', expires_at: '2026-05-25T14:00:00Z' });
    throw new Error('unexpected url: ' + url);
  };
  const r = await pollStatus(store, { server: 'http://t', fetch: fetchFn });
  assert.equal(r.status, 'restarted');
  assert.equal(store.getState('pairing_code'), 'NEW12345');
  assert.equal(store.getState('poll_token'), 'pt_new');
  assert.ok(urls.some((u) => u.includes('/pair/status')));
  assert.ok(urls.some((u) => u.includes('/pair/start')));
});

test('pollStatus: 404 op status (poll_token onbekend) → opnieuw startPairing', async () => {
  const store = fakeStore();
  store.setState('pair_state', STATE.PAIRING);
  store.setState('poll_token', 'pt_old');
  const fetchFn = (url) => {
    if (url.includes('/pair/status')) return fakeResponse({}, 404);
    return fakeResponse({ pairing_code: 'NEW12345', poll_token: 'pt_new', expires_at: '2026-05-25T14:00:00Z' });
  };
  const r = await pollStatus(store, { server: 'http://t', fetch: fetchFn });
  assert.equal(r.status, 'restarted');
  assert.equal(store.getState('pairing_code'), 'NEW12345');
});

test('onAuthFailure: REPAIRING + token gewist', () => {
  const store = fakeStore();
  store.setState('pair_state', STATE.PAIRED);
  store.setState('device_token', 'dt');
  store.setState('boat_id', 'uuid');
  onAuthFailure(store);
  assert.equal(getState(store), STATE.REPAIRING);
  assert.equal(getToken(store), null);
});

test('PairingRunner.start op UNPAIRED → roept startPairing', async () => {
  const store = fakeStore();
  const app = { setPluginStatus: () => {}, error: () => {}, debug: () => {} };
  let startCalls = 0;
  const fetchFn = (url) => {
    if (url.includes('/pair/start')) {
      startCalls++;
      return fakeResponse({ pairing_code: 'ABCD2345', poll_token: 'pt', expires_at: '2026-05-25T13:00:00Z' });
    }
    return fakeResponse({ status: 'pending' });
  };
  const runner = new PairingRunner({ app, store, server: 'http://t', fetch: fetchFn });
  await runner.start();
  runner.stop();
  assert.equal(startCalls, 1);
  assert.equal(getState(store), STATE.PAIRING);
  assert.equal(store.getState('pairing_code'), 'ABCD2345');
});

test('PairingRunner.start op PAIRED → geen netwerk-calls', async () => {
  const store = fakeStore();
  store.setState('pair_state', STATE.PAIRED);
  store.setState('boat_name', 'Tulipe');
  const app = { setPluginStatus: () => {}, error: () => {}, debug: () => {} };
  let calls = 0;
  const fetchFn = () => { calls++; return fakeResponse({}); };
  const runner = new PairingRunner({ app, store, server: 'http://t', fetch: fetchFn });
  await runner.start();
  runner.stop();
  assert.equal(calls, 0);
});

test('PairingRunner.start publiceert status naar app.setPluginStatus', async () => {
  const store = fakeStore();
  store.setState('pair_state', STATE.PAIRED);
  store.setState('boat_name', 'Tulipe');
  let status = null;
  const app = {
    setPluginStatus: (s) => { status = s; },
    error: () => {},
    debug: () => {},
  };
  const runner = new PairingRunner({ app, store, server: 'http://t', fetch: () => fakeResponse({}) });
  await runner.start();
  runner.stop();
  assert.ok(status && status.includes('Tulipe'), 'expected status to mention boat name, got: ' + status);
});
