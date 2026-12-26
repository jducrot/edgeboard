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
