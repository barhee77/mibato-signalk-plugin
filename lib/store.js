// lib/store.js — durable lokale opslag (SQLite, WAL)
//
// DDL volgens WP-detail §A.1. Append-only samples + één state-tabel.
// `seq` is per-tabel monotoon en is de ack-sleutel richting de server.
//
// better-sqlite3 is synchroon (native module — build-tools vereist, zie README).

const path = require('path');
const Database = require('better-sqlite3');

const DDL = `
CREATE TABLE IF NOT EXISTS position_sample (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_utc     INTEGER NOT NULL,
  lat        REAL NOT NULL,
  lon        REAL NOT NULL,
  sog_ms     REAL,
  cog_rad    REAL,
  hdg_rad    REAL,
  hdg_mag_rad REAL,
  stw_ms     REAL,
  src        TEXT
);

CREATE TABLE IF NOT EXISTS instrument_sample (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  window_start   INTEGER NOT NULL,
  window_len_ms  INTEGER NOT NULL,
  path           TEXT NOT NULL,
  v_min          REAL,
  v_max          REAL,
  v_avg          REAL,
  v_last         REAL,
  n              INTEGER,
  src            TEXT
);

CREATE TABLE IF NOT EXISTS plugin_state (
  k TEXT PRIMARY KEY,
  v TEXT
);
`;

// Voegt een kolom toe als die nog niet bestaat. SQLite ondersteunt geen
// `ALTER TABLE ADD COLUMN IF NOT EXISTS`, dus we vragen het schema op via
// PRAGMA en doen de ALTER alleen wanneer nodig. Idempotent.
function addColumnIfMissing(db, table, column, typeDecl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (cols.some((c) => c.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${typeDecl}`);
}

function openStore(dataDir) {
  const db = new Database(path.join(dataDir, 'mibato.sqlite'));
  db.pragma('journal_mode = WAL');
  db.exec(DDL);
  // Migratie voor bestaande DB's (kolommen toegevoegd na v0.0.1).
  addColumnIfMissing(db, 'position_sample', 'hdg_mag_rad', 'REAL');
  addColumnIfMissing(db, 'position_sample', 'stw_ms', 'REAL');

  const insPosStmt = db.prepare(
    'INSERT INTO position_sample (ts_utc, lat, lon, sog_ms, cog_rad, hdg_rad, hdg_mag_rad, stw_ms, src) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insInstrStmt = db.prepare(
    'INSERT INTO instrument_sample (window_start, window_len_ms, path, v_min, v_max, v_avg, v_last, n, src) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const nullish = (v) => (v === undefined ? null : v);

  return {
    db,

    insertPosition(s) {
      insPosStmt.run(
        s.ts_utc,
        s.lat,
        s.lon,
        nullish(s.sog_ms),
        nullish(s.cog_rad),
        nullish(s.hdg_rad),
        nullish(s.hdg_mag_rad),
        nullish(s.stw_ms),
        nullish(s.src),
      );
    },

    insertInstrument(s) {
      insInstrStmt.run(
        s.window_start,
        s.window_len_ms,
        s.path,
        nullish(s.v_min),
        nullish(s.v_max),
        nullish(s.v_avg),
        nullish(s.v_last),
        nullish(s.n),
        nullish(s.src),
      );
    },

    // Batch ophalen vanaf high-water (§A.3 stap 2). `posSeq` en `instrSeq` zijn
    // de laatste ge-ackte seq per tabel; we sturen alles met seq > acked.
    unsyncedSince({ posSeq = 0, instrSeq = 0, limit = 5000 } = {}) {
      const positions = db
        .prepare('SELECT * FROM position_sample WHERE seq > ? ORDER BY seq LIMIT ?')
        .all(posSeq, limit);
      const instruments = db
        .prepare('SELECT * FROM instrument_sample WHERE seq > ? ORDER BY seq LIMIT ?')
        .all(instrSeq, limit);
      return { positions, instruments };
    },

    // Prune na server-ack, met retentie-marge (§A.4 — 14d default).
    // Verwijder ENKEL als (seq <= acked AND ts ouder dan retentie) — zo blijven
    // recente acked rijen lokaal voor offline-review (O3-scenario).
    pruneAcked({ posSeq = 0, instrSeq = 0, retentionMs = 14 * 24 * 3600 * 1000 } = {}) {
      const cutoff = Date.now() - retentionMs;
      const posInfo = db
        .prepare('DELETE FROM position_sample WHERE seq <= ? AND ts_utc < ?')
        .run(posSeq, cutoff);
      const instrInfo = db
        .prepare('DELETE FROM instrument_sample WHERE seq <= ? AND window_start < ?')
        .run(instrSeq, cutoff);
      return { positions: posInfo.changes, instruments: instrInfo.changes };
    },

    getState(k) {
      const row = db.prepare('SELECT v FROM plugin_state WHERE k = ?').get(k);
      return row ? row.v : null;
    },

    setState(k, v) {
      db.prepare(
        'INSERT INTO plugin_state (k, v) VALUES (?, ?) ' +
          'ON CONFLICT(k) DO UPDATE SET v = excluded.v'
      ).run(k, v);
    },

    close() {
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.close();
    },
  };
}

module.exports = { openStore, DDL };
