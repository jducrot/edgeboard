// Saving picks must be reliable: one pick per game however the button is
// pressed, and a pick still saves when part of ESPN is down.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import { makeSandbox, startServer, postForm, findOpenGame } from "./harness.mjs";

let sandbox;
let game;

const picksFor = (gameId) => {
  const db = new Database(path.join(sandbox.data, "edgeboard.db"));
  try {
    return db.prepare("SELECT * FROM predictions WHERE game_id = ?").all(gameId);
  } finally {
    db.close();
  }
};
const deletePicks = (gameId) => {
  const db = new Database(path.join(sandbox.data, "edgeboard.db"));
  db.prepare("DELETE FROM predictions WHERE game_id = ?").run(gameId);
  db.close();
};
const pickForm = (reasoning) => ({
  gameId: game.gameId,
  slateDate: game.slateDate,
  pick: "home",
  predictedMargin: "4",
  confidence: "3",
  reasoning,
});

before(async () => {
  sandbox = await makeSandbox({ emptyCache: true });
});
after(async () => {
  await sandbox?.cleanup();
});

test("a double-clicked save stores one pick, and both clicks land on the card", async (t) => {
  const first = await startServer(sandbox);
  game = await findOpenGame(first);
  await first.stop();
  if (!game) return t.skip("no games open for picks on the current slates");
  // A fresh server with nothing cached and slow odds, so saving has to wait
  // on ESPN: the moment a second click can slip in.
  await fs.rm(sandbox.cache, { recursive: true, force: true });
  const server = await startServer(sandbox, { slowUrls: "/odds" });
  try {
    const form = pickForm("Double click test");
    const [a, b] = await Promise.all([postForm(server, "/predict", form), postForm(server, "/predict", form)]);
    assert.deepEqual([a.status, b.status], [303, 303], `${a.body.slice(0, 200)} ${b.body.slice(0, 200)}`);
    assert.equal(picksFor(game.gameId).length, 1, "exactly one pick saved");
    // A different pick for the same game is still refused.
    const other = await postForm(server, "/predict", { ...form, pick: "away", reasoning: "A second opinion" });
    assert.equal(other.status, 400);
    assert.match(other.body, /You already have a pick for this game/);
    assert.equal(picksFor(game.gameId).length, 1);
  } finally {
    await server.stop();
  }
});

test("a pick still saves when the injury report and standings cannot be downloaded", async (t) => {
  if (!game) return t.skip("no games open for picks on the current slates");
  deletePicks(game.gameId);
  // Nothing saved to fall back on, and those two downloads fail.
  await fs.rm(sandbox.cache, { recursive: true, force: true });
  const server = await startServer(sandbox, { failUrls: "/injuries|/standings" });
  try {
    const saved = await postForm(server, "/predict", pickForm("Saved while ESPN injuries were down"));
    assert.equal(saved.status, 303, `not saved: ${saved.body.slice(0, 300)}`);
    const [row] = picksFor(game.gameId);
    assert.ok(row, "the pick is in the database");
    const snap = JSON.parse(row.snapshot_json);
    assert.deepEqual(snap.homeInjuries, [], "the missing injury report is recorded as empty");
    assert.equal(snap.homeForm, null, "the missing standings are recorded as unknown");
  } finally {
    await server.stop();
  }
});

/* ------------------------------- quick picks ------------------------------- */

const { favoriteSide } = await import("../lib/slateview.mjs");

/** Game ids the board offers to pick in bulk (The rest, with a favorite). */
async function boardGames(server, slatePath) {
  const { request } = await import("./harness.mjs");
  const { body } = await request(server, slatePath);
  return [...body.matchAll(/<input type="checkbox" name="game" value="(\d+)"/g)].map((m) => m[1]);
}

test("changing a pick that already has a result is refused with the reason, not dropped", async (t) => {
  if (!game) return t.skip("no games open for picks on the current slates");
  deletePicks(game.gameId);
  const server = await startServer(sandbox);
  try {
    assert.equal((await postForm(server, "/predict", pickForm("Saved before the result"))).status, 303);
    const [row] = picksFor(game.gameId);
    // The game is graded while the change is being saved.
    const db = new Database(path.join(sandbox.data, "edgeboard.db"));
    db.prepare("UPDATE predictions SET reconciled_at_utc = ?, pick_correct = 1 WHERE id = ?").run(new Date().toISOString(), row.id);
    db.close();
    const res = await postForm(server, "/predict/update", { ...pickForm("Changed after the result"), predictionId: String(row.id) });
    assert.equal(res.status, 400);
    assert.match(res.body, /already has a result, so the pick can no longer change/);
    assert.equal(picksFor(game.gameId)[0].reasoning, "Saved before the result");
  } finally {
    deletePicks(game.gameId);
    await server.stop();
  }
});

