# Mibato SignalK-plugin — dev-history (intern)

Intern overzicht van wijzigingen vóór de eerste publieke release (0.1.0).
Niet gepubliceerd op npm; staat alleen in de GitHub-repo.

## 2026-05-25

### Bugfix: ack mag niet regresseren
- `lib/syncer.js`: ack-update gebruikt nu `Math.max(currentAck, ackFromServer)` i.p.v. blind overschrijven. Reden: server-side ingest returnt `acked_*_seq=0` als een batch van dat type leeg is (alleen instruments, geen posities). Zonder fix overschreef de plugin z'n high-water naar 0 en zou bij volgende sync alle al-ge-ackte rijen opnieuw sturen.
- Self-healing: na restart met deze fix herstelt de ack zichzelf bij de eerstvolgende sync (server upsert is idempotent dankzij unique-index op `(boat_id, seq)`).
- Geconstateerd op live beta na eerste end-to-end test: `acked_position_seq` regresseerde van 1412 naar 0 tussen twee sync-cycli.
- Test toegevoegd: 44/44 groen.

### Server-bestuurde cadens + extra paden
- `lib/runtime-config.js` (nieuw): vier cadens-velden (`pushIntervalSec`, `positionMinM`, `positionMinTurnDeg`, `instrumentWindowSec`) met defaults gelijk aan het oude hardcoded gedrag. Persisted in plugin_state, herleest bij restart. Bound-validatie + subscribe/notify.
- `lib/syncer.js`: leest een optioneel `config`-blok uit de ingest-response (piggyback) en past het toe via runtimeConfig. Bij wijziging push-interval: setInterval reschedule. NDJSON-lijn uitgebreid met `hdg_mag` + `stw`.
- `lib/recorder.js`: nieuwe paden `navigation.headingMagnetic`, `navigation.speedThroughWater`, `environment.water.temperature`. Positie-drempels per emit uit runtimeConfig. WindowAggregator wordt geherinitialiseerd bij wijziging van `instrumentWindowSec` (huidige vensters worden eerst geflushed).
- `lib/store.js`: kolommen `hdg_mag_rad` en `stw_ms` toegevoegd aan `position_sample`. Idempotente migratie via `PRAGMA table_info` + conditional ALTER (SQLite ondersteunt geen `ADD COLUMN IF NOT EXISTS`).
- `index.js`: RuntimeConfig aangemaakt en gewired aan Recorder + Syncer.
- Tests: `test/runtime-config.test.js` (6 cases) + uitbreiding store/syncer (3 cases). **43/43 tests groen.**
- WP voor andere agent: `mibato-app/docs/work-packages/WP-plugin-runtime-config.md` — vier kolommen op `boat`, twee op `signalk_position`, `PUT /api/boats/[id]/plugin-config`-endpoint, `config`-blok in ingest-response, UI-sectie op bestaande `/boats/[id]/pair`-pagina.

### Fase 3: syncer (plugin-kant)
- `lib/store.js`: `unsyncedSince({ posSeq, instrSeq, limit })` en `pruneAcked({ posSeq, instrSeq, retentionMs })` geïmplementeerd. Prune verwijdert alleen acked rijen die ouder zijn dan retention (default 14 dagen) — recente acked rijen blijven lokaal voor offline-review (O3).
- `lib/syncer.js`: volledig uitgewerkt. Cadens: elke 5 min `tick()`. Per tick: token check → unsynced ophalen → NDJSON-body bouwen → `POST /api/ingest` met `Authorization: Bearer <token>`. Geen gzip in v1 (eenvoud > overhead bij huidig volume). Ack-handling: persist `acked_position_seq` + `acked_instrument_seq` in plugin_state, daarna `pruneAcked`. 401/403 → `pairing.onAuthFailure` → REPAIRING-flow. 5xx en netwerkfouten → state ongewijzigd, plugin probeert volgende tick opnieuw (impliciete backoff via interval).
- `index.js`: `server`-URL doorgegeven aan Syncer.
- Tests: `test/syncer.test.js` (8 cases) + uitbreiding `test/store.test.js` (2 cases). Totaal 34/34 groen.

