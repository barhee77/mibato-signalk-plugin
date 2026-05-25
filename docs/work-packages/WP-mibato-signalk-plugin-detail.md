# WP-detail — Mibato SignalK-plugin: implementeerbaar ontwerp

**Vervolg op** `WP-mibato-signalk-plugin.md`. Werkt beide forks uit tot
buildbaar detail + scaffolding. Dubbel bruikbaar als scope-brief voor Claude Code.

**Let op:** alle getallen/drempels hieronder zijn **voorstel-defaults**. Discovery
D4 (volume-meting op echte deltas) valideert ze vóór ze vastklikken. Exacte
SignalK-API-namen verifieert Claude Code tegen de huidige SignalK-docs — dit doc
legt de *vorm* vast, niet de letterlijke method-signatures.

---

## A. Fork 1 — Sync/buffer-datamodel (O2, O4)

### A.1 Lokale opslag (SQLite, plugin-data-dir)

Drie tabellen. Append-only voor samples; één state-rij.

```sql
-- Positie-samples (change-based, zie A.2)
CREATE TABLE position_sample (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,  -- monotoon, server-ack-key
  ts_utc     INTEGER NOT NULL,                   -- epoch ms
  lat        REAL NOT NULL,
  lon        REAL NOT NULL,
  sog_ms     REAL,                               -- SI: m/s
  cog_rad    REAL,                               -- SI: radialen
  hdg_rad    REAL,
  src        TEXT                                -- gekozen bron (A.4 / O1)
);

-- Instrument-aggregaten (tumbling window, zie A.2)
CREATE TABLE instrument_sample (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  window_start   INTEGER NOT NULL,               -- epoch ms
  window_len_ms  INTEGER NOT NULL,               -- bv 60000
  path           TEXT NOT NULL,                  -- SignalK-pad, bv environment.depth.belowTransducer
  v_min          REAL,
  v_max          REAL,
  v_avg          REAL,
  v_last         REAL,
  n              INTEGER,                         -- aantal ruwe samples in window
  src            TEXT
);

-- Sync high-water + pairing-state (zie Fork 2)
CREATE TABLE plugin_state (
  k TEXT PRIMARY KEY,
  v TEXT
);
-- bv: acked_position_seq, acked_instrument_seq, device_token, boat_id, pair_state
```

WAL-mode aan, periodieke checkpoint — overleeft restart/brownout met ≤ 1 sample
verlies (acceptatiecriterium Fase 1). De `seq` is per-tabel monotoon en is de
ack-sleutel richting server.

### A.2 Opschoon-/downsample-algoritme

**Saneren (altijd, vóór wegschrijven):**
- drop null/NaN; drop sample als verplichte velden ontbreken
- range-sanity: `depth ≥ 0`, `0 ≤ sog ≤ 25 m/s` (≈ 48 kn, plausibel plafond voor
  een zeiljacht; daarboven = glitch → drop), lat/lon binnen geldige range
- units blijven SI (SignalK is al SI; weergave-conversie is app/server-zorg — L2)

**Positie — change-based emit.** Schrijf een `position_sample` zodra één van deze
sinds de vorige geschreven sample waar is (wat eerst komt):
- afstand > **25 m**, OF
- koersverandering (cog of hdg) > **15°**, OF
- tijd sinds vorige > **30 s**

Effect: dicht in manoeuvres/overstag, dun op rechte rakken. Veel efficiënter dan
vaste rate. (Defaults tunen via D4.)

**Instrumenten — tumbling window.** Per gevolgd pad, per **60 s**-venster:
emit `instrument_sample` met min/max/avg/last + `n`. Geen sample voor een leeg
venster. (Optioneel later: directe event-emit bij drempeloverschrijding, bv.
diepte < alarmwaarde — uitgesteld tot er vraag is.)

### A.3 Sync-protocol (device-initiated, idempotent, resumable)

1. **Connectiviteit detecteren** (lichte reachability-check op het ingest-domein).
   Geen internet → niets doen, blijven bufferen.
2. **Batch bouwen:** geordende samples met `seq > acked_*_seq`, gecapt op bv.
   5.000 rows of 1 MB gzip, wat eerst komt.
