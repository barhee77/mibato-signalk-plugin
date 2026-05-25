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

function openStore(dataDir) {
  const db = new Database(path.join(dataDir, 'mibato.sqlite'));
  db.pragma('journal_mode = WAL');
  db.exec(DDL);

  return {
    db,

    insertPosition(s) {
      // TODO(§A.1): prepared statement + insert
      throw new Error('not implemented');
    },

    insertInstrument(s) {
      // TODO(§A.1)
      throw new Error('not implemented');
    },

    // Batch ophalen vanaf high-water (§A.3 stap 2)
    unsyncedSince(_acked) {
      // TODO
      throw new Error('not implemented');
    },

    // Prune na server-ack, met retentie-marge (§A.4 — 14d default)
    pruneAcked(_ackedSeq, _retentionMs) {
      // TODO
      throw new Error('not implemented');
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
