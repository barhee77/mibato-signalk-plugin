// test/syncer.test.js — batch-push, ack-verwerking, prune, 401-flow.

const { test } = require('node:test');
const assert = require('node:assert');
const { Syncer } = require('../lib/syncer');
const pairing = require('../lib/pairing');

function fakeStore({ positions = [], instruments = [] } = {}) {
  const state = new Map();
  let pruned = null;
  return {
    positions,
    instruments,
    pruned,
    getState: (k) => (state.has(k) ? state.get(k) : null),
    setState: (k, v) => { state.set(k, v); },
    unsyncedSince({ posSeq = 0, instrSeq = 0, limit = 5000 }) {
      return {
        positions: this.positions.filter((p) => p.seq > posSeq).slice(0, limit),
        instruments: this.instruments.filter((i) => i.seq > instrSeq).slice(0, limit),
      };
    },
    pruneAcked(opts) {
      this.pruned = opts;
      return { positions: 0, instruments: 0 };
    },
  };
}

function fakeResponse(body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

test('Syncer.tick: zonder token doet niets (UNPAIRED)', async () => {
  const store = fakeStore();
  let calls = 0;
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => null,
    server: 'http://t',
    fetch: () => { calls++; return fakeResponse({}); },
  });
  await syncer.tick();
  assert.equal(calls, 0);
});

test('Syncer.tick: met token + geen unsynced data → geen POST', async () => {
  const store = fakeStore({ positions: [], instruments: [] });
  let calls = 0;
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt_token',
    server: 'http://t',
    fetch: () => { calls++; return fakeResponse({ acked_position_seq: 0, acked_instrument_seq: 0 }); },
  });
  await syncer.tick();
  assert.equal(calls, 0);
});

test('Syncer.tick: POST ingest met NDJSON-body, header met Bearer-token', async () => {
  const store = fakeStore({
    positions: [
      { seq: 1, ts_utc: 1000, lat: 52.1, lon: 4.5, sog_ms: 3.2, cog_rad: 1.5, hdg_rad: 1.4, src: 'GP' },
      { seq: 2, ts_utc: 2000, lat: 52.2, lon: 4.6, sog_ms: null, cog_rad: null, hdg_rad: null, src: 'GP' },
    ],
    instruments: [
      { seq: 1, window_start: 1000, window_len_ms: 60000, path: 'depth', v_min: 4, v_max: 5, v_avg: 4.5, v_last: 5, n: 2, src: 'SD' },
    ],
  });
  let captured;
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt_token',
    server: 'https://api.test',
    fetch: (url, init) => {
      captured = { url, init };
      return fakeResponse({ acked_position_seq: 2, acked_instrument_seq: 1 });
    },
  });
  await syncer.tick();
  assert.equal(captured.url, 'https://api.test/api/ingest');
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers.authorization, 'Bearer dt_token');
  assert.equal(captured.init.headers['content-type'], 'application/x-ndjson');
  const lines = captured.init.body.split('\n').filter(Boolean);
  assert.equal(lines.length, 3);
  const pos1 = JSON.parse(lines[0]);
  assert.equal(pos1.t, 'pos');
  assert.equal(pos1.seq, 1);
  assert.equal(pos1.lat, 52.1);
  assert.equal(pos1.src, 'GP');
  // Null-velden worden weggelaten
  const pos2 = JSON.parse(lines[1]);
  assert.ok(!('sog' in pos2));
  assert.ok(!('cog' in pos2));
  // Instrument-lijn
  const inst = JSON.parse(lines[2]);
  assert.equal(inst.t, 'inst');
  assert.equal(inst.path, 'depth');
  assert.equal(inst.avg, 4.5);
});

test('Syncer.tick: persisteert ack, roept pruneAcked aan', async () => {
  const store = fakeStore({
    positions: [{ seq: 1, ts_utc: 1, lat: 52, lon: 5 }],
    instruments: [],
  });
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt_token',
    server: 'http://t',
    fetch: () => fakeResponse({ acked_position_seq: 1, acked_instrument_seq: 0 }),
  });
  await syncer.tick();
  assert.equal(store.getState('acked_position_seq'), '1');
  assert.equal(store.getState('acked_instrument_seq'), '0');
  assert.ok(store.pruned, 'pruneAcked should be called');
  assert.equal(store.pruned.posSeq, 1);
});