3. **`POST /ingest`** (device-token in header), gzip JSON-lines body:
   ```json
   {"t":"pos","seq":1841,"ts":1716640000000,"lat":52.91,"lon":5.38,"sog":3.1,"cog":1.83,"src":"GP"}
   {"t":"inst","seq":982,"ws":1716640000000,"wl":60000,"path":"environment.depth.belowTransducer","min":4.1,"max":4.8,"avg":4.4,"last":4.3,"n":58}
   ```
4. **Server antwoordt** `{ "acked_position_seq": ..., "acked_instrument_seq": ... }`.
   Ingest is **per-seq idempotent** (upsert op (boat_id, table, seq)) → retransmits
   dupliceren nooit.
5. **Prune:** verwijder lokaal waar `seq ≤ acked_seq − retention_margin` (A.4).
6. **Backoff** bij fout/rate-limit; respecteer server-backpressure.

**Cadans:** push elke **5 min** of bij **5.000 nieuwe samples** of bij tocht-einde-
hint (SOG langdurig 0 — alleen als sync-trigger, niet als trip-logica; segmentatie
blijft centraal, L2).

**Offline-overleving:** buffer moet een meerdaagse passage aankunnen; flush volledig
bij reconnect zonder gat of dup (acceptatiecriterium Fase 3).

### A.4 Retentie (O4)

`retention_margin` = **14 dagen** lokaal behouden ná ack, als offline-cache voor het
LAN-read-scenario (O3, anker zonder internet). Daarboven prunen. Tunen op echte
SD-grootte/volume na D4.

### A.5 Datavolume — waarom dit zo ontworpen is

Naïef 1-10 Hz loggen over tientallen paden = megabytes per zeildag, ×N boten
server-side. Change-based positie + 60s-aggregaten drukt dat met ordes terug en
behoudt toch een vloeiende track en bruikbare instrument-trends. D4 meet of de
defaults kloppen vóór commit. Volume/retentie koppelen aan Cruiser/Racer-tier (O6).

---

## B. Fork 2 — Provisioning + credential-lifecycle (O5, D1/D2)

### B.1 Pairing-state-machine

```
UNPAIRED ──start()──► PAIRING ──claim door app──► PAIRED
   ▲                    │  (code verlopen → nieuwe code, blijf PAIRING)
   │                    │
   │                    ▼
   └──token gewist──  (geen token) 
PAIRED ──401/403 bij sync──► REPAIRING ──nieuwe code+claim──► PAIRED
```

Persisted in `plugin_state`: `pair_state`, `pairing_code`, `poll_token`,
`code_expires_at`, `device_token`, `boat_id`, `boat_name`.

**UNPAIRED:** geen token. Config-UI toont "Koppel met Mibato"-knop.
**PAIRING:** plugin heeft `POST /pair/start` gedaan, toont code, pollt
`GET /pair/status` (elke 3 s, exp. backoff tot max 15 s). Code verlopen → stilletjes
nieuwe aanvragen (ontzorg).
**PAIRED:** heeft `device_token` + `boat_id`. Recordt en synct. Config toont
"Gekoppeld aan: <boot>".
**REPAIRING:** sync kreeg 401/403 → token gewist → zelfde flow als PAIRING, met
neutrale melding "Opnieuw koppelen vereist".

### B.2 Endpoints (concreet)

| Endpoint | Auth | Body in | Out | Fouten |
|---|---|---|---|---|
| `POST /pair/start` | geen | `{ device_fingerprint }` | `{ pairing_code, poll_token, expires_at }` | — |
| `GET /pair/status?poll_token=` | poll_token | — | `pending` \| `{ status:"claimed", device_token, boat_id, boat_name }` \| `expired` | 410 expired |
| `POST /pair/claim` | **user-sessie** | `{ pairing_code, boat_id }` | `{ ok:true }` | 404 code, 409 al gekoppeld (O5), 410 verlopen |
| `POST /ingest` | device_token | gzip JSON-lines | `{ acked_position_seq, acked_instrument_seq }` | 401/403 → REPAIRING |
| `POST /pair/revoke` | user-sessie | `{ boat_id }` | `{ ok:true }` | — |

- `pairing_code`: 8 tekens, alfabet zonder `0/O/1/I/l`, kortlevend (**10 min**).
- `poll_token`: opaque, alleen voor status-polling, vervalt met de code.
- `device_fingerprint`: niet-PII, alleen om dubbele gelijktijdige pair-pogingen te
  onderscheiden.

### B.3 Token-lifecycle & security

