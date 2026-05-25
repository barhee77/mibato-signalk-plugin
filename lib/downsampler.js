// lib/downsampler.js — opschonen + downsamplen (WP-detail §A.2)
//
// Pure logica, geen externe afhankelijkheden — daarom hier al uitgewerkt
// i.p.v. gestubd. Drempels zijn VOORSTEL-defaults; D4 (volume-meting op echte
// deltas) valideert ze vóór ze vastklikken.

const DEFAULTS = {
  // Positie change-based emit
  minDistanceM: 25,        // afstand-drempel
  minHeadingDeg: 15,       // koersverandering-drempel (cog of hdg)
  maxIntervalMs: 30000,    // tijd-drempel (altijd minstens elke 30s)
  // Instrument tumbling window
  windowMs: 60000,
  // Sanity-grenzen
  maxSogMs: 25,            // ~48 kn; daarboven = glitch → drop
};

function toRadDiffDeg(a, b) {
  // kleinste hoekverschil in graden tussen twee radialen
  let d = Math.abs(a - b) * (180 / Math.PI);
  if (d > 180) d = 360 - d;
  return d;
}

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// Saneren: retourneert true als de waarde behouden mag worden.
function isSanePosition(p, cfg = DEFAULTS) {
  if (p == null || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return false;
  if (p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon > 180) return false;
  if (p.sog_ms != null && (p.sog_ms < 0 || p.sog_ms > cfg.maxSogMs)) return false;
  return true;
}

// Change-based beslissing: moet deze positie weggeschreven worden?
function shouldEmitPosition(prev, next, cfg = DEFAULTS) {
  if (!prev) return true;
  if (next.ts_utc - prev.ts_utc >= cfg.maxIntervalMs) return true;
  if (haversineM(prev.lat, prev.lon, next.lat, next.lon) >= cfg.minDistanceM) return true;
  const a = next.cog_rad ?? next.hdg_rad;
  const b = prev.cog_rad ?? prev.hdg_rad;
  if (a != null && b != null && toRadDiffDeg(a, b) >= cfg.minHeadingDeg) return true;
  return false;
}

// Tumbling-window aggregator voor instrumentpaden (min/max/avg/last + n).
class WindowAggregator {
  constructor(windowMs = DEFAULTS.windowMs) {
    this.windowMs = windowMs;
    this.windows = new Map(); // path -> { window_start, min, max, sum, n, last, src }
  }

  // Voeg een ruwe waarde toe. Retourneert een afgesloten window-sample als het
  // venster rolt, anders null.
  add(path, value, tsUtc, src) {
    if (value == null || !Number.isFinite(value)) return null;
    const ws = Math.floor(tsUtc / this.windowMs) * this.windowMs;
    const cur = this.windows.get(path);
    let emitted = null;
    if (cur && cur.window_start !== ws) {
      emitted = this._close(path, cur);
      this.windows.delete(path);
    }
    const w = this.windows.get(path) || {
      window_start: ws, min: value, max: value, sum: 0, n: 0, last: value, src,
    };
    w.min = Math.min(w.min, value);
    w.max = Math.max(w.max, value);
    w.sum += value;
    w.n += 1;
    w.last = value;
    w.src = src;
    this.windows.set(path, w);
    return emitted;
  }

  _close(path, w) {
    return {
      window_start: w.window_start,
      window_len_ms: this.windowMs,
      path,
      v_min: w.min, v_max: w.max, v_avg: w.sum / w.n, v_last: w.last,
      n: w.n, src: w.src,
    };
  }

  // Sluit alle open vensters af (bv. bij stop()).
  flush() {
    const out = [];
    for (const [path, w] of this.windows) out.push(this._close(path, w));
    this.windows.clear();
    return out;
  }
}

module.exports = {
  DEFAULTS,
  isSanePosition,
  shouldEmitPosition,
  WindowAggregator,
  haversineM,
};
