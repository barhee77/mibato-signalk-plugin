// test/recorder.test.js — verifieert dat Recorder.start() de juiste paden
// abonneert op een streambundle-achtige API en dat values doorlopen naar
// store.insertPosition / insertInstrument.

const { test } = require('node:test');
const assert = require('node:assert');
const { Recorder, POSITION_PATHS, INSTRUMENT_PATHS } = require('../lib/recorder');

class FakeBus {
  constructor() { this._handlers = []; }
  onValue(fn) { this._handlers.push(fn); return () => { this._handlers = this._handlers.filter(h => h !== fn); }; }
  push(v) { for (const h of this._handlers) h(v); }
}

function fakeApp() {
  const buses = new Map();
  return {
    debug: () => {},
    error: () => {},
    setPluginStatus: () => {},
    streambundle: {
      getSelfBus(p) {
        if (!buses.has(p)) buses.set(p, new FakeBus());
        return buses.get(p);
      },
    },
    _buses: buses,
  };
}

function fakeStore() {
  const state = new Map();
  return {
    positions: [],
    instruments: [],
    insertPosition(s) { this.positions.push(s); },
    insertInstrument(s) { this.instruments.push(s); },
    getState(k) { return state.has(k) ? state.get(k) : null; },
    setState(k, v) { state.set(k, v); },
  };
}

test('Recorder.start: abonneert op alle kernpaden', () => {
  const app = fakeApp();
  const store = fakeStore();
  const r = new Recorder({ app, store });
  r.start();
  for (const p of [...POSITION_PATHS, ...INSTRUMENT_PATHS]) {
    assert.ok(app._buses.has(p), `geen subscription op ${p}`);
    assert.equal(app._buses.get(p)._handlers.length, 1, `${p}: precies 1 handler verwacht`);
  }
  r.stop();
});

test('Recorder: positie-event uit de bus belandt in de store', () => {
  const app = fakeApp();
  const store = fakeStore();
  const r = new Recorder({ app, store });
  r.start();

  app._buses.get('navigation.speedOverGround').push({ value: 4.0, timestamp: '2024-01-01T00:00:00Z', $source: 'gps1' });
  app._buses.get('navigation.courseOverGroundTrue').push({ value: 1.0, timestamp: '2024-01-01T00:00:00Z', $source: 'gps1' });
  app._buses.get('navigation.position').push({
    value: { latitude: 52.1, longitude: 4.5 },
    timestamp: '2024-01-01T00:00:00Z',
    $source: 'gps1',
  });

  assert.equal(store.positions.length, 1);
  assert.equal(store.positions[0].lat, 52.1);
  assert.equal(store.positions[0].sog_ms, 4.0);
  r.stop();
});

test('Recorder: instrument-events aggregeren en sluiten af na windowroll', () => {
  const app = fakeApp();
  const store = fakeStore();
  const r = new Recorder({ app, store });
  r.start();
  const bus = app._buses.get('environment.depth.belowTransducer');
  bus.push({ value: 4.0, timestamp: new Date(1000).toISOString(), $source: 'd1' });
  bus.push({ value: 5.0, timestamp: new Date(2000).toISOString(), $source: 'd1' });
  // Forceer windowroll (default 60s window) door een sample > 60s later te pushen.
  bus.push({ value: 6.0, timestamp: new Date(70000).toISOString(), $source: 'd1' });
  assert.equal(store.instruments.length, 1);
  assert.equal(store.instruments[0].v_min, 4.0);
  assert.equal(store.instruments[0].v_max, 5.0);
  r.stop();
});

test('Recorder.stop: roept unsubscribe-functies aan', () => {
  const app = fakeApp();
  const r = new Recorder({ app, store: fakeStore() });
  r.start();
  const before = app._buses.get('navigation.position')._handlers.length;
  r.stop();
  const after = app._buses.get('navigation.position')._handlers.length;
  assert.equal(before, 1);
  assert.equal(after, 0);
});
