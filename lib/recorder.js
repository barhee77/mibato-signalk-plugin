// lib/recorder.js — abonneert op self-vessel paden, schoont op, schrijft samples
// (WP-detail §A.2, hoofd-WP §3.2)
//
// LET OP (D2): de subscription-API hieronder is een SCHETS. Bevestig de exacte
// SignalK-server API (subscriptionmanager.subscribe / streambundle) tegen de
// huidige docs vóór implementatie.

const {
  isSanePosition,
  shouldEmitPosition,
  WindowAggregator,
} = require('./downsampler');

// Kernpaden die de plugin volgt (hoofd-WP §3.2).
const POSITION_PATHS = [
  'navigation.position',
  'navigation.speedOverGround',
  'navigation.courseOverGroundTrue',
  'navigation.headingTrue',
];
const INSTRUMENT_PATHS = [
  'environment.wind.angleApparent',
  'environment.wind.speedApparent',
  'environment.wind.angleTrueWater',
  'environment.wind.speedTrue',
  'environment.depth.belowTransducer',
  // propulsion.* configureerbaar
];

class Recorder {
  constructor({ app, store, options }) {
    this.app = app;
    this.store = store;
    this.options = options || {};
    this.agg = new WindowAggregator();
    this.lastPosition = null;
    this._unsub = [];
  }

  start() {
    // TODO(D2): vervang door de echte subscription. Schets:
    //
    // const subscription = {
    //   context: 'vessels.self',
    //   subscribe: [...POSITION_PATHS, ...INSTRUMENT_PATHS].map(p => ({ path: p })),
    // };
    // this.app.subscriptionmanager.subscribe(
    //   subscription,
    //   this._unsub,
    //   (err) => this.app.error(err),
    //   (delta) => this.onDelta(delta),
    // );
    this.app && this.app.debug && this.app.debug('Recorder.start (subscription nog te bedraden, D2)');
  }

  // Verwerkt één SignalK-delta. Vorm van delta: { updates: [{ values: [{ path, value }], $source, timestamp }] }
  onDelta(delta) {
    if (!delta || !delta.updates) return;
    for (const u of delta.updates) {
      const ts = u.timestamp ? Date.parse(u.timestamp) : Date.now();
      const src = u.$source || u.source;
      for (const { path, value } of u.values || []) {
        this._handleValue(path, value, ts, src);
      }
    }
  }

  _handleValue(path, value, ts, src) {
    if (path === 'navigation.position') {
      // value = { latitude, longitude }
      const next = {
        ts_utc: ts,
        lat: value && value.latitude,
        lon: value && value.longitude,
        sog_ms: this._pos_sog,
        cog_rad: this._pos_cog,
        hdg_rad: this._pos_hdg,
        src,
      };
      if (!isSanePosition(next)) return;
      if (shouldEmitPosition(this.lastPosition, next)) {
        this.store.insertPosition(next);
        this.lastPosition = next;
      }
      return;
    }
    // Scalaire navigatievelden cachen zodat ze bij de volgende positie meegaan
    if (path === 'navigation.speedOverGround') { this._pos_sog = value; return; }
    if (path === 'navigation.courseOverGroundTrue') { this._pos_cog = value; return; }
    if (path === 'navigation.headingTrue') { this._pos_hdg = value; return; }

    // Instrumenten: window-aggregatie
    if (INSTRUMENT_PATHS.includes(path)) {
      const closed = this.agg.add(path, value, ts, src);
      if (closed) this.store.insertInstrument(closed);
    }
  }

  stop() {
    for (const closed of this.agg.flush()) this.store.insertInstrument(closed);
    this._unsub.forEach((f) => { try { f(); } catch (_) {} });
    this._unsub = [];
  }
}

module.exports = { Recorder, POSITION_PATHS, INSTRUMENT_PATHS };
