// test/downsampler.test.js — node --test (geen extra deps)
// Runnen: `npm test`

const { test } = require('node:test');
const assert = require('node:assert');
const {
  isSanePosition, shouldEmitPosition, WindowAggregator, haversineM,
} = require('../lib/downsampler');

test('saneren: ongeldige lat/lon en glitch-SOG worden geweigerd', () => {
  assert.equal(isSanePosition({ lat: 52, lon: 5 }), true);
  assert.equal(isSanePosition({ lat: 999, lon: 5 }), false);
  assert.equal(isSanePosition({ lat: 52, lon: 5, sog_ms: 100 }), false); // glitch
  assert.equal(isSanePosition(null), false);
});

test('shouldEmitPosition: eerste sample wordt altijd geëmit', () => {
  assert.equal(shouldEmitPosition(null, { ts_utc: 0, lat: 52, lon: 5 }), true);
});

test('shouldEmitPosition: tijd-drempel (30s) forceert emit', () => {
  const prev = { ts_utc: 0, lat: 52, lon: 5 };
  const next = { ts_utc: 31000, lat: 52, lon: 5 };
  assert.equal(shouldEmitPosition(prev, next), true);
});

test('shouldEmitPosition: kleine beweging binnen drempels wordt onderdrukt', () => {
  const prev = { ts_utc: 0, lat: 52, lon: 5, cog_rad: 0 };
  // ~5 m noordwaarts, < 25 m, binnen 30s, geen koerswijziging
  const next = { ts_utc: 1000, lat: 52 + 5 / 111320, lon: 5, cog_rad: 0 };
  assert.equal(shouldEmitPosition(prev, next), false);
});

test('shouldEmitPosition: koersverandering > 15° forceert emit', () => {
  const prev = { ts_utc: 0, lat: 52, lon: 5, cog_rad: 0 };
  const next = { ts_utc: 1000, lat: 52, lon: 5, cog_rad: (20 * Math.PI) / 180 };
  assert.equal(shouldEmitPosition(prev, next), true);
});

test('WindowAggregator: sluit window af bij rollen en aggregeert correct', () => {
  const agg = new WindowAggregator(60000);
  assert.equal(agg.add('depth', 4.0, 1000), null);
  assert.equal(agg.add('depth', 5.0, 2000), null);
  const closed = agg.add('depth', 9.0, 61000); // nieuw window → vorige sluit
  assert.ok(closed);
  assert.equal(closed.v_min, 4.0);
  assert.equal(closed.v_max, 5.0);
  assert.equal(closed.v_avg, 4.5);
  assert.equal(closed.n, 2);
});

test('haversine: ~111 km per breedtegraad', () => {
  const d = haversineM(52, 5, 53, 5);
  assert.ok(Math.abs(d - 111195) < 500);
});
