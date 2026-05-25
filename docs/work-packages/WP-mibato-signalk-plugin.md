# WP — Mibato SignalK-plugin (buffer · opschonen · sync)

**Status:** ontwerp ter review — implementatie NIET starten voor de STOP-gates in
§7 zijn afgetekend.
**Scope:** functioneel + technisch ontwerp van de Mibato-agent als SignalK-plugin
op BYO-hardware. Onboarding is expliciet uitgewerkt (§3.1).
**Buiten scope:** voorgeflashte-Pi-distributie (apart strategie-WP), native-app
internals, de tile-pipeline.

---

## 1. Doel & scope

### 1.1 Wat de plugin doet

Eén taak, drie fasen, op de boot:

1. **Bufferen** — durable lokale opname van vaartuigdata (positie + instrumenten),
   always-on, ongeacht of telefoon/app aanwezig is.
2. **Opschonen** — downsamplen, saneren, dedupliceren vóór sync, zodat datavolume
   en serverkosten beheersbaar blijven.
3. **Syncen** — device-initiated push naar de Mibato centrale server over https,
   resumable en idempotent, opportunistisch wanneer internet beschikbaar is.

### 1.2 Wat de plugin NADRUKKELIJK NIET is (no-go)

- **Geen live-data-bridge naar de app.** De PWA/native-app leest live SignalK
  rechtstreeks over de LAN (websocket). De plugin levert geen live stream aan de
  app. De plugin bestaat voor *historie/buffer/sync*, niet voor "verbind je boot
  met de kaart."
- **Geen trip-intelligentie.** De plugin kent geen "tocht". Hij streamt
  getimestampte samples. Segmentatie in tochten gebeurt centraal (§3.4).
- **Geen inbound.** Niets verbindt ooit *naar* de plugin vanaf Mibato. Alle
  communicatie is device-initiated (poll/push).
- **Geen hardware-leverancierschap.** Dit WP gaat over software-op-BYO-SignalK.
  De plugin moet werken op een box die de gebruiker bezit en beheert.

### 1.3 Doelgroep van deze feature

De SignalK-bezittende subset: realistisch de Cruiser/Racer-laag. Dit is GEEN
mainstream-onboarding — de On-board-telefoonzeiler heeft geen SignalK-box. Positioneer
"complete instrumenthistorie + always-on recording" als tier-waarde, niet als
basis-connectiestrategie.

---

## 2. Vergrendelde principes (decisions-locked)

Deze volgen uit de voorgaande analyses en staan vast tenzij expliciet heropend:

