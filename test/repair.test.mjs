// EdgeBoard must recover on its own: from a short ESPN outage, from a sync
// that was cut off, and from a damaged pick file. No server and no network:
// downloads are simulated, and a local git repository stands in for GitHub.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Throwaway folders, set before anything opens a database.
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "edgeboard-repair-"));
process.env.EDGEBOARD_DATA_DIR = path.join(tmp, "data");
process.env.EDGEBOARD_CACHE_DIR = path.join(tmp, "cache");
delete process.env.EDGEBOARD_SYNC_DIR;
await fs.mkdir(process.env.EDGEBOARD_DATA_DIR, { recursive: true });

const D = await import("../lib/db.mjs");
const { historyDb, syncGameDetails } = await import("../lib/history.mjs");
const { teamAnalytics } = await import("../lib/teamstats.mjs");
const { getGameSummary } = await import("../lib/espn.mjs");
const { syncPicks, toRecord, checkRecord } = await import("../lib/picksync.mjs");

const realFetch = globalThis.fetch;
const realError = console.error;
let printed = [];
before(() => {
  console.error = (...parts) => printed.push(parts.join(" "));
});
after(async () => {
  globalThis.fetch = realFetch;
  console.error = realError;
  // Windows refuses to delete a database file that is still open.
  D.getDb().close();
  historyDb().close();
  await fs.rm(tmp, { recursive: true, force: true });
});

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** A finished game as ESPN describes it, with or without its box score. */
function gameSummary({ box = true, date = daysAgo(0) } = {}) {
  const side = (id, abbreviation, fg, tov) => ({
    team: { id, abbreviation },
    statistics: box
      ? [
          { name: "fieldGoalsMade-fieldGoalsAttempted", displayValue: fg },
          { name: "threePointFieldGoalsMade-threePointFieldGoalsAttempted", displayValue: "12-30" },
          { name: "freeThrowsMade-freeThrowsAttempted", displayValue: "18-22" },
          { name: "offensiveRebounds", displayValue: "10" },
          { name: "defensiveRebounds", displayValue: "35" },
          { name: "totalRebounds", displayValue: "45" },
          { name: "totalTurnovers", displayValue: tov },
        ]
      : [],
  });
  const player = (id, displayName) => ({ athlete: { id, displayName }, starter: true, stats: ["34"] });
  return {
    header: {
      competitions: [
        {
          date,
          status: { type: { state: "post", completed: true } },
          competitors: [
            { homeAway: "home", team: { id: "1", abbreviation: "ATL" }, score: "110" },
            { homeAway: "away", team: { id: "2", abbreviation: "BOS" }, score: "100" },
          ],
        },
      ],
    },
    boxscore: {
      teams: [side("1", "ATL", "42-85", "8"), side("2", "BOS", "37-88", "18")],
      players: box
        ? [
            { team: { id: "1" }, statistics: [{ names: ["MIN"], athletes: [player("11", "Home Player")] }] },
            { team: { id: "2" }, statistics: [{ names: ["MIN"], athletes: [player("22", "Away Player")] }] },
          ]
        : [],
    },
    winprobability: box ? [{ homeWinPercentage: 0.5 }, { homeWinPercentage: 1 }] : [],
  };
}

/* ------------------------- after an ESPN outage -------------------------- */

test("team stats built during an outage are not kept, whether every game failed or only some", async () => {
  for (const failing of [10, 3]) {
    let calls = 0;
    let down = true;
    const espn = {
      getTeamCompletedGames: async () => Array.from({ length: 10 }, (_, i) => ({ eventId: `${failing}-${i}`, dateUtc: daysAgo(i) })),
      getGameSummary: async (id) => {
        calls++;
        if (down && Number(id.split("-")[1]) < failing) throw new Error("simulated outage");
        return gameSummary();
      },
    };
    const during = await teamAnalytics("1", espn);
    if (failing === 10) assert.equal(during, null, "nothing to show while ESPN is down");
    else assert.equal(during.games, 7, "the games that loaded still count for now");
    down = false;
    const recovered = await teamAnalytics("1", espn);
    assert.equal(recovered?.games, 10, `all 10 games are back after ${failing} failed`);
    const before = calls;
    await teamAnalytics("1", espn);
    assert.equal(calls, before, "a complete result is reused");
  }
});

test("a finished game's details are stored for good only once ESPN has them", async () => {
  let body = gameSummary({ box: false });
  globalThis.fetch = async () => answer(body);
  const stored = (id) => existsSync(path.join(process.env.EDGEBOARD_CACHE_DIR, "summaries", `${id}.json`));
  await getGameSummary("7001");
  assert.equal(stored("7001"), false, "no box score yet, so it is asked for again later");
  body = gameSummary();
  await getGameSummary("7002");
  assert.equal(stored("7002"), true);
  body = gameSummary({ box: false, date: daysAgo(4) });
  await getGameSummary("7003");
  assert.equal(stored("7003"), true, "after 3 days ESPN is not going to fill it in");
});

