// index.js — Mibato SignalK-plugin entrypoint
//
// Vorm van het SignalK plugin-contract: een functie die `app` krijgt en een
// object teruggeeft met { id, name, description, schema, start, stop }.
// SignalK laadt deze module en rendert `schema` als config-UI.
//
// LET OP (D2): de exacte subscription-API en data-dir-helper hieronder zijn
// gemarkeerd met TODO — bevestig de letterlijke signatures tegen de huidige
// SignalK-server plugin-docs vóór implementatie. Dit bestand legt de structuur
// vast, niet de definitieve API-calls.
//
// Governance: WP-mibato-signalk-plugin.md (functioneel) +
//             WP-mibato-signalk-plugin-detail.md (implementatie).

const { openStore } = require('./lib/store');
const { Recorder } = require('./lib/recorder');
const { Syncer } = require('./lib/syncer');
const pairing = require('./lib/pairing');

module.exports = function (app) {
  const plugin = {};
  plugin.id = 'mibato-signalk-plugin';
  plugin.name = 'Mibato';
  plugin.description =
    'Buffert, schoont op en synct vaartuigdata naar de Mibato centrale server.';

  // Config-UI. Pairing-state is read-only (de plugin beheert het zelf via de
  // koppelcode-flow); bronselectie hangt af van beslissing O1.
  plugin.schema = {
    type: 'object',
    properties: {
      pairingStatus: {
        type: 'string',
        title: 'Koppelstatus',
        description: 'Beheerd door de plugin (UNPAIRED / PAIRING / PAIRED / REPAIRING).',
        readOnly: true,
      },
      // O1 — bronselectie. Default: leun op SignalK; vraag alleen bij ambiguïteit.
      // Concreet schema afhankelijk van de O1-keuze; hier als placeholder.
      sources: {
        type: 'object',
        title: 'Bronnen (O1 — nog te beslissen)',
        properties: {},
      },
    },
  };

  let runtime = null;

  plugin.start = function (options) {
    app.debug && app.debug('Mibato plugin start');

    // Durable lokale opslag (SQLite). Pad via de SignalK data-dir-helper.
    // TODO(D2): bevestig de data-dir-API (bv. app.getDataDirPath()).
    const dataDir = typeof app.getDataDirPath === 'function'
      ? app.getDataDirPath()
      : __dirname; // fallback voor het lokale harnas
    const store = openStore(dataDir);

    const recorder = new Recorder({ app, store, options });
    const syncer = new Syncer({ app, store, getToken: () => pairing.getToken(store) });

    recorder.start(); // abonneert op self-vessel paden, schrijft opgeschoonde samples
    syncer.start();    // device-initiated batch-push, idempotent + resumable

    runtime = { store, recorder, syncer };
  };

  plugin.stop = function () {
    app.debug && app.debug('Mibato plugin stop');
    if (!runtime) return;
    runtime.recorder.stop();
    runtime.syncer.stop();
    runtime.store.close(); // WAL-checkpoint + nette sluiting
    runtime = null;
  };

  // (Optioneel) HTTP-routes voor de pairing-flow in de SignalK-admin-context.
  // plugin.registerWithRouter = function (router) { pairing.mountRoutes(router, app); };

  return plugin;
};