- `device_token`: langlevend, **scoped op één `boat_id` + alleen ingest** — geen
  brede account-toegang. Opgeslagen in plugin-config (SignalK persisteert
  plugin-options). Besef: dit staat op een device dat de gebruiker beheert → scope
  minimaal houden en server-side intrekbaar maken.
- **Revocatie-triggers** (allemaal server-side, plugin merkt het via 401/403):
  koppeling verwijderd in app · boot verwijderd · boot overgedragen/verkocht ·
  handmatige security-revoke. Plugin → REPAIRING.
- **Rotatie** (optioneel, later): server kan bij `/ingest` een `rotate`-hint +
  nieuw token meesturen; plugin vervangt stilletjes. Niet nodig voor v1.

### B.4 O5 — boot al gekoppeld aan andere box

`POST /pair/claim` op een reeds-gekoppelde boot → **409**. App toont:
"Deze boot is al gekoppeld aan een andere SignalK-installatie. Vervangen?" Bij
bevestiging: oude `device_token` intrekken (oude box → REPAIRING bij volgende sync),
nieuwe claim doorzetten. Eén actieve box per boot.

### B.5 D1/D2 blijven STOP-gates

Niets in B is af te bouwen vóór D1 (Venus OS plugin-install realiteit) en D2
(SignalK plugin-API + data-dir + min-versie) zijn afgetekend. Zie hoofd-WP §7.

---

## C. Scaffolding — Claude Code startbrief

### C.1 Repo-layout (`mibato-signalk-plugin`, aparte repo)

```
mibato-signalk-plugin/
  package.json          # keyword "signalk-node-server-plugin" → Appstore-discovery
  index.js              # plugin-entry: { id, name, schema, start(opts), stop() }
  lib/
    recorder.js         # subscribe op self-vessel paden → ruwe samples
    downsampler.js      # A.2 change-based positie + 60s windows
    store.js            # SQLite (better-sqlite3), DDL uit A.1, prune
    syncer.js           # A.3 batch/ingest/ack/backoff, connectiviteit
    pairing.js          # B.1 state-machine + B.2 endpoints
  test/
    fake-signalk.js     # lokaal SK-server harnas (zie C.3)
    synthetic-deltas.js # synthetische NMEA/delta-generator (zeildag-scenario)
    *.test.js
```

`package.json` essentials: `"keywords": ["signalk-node-server-plugin"]` (zo vindt de
Appstore de plugin), een `signalk`-veld waar relevant, en een min-SignalK-versie
zodra D2 die bepaalt.

### C.2 Plugin-contract (vorm, exacte API via SK-docs)

- export-object met `id`, `name`, `schema` (JSON-schema → config-UI: pairing-state
  read-only, koppelknop, bronselectie O1), `start(options)`, `stop()`
- in `start`: abonneer op de self-vessel kernpaden (§3.2 hoofd-WP) via de
  SignalK-subscription-manager; data-dir via de SK-API voor het SQLite-bestand
- in `stop`: subscriptions opruimen, store netjes sluiten (WAL-checkpoint)

### C.3 Lokaal testharnas — de niet-onderhandelbare dev-loop

Spiegel van `make synthetic-test` uit chartforge: valideer de plugin zonder echte
boot.

1. SignalK-server lokaal in WSL (npm `signalk-server` of Docker).
2. Installeer de plugin lokaal (symlink/`npm link`) zodat SK hem laadt.
3. `synthetic-deltas.js` voedt een gescript zeildag-scenario in (vertrek, rak,
   serie overstagen, ankeren) → valideert change-based emit, windowing, prune.
4. Mibato-`/ingest` als stub (klein Express-endpoint dat ackt) → valideert
   sync/resume/idempotentie door midden in een batch de verbinding te droppen.

Zonder deze loop is "het compileert" betekenisloos. Bouw dit harnas in Fase 1,
niet later.

### C.4 Fasering = checkpoint-gates voor Claude Code

Gebruik de Fase 1-4 + acceptatiecriteria uit hoofd-WP §8 als de stop-punten waar je
in plan-mode reviewt voor Claude Code verder mag. Eerst Fase 1 (recorder + harnas)
volledig groen, dan pas Fase 2 (pairing).

---

*Beslis vóór de eerste Claude Code-sessie: O1 (bronselectie-aanpak) en bevestig de
A.2-defaults als startwaarde. D1/D2 mogen parallel in discovery, maar Fase 1
(recorder + harnas) kan al starten — die hangt niet van Venus of pairing af.*
