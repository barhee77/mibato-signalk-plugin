// lib/recorder.js — abonneert op self-vessel paden, schoont op, schrijft samples
// (WP-detail §A.2, hoofd-WP §3.2)
//
// Subscription via app.streambundle.getSelfBus(path).onValue(...) — per
// kernpad een eigen handler. Self-vessel-only, geen context-filter nodig.

const {
  isSanePosition,
  shouldEmitPosition,
  WindowAggregator,
} = require('./downsampler');
const pairing = require('./pairing');

// Kernpaden die de plugin volgt (hoofd-WP §3.2).
const POSITION_PATHS = [
  'navigation.position',
  'navigation.speedOverGround',
  'navigation.courseOverGroundTrue',
  'navigation.headingTrue',
  'navigation.headingMagnetic',
  'navigation.speedThroughWater',
];
const INSTRUMENT_PATHS = [
  'environment.wind.angleApparent',
  'environment.wind.speedApparent',
  'environment.wind.angleTrueWater',
  'environment.wind.speedTrue',
  'environment.depth.belowTransducer',
  'environment.water.temperature',
  // propulsion.* configureerbaar
];

class Recorder {
  constructor({ app, store, options, runtimeConfig }) {
    this.app = app;
    this.store = store;
    this.options = options || {};
    this.runtimeConfig = runtimeConfig;
    this.agg = new WindowAggregator(this._windowMs());
    this.lastPosition = null;
    this._unsub = [];
    this._configUnsub = null;
  }

  _windowMs() {
    if (this.runtimeConfig) return this.runtimeConfig.values.instrumentWindowSec * 1000;
    return 60000;
  }

  _emitCfg() {
    if (this.runtimeConfig) {
      const v = this.runtimeConfig.values;
      return {
        minDistanceM: v.positionMinM,
        minHeadingDeg: v.positionMinTurnDeg,
        maxIntervalMs: 30000, // tijd-drempel staat (nog) niet in runtime-config
        maxSogMs: 25,
      };
    }
    return undefined; // downsampler valt terug op DEFAULTS
  }

  start() {
    if (!this.app || !this.app.streambundle || typeof this.app.streambundle.getSelfBus !== 'function') {
      this.app && this.app.error && this.app.error('Recorder: app.streambundle.getSelfBus ontbreekt — geen subscription bedraad.');
      return;
    }
    this._counters = { pos: 0, instr: 0 };
    for (const path of [...POSITION_PATHS, ...INSTRUMENT_PATHS]) {
      const bus = this.app.streambundle.getSelfBus(path);
      if (!bus || typeof bus.onValue !== 'function') continue;
      const unsub = bus.onValue((v) => {
        const ts = v && v.timestamp ? Date.parse(v.timestamp) : Date.now();
        try {
          this._handleValue(path, v && v.value, ts, v && v.$source);
        } catch (e) {
          this.app.error && this.app.error('Recorder._handleValue error op ' + path + ': ' + e.message);
        }
      });
      this._unsub.push(unsub);
    }
    if (this.runtimeConfig) {
      this._configUnsub = this.runtimeConfig.subscribe(() => this._onConfigChange());
    }
    this._statusTimer = setInterval(() => this._publishStatus(), 5000);
    this._publishStatus();
  }

  // Window-grootte kan runtime veranderen — flush huidige aggregator en maak nieuwe.
  _onConfigChange() {
    const newWindowMs = this._windowMs();
    if (newWindowMs === this.agg.windowMs) return;
    for (const closed of this.agg.flush()) {
      this.store.insertInstrument(closed);
      if (this._counters) this._counters.instr++;
    }
    this.agg = new WindowAggregator(newWindowMs);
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
        hdg_mag_rad: this._pos_hdg_mag,
        stw_ms: this._pos_stw,
        src,
      };
      if (!isSanePosition(next)) return;
      if (shouldEmitPosition(this.lastPosition, next, this._emitCfg())) {
        this.store.insertPosition(next);
        this.lastPosition = next;
        if (this._counters) this._counters.pos++;
      }
      return;
    }
    // Scalaire navigatievelden cachen zodat ze bij de volgende positie meegaan
    if (path === 'navigation.speedOverGround') { this._pos_sog = value; return; }
    if (path === 'navigation.courseOverGroundTrue') { this._pos_cog = value; return; }
    if (path === 'navigation.headingTrue') { this._pos_hdg = value; return; }
    if (path === 'navigation.headingMagnetic') { this._pos_hdg_mag = value; return; }
    if (path === 'navigation.speedThroughWater') { this._pos_stw = value; return; }

    // Instrumenten: window-aggregatie
    if (INSTRUMENT_PATHS.includes(path)) {
      const closed = this.agg.add(path, value, ts, src);
      if (closed) {
        this.store.insertInstrument(closed);
        if (this._counters) this._counters.instr++;
      }
    }
  }

  _publishStatus() {
    if (!this.app || !this.app.setPluginStatus || !this._counters) return;
    // Wacht met overschrijven van de pairing-status tot we daadwerkelijk gekoppeld zijn.
    // Voor PAIRED nemen we de status-slot over zodat de gebruiker bootnaam + counters ziet.
    if (pairing.getState(this.store) !== pairing.STATE.PAIRED) return;
    const boat = pairing.getBoatName(this.store);
    this.app.setPluginStatus(
      'Gekoppeld aan ' + (boat || '<onbekend>') +
      ' — posities: ' + this._counters.pos +
      ', instrument-windows: ' + this._counters.instr
    );
  }

  stop() {
    if (this._statusTimer) { clearInterval(this._statusTimer); this._statusTimer = null; }
    if (this._configUnsub) { this._configUnsub(); this._configUnsub = null; }
    for (const closed of this.agg.flush()) {
      this.store.insertInstrument(closed);
      if (this._counters) this._counters.instr++;
    }
    this._unsub.forEach((f) => { try { f(); } catch (_) {} });
    this._unsub = [];
  }
}

module.exports = { Recorder, POSITION_PATHS, INSTRUMENT_PATHS };
