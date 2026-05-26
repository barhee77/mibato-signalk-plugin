// index.js — Mibato SignalK-plugin entrypoint
//
// Vorm van het SignalK plugin-contract: een functie die `app` krijgt en een
// object teruggeeft met { id, name, description, schema, start, stop }.
// SignalK laadt deze module en rendert `schema` als config-UI.
//
// Cadens-instellingen komen NIET uit dit schema — die worden server-side per
// boot beheerd en via de ingest-response naar de plugin gepushed (zie
// lib/runtime-config.js).
//
// Governance: WP-mibato-signalk-plugin.md (functioneel) +
//             WP-mibato-signalk-plugin-detail.md (implementatie).

const { openStore } = require('./lib/store');
const { Recorder } = require('./lib/recorder');
const { Syncer } = require('./lib/syncer');
const { RuntimeConfig } = require('./lib/runtime-config');
const pairing = require('./lib/pairing');
const pairingRouter = require('./lib/pairing-router');

module.exports = function (app) {
  const plugin = {};
  plugin.id = 'mibato-signalk-plugin';
  plugin.name = 'Mibato';
  plugin.description =
    'Buffert, schoont op en synct vaartuigdata naar de Mibato centrale server.';

  plugin.schema = {
    type: 'object',
    properties: {
      server: {
        type: 'string',
        title: 'Mibato server',
        description:
          'Base URL van de Mibato-server. Beta: https://beta.mibato.app. Voor lokale dev een eigen URL invullen.',
        default: pairing.DEFAULT_SERVER,
        format: 'uri',
      },
    },
  };

  let runtime = null;

  plugin.start = function (options) {
    app.debug && app.debug('Mibato plugin start');

    const dataDir = typeof app.getDataDirPath === 'function'
      ? app.getDataDirPath()
      : __dirname; // fallback voor het lokale harnas
    const store = openStore(dataDir);

    const server = (options && options.server) || pairing.DEFAULT_SERVER;
    const runtimeConfig = new RuntimeConfig(store);

    const recorder = new Recorder({ app, store, options, runtimeConfig });
    const syncer = new Syncer({
      app, store, getToken: () => pairing.getToken(store), server, runtimeConfig,
    });
    const pairingRunner = new pairing.PairingRunner({ app, store, server });

    recorder.start();
    syncer.start();
    pairingRunner.start().catch((e) => {
      app.error && app.error('PairingRunner.start error: ' + e.message);
    });

    runtime = { store, recorder, syncer, pairingRunner, server, runtimeConfig };
  };

  plugin.stop = function () {
    app.debug && app.debug('Mibato plugin stop');
    if (!runtime) return;
    runtime.pairingRunner.stop();
    runtime.recorder.stop();
    runtime.syncer.stop();
    runtime.store.close();
    runtime = null;
  };

  // Admin-pagina voor pairing: /plugins/mibato-signalk-plugin/pair
  plugin.registerWithRouter = function (router) {
    pairingRouter.mountRoutes(router, {
      get store() { return runtime && runtime.store; },
      get runner() { return runtime && runtime.pairingRunner; },
      get server() { return runtime && runtime.server; },
    });
  };

  return plugin;
};