- **L1 — Vaartuig is bron van waarheid.** De gezaghebbende track komt van de
  boot-GPS via SignalK. Telefoon-GPS is fallback (geen box) en gemak ("waar ben ik
  nu"), nooit de primaire trip-bron als een boot-bron bestaat. Hiermee verdampt het
  "tender naar de kant / rondje door de stad" probleem voor boten mét box: de boot
  ligt afgemeerd → niets wordt gerecord.
- **L2 — Plugin is dom, intelligentie zit centraal.** Trip-segmentatie,
  unit-conversie voor weergave, en analyse gebeuren server-side/in-app. De plugin
  doet alleen opnemen-opschonen-syncen.
- **L3 — Device-initiated overal.** Pairing, sync en herkoppeling zijn allemaal
  vanuit de plugin geïnitieerd. Geen inbound-surface naar de boot.
- **L4 — Frequent syncen, lokaal is gap-filler.** De lokale buffer dient om
  offline-passages te overbruggen en wordt na server-ack gepruned. De server is de
  duurzame opslag; de SD-kaart van de gebruiker is dat niet (SD-corruptie-risico bij
  12V-brownout ligt bij hún hardware — beperk de blootstelling door vaak te syncen).
- **L5 — Ontzorg-principe.** De gebruiker ziet geen technische foutmeldingen of
  verzoeken om zelf iets te doen. Statusindicatie is neutraal ("3 van 5 dagen
  gesynct"), niet probleembeschrijvend.

---

## 3. Functioneel ontwerp

### 3.1 Onboarding / pairing (koppelcode, device-flow)

**Uitgangspunt:** de gebruiker installeert de plugin via de SignalK-Appstore en
configureert hem in de SignalK-admin-UI (lokaal, op de Pi/box). De gebruiker heeft
de Mibato-app op de telefoon, ingelogd, met al ≥1 boot aangemaakt (bestaat sinds
v0.2). De plugin moet gekoppeld worden aan één specifieke boot in dat account.

**Patroon:** smart-TV / OAuth-device-authorization-achtig. De plugin toont een code,
jij voert die in de geauthenticeerde app in. Volledig device-initiated.

Stappen:

1. **Install.** Gebruiker installeert "Mibato" via SignalK Appstore → restart plugin.
2. **Code genereren.** Plugin-config toont: *"Open de Mibato-app → Instellingen →
   Boot koppelen, en voer deze code in: `MIB-7QK3`"*. De plugin heeft deze code net
   bij Mibato aangevraagd (`POST /pair/start` → `{ pairing_code, expires_at,
   poll_token }`). Code is kort (8 tekens, leesbaar alfabet, geen 0/O/1/I) en
   kortlevend (10 min).
3. **Pollen.** De plugin pollt `GET /pair/status` met `poll_token` (bijv. elke 3s,
   met backoff). Status `pending` → blijven pollen; `claimed` → token ophalen.
4. **App-zijde.** Gebruiker opent in de app "Boot koppelen", **selecteert welke boot**
   (multi-boot context, geauthenticeerd), voert de code in. App doet
   `POST /pair/claim { pairing_code, boat_id }` met de user-sessie. Mibato bindt de
   pairing-sessie aan die boot.
5. **Token-uitgifte.** Bij de eerstvolgende poll krijgt de plugin
   `{ status: "claimed", device_token, boat_id, boat_name }`. De plugin slaat het
   `device_token` op in zijn plugin-config (persisted, niet user-editbaar) en toont
   *"Gekoppeld aan: Tulipe"*.
6. **Bronselectie** (zie §3.2) — eenmalige eerste-run stap ná pairing.

**Edge cases / decisions:**

- **Code verlopen** → plugin vraagt automatisch een nieuwe aan en toont die.
- **Boot al gekoppeld aan een andere box** → Mibato weigert claim óf biedt
  "vervangen" aan in de app (open beslissing O5).
- **Herkoppelen** (boot verkocht, token ingetrokken, box opnieuw geflasht) → plugin
  detecteert `401` bij sync → wist token → valt terug naar stap 2 met nieuwe code en
  toont *"Opnieuw koppelen vereist"*. (Ontzorg: neutraal geformuleerd.)
- **Eén boot per plugin-instantie.** Eén SignalK-box = één vaartuig. Geen multi-boot
  binnen één plugin.

### 3.2 Bronselectie (source-priority)

De talker-discriminatie van eerder woont hier: de plugin ziet het SignalK-datamodel
ná pairing en moet weten wélke bron per pad de "echte" is (bijv. positie van de
GPS-antenne `GP`, niet van AIS `AI`).

Dit is **open beslissing O1** (§5). Twee polen:

- **A — leun op SignalK.** Vertrouw op de bestaande `sources`/priority-config van de
  gebruiker; de plugin neemt het zelf-vaartuig-pad zoals SignalK het oplevert.
  Minste werk, maar SignalK source-priority is fiddly en lang niet altijd ingesteld.
- **B — eigen selectie-UI.** Na pairing detecteert de plugin de beschikbare bronnen
  per kernpad en vraagt eenmalig bevestiging: *"Positie gezien van 2 bronnen — welke
  is je hoofd-GPS?"*. Robuuster, maar meer bouwwerk en je dupliceert deels SignalK's
  eigen mechanisme.

**Aanbeveling:** hybride. Default op SignalK's zelf-vaartuig-pad (A), maar detecteer
*ambiguïteit* (meerdere bronnen op hetzelfde kernpad zonder ingestelde priority) en
vraag dán pas (B). Geen vraag als het eenduidig is. Ontzorg + robuust.

Kernpaden die de plugin minimaal volgt:
`navigation.position`, `navigation.speedOverGround`, `navigation.courseOverGroundTrue`,
`navigation.headingTrue/Magnetic`, `environment.wind.{angleApparent,speedApparent,
angleTrueWater,speedTrue}`, `environment.depth.belowTransducer`,
`propulsion.*.{revolutions,temperature}` (configureerbaar).

### 3.3 Buffer · Opschonen · Sync (technisch in §4, functioneel hier)

- **Buffer:** lokale append-only opslag van opgeschoonde samples. Always-on:
  draait met SignalK mee (boot-time service op de box), recordt ongeacht
  app-aanwezigheid. Gedimensioneerd voor een **meerdaagse offline passage**, niet
  voor minuten — boten hebben vaak pas internet in de haven.
- **Opschonen:** twee lagen.
  - *Saneren:* nulls/NaN droppen, range-sanity (diepte ≥ 0, SOG binnen plausibele
    grens — een 200kn-glitch eruit), unit-normalisatie blijft SI (SignalK is al SI;
    weergave-units zijn een app/server-zorg, L2).
  - *Downsamplen:* zie O2 — voorstel is hybride: positie change-based
    (afstand/koers-drempel, Douglas-Peucker-stijl), instrumenten periodiek
    geaggregeerd (min/max/avg per minuut) plus events. Vaste hoge rate = onnodig
    volume.
- **Sync:** device-initiated batch-push over https, idempotent en resumable
  (§4.2). Opportunistisch: detecteer internet, flush, prune na ack. Overleeft
  dagen offline.

### 3.4 Trip-segmentatie (centraal, niet in de plugin)

De plugin levert een continue stroom getimestampte samples. Mibato segmenteert
server-side in tochten (bijv. onderweg = SOG > drempel gedurende > X min; tocht-einde
= afgemeerd > Y min). Reden (L2): trip-logica verandert; re-segmenteren van ruwe
samples is goedkoop en centraal; trip-logica op de boot bakken = updates naar elke
box.

### 3.5 Coëxistentie met live-LAN en met telefoon-GPS

- **Live aan boord:** PWA/native leest SignalK direct over de LAN. De plugin
  bemoeit zich daar niet mee.
- **Offline historie aan boord** (anker, geen internet, gebruiker wil tocht-van-vandaag
  zien): open beslissing O3 — exposeert de plugin een lokaal read-endpoint over de
  LAN zodat de PWA buffer kan lezen zonder server, of is historie altijd
  server-gesourcet (vereist internet)?
- **Dedup boot-GPS vs telefoon-GPS:** als beide voor dezelfde periode een track
  leveren, wint de boot-GPS centraal (L1). Telefoon-track wordt alleen
  gezaghebbend als er geen boot-bron voor die periode is.

---

## 4. Technisch ontwerp

### 4.1 Plugin-architectuur

- **Vorm:** standaard SignalK-plugin (Node), npm-gepubliceerd, installeerbaar via de
  SignalK-Appstore. Exporteert het gebruikelijke `{ id, name, schema, start, stop }`-
  contract. In essentie "een SignalK-client verpakt als plugin" — bewust gekozen voor
  de Appstore als discovery-kanaal voor dit publiek.
- **Subscription:** abonneer op de zelf-vaartuig-deltas via de SignalK
  subscription-manager / streambundle voor de kernpaden uit §3.2. Throttle/downsample
  in-proces vóór wegschrijven.
- **Opslag:** SQLite in de plugin-data-dir (SignalK geeft plugins een eigen
  data-pad). WAL-mode + periodieke checkpoint voor crash-/brownout-resilience.
  Append-only samples-tabel met monotone `seq`.
- **Config-schema** (SignalK rendert dit als config-UI): pairing-state,
  `device_token` (opgeslagen, niet user-editbaar), bronselecties (O1), sync-cadans,
  (optioneel/advanced) downsample-policy. Sync-endpoint is vast, niet user-editbaar.
- **Service-lifecycle:** draait zolang SignalK draait; SignalK zelf is de boot-time
  service op de box. Geen eigen daemon-management nodig.

### 4.2 Sync-protocol

- **Auth:** `device_token` in de `Authorization`-header. Langlevend, intrekbaar
  server-side. Bij `401` → herkoppel-flow (§3.1).
- **Batching:** accumuleer lokaal; push elke N min of N samples of bij
  detectie-internet, wat eerst komt. Gzip de batch.
- **Idempotent + resumable:** elke sample heeft een monotone `seq`. Server ackt een
  high-water mark (`acked_seq`). Plugin hertransmit vanaf `acked_seq + 1`. Server
  ingest is `seq`-gekeyd → retries dupliceren niet.
- **Prune:** lokaal pruned tot `acked_seq` minus een offline-cache-marge (bijv.
  laatste N dagen behouden voor het O3-scenario).
- **Backpressure:** server mag rate/quota teruggeven; plugin respecteert backoff.
  Volume/kosten koppelen aan tier (instrumenthistorie = Cruiser/Racer-waarde).

### 4.3 Server-side (Mibato centraal)

Endpoints (alle device-initiated vanaf de plugin, behalve `claim` dat user-authed is):

- `POST /pair/start` → `{ pairing_code, expires_at, poll_token }`
- `GET  /pair/status` (met `poll_token`) → `pending | claimed{ device_token, boat_id }`
- `POST /pair/claim` (user-authed, vanuit app) → bindt code aan `boat_id`
- `POST /ingest` (device-authed) → neemt sample-batch, retourneert `acked_seq`
- `POST /pair/revoke` / token-rotatie (boot verkocht, lek)

Server bewaart samples per boot, segmenteert in tochten (§3.4), exposeert historie aan
app/PWA.

### 4.4 Sample-schema (voorstel, O2 bepaalt cadans)

Per sample: `seq` (monotoon), `ts` (UTC), `lat/lon` (indien positie-sample),
en de bemonsterde kernpaden in SI. Positie change-based; instrumenten als
per-minuut-aggregaten (min/max/avg) + discrete events. Exact schema + cadans is O2.

---

## 5. Open beslissingen (decisions-open — STOP-gates, met aanbeveling)

| # | Beslissing | Aanbeveling |
|---|---|---|
| **O1** | Bronselectie: leun op SignalK (A) / eigen UI (B) / hybride | **Hybride**: default A, vraag alleen bij ambiguïteit (B). |
| **O2** | Downsample-policy + sample-schema/cadans | Hybride: positie change-based, instrumenten per-minuut-aggregaat + events. |
| **O3** | Exposeert plugin lokaal LAN read-endpoint voor offline historie? | Ja, read-only LAN-endpoint — waardevol voor anker-review zonder internet; LAN-inbound is acceptabel (lokaal). Pas later bouwen indien gewenst. |
| **O4** | Lokale buffer-retentie (dagen offline-cache na ack) | Start met 14 dagen; tunen op echte passage-data. |
| **O5** | Boot al gekoppeld aan andere box: weigeren of "vervangen" | "Vervangen" in app met expliciete bevestiging; oude token intrekken. |
| **O6** | Tier-grens voor sync-volume/historie-retentie | Koppelen aan Cruiser/Racer; On-board krijgt geen instrumenthistorie-sync. |

---

## 6. Risico's & no-go

**Framing-risico (lees dit eerst):** dit is de eerste Mibato-software die draait op
hardware die jij niet beheert, naast plugins en SignalK-versies die jij niet kent, op
een netwerk dat het grootste deel van de tijd offline is. Dat vraagt een andere
betrouwbaarheidsdiscipline dan een server die je bezit: defensief tegen ontbrekende/rare
data, tolerant voor lange offline-periodes, en conservatief met wat je op de box bakt.

| Risico | Impact | Mitigatie |
|---|---|---|
| **Venus OS plugin-install omslachtig/onmogelijk** | Sluit een groot deel van NL-kruisers uit | **Discovery-gate D1** — verifiëren vóór Venus-support beloofd wordt. Ik ben hier niet zeker van. |
| Datavolume / serverkosten per boot | Kostenexplosie bij naïef loggen | O2 downsample; tier-quota O6 |
| SD-corruptie bij brownout (hún box) | Lokale dataverlies | Frequent syncen (L4); WAL; server is bron van waarheid |
| SignalK-versie-skew (oude plugin op oude SK) | Bug-tickets, breuk | Minimum-SK-versie declareren; defensief tegen API-verschillen |
| Credential-lek/boot verkocht | Vreemde data-injectie | Token-revocatie O5; rotatie; ingest gekoppeld aan boat_id |
| Bronselectie verkeerd → verkeerde GPS in track | Onjuiste tochten | O1 hybride met bevestiging bij ambiguïteit |
| iOS-misverstand (achtergrond-polling) | — | Reeds vastgelegd: plugin dekt instrumentdata + always-on; native dekt alleen telefoon-GPS-track. Geen actie, wel niet vergeten. |

---

## 7. Discovery-fase (STOP voor implementatie)

Voer uit en teken af vóór er code geschreven wordt. Elke gate vereist jouw review.

- **D1 — Venus OS realiteit.** Verifieer concreet of een third-party SignalK-plugin
  installeerbaar is op een courante Venus OS / Cerbo GX-setup, en hoe. Uitkomst bepaalt
  of Venus in-scope is voor v1 of als "alleen OpenPlotter/raw-SignalK" begint.
  **STOP: bevindingen reviewen.**
- **D2 — SignalK plugin-API & data-dir.** Bevestig de subscription-manager-API, de
  config-schema-rendering en het data-dir-pad op de doel-SK-versie. Minimum-versie
  vastleggen. **STOP.**
- **D3 — Beslis O1 t/m O6.** **STOP: beslissingen vastleggen in `decisions.md`.**
- **D4 — Volume-meting.** Schat samples/zeildag bij de voorgestelde O2-cadans op
  echte deltas (één zeildag opnemen). Valideert kosten/retentie. **STOP.**

---

## 8. Fasering & acceptatiecriteria

**Fase 1 — Recorder lokaal.** Plugin abonneert, schoont op (saneren + downsample),
schrijft naar SQLite, overleeft restart/brownout (WAL).
*Acceptatie:* na een gesimuleerde zeildag staat een consistente, opgeschoonde
sample-reeks lokaal; restart midden in opname verliest ≤ 1 sample.

**Fase 2 — Pairing.** Volledige device-flow (§3.1) end-to-end tegen een
Mibato-stub: code → app-claim → token → "gekoppeld aan <boot>". Herkoppeling bij 401.
*Acceptatie:* nieuwe gebruiker koppelt zonder handleiding; verlopen code zelf-herstelt;
401 triggert herkoppel-flow.

**Fase 3 — Sync.** Idempotente, resumable batch-push; prune na ack; overleeft
meerdaagse offline en flusht bij reconnect.
*Acceptatie:* netwerk-drop midden in sync → geen dup, geen gat na reconnect;
14 dagen offline → volledige flush bij internet.

**Fase 4 — Bronselectie + (optioneel) LAN read-endpoint (O3).**
*Acceptatie:* ambigue bron triggert bevestigingsvraag; eenduidige bron vraagt niets.

---

*Volgende stap: kies welke fork je eerst dichttimmert — het sync/buffer-datamodel
(O2/O4) of provisioning + credential-lifecycle (O5 + D1/D2) — dan werk ik die tot
implementeerbaar detail uit.*
