// Picks saved on one computer show up on the other, through a shared git
// repository. Two throwaway copies of EdgeBoard stand in for the Mac and
// the PC, and a local bare repository stands in for the private GitHub one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { makeSandbox, startServer, request, postForm, findOpenGame, waitFor } from "./harness.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** Pushes run in the background: wait until this text is in the shared repository. */
const pushed = (remote, text) =>
  waitFor(() => {
    try {
      return git("--git-dir", remote, "grep", "-l", text, "main", "--", "picks").trim() !== "";
    } catch {
      return false;
    }
  }, 30_000, () => `"${text}" was never pushed`);
const rows = (sandbox, gameId) => {
  const db = new Database(path.join(sandbox.data, "edgeboard.db"));
  try {
    return db.prepare("SELECT id, uid, pick, reasoning FROM predictions WHERE game_id = ?").all(gameId);
  } finally {
    db.close();
  }
};

test("a pick saved on one computer appears on the other, and updates flow back", async (t) => {
  try {
    git("--version");
  } catch {
    return t.skip("git is not installed");
  }
  const remoteDir = await fs.mkdtemp(path.join(os.tmpdir(), "edgeboard-remote-"));
  const remote = path.join(remoteDir, "picks.git");
  git("init", "--bare", "--quiet", remote);
  const mac = await makeSandbox();
  const pc = await makeSandbox();
  for (const s of [mac, pc]) git("clone", "--quiet", remote, path.join(s.data, "sync"));
  let macServer;
  let pcServer;
  try {
    macServer = await startServer(mac);
    const game = await findOpenGame(macServer);
    if (!game) return t.skip("no games open for picks on the current slates");
    const saved = await postForm(macServer, "/predict", {
      gameId: game.gameId,
      slateDate: game.slateDate,
      pick: "home",
      confidence: "3",
      reasoning: "Saved on the Mac",
    });
    assert.equal(saved.status, 303);
    await pushed(remote, "Saved on the Mac");
    const [onMac] = rows(mac, game.gameId);

    // The PC starts the next day and finds it.
    pcServer = await startServer(pc);
    const review = await request(pcServer, "/review/");
    assert.match(review.body, /Saved on the Mac/, "the Review page on the PC shows the Mac's pick");
    const [onPc] = rows(pc, game.gameId);
    assert.equal(onPc.uid, onMac.uid, "the same pick, not a copy");

    // Updated on the PC, then seen on the Mac after its next refresh.
    const updated = await postForm(pcServer, "/predict/update", {
      predictionId: String(onPc.id),
      gameId: game.gameId,
      slateDate: game.slateDate,
      pick: "away",
      confidence: "4",
      reasoning: "Changed my mind on the PC",
    });
    assert.equal(updated.status, 303, updated.body.slice(0, 300));
    await pushed(remote, "Changed my mind on the PC");
    assert.equal((await postForm(macServer, "/refresh", {})).status, 303);
    const [after] = rows(mac, game.gameId);
    assert.deepEqual([after.pick, after.reasoning], ["away", "Changed my mind on the PC"]);
    assert.equal(rows(mac, game.gameId).length, 1, "still one pick for the game");
  } finally {
    await macServer?.stop();
    await pcServer?.stop();
    await mac.cleanup();
    await pc.cleanup();
    await fs.rm(remoteDir, { recursive: true, force: true });
  }
});

test("saving a pick does not wait for a slow GitHub, and the pick still goes out", async (t) => {
  try {
    git("--version");
  } catch {
    return t.skip("git is not installed");
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "edgeboard-slow-"));
  const remote = path.join(dir, "picks.git");
  git("init", "--bare", "--quiet", remote);
  const mac = await makeSandbox();
  const clone = path.join(mac.data, "sync");
  git("clone", "--quiet", remote, clone);
  let server;
  try {
    server = await startServer(mac);
    const game = await findOpenGame(server);
    if (!game) return t.skip("no games open for picks on the current slates");
    // Meanwhile the other computer shared a pick for an older game.
    const uid = "11111111-2222-4333-8444-555555555555";
    const pc = path.join(dir, "pc");
    git("clone", "--quiet", remote, pc);
    await fs.mkdir(path.join(pc, "picks"));
    await fs.writeFile(path.join(pc, "picks", `${uid}.json`), JSON.stringify({
      uid, gameId: "1", gameDateEt: "2026-11-01", gameLabel: "BOS @ ATL", pick: "home", pickTeam: "ATL", confidence: 2,
      reasoning: "Shared by the other computer", snapshotJson: "{}", createdAtUtc: "2026-11-01T12:00:00.000Z",
    }));
    git("-C", pc, "add", "picks");
    git("-C", pc, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", "from the PC");
    git("-C", pc, "push", "--quiet", "origin", "HEAD:main");
    // From here on, every push takes 6 seconds longer.
    git("-C", clone, "config", "remote.origin.receivepack", "sleep 6; git-receive-pack");
    const saved = await postForm(server, "/predict", {
      gameId: game.gameId, slateDate: game.slateDate, pick: "home", confidence: "3", reasoning: "Saved while GitHub is slow",
    });
    assert.equal(saved.status, 303);
    assert.throws(() => git("--git-dir", remote, "grep", "Saved while GitHub is slow", "main"), "the page came back before the push was done");
    const card = await request(server, game.path);
    assert.match(card.body, /Saved while GitHub is slow/, "and it already shows the pick");
    await pushed(remote, "Saved while GitHub is slow");
    // Nobody pressed Refresh, and the pages are not old enough to rebuild.
    await waitFor(async () => (await request(server, "/review/")).body.includes("Shared by the other computer"), 15_000, () => "the other computer's pick never showed up");
  } finally {
    await server?.stop();
    await mac.cleanup();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
