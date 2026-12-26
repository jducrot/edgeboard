// Opening the databases is all or nothing: if an upgrade fails, nothing is
// half changed, and the next try starts clean.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "edgeboard-database-"));
process.env.EDGEBOARD_DATA_DIR = tmp;
const { getDb, listPredictions } = await import("../lib/db.mjs");
const { historyDb } = await import("../lib/history.mjs");

after(async () => {
  for (const open of [getDb, historyDb]) {
    try {
      open().close();
    } catch {
      // Never opened.
    }
  }
  await fs.rm(tmp, { recursive: true, force: true });
});

/** Change a database the way an earlier version, or damage, left it. */
function prepare(name, sql) {
  const d = new Database(path.join(tmp, name));
  d.exec(sql);
  const columns = (table) => d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  return { d, columns };
}

test("picks: an upgrade that fails changes nothing, and works once the cause is gone", () => {
  // An old database with two picks sharing one id, which the last step of
  // the upgrade cannot accept.
  const old = prepare("edgeboard.db", `
    CREATE TABLE predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, game_id TEXT NOT NULL, game_date_et TEXT NOT NULL,
      game_label TEXT NOT NULL, pick TEXT NOT NULL, pick_team TEXT NOT NULL, predicted_margin INTEGER,
      confidence INTEGER NOT NULL, reasoning TEXT NOT NULL, line_at_prediction TEXT, snapshot_json TEXT NOT NULL,
      created_at_utc TEXT NOT NULL, final_home_score INTEGER, final_away_score INTEGER, pick_correct INTEGER,
      reconciled_at_utc TEXT, retro_tags TEXT, retro_notes TEXT, retro_at_utc TEXT, uid TEXT
    );
    INSERT INTO predictions (game_id, game_date_et, game_label, pick, pick_team, confidence, reasoning, snapshot_json, created_at_utc, uid)
    VALUES ('1', '2026-11-01', 'A @ B', 'home', 'B', 3, 'one', '{}', '2026-11-01', 'same'),
           ('2', '2026-11-02', 'A @ B', 'home', 'B', 3, 'two', '{}', '2026-11-02', 'same');`);
  assert.throws(() => getDb(), /UNIQUE/);
  assert.throws(() => getDb(), /UNIQUE/, "a second try does not get a half-ready database");
  assert.ok(!old.columns("predictions").includes("sync_note"), "nothing was half upgraded");
  old.d.exec("UPDATE predictions SET uid = NULL WHERE game_id = '2'");
  old.d.close();
  assert.equal(listPredictions().length, 2, "both picks are there after the upgrade");
  assert.ok(listPredictions().every((p) => p.uid), "each with its own id");
});

test("lineup history: an upgrade that fails changes nothing, and works once the cause is gone", () => {
  const old = prepare("history.db", `
    CREATE TABLE games (
      event_id TEXT PRIMARY KEY, season INTEGER NOT NULL, season_type INTEGER NOT NULL, date_utc TEXT NOT NULL,
      home_id TEXT NOT NULL, away_id TEXT NOT NULL, home_score INTEGER, away_score INTEGER, home_line REAL,
      lineups_done INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO games VALUES ('1', 2027, 2, '2026-11-01', '1', '2', 0, 0, NULL, 0);
    CREATE TRIGGER stuck BEFORE DELETE ON games BEGIN SELECT RAISE(ABORT, 'simulated trouble'); END;`);
  assert.throws(() => historyDb(), /simulated trouble/);
  assert.throws(() => historyDb(), /simulated trouble/, "a second try does not get a half-ready database");
  assert.ok(!old.columns("games").includes("box_done"), "nothing was half upgraded");
  old.d.exec("DROP TRIGGER stuck");
  old.d.close();
  assert.equal(historyDb().prepare("SELECT COUNT(*) AS n FROM games").get().n, 0, "the 0-0 game is cleaned up");
});