test("lineup history keeps asking for a new game's box score, and gives up after 3 days", async () => {
  const d = historyDb();
  const add = d.prepare(`INSERT INTO games (event_id, season, season_type, date_utc, home_id, away_id, home_score, away_score)
    VALUES (?, 2027, 2, ?, '1', '2', 110, 100)`);
  add.run("8001", daysAgo(0));
  add.run("8002", daysAgo(4));
  const flags = (id) => {
    const g = d.prepare("SELECT lineups_done, box_done FROM games WHERE event_id = ?").get(id);
    return [g.lineups_done, g.box_done];
  };
  let body = gameSummary({ box: false });
  globalThis.fetch = async (url) => answer(String(url).includes("/odds") ? { items: [] } : body);
  await assert.rejects(syncGameDetails("8001"), /box score is not ready/);
  assert.deepEqual(flags("8001"), [0, 0], "still waiting, so the next sync asks again");
  await syncGameDetails("8002");
  assert.deepEqual(flags("8002"), [1, -1], "an old game without one is not asked for forever");
  body = gameSummary();
  await syncGameDetails("8001");
  assert.deepEqual(flags("8001"), [1, 1]);
});

const pickRow = (o = {}) => ({
  gameId: "9001",
  gameDateEt: daysAgo(0).slice(0, 10),
  gameLabel: "BOS @ ATL",
  pick: "away",
  pickTeam: "BOS",
  predictedMargin: null,
  confidence: 3,
  reasoning: "Better defense lately",
  lineAtPrediction: "ATL -2.5",
  snapshotJson: "{}",
  ...o,
});

test("Review's explanation of a game is saved only when the game's details were there", async () => {
  const id = D.insertPrediction(pickRow());
  D.reconcilePrediction(id, 110, 100, false);
  const journal = (await import("../site/_data/journal.js")).default;
  const items = async () => (await journal()).predictions.find((p) => p.id === id).autoRetroItems;

  globalThis.fetch = async () => {
    throw new Error("simulated outage");
  };
  assert.match((await items())[0], /Your pick: BOS/, "what is known still shows");
  assert.equal(D.getPrediction(id).auto_retro, null, "but it is not saved as the final word");

  globalThis.fetch = async (url) => (String(url).includes("/summary") ? answer(gameSummary()) : answer({}));
  assert.ok((await items()).some((t) => /^Factor: /.test(t)), "the details appear once ESPN answers");
  assert.match(D.getPrediction(id).auto_retro, /Factor: /, "and now it is saved");
});

test("a change to a pick that was graded meanwhile is reported, not lost in silence", () => {
  const id = D.insertPrediction(pickRow({ gameId: "9002" }));
  const change = pickRow({ gameId: "9002", reasoning: "Changed my mind" });
  assert.equal(D.updatePrediction(id, change), true);
  D.reconcilePrediction(id, 110, 100, false);
  assert.equal(D.updatePrediction(id, { ...change, reasoning: "Too late" }), false);
  assert.equal(D.getPrediction(id).reasoning, "Changed my mind");
});

/* ----------------------------- pick syncing ------------------------------ */

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const hasGit = (() => {
  try {
    git("--version");
    return true;
  } catch {
    return false;
  }
})();
const SYNC = path.join(process.env.EDGEBOARD_DATA_DIR, "sync");
const remote = path.join(tmp, "picks.git");
const record = (o = {}) => ({
  ...toRecord({}),
  ...pickRow({ gameId: String(Math.floor(Math.random() * 1e9)) }),
  uid: randomUUID(),
  createdAtUtc: daysAgo(1),
  ...o,
});
/** Another computer pushes files to the shared repository. */
async function pushFromElsewhere(files) {
  const other = await fs.mkdtemp(path.join(tmp, "other-"));
  git("clone", "--quiet", remote, other);
  await fs.mkdir(path.join(other, "picks"), { recursive: true });
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(other, "picks", name), text);
  git("-C", other, "add", "picks");
  git("-C", other, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", "from elsewhere");
  git("-C", other, "push", "--quiet", "origin", "HEAD:main");
}
const localPick = (uid) => D.listPredictions().find((p) => p.uid === uid);
const pushedFile = (uid) => JSON.parse(git("--git-dir", remote, "show", `main:picks/${uid}.json`));

test("sync: a damaged pick file is named and skipped, and every other pick still comes in", { skip: !hasGit && "git is not installed" }, async () => {
  git("init", "--bare", "--quiet", "--initial-branch=main", remote);
  git("clone", "--quiet", remote, SYNC);
  await syncPicks(); // the picks from the tests above go out
  const good = record();
  const { confidence, ...noConfidence } = record();
  const escaping = record({ uid: "../../../stolen" });
  await pushFromElsewhere({
    [`${good.uid}.json`]: JSON.stringify(good),
    [`${noConfidence.uid}.json`]: JSON.stringify(noConfidence),
    "cut-off.json": '{"uid": "abc',
    "escaping.json": JSON.stringify(escaping),
  });
  printed = [];
  await syncPicks();
  assert.ok(localPick(good.uid), "the good pick came in");
  assert.equal(localPick(noConfidence.uid), undefined);
  assert.equal(localPick(escaping.uid), undefined, "an id that is not an id is refused");
  assert.equal(existsSync(path.join(tmp, "stolen.json")), false, "nothing is written outside the picks folder");
  const said = printed.join("\n");
  assert.match(said, new RegExp(`${noConfidence.uid}\\.json.*confidence`));
  assert.match(said, /cut-off\.json/);
  assert.match(said, /escaping\.json/);
  printed = [];
  await syncPicks();
  assert.deepEqual(printed, [], "said once, not on every refresh");
});

