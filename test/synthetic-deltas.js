// test/synthetic-deltas.js — synthetische "zeildag" datagenerator (WP-detail §C.3)
//
// Spiegel van `make synthetic-test` uit chartforge: een gescript scenario
// (vertrek → rak → serie overstagen → ankeren) zodat de downsample-logica,
// windowing en straks de volledige recorder→store→sync-loop te valideren zijn
// ZONDER echte boot. Genereert ruwe waarde-events; de recorder/downsampler
// beslist wat er uiteindelijk weggeschreven wordt.

// Eenvoudige great-circle-stap (genoeg voor synthetische data).
function step(lat, lon, bearingRad, meters) {
  const R = 6371000;
  const dr = meters / R;
  const lat1 = (lat * Math.PI) / 180;
  const lon1 = (lon * Math.PI) / 180;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(dr) + Math.cos(lat1) * Math.sin(dr) * Math.cos(bearingRad)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearingRad) * Math.sin(dr) * Math.cos(lat1),
      Math.cos(dr) - Math.sin(lat1) * Math.sin(lat2)
    );
  return [(lat2 * 180) / Math.PI, (lon2 * 180) / Math.PI];
}

// Levert een array ruwe events: { path, value, ts, src }
// op ~1 Hz, voor een scenario van `legs` segmenten.
function* sailingDay({ startTs = Date.UTC(2026, 5, 1, 8, 0, 0), startLat = 52.85, startLon = 5.37 } = {}) {
  let lat = startLat, lon = startLon, ts = startTs;
  const GP = 'GP-synthetic';
  const WI = 'WI-synthetic';

  // scenario: [duur_s, sog_ms, cog_deg, beschrijving]
  const legs = [
    [120, 0, 90, 'losmaken / haven (stil)'],
    [600, 3.0, 90, 'rak oost'],
    [30, 1.5, 135, 'overstag 1'],
    [600, 3.1, 45, 'rak noordoost'],
    [30, 1.5, 90, 'overstag 2'],
    [600, 3.0, 135, 'rak zuidoost'],
    [300, 0, 135, 'ankeren (stil)'],
  ];

  for (const [durS, sog, cogDeg, _desc] of legs) {
    const cog = (cogDeg * Math.PI) / 180;
    for (let s = 0; s < durS; s++) {
      ts += 1000;
      if (sog > 0) [lat, lon] = step(lat, lon, cog, sog);
      yield { path: 'navigation.speedOverGround', value: sog, ts, src: GP };
      yield { path: 'navigation.courseOverGroundTrue', value: cog, ts, src: GP };
      yield { path: 'navigation.position', value: { latitude: lat, longitude: lon }, ts, src: GP };
      // instrumenten ~1 Hz
      yield { path: 'environment.depth.belowTransducer', value: 4 + Math.sin(s / 50) * 0.6, ts, src: 'DBT' };
      yield { path: 'environment.wind.speedApparent', value: 6 + Math.sin(s / 30), ts, src: WI };
    }
  }
}

// Bundelt ruwe events in SignalK-delta-vorm (zoals de recorder ze ontvangt).
function asDelta(ev) {
  return {
    updates: [
      { $source: ev.src, timestamp: new Date(ev.ts).toISOString(), values: [{ path: ev.path, value: ev.value }] },
    ],
  };
}

module.exports = { sailingDay, asDelta, step };