### Pairing-flow getest tegen beta
- End-to-end gevalideerd op `https://beta.mibato.app`: plugin genereerde code MIB-H6JAMDGW → claim via curl → plugin pollde, kreeg device_token, status flipte naar PAIRED voor "Joep 2". Code-expire-auto-renew werkte (eerste code BUF8YSWM verliep, plugin maakte automatisch nieuwe).

### Fase 2: pairing-flow (plugin-kant)
- `index.js`: nieuw config-veld `server` (default `https://beta.mibato.app`) zodat de plugin per omgeving naar beta of productie wijst.
- `lib/pairing.js` volledig uitgewerkt: `startPairing`, `pollStatus` en `PairingRunner` (polling-loop met exponentiële backoff 3s → 30s). State-transitions UNPAIRED → PAIRING → PAIRED + REPAIRING via `onAuthFailure`. Wist secrets (poll_token, pairing_code) zodra niet meer nodig.
- `lib/pairing-router.js` (nieuw): mount onder `/plugins/mibato-signalk-plugin/pair` een admin-pagina die de koppelcode groot toont (refresh per 3s), na PAIRED de bootnaam + "Loskoppelen"-knop.
- `lib/recorder.js`: status-publicatie wacht nu tot PAIRED zodat pairing-status niet overschreven wordt. Bij PAIRED toont recorder bootnaam + counters.
- `test/pairing.test.js` (nieuw, 10 tests): state-machine, fetch-injectie, runner-bedrading. Alle 24 tests groen.
- Werkpakket voor de andere agent: `mibato-app/docs/work-packages/WP-pairing-server-endpoints.md` aangemaakt — DB-schema, drie endpoints, helpers en verificatie-stappen voor de mibato-app-kant.

### Fase 1 bedrading: recorder + store actief
- `lib/recorder.js`: subscription bedraad via `app.streambundle.getSelfBus(path).onValue(...)` voor alle paden in `POSITION_PATHS` + `INSTRUMENT_PATHS`. Per delta: timestamp parsen, doorzetten naar bestaande `_handleValue`-pijplijn. Errors per pad worden ge-logd, breken de plugin niet.
- `lib/recorder.js`: status-counter (posities + instrument-windows) gepubliceerd via `app.setPluginStatus`, ververst elke 5s — zichtbaar in SignalK admin als bewijs van leven.
- `lib/store.js`: `insertPosition` en `insertInstrument` geïmplementeerd met prepared statements. Optionele velden defaulten naar NULL. `unsyncedSince`/`pruneAcked` blijven stubs (syncer-werk).
- Tests toegevoegd: `test/store.test.js` (round-trip inserts), `test/recorder.test.js` (subscription-bedrading + value-routing via fake streambundle). 14/14 groen.

### Eerste deploy naar lokale SignalK-server (WSL)
- Plugin geïnstalleerd in `~/.signalk/` als `file:`-dep — symlink, dus live-edit werkt na restart.
- `better-sqlite3` native build voor Node 24/Linux gebouwd en geverifieerd.

### Node-ABI fix voor better-sqlite3
- `better-sqlite3` herbouwd onder `~/.nvm/versions/node/v20.20.2/bin/npm rebuild`.
- Reden: signalk-server draait via nvm op Node 20 (abi 115), maar de eerste `npm install` liep onder Node 24 (abi 137) in mijn shell. Module laadde niet → "Failed to start" met NODE_MODULE_VERSION-mismatch.
- Hou voor toekomstige `npm install`/`rebuild` in de plugin-dir altijd Node 20 actief (`nvm use 20.20.2` of expliciete path), anders breekt het opnieuw.

### Schema-fix: plugin laat zich nu enablen
- `index.js`: `plugin.schema` teruggebracht tot `{ type: 'object', properties: {} }`.
- Reden: het oorspronkelijke schema had een `readOnly`-veld (`pairingStatus`) en een leeg `sources`-object. SignalK's rjsf-form rendert die combinatie zo dat Save geen bruikbare payload submit → de plugin bleef "Unconfigured" en `start()` werd nooit aangeroepen.
- Pairing-status wordt later via `app.setPluginStatus` / een eigen admin-route gesurfaced, niet via het JSON-schema (dat is voor user-config).