test("sync: a pick file is checked field by field", () => {
  assert.equal(checkRecord(record()).problem, null);
  const { retroNotes, updatedAtUtc, ...older } = record();
  assert.equal(checkRecord(older).problem, null, "optional fields may be missing");
  assert.equal(checkRecord(older).record.retroNotes, null, "and are filled in as empty");
  for (const [field, value] of [
    ["uid", "../x"],
    ["gameId", "1/../2"],
    ["gameDateEt", "yesterday"],
    ["pick", "both"],
    ["pickTeam", 7],
    ["confidence", 9],
    ["reasoning", null],
    ["snapshotJson", "{oops"],
    ["createdAtUtc", "never"],
    ["updatedAtUtc", 5],
    ["predictedMargin", "4"],
  ]) {
    assert.match(checkRecord(record({ [field]: value })).problem ?? "", new RegExp(field), `${field} = ${value}`);
  }
  assert.ok(checkRecord(null).problem);
  assert.ok(checkRecord([]).problem);
});

test("sync: a sync that was cut off before its commit finishes on the next one", { skip: !hasGit && "git is not installed" }, async () => {
  const [mine] = D.listPredictions();
  const file = path.join(SYNC, "picks", `${mine.uid}.json`);
  assert.ok(existsSync(file), "this pick was synced before");
  // The pick changed and its file was written, but the commit never ran.
  D.saveRetro(mine.id, "Note written before the cut");
  await fs.writeFile(file, `${JSON.stringify(toRecord(D.getPrediction(mine.id)), null, 2)}\n`);
  // Another tracked file is gone from the folder.
  const other = D.listPredictions().find((p) => p.uid !== mine.uid);
  await fs.rm(path.join(SYNC, "picks", `${other.uid}.json`));
  // So is one this computer could not write again: it was never imported.
  await fs.rm(path.join(SYNC, "picks", "cut-off.json"));
  const elsewhere = record();
  await pushFromElsewhere({ [`${elsewhere.uid}.json`]: JSON.stringify(elsewhere) });

  printed = [];
  const result = await syncPicks();
  assert.deepEqual(printed, [], "no problem to report");
  assert.equal(result.pushed, true);
  assert.ok(localPick(elsewhere.uid), "the other computer's pick came in");
  assert.equal(pushedFile(mine.uid).retroNotes, "Note written before the cut", "and the change here went out");
  assert.equal(pushedFile(other.uid).uid, other.uid, "a missing file is put back, never deleted for everyone");
  assert.match(git("--git-dir", remote, "show", "main:picks/cut-off.json"), /abc/, "even one that was not imported here");
});

test("sync: a rebase that was cut off is undone, and syncing carries on", { skip: !hasGit && "git is not installed" }, async () => {
  // Both computers changed the same file, and git stopped in the middle.
  const [mine] = D.listPredictions();
  const name = `${mine.uid}.json`;
  await pushFromElsewhere({ [name]: JSON.stringify({ ...toRecord(mine), retroNotes: "From elsewhere", retroAtUtc: daysAgo(3) }) });
  await fs.writeFile(path.join(SYNC, "picks", name), JSON.stringify({ ...toRecord(mine), retroNotes: "From here" }));
  const as = ["-C", SYNC, "-c", "user.name=t", "-c", "user.email=t@localhost"];
  git(...as, "commit", "--quiet", "-am", "local change");
  assert.throws(() => git(...as, "pull", "--rebase", "origin", "main"));
  assert.ok(existsSync(path.join(SYNC, ".git", "rebase-merge")), "stopped in the middle");

  printed = [];
  const result = await syncPicks();
  assert.deepEqual(printed, []);
  assert.equal(result.pushed, true);
  assert.equal(git("-C", SYNC, "status", "--porcelain"), "", "nothing left over");
  assert.equal(pushedFile(mine.uid).uid, mine.uid);
});

test("sync: a leftover git lock is explained in plain words, and nothing is lost", { skip: !hasGit && "git is not installed" }, async () => {
  const lock = path.join(SYNC, ".git", "index.lock");
  const [mine] = D.listPredictions();
  D.saveRetro(mine.id, "Written while git was locked");
  await fs.writeFile(lock, "");
  printed = [];
  await syncPicks();
  assert.match(printed.join("\n"), /index\.lock/);
  assert.match(printed.join("\n"), /If no git command is running, delete/);
  await fs.rm(lock);
  await syncPicks();
  assert.equal(pushedFile(mine.uid).retroNotes, "Written while git was locked", "it goes out once the lock is gone");
});
