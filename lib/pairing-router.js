// lib/pairing-router.js — admin-pagina voor pairing-status.
// Wordt gemount door index.js via plugin.registerWithRouter(router).
// Pad in admin: /plugins/mibato-signalk-plugin/pair

const pairing = require('./pairing');

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function renderPage({ state, code, boatName, server }) {
  let body;
  if (state === pairing.STATE.PAIRED) {
    body = `
      <h1>Gekoppeld aan ${escapeHtml(boatName || '<onbekend>')}</h1>
      <p>De plugin synct data naar ${escapeHtml(server)}.</p>
      <form method="POST" action="unpair">
        <button type="submit">Loskoppelen</button>
      </form>`;
  } else if (state === pairing.STATE.REPAIRING) {
    body = `
      <h1>Opnieuw koppelen vereist</h1>
      <p>Het vorige device-token is ingetrokken. Voer deze code in de Mibato-app in:</p>
      <div class="code">MIB-${escapeHtml(code || '????')}</div>
      <p>Open de Mibato-app → Instellingen → Boot koppelen.</p>`;
  } else if (state === pairing.STATE.PAIRING && code) {
    body = `
      <h1>Koppelcode</h1>
      <div class="code">MIB-${escapeHtml(code)}</div>
      <p>Open de Mibato-app → Instellingen → Boot koppelen, en voer deze code in.</p>
      <p class="muted">Server: ${escapeHtml(server)}</p>`;
  } else {
    body = `
      <h1>Koppelcode wordt aangevraagd…</h1>
      <p class="muted">Server: ${escapeHtml(server)}</p>`;
  }

  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<title>Mibato pairing</title>
<meta http-equiv="refresh" content="3">
<style>
  body {
    font-family: 'Source Sans 3', system-ui, -apple-system, sans-serif;
    max-width: 36rem;
    margin: 3rem auto;
    padding: 0 1.5rem;
    color: #1a1a1a;
    line-height: 1.5;
  }
  h1 { font-size: 1.5rem; margin: 0 0 1rem; }
  .code {
    font-size: 3rem;
    font-weight: 700;
    letter-spacing: 0.15em;
    background: #f3f3f3;
    padding: 1.25rem 1.5rem;
    border: 1px solid #d6d6d6;
    border-radius: 0.25rem;
    text-align: center;
    margin: 1.5rem 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .muted { color: #6b6b6b; font-size: 0.875rem; }
  button {
    background: var(--ds-steunkleur, #154273);
    color: white;
    border: 0;
    padding: 0.75rem 1.5rem;
    font-size: 1rem;
    cursor: pointer;
    border-radius: 0.25rem;
  }
  button:focus { outline: 3px solid #FEC213; outline-offset: 2px; }
</style>
</head>
<body>${body}</body>
</html>`;
}

// `ctx` is een object met getters (.store, .runner, .server) zodat handlers
// de actuele runtime-waarden ophalen — niet de snapshot van bij plugin-load.
function mountRoutes(router, ctx) {
  router.get('/pair', (_req, res) => {
    const store = ctx.store;
    if (!store) {
      res.status(503).type('html').send('<p>Plugin is niet actief. Zet hem op Enabled.</p>');
      return;
    }
    res.type('html').send(renderPage({
      state: pairing.getState(store),
      code: pairing.getPairingCode(store),
      boatName: pairing.getBoatName(store),
      server: ctx.server || pairing.DEFAULT_SERVER,
    }));
  });

  router.post('/unpair', (_req, res) => {
    const store = ctx.store;
    if (!store) { res.status(503).send('plugin inactive'); return; }
    pairing.unpair(store);
    if (ctx.runner) ctx.runner.start().catch(() => {});
    res.redirect('./pair');
  });
}

module.exports = { mountRoutes, renderPage };