test('Syncer.tick: respecteert eerder opgeslagen ack (geen dup)', async () => {
  const store = fakeStore({
    positions: [
      { seq: 1, ts_utc: 1, lat: 52, lon: 5 },
      { seq: 2, ts_utc: 2, lat: 52, lon: 5 },
      { seq: 3, ts_utc: 3, lat: 52, lon: 5 },
    ],
    instruments: [],
  });
  store.setState('acked_position_seq', '2');
  let captured;
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt_token',
    server: 'http://t',
    fetch: (_url, init) => { captured = init; return fakeResponse({ acked_position_seq: 3, acked_instrument_seq: 0 }); },
  });
  await syncer.tick();
  const lines = captured.body.split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).seq, 3);
});

test('Syncer.tick: 401 → triggert pairing.onAuthFailure', async () => {
  const store = fakeStore({
    positions: [{ seq: 1, ts_utc: 1, lat: 52, lon: 5 }],
    instruments: [],
  });
  store.setState('pair_state', pairing.STATE.PAIRED);
  store.setState('device_token', 'dt_token');
  store.setState('boat_id', 'uuid');
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt_token',
    server: 'http://t',
    fetch: () => fakeResponse({ error: 'unauthorized' }, 401),
  });
  await syncer.tick();
  assert.equal(store.getState('pair_state'), pairing.STATE.REPAIRING);
  assert.equal(store.getState('device_token'), '');
});

test('Syncer.tick: 5xx → state ongewijzigd, geen prune, geen ack-update', async () => {
  const store = fakeStore({
    positions: [{ seq: 1, ts_utc: 1, lat: 52, lon: 5 }],
    instruments: [],
  });
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt_token',
    server: 'http://t',
    fetch: () => fakeResponse({ error: 'server down' }, 503),
  });
  await syncer.tick();
  assert.equal(store.getState('acked_position_seq'), null);
  assert.equal(store.pruned, null);
});

test('Syncer.tick: ack mag niet regresseren bij batch zonder een van de typen', async () => {
  // Setup: pos al ackt tot 100. Plugin heeft alleen nieuwe instruments te sturen.
  // Server returnt acked_position_seq=0 (geen pos-rijen in batch). Plugin moet
  // 100 BEHOUDEN (niet terug naar 0).
  const store = fakeStore({
    positions: [], // niets nieuws onder posSeq=100
    instruments: [{ seq: 5, window_start: 1, window_len_ms: 60000, path: 'depth' }],
  });
  store.setState('acked_position_seq', '100');
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt',
    server: 'http://t',
    fetch: () => fakeResponse({ acked_position_seq: 0, acked_instrument_seq: 5 }),
  });
  await syncer.tick();
  assert.equal(store.getState('acked_position_seq'), '100', 'pos ack mag niet terug naar 0');
  assert.equal(store.getState('acked_instrument_seq'), '5');
});

test('Syncer.tick: config in ack-response wordt op runtimeConfig toegepast', async () => {
  const { RuntimeConfig } = require('../lib/runtime-config');
  const store = fakeStore({
    positions: [{ seq: 1, ts_utc: 1, lat: 52, lon: 5 }],
    instruments: [],
  });
  const rc = new RuntimeConfig(store);
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt',
    server: 'http://t',
    fetch: () => fakeResponse({
      acked_position_seq: 1,
      acked_instrument_seq: 0,
      config: { pushIntervalSec: 30, positionMinM: 10 },
    }),
    runtimeConfig: rc,
  });
  await syncer.tick();
  assert.equal(rc.values.pushIntervalSec, 30);
  assert.equal(rc.values.positionMinM, 10);
  // niet-vermelde velden blijven default
  assert.equal(rc.values.positionMinTurnDeg, 15);
});

test('Syncer.positionLine: nieuwe velden hdg_mag/stw worden opgenomen', () => {
  const { positionLine } = require('../lib/syncer');
  const line = positionLine({
    seq: 1, ts_utc: 1000, lat: 52, lon: 5,
    sog_ms: 3, cog_rad: 1.5, hdg_rad: 1.4, hdg_mag_rad: 1.45, stw_ms: 2.8, src: 'GP',
  });
  const o = JSON.parse(line);
  assert.equal(o.hdg_mag, 1.45);
  assert.equal(o.stw, 2.8);
});

test('Syncer.tick: netwerk-throw → vangt af, state ongewijzigd', async () => {
  const store = fakeStore({
    positions: [{ seq: 1, ts_utc: 1, lat: 52, lon: 5 }],
    instruments: [],
  });
  const syncer = new Syncer({
    app: { error: () => {}, debug: () => {} },
    store,
    getToken: () => 'dt_token',
    server: 'http://t',
    fetch: () => Promise.reject(new Error('ECONNREFUSED')),
  });
  await syncer.tick();
  assert.equal(store.getState('acked_position_seq'), null);
});
