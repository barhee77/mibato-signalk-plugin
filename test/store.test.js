// test/store.test.js — round-trip op insertPosition / insertInstrument.
// In-memory SQLite zou ideaal zijn, maar openStore() opent een file. We
// gebruiken een tijdelijke dir per test.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStore } = require('../lib/store');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mibato-store-'));
}

test('insertPosition: rond-trip met verplichte velden', () => {
  const dir = tmpDir();
  const store = openStore(dir);
  store.insertPosition({
    ts_utc: 1700000000000,
    lat: 52.1,
    lon: 4.5,
    sog_ms: 3.2,
    cog_rad: 1.5,
    hdg_rad: 1.4,
    src: 'GP',
  });
  const rows = store.db.prepare('SELECT * FROM position_sample').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lat, 52.1);
  assert.equal(rows[0].src, 'GP');
  assert.ok(rows[0].seq >= 1);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('insertPosition: optionele velden mogen null/undefined zijn', () => {
  const dir = tmpDir();
  const store = openStore(dir);
  store.insertPosition({ ts_utc: 1, lat: 52, lon: 5 });
  const row = store.db.prepare('SELECT * FROM position_sample').get();
  assert.equal(row.sog_ms, null);
  assert.equal(row.cog_rad, null);
  assert.equal(row.hdg_rad, null);
  assert.equal(row.hdg_mag_rad, null);
  assert.equal(row.stw_ms, null);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('insertPosition: bewaart hdg_mag_rad + stw_ms', () => {
  const dir = tmpDir();
  const store = openStore(dir);
  store.insertPosition({ ts_utc: 1, lat: 52, lon: 5, hdg_mag_rad: 1.23, stw_ms: 2.5 });
  const row = store.db.prepare('SELECT hdg_mag_rad, stw_ms FROM position_sample').get();
  assert.equal(row.hdg_mag_rad, 1.23);
  assert.equal(row.stw_ms, 2.5);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('unsyncedSince: geeft rijen met seq > acked, gecapt op limit, gesorteerd op seq', () => {
  const dir = tmpDir();
  const store = openStore(dir);
  for (let i = 0; i < 5; i++) {
    store.insertPosition({ ts_utc: 1000 + i, lat: 52, lon: 5, sog_ms: i });
  }
  for (let i = 0; i < 3; i++) {
    store.insertInstrument({
      window_start: 1000 + i * 60000, window_len_ms: 60000,
      path: 'depth', v_min: i, v_max: i, v_avg: i, v_last: i, n: 1,
    });
  }
  const all = store.unsyncedSince({ posSeq: 0, instrSeq: 0, limit: 100 });
  assert.equal(all.positions.length, 5);
  assert.equal(all.instruments.length, 3);
  assert.equal(all.positions[0].seq, 1);
  assert.equal(all.positions[4].seq, 5);

  const partial = store.unsyncedSince({ posSeq: 2, instrSeq: 1, limit: 100 });
  assert.equal(partial.positions.length, 3);
  assert.equal(partial.positions[0].seq, 3);
  assert.equal(partial.instruments.length, 2);

  const capped = store.unsyncedSince({ posSeq: 0, instrSeq: 0, limit: 2 });
  assert.equal(capped.positions.length, 2);
  assert.equal(capped.instruments.length, 2);

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pruneAcked: verwijdert acked rijen ouder dan retentie, behoudt recente acked én alles boven ack', () => {
  const dir = tmpDir();
  const store = openStore(dir);
  const now = Date.now();
  // 3 oude (>14 dagen), 2 recente — allemaal acked
  for (let i = 0; i < 3; i++) {
    store.insertPosition({ ts_utc: now - 30 * 24 * 3600 * 1000, lat: 52, lon: 5 });
  }
  for (let i = 0; i < 2; i++) {
    store.insertPosition({ ts_utc: now - 1 * 24 * 3600 * 1000, lat: 52, lon: 5 });
  }
  // 1 niet-acked
  store.insertPosition({ ts_utc: now - 30 * 24 * 3600 * 1000, lat: 52, lon: 5 });

  const beforeCount = store.db.prepare('SELECT count(*) c FROM position_sample').get().c;
  assert.equal(beforeCount, 6);

  store.pruneAcked({ posSeq: 5, instrSeq: 0, retentionMs: 14 * 24 * 3600 * 1000 });

  const rows = store.db.prepare('SELECT seq, ts_utc FROM position_sample ORDER BY seq').all();
  assert.equal(rows.length, 3); // 3 oude+acked weg; 2 recente blijven; 1 niet-acked blijft
  // seq 6 (niet-acked) moet er bij zijn
  assert.ok(rows.some(r => r.seq === 6));
  // seq 1,2,3 (oud+acked) moeten weg
  assert.ok(!rows.some(r => r.seq <= 3));

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('insertInstrument: schrijft window-aggregaat weg', () => {
  const dir = tmpDir();
  const store = openStore(dir);
  store.insertInstrument({
    window_start: 1000,
    window_len_ms: 60000,
    path: 'environment.depth.belowTransducer',
    v_min: 4.0,
    v_max: 5.0,
    v_avg: 4.5,
    v_last: 5.0,
    n: 2,
    src: 'depth1',
  });
  const row = store.db.prepare('SELECT * FROM instrument_sample').get();
  assert.equal(row.path, 'environment.depth.belowTransducer');
  assert.equal(row.n, 2);
  assert.equal(row.v_avg, 4.5);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
