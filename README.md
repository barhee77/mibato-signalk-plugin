# mibato-signalk-plugin

Mibato recorder/sync-agent voor SignalK. Draait op de SignalK-server aan boord
(BYO-hardware: OpenPlotter/Pi, raw SignalK; Venus OS afhankelijk van discovery D1).
Buffert vaartuigdata lokaal, schoont op/downsamplet, en synct device-initiated naar
de Mibato centrale server.

> **Dom van opzet:** deze plugin kent geen "tocht" en levert geen live data aan de
> app (de app leest live SignalK direct over de LAN). Hij doet alleen
> **bufferen · opschonen · syncen**. Trip-segmentatie en analyse gebeuren centraal.

## Ontwerp / governance

- `WP-mibato-signalk-plugin.md` — functioneel ontwerp, vergrendelde principes, open
  beslissingen (O1–O6), risico's, discovery-gates (D1/D2/D4)
- `WP-mibato-signalk-plugin-detail.md` — implementeerbaar detail (SQLite-DDL,
  downsample-algoritme, sync-protocol, pairing-state-machine, token-lifecycle)

Begin een Claude Code-sessie met die WP's als scope en gebruik de fase-gates als
review-checkpoints (plan-mode).

## Structuur

```
index.js              plugin-contract { id, name, schema, start, stop }
lib/store.js          SQLite (WAL) + DDL  — §A.1
lib/downsampler.js    opschonen + change-based/window downsample — §A.2  [af]
lib/recorder.js       subscribe self-vessel → samples — §A.2 / §3.2  [subscription = D2]
lib/syncer.js         device-initiated batch-push, idempotent + resumable — §A.3
lib/pairing.js        koppelcode-flow + token-lifecycle — §B
test/synthetic-deltas.js  synthetische "zeildag" generator — §C.3
test/fake-signalk.js      lokaal harnas (downsample-pijplijn) — §C.3
test/downsampler.test.js  unit-tests (node --test)
```

`[af]` = uitgewerkt. De rest is gestubd met TODO-verwijzingen naar de WP-secties.

## Aan de slag (in WSL)

```bash
cd ~/mibato-signalk-plugin
npm install            # better-sqlite3 is een native module → build-essential + python3 vereist
npm test               # unit-tests op de downsample-logica (draait groen)
npm run harness        # synthetische zeildag door de downsample-pijplijn + volumegevoel (D4)
```

> **build-essential:** `better-sqlite3` compileert native. Bij build-fouten:
> `sudo apt install build-essential python3`.

## Dev-loop vs. deploy-target

- **Dev (hier, WSL):** ontwikkel + test tegen het lokale harnas en straks een
  lokale `signalk-server`-instantie. Dit is **niet** waar de plugin productie-draait.
- **Deploy:** de plugin draait op de SignalK-box aan boord. Distributie via npm +
  SignalK-Appstore (keyword `signalk-node-server-plugin`). **Let op:** de Appstore
  vereist een publiceerbaar (public npm) package — `package.json` staat nu op
  `private: true` om per ongeluk publiceren te voorkomen. Licentie + publicatie
  bewust later beslissen.

## Eerst beslissen (vóór Fase 2)

- **O1** bronselectie: leun op SignalK / eigen UI / hybride (aanbeveling: hybride).
- Bevestig de **§A.2-drempels** (25 m / 15° / 30 s / 60 s) als startwaarde; D4 valideert.

## Volgorde

Fase 1 (recorder + store + harnas) kan meteen starten — hangt niet af van D1 (Venus)
of pairing. Daarna Fase 2 (pairing), 3 (sync), 4 (bronselectie). Zie hoofd-WP §8.

---
© BJIT Advies BV — niet openbaar.
