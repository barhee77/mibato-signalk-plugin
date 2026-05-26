// test/runtime-config.test.js — runtime-config: defaults, update, persist, subscribe.

const { test } = require('node:test');
const assert = require('node:assert');
const { RuntimeConfig, DEFAULTS } = require('../lib/runtime-config');

function fakeStore() {
  const m = new Map();
  return {
    getState: (k) => (m.has(k) ? m.get(k) : null),
    setState: (k, v) => { m.set(k, v); },
    _map: m,
  };
}

test('RuntimeConfig: defaults op verse store', () => {
  const rc = new RuntimeConfig(fakeStore());
  assert.deepEqual(rc.values, DEFAULTS);
});

test('RuntimeConfig: update partial overschrijft alleen meegegeven velden', () => {
  const rc = new RuntimeConfig(fakeStore());
  const changed = rc.update({ pushIntervalSec: 30 });
  assert.equal(changed, true);
  assert.equal(rc.values.pushIntervalSec, 30);
  assert.equal(rc.values.positionMinM, DEFAULTS.positionMinM);
});

test('RuntimeConfig: update met identieke waarde geeft false (geen notify)', () => {
  const rc = new RuntimeConfig(fakeStore());
  let notified = 0;
  rc.subscribe(() => notified++);
  const c1 = rc.update({ pushIntervalSec: DEFAULTS.pushIntervalSec });
  assert.equal(c1, false);
  assert.equal(notified, 0);
});

test('RuntimeConfig: weigert niet-finite of buiten range', () => {
  const rc = new RuntimeConfig(fakeStore());
  rc.update({ pushIntervalSec: 'fast' });
  rc.update({ positionMinM: -10 });
  rc.update({ instrumentWindowSec: 0 });
  rc.update({ positionMinTurnDeg: 200 });
  assert.deepEqual(rc.values, DEFAULTS);
});

test('RuntimeConfig: persisteert in plugin_state, herleest bij nieuwe instantie', () => {
  const store = fakeStore();
  const rc1 = new RuntimeConfig(store);
  rc1.update({ pushIntervalSec: 30, instrumentWindowSec: 10 });
  const rc2 = new RuntimeConfig(store);
  assert.equal(rc2.values.pushIntervalSec, 30);
  assert.equal(rc2.values.instrumentWindowSec, 10);
});

test('RuntimeConfig: subscribe notify met nieuwe values; unsubscribe werkt', () => {
  const rc = new RuntimeConfig(fakeStore());
  let last = null;
  const unsub = rc.subscribe((v) => { last = v; });
  rc.update({ positionMinM: 10 });
  assert.equal(last.positionMinM, 10);
  unsub();
  rc.update({ positionMinM: 5 });
  assert.equal(last.positionMinM, 10); // niet meer ge-update
});
