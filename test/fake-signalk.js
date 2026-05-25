// test/fake-signalk.js — lokaal harnas (WP-detail §C.3)
//
// Draait de downsample-pijplijn tegen een synthetische zeildag ZONDER echte
// SignalK-server. Bewijst dat generator + downsample-logica kloppen en geeft
// een gevoel voor het datavolume (input D4). Runnen: `npm run harness`.
//
// Dit is bewust nog NIET de volledige recorder→store→sync-loop: store-insert
// is gestubd (Fase 1-werk voor Claude Code). Dit harnas valideert de pure
// logica die al af is, en is het aanhechtpunt om de rest tegen te bouwen.

const { sailingDay } = require('./synthetic-deltas');
const { isSanePosition, shouldEmitPosition, WindowAggregator } = require('../lib/downsampler');

function run() {
  const agg = new WindowAggregator();
  let lastPos = null;
  let posCog = null, posSog = null;

  let rawPos = 0, emittedPos = 0, instrClosed = 0;

  for (const ev of sailingDay()) {
    if (ev.path === 'navigation.speedOverGround') { posSog = ev.value; continue; }
    if (ev.path === 'navigation.courseOverGroundTrue') { posCog = ev.value; continue; }

    if (ev.path === 'navigation.position') {
      rawPos++;
      const next = {
        ts_utc: ev.ts, lat: ev.value.latitude, lon: ev.value.longitude,
        sog_ms: posSog, cog_rad: posCog, src: ev.src,
      };
      if (!isSanePosition(next)) continue;
      if (shouldEmitPosition(lastPos, next)) { emittedPos++; lastPos = next; }
      continue;
    }
    // instrument
    const closed = agg.add(ev.path, ev.value, ev.ts, ev.src);
    if (closed) instrClosed++;
  }
  instrClosed += agg.flush().length;

  console.log('--- Mibato harnas: synthetische zeildag ---');
  console.log(`ruwe positie-events      : ${rawPos}`);
  console.log(`weggeschreven posities   : ${emittedPos}  (reductie: ${(100 * (1 - emittedPos / rawPos)).toFixed(1)}%)`);
  console.log(`instrument-aggregaten    : ${instrClosed}`);
  console.log('-> Volumegevoel voor D4. Tune de drempels in lib/downsampler.js.');
}

run();
