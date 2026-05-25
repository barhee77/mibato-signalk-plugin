# WP — Fase 1a: store-wiring + recorder→store (Claude Code-opdracht)

**Doel:** de bestaande, gestubde dataopslag bedraden zodat de volledige
opname-pijplijn (delta → opschonen/downsamplen → SQLite) werkt en getest is,
ZONDER de live SignalK-subscription aan te raken.

**Voor wie:** Claude Code, strak begrensd. Lees eerst dit hele WP. Houd je aan de
no-go-lijst. Werk op een feature-branch, niet op `main`.

**Context:** `lib/downsampler.js` is af en bevroren. `lib/store.js` bevat de DDL
(§A.1) maar de insert/prune-methodes gooien `not implemented`. `lib/recorder.js`
heeft een werkende `onDelta()` die al `store.insertPosition/insertInstrument`
aanroept; alleen de live-subscription in `start()` is nog een schets. De
synthetische zeildag (`test/synthetic-deltas.js`) + harnas (`test/fake-signalk.js`)
draaien groen en rapporteren een referentie: **2280 ruwe posities → 219
weggeschreven, 78 instrument-aggregaten** (deterministisch).

---

## Decisions-locked (NIET heropenen)

- **DDL ligt vast** (`store.js`, §A.1). Schema/kolommen niet wijzigen.
- **Downsampler is bevroren.** Drempels (25 m / 15° / 30 s / 60 s) zijn
  voorstel-defaults en blijven deze fase ongewijzigd — tunen gebeurt pas na D4 op
  echte data.
- **Plugin blijft dom.** Geen trip-segmentatie, geen tochtbegrippen, geen
  unit-conversie. Alleen opnemen-opschonen-opslaan.
- **`onDelta(delta)` is de testbare ingang.** De live-subscription die `onDelta`
  voedt is bewust gescheiden en valt BUITEN deze fase (zie STOP-gate).
- **Delta-vorm** die `onDelta` aanneemt: `{ updates: [{ $source, timestamp,
  values: [{ path, value }] }] }`. `navigation.position` levert
  `{ latitude, longitude }`.

## No-go (expliciet NIET doen in deze fase)

- ❌ Géén `pairing.js` of `syncer.js` logica implementeren.
- ❌ Géén live SignalK-subscription bedraden in `recorder.start()` (dat is D2,
  achter de STOP-gate).
- ❌ Géén nieuwe dependencies behalve de `better-sqlite3`-bump hieronder.
- ❌ Géén wijziging aan de DDL, de downsampler, of de drempels.
- ❌ Géén eigen "verbeterde" varianten of alternatieve plannen — blijf binnen
  de taken hieronder.

---

## Taken (in volgorde)

### 1. better-sqlite3 Node-24-compatibel maken
Node draait hier op v24. `better-sqlite3` ^11 is van vóór Node 24.
- Installeer de nieuwste versie (`npm install better-sqlite3@latest`), die
  prebuilt binaries voor Node 24 levert; valt-ie terug op source-build, dan is
  `build-essential` + `python3` al aanwezig.
- **Pin** de opgeloste versie in `package.json` (geen `latest` laten staan).
- Verifieer dat de module laadt: een kort script dat `openStore(os.tmpdir())`
  doet en weer sluit zonder fout.

### 2. `store.js` bedraden
Implementeer op de bestaande DDL, met prepared statements:
- `insertPosition(s)` → INSERT in `position_sample` (velden uit de schets).
- `insertInstrument(s)` → INSERT in `instrument_sample`.
- `unsyncedSince({ posSeq, instSeq })` → geordende rijen met `seq >` de
  meegegeven high-waters, uit beide tabellen (begrensbaar op een max-aantal).
- `pruneAcked({ posSeq, instSeq }, retentionMs)` → verwijder rijen onder de
  ack-high-water minus retentie-marge. (Retentie-marge mag deze fase een simpele
  parameter zijn; default 14 dagen — §A.4.)
- Houd `getState/setState` zoals ze zijn.

### 3. `recorder.js` → store sluitend maken
`onDelta()` roept de store al aan. Zorg dat dit nu echt schrijft (geen throw meer),
en dat `stop()` de open instrument-vensters flusht naar de store (bestaat al via
`agg.flush()` → `insertInstrument`). Raak de subscription in `start()` NIET aan.

### 4. Acceptatietest: synthetische zeildag → SQLite
Nieuw bestand `test/integration.store.test.js` (node --test):
- maak een tijdelijke dir, `openStore()` daarop;
- construeer een `Recorder` met die store;
- itereer `sailingDay()` en voer elk event als delta in via
  `recorder.onDelta(asDelta(ev))`;
- roep `recorder.stop()` aan (flush);
- **assert**: aantal rijen in `position_sample` == 219 en in
  `instrument_sample` == 78 (de deterministische referentie uit het harnas).
  Wijken de getallen af, dan is er iets veranderd aan de pijplijn — onderzoeken,
  niet de asserts "aanpassen tot het past".
- voeg een aparte assert toe die `pruneAcked` test: na ack tot een bekende `seq`
  met retentie 0 zijn de rijen onder die `seq` weg en de rest intact.
- ruim de tijdelijke dir op.

Dit is de enige test die `better-sqlite3` nodig heeft; de bestaande
`downsampler.test.js` blijft dep-vrij.

---

## STOP-gate → Fase 1b (live subscription, D2)

Nadat bovenstaande groen is: **stop en laat reviewen.** Pas dáárna Fase 1b:
de echte SignalK-subscription in `recorder.start()` bedraden tegen de draaiende
signalk-server in WSL. Dat vereist het verifiëren van de exacte
subscription-API (`subscriptionmanager.subscribe` / `streambundle`) tegen de
**huidige SignalK-server docs** (= discovery D2). Niet gokken, niet vooruitlopen.

---

## Acceptatiecriteria Fase 1a

- `npm test` groen, inclusief de nieuwe `integration.store.test.js`.
- `npm install` slaagt op Node 24; `better-sqlite3`-versie gepind in `package.json`.
- De synthetische zeildag schrijft deterministisch 219 positie- + 78
  instrument-rijen naar een echte SQLite-file.
- `pruneAcked` verwijdert correct onder de high-water en laat de rest staan.
- `git diff` raakt alleen: `package.json`, `lib/store.js`, evt. minimale
  `lib/recorder.js`, en het nieuwe testbestand. Niets anders.
