// The server stays up and keeps showing whole pages, whatever goes wrong
// underneath it.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { makeSandbox, startServer, request, postForm } from "./harness.mjs";

let sandbox;
let server;

before(async () => {
  sandbox = await makeSandbox();
  server = await startServer(sandbox);
});
after(async () => {
  await server?.stop();
  await sandbox?.cleanup();
});

test("a page half written by a refresh is never shown", async () => {
  const whole = (await request(server, "/review/")).body;
  assert.match(whole, /<\/html>\s*$/);
  const file = path.join(sandbox.out, "review", "index.html");
  // The moment in a refresh when the file is open but not finished.
  await fs.writeFile(file, whole.slice(0, 200));
  assert.match((await request(server, "/review/")).body, /<\/html>\s*$/, "the last finished page is shown");
  await fs.rm(file);
  assert.equal((await request(server, "/review/")).status, 200, "even with the file gone");
  assert.equal((await postForm(server, "/refresh", {})).status, 303);
  assert.match(await fs.readFile(file, "utf8"), /<\/html>\s*$/, "the next refresh writes it again");
});

test("an export that fails says so, and the server keeps running", async () => {
  const db = new Database(path.join(sandbox.data, "edgeboard.db"));
  try {
    db.exec("ALTER TABLE predictions RENAME TO hidden");
    const res = await request(server, "/export.csv");
    assert.equal(res.status, 500);
    assert.match(res.body, /Something went wrong/);
    assert.equal(server.exited(), null, "the server did not stop");
  } finally {
    db.exec("ALTER TABLE hidden RENAME TO predictions");
    db.close();
  }
  assert.equal((await request(server, "/export.csv")).status, 200, "and it works again afterwards");
});

test("a part of a page that breaks is named in the terminal, once, and the page still works", async () => {
  // Lineup history that answers with an error, as a bug in the app would.
  const broken = await makeSandbox({ withHistory: false });
  const db = new Database(path.join(broken.data, "history.db"));
  db.exec("CREATE VIEW team_box AS SELECT no_such_function(1) AS event_id");
  db.exec(`CREATE TABLE games (event_id TEXT PRIMARY KEY, season INTEGER, season_type INTEGER, date_utc TEXT, home_id TEXT, away_id TEXT,
    home_score INTEGER, away_score INTEGER, home_line REAL, lineups_done INTEGER DEFAULT 0, box_done INTEGER DEFAULT 0, open_line REAL, open_done INTEGER DEFAULT 0);
    INSERT INTO games VALUES ('1', 2027, 2, '2026-11-01T00:00Z', '1', '2', 101, 100, 2.5, 1, 1, 2.5, 1)`);
  db.close();
  const app = await startServer(broken);
  try {
    assert.equal((await request(app, "/insights/")).status, 200);
    assert.equal((await postForm(app, "/refresh", {})).status, 303);
    const lines = app.log().split("\n").filter((l) => /^Left out of the Insights page/.test(l));
    assert.equal(lines.length, 1, `said once, not on every refresh:\n${app.log()}`);
    assert.match(lines[0], /no_such_function/, "with the reason");
    assert.ok(!/^\s+at /m.test(app.log()), "and no stack trace");
  } finally {
    await app.stop();
    await broken.cleanup();
  }
});

test("missing downloads and an empty history are normal, so nothing is reported", async () => {
  const fresh = await makeSandbox({ withHistory: false, emptyCache: true });
  const app = await startServer(fresh, { failUrls: "/summary|/gamelog|/roster" });
  try {
    assert.equal((await request(app, "/review/")).status, 200);
    assert.equal((await request(app, "/insights/")).status, 200);
    assert.ok(!/Left out of/.test(app.log()), app.log());
  } finally {
    await app.stop();
    await fresh.cleanup();
  }
});