test("a quick pick from a card saves the side, confidence, a note, and only what really backed it", async (t) => {
  if (!game) return t.skip("no games open for picks on the current slates");
  deletePicks(game.gameId);
  // No line: so "market" cannot back either side, whatever the page sent.
  await fs.rm(sandbox.cache, { recursive: true, force: true });
  const server = await startServer(sandbox, { failUrls: "/odds" });
  try {
    const quick = { gameId: game.gameId, slateDate: game.slateDate, from: "card", pick: "away", "basis-away": "market,stats,<b>evil</b>" };
    const missing = await postForm(server, "/predict/quick", quick);
    assert.equal(missing.status, 400, "no confidence, no pick");
    assert.match(missing.body, /Choose how sure you are/);
    assert.equal(picksFor(game.gameId).length, 0);

    const saved = await postForm(server, "/predict/quick", { ...quick, confidence: "4" });
    assert.equal(saved.status, 303, saved.body.slice(0, 300));
    assert.match(saved.headers.location, new RegExp(`#pick-${game.gameId}$`));
    const [row] = picksFor(game.gameId);
    assert.equal(row.pick, "away");
    assert.equal(row.confidence, 4);
    assert.equal(row.reasoning, "Quick pick: went with the stats.");
    assert.deepEqual(JSON.parse(row.snapshot_json).quickPick, { from: "card", basis: ["stats"] });

    // Pressing the same button again lands on the card; the other side is refused.
    const again = await postForm(server, "/predict/quick", { ...quick, confidence: "4" });
    assert.equal(again.status, 303);
    const other = await postForm(server, "/predict/quick", { ...quick, confidence: "4", pick: "home" });
    assert.equal(other.status, 400);
    assert.equal(picksFor(game.gameId).length, 1);
  } finally {
    await server.stop();
  }
});

test("the board's bulk pick saves only favorites from the line, and lists what it skipped", async (t) => {
  if (!game) return t.skip("no games open for picks on the current slates");
  const server = await startServer(sandbox);
  try {
    // The card test above left a pick on `game`: it must be skipped.
    const form = [
      ["slateDate", game.slateDate],
      ["from", "board"],
      ["confidence", "2"],
      ["game", game.gameId],
      ["game", "999999999"],
      // A side sent by the browser is ignored: the line decides.
      ["pick", "away"],
    ];
    const ids = (await boardGames(server, game.path)).filter((id) => id !== game.gameId);
    const target = ids[0];
    if (target) deletePicks(target), form.push(["game", target]);
    const res = await postForm(server, "/predict/quick", form);
    assert.match(res.body, /already picked\./, "the game picked on its card is skipped");
    assert.match(res.body, /Game 999999999: not on this slate\./);
    assert.equal(picksFor(game.gameId).length, 1, "the earlier pick is untouched");
    if (!target) return t.skip("no game with a posted favorite in The rest right now");
    assert.equal(res.status, 200, "some saved, some skipped");
    const [row] = picksFor(target);
    const snap = JSON.parse(row.snapshot_json);
    assert.equal(row.pick, favoriteSide(snap.odds?.details, snap.game), "the saved side is the line's favorite");
    assert.equal(row.confidence, 2);
    assert.equal(row.reasoning, "Quick pick: went with the market favorite.");
    assert.deepEqual(snap.quickPick, { from: "board", basis: ["market"] });
  } finally {
    await server.stop();
  }
});

test("the board's bulk pick skips games without a line, and refuses an empty or forged list", async (t) => {
  if (!game) return t.skip("no games open for picks on the current slates");
  deletePicks(game.gameId);
  await fs.rm(sandbox.cache, { recursive: true, force: true });
  const server = await startServer(sandbox, { failUrls: "/odds" });
  try {
    const base = [["slateDate", game.slateDate], ["from", "board"], ["confidence", "3"]];
    const none = await postForm(server, "/predict/quick", [...base, ["game", game.gameId]]);
    assert.equal(none.status, 400, "nothing could be saved");
    assert.match(none.body, /No picks saved/);
    assert.match(none.body, /no favorite, because no spread is posted or the line is even/);
    assert.equal(picksFor(game.gameId).length, 0);
    assert.equal((await postForm(server, "/predict/quick", base)).status, 400, "no games checked");
    const forged = await postForm(server, "/predict/quick", [...base, ["game", "12; DROP"]]);
    assert.equal(forged.status, 400);
    assert.match(forged.body, /Missing or invalid game reference/);
  } finally {
    await server.stop();
  }
});

test("a pick that finishes saving after the scheduled start is refused, from every form", async (t) => {
  if (!game) return t.skip("no games open for picks on the current slates");
  const threeDays = 3 * 24 * 60 * 60 * 1000;
  // The odds answer slowly, and the game's start passes before they do.
  const slowStart = async () => {
    await fs.rm(sandbox.cache, { recursive: true, force: true });
    return startServer(sandbox, { slowUrls: "/odds", clockJumpMs: threeDays });
  };
  const refused = (res, where) => {
    assert.equal(res.status, 400, `${where}: ${res.body.slice(0, 200)}`);
    assert.match(res.body, /scheduled start time has passed/, where);
  };
  deletePicks(game.gameId);
  let server = await slowStart();
  try {
    const quick = [["gameId", game.gameId], ["slateDate", game.slateDate], ["confidence", "3"]];
    const [form, card, board] = await Promise.all([
      postForm(server, "/predict", pickForm("Saved a moment too late")),
      postForm(server, "/predict/quick", [...quick, ["from", "card"], ["pick", "home"]]),
      postForm(server, "/predict/quick", [...quick, ["from", "board"], ["game", game.gameId]]),
    ]);
    refused(form, "the form");
    refused(card, "a card's quick pick");
    refused(board, "the board");
    assert.equal(picksFor(game.gameId).length, 0);
  } finally {
    await server.stop();
  }
  server = await startServer(sandbox);
  assert.equal((await postForm(server, "/predict", pickForm("Saved in good time"))).status, 303);
  await server.stop();
  const [row] = picksFor(game.gameId);
  server = await slowStart();
  try {
    refused(await postForm(server, "/predict/update", { ...pickForm("Changed too late"), predictionId: String(row.id) }), "a change");
    assert.equal(picksFor(game.gameId)[0].reasoning, "Saved in good time");
  } finally {
    await server.stop();
    deletePicks(game.gameId);
  }
});
