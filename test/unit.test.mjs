// Fast checks of individual pieces. No server, no network.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Point the app's data folder at a throwaway one before anything opens a
// database. Each test file runs in its own process, so this stays local.
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "edgeboard-unit-"));
process.env.EDGEBOARD_DATA_DIR = tmp;
process.on("exit", () => {
  // Windows refuses to delete a database file that is still open, so close
  // the app's two databases first. (Opening one here to close it is harmless.)
  for (const open of [getDb, historyDb]) {
    try {
      open().close();
    } catch {
      // Already closed, or never importable: nothing to release.
    }
  }
  rmSync(tmp, { recursive: true, force: true });
});

const { wordmarkViolations, WORDMARK } = await import("../lib/wordmark.mjs");
const { createBuildQueue } = await import("../lib/build-queue.mjs");
const { csvCell, picksCsv } = await import("../lib/export.mjs");
const { backupPicks } = await import("../lib/backup.mjs");
const { insertPrediction, getDb } = await import("../lib/db.mjs");
const { historyDb } = await import("../lib/history.mjs");

test("wordmark: the exact form passes and every altered form is caught", () => {
  assert.deepEqual(wordmarkViolations(`Welcome to ${WORDMARK}.`), []);
  for (const bad of ["Edgeboard", "edgeBoard", "EDGEBOARD", "Edge Board", "edge-board", "EdgeBOARD"]) {
    assert.deepEqual(wordmarkViolations(`<p>${bad}</p>`), [bad], `should catch "${bad}"`);
  }
  assert.deepEqual(wordmarkViolations("an edge on the board"), []);
});

test("save during a refresh: the page shown includes the new pick", async () => {
  let saved = false;
  let builds = 0;
  const doBuild = async () => {
    builds++;
    const sawPick = saved;
    await new Promise((r) => setTimeout(r, 200));
    return sawPick;
  };
  const q = createBuildQueue(doBuild);
  const running = q.rebuild(); // A background refresh starts.
  await new Promise((r) => setTimeout(r, 50));
  saved = true; // A pick is saved mid-refresh.
  const first = q.rebuildAfterChange();
  const second = q.rebuildAfterChange(); // Another save in the same window.
  assert.equal(await running, false, "the running refresh started before the save");
  assert.equal(await first, true, "the save's refresh must include the pick");
  assert.equal(first, second, "two saves share one follow-up refresh");
  assert.equal(builds, 2);
});

test("save after a failed refresh still gets a refresh", async () => {
  let calls = 0;
  const q = createBuildQueue(async () => {
    calls++;
    if (calls === 1) {
      await new Promise((r) => setTimeout(r, 50));
      throw new Error("offline");
    }
    return "ok";
  });
  const failing = q.rebuild().catch(() => "failed");
  const after = q.rebuildAfterChange();
  assert.equal(await failing, "failed");
  assert.equal(await after, "ok");
});

test("CSV cells: quoting and spreadsheet formula safety", () => {
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(7), "7");
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('says "hi", twice'), '"says ""hi"", twice"');
  assert.equal(csvCell("line one\nline two"), '"line one\nline two"');
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell("-5 pts"), "'-5 pts");
  assert.equal(csvCell("@cmd"), "'@cmd");
});

function addPick(reasoning) {
  return insertPrediction({
    gameId: "999",
    gameDateEt: "2026-11-15",
    gameLabel: "AAA @ BBB",
    pick: "home",
    pickTeam: "BBB",
    predictedMargin: 4,
    confidence: 3,
    reasoning,
    lineAtPrediction: "BBB -2.5",
    snapshotJson: "{}",
  });
}

test("CSV export: every pick, with tricky text kept intact", () => {
  addPick('Rest edge, "big" one\nand =SUM(A1) is just text');
  const csv = picksCsv();
  assert.ok(csv.startsWith("﻿Game date,Game,Pick"), "header row with byte-order mark");
  assert.ok(csv.includes('"Rest edge, ""big"" one\nand =SUM(A1) is just text"'));
  assert.ok(csv.includes("AAA @ BBB,BBB,4,3,"));
  assert.ok(csv.includes(",Pending,"));
});

test("backups: one per day, newest 14 kept, and each copy is readable", async () => {
  const dir = path.join(tmp, "backups-test");
  const day = (n) => new Date(Date.UTC(2026, 10, 1 + n, 12));
  for (let n = 0; n < 16; n++) {
    assert.ok(await backupPicks({ dir, now: day(n) }), `day ${n} writes a backup`);
  }
  assert.equal(await backupPicks({ dir, now: day(15) }), null, "a second run the same day writes nothing");
  const files = (await fs.readdir(dir)).sort();
  assert.equal(files.length, 14);
  assert.equal(files[0], "edgeboard-picks-2026-11-03.db", "the two oldest were removed");

  const Database = (await import("better-sqlite3")).default;
  const copy = new Database(path.join(dir, files.at(-1)), { readonly: true });
  const n = copy.prepare("SELECT COUNT(*) AS n FROM predictions").get().n;
  copy.close();
  assert.equal(n, getDb().prepare("SELECT COUNT(*) AS n FROM predictions").get().n);
});

/* ---------------------- games that were never played --------------------- */

const { parseScoreboard, slateDateEt } = await import("../lib/espn.mjs");

// Shapes copied from ESPN's real scoreboard, trimmed to the fields read.
const espnEvent = ({ id, state, completed, name, detail, homeScore, awayScore }) => ({
  id,
  date: "2025-01-10T03:30Z",
  name: "Charlotte Hornets at Los Angeles Lakers",
  shortName: "CHA @ LAL",
  status: { type: { state, completed, name, detail } },
  competitions: [
    {
      competitors: [
        { homeAway: "home", score: homeScore, team: { id: "13", abbreviation: "LAL", displayName: "Los Angeles Lakers" } },
        { homeAway: "away", score: awayScore, team: { id: "30", abbreviation: "CHA", displayName: "Charlotte Hornets" } },
      ],
    },
  ],
});

test("a postponed game is never treated as played, and one odd event cannot break a day", () => {
  const games = parseScoreboard({
    events: [
      // ESPN reports a postponed game as over, 0-0, with completed false.
      espnEvent({ id: "1", state: "post", completed: false, name: "STATUS_POSTPONED", detail: "Postponed", homeScore: "0", awayScore: "0" }),
      espnEvent({ id: "2", state: "post", completed: true, name: "STATUS_FINAL", detail: "Final", homeScore: "112", awayScore: "104" }),
      { id: "3", status: { type: { state: "pre" } }, competitions: [{ competitors: [] }] },
      espnEvent({ id: "4", state: "pre", completed: false, name: "STATUS_SCHEDULED", detail: "7:30 PM", homeScore: "", awayScore: "" }),
    ],
  });
  assert.deepEqual(games.map((g) => g.id), ["1", "2", "4"], "the event without teams is skipped, the rest kept");
  const [postponed, final, upcoming] = games;
  assert.equal(postponed.statusState, "off");
  assert.equal(postponed.statusDetail, "Postponed");
  assert.equal(final.statusState, "post");
  assert.deepEqual([final.home.score, final.away.score], [112, 104]);
  assert.equal(upcoming.statusState, "pre");
  assert.deepEqual([upcoming.home.score, upcoming.away.score], [null, null], "an empty score is unknown, not 0");
});

test("lineup history drops postponed games stored as 0-0 by older versions", async () => {
  const Database = (await import("better-sqlite3")).default;
  const file = path.join(tmp, "history.db");
  const old = new Database(file);
  old.exec(`CREATE TABLE games (event_id TEXT PRIMARY KEY, season INTEGER NOT NULL, season_type INTEGER NOT NULL,
    date_utc TEXT NOT NULL, home_id TEXT NOT NULL, away_id TEXT NOT NULL, home_score INTEGER, away_score INTEGER,
    home_line REAL, lineups_done INTEGER NOT NULL DEFAULT 0)`);
  const ins = old.prepare("INSERT INTO games VALUES (?, 2026, 2, '2026-01-09T01:00Z', '4', '14', ?, ?, NULL, ?)");
  ins.run("postponed", 0, 0, -1);
  ins.run("real", 110, 99, 1);
  old.close();
  const { historyDb } = await import("../lib/history.mjs");
  const ids = historyDb().prepare("SELECT event_id FROM games ORDER BY event_id").all().map((r) => r.event_id);
  assert.deepEqual(ids, ["real"]);
  // The same upgrade adds the opening-spread columns and keeps the game.
  const real = historyDb().prepare("SELECT home_score, open_line, open_done FROM games WHERE event_id = 'real'").get();
  assert.deepEqual(real, { home_score: 110, open_line: null, open_done: 0 }, "an old game is kept, waiting for its opening line");
});

/* ----------------------------- slate dates ------------------------------ */

test("slate dates move by calendar days, even across daylight-saving changes", () => {
  const cases = [
    // 11:30 PM Saturday before clocks spring forward (Sunday March 14, 2027).
    ["2027-03-14T04:30:00Z", { "-1": "20270312", 0: "20270313", 1: "20270314" }],
    // 12:30 AM Monday right after it.
    ["2027-03-15T04:30:00Z", { "-1": "20270314", 0: "20270315", 1: "20270316" }],
    // 11:30 PM Saturday before clocks fall back (Sunday November 7, 2027).
    ["2027-11-07T03:30:00Z", { "-1": "20271105", 0: "20271106", 1: "20271107" }],
    // 12:30 AM Monday right after it.
    ["2027-11-08T05:30:00Z", { "-1": "20271107", 0: "20271108", 1: "20271109" }],
    // An ordinary evening: 9 PM Eastern is already the next day in UTC.
    ["2026-11-16T02:00:00Z", { "-1": "20261114", 0: "20261115", 1: "20261116" }],
  ];
  for (const [at, expected] of cases) {
    for (const [offset, ymd] of Object.entries(expected)) {
      assert.equal(slateDateEt(Number(offset), Date.parse(at)), ymd, `${at} with offset ${offset}`);
    }
  }
});

test("picks close at the scheduled start, even before ESPN says the game is live", async () => {
  const { picksOpen } = await import("../lib/espn.mjs");
  const start = Date.parse("2026-11-16T00:30:00Z");
  const game = { statusState: "pre", dateUtc: "2026-11-16T00:30Z" };
  assert.equal(picksOpen(game, start - 60_000), true, "a minute before the start");
  assert.equal(picksOpen(game, start), false, "at the scheduled start");
  assert.equal(picksOpen(game, start + 60_000), false, "a minute after, while the cached status still says pre");
  assert.equal(picksOpen({ ...game, statusState: "in" }, start - 60_000), false, "already live");
  assert.equal(picksOpen({ ...game, statusState: "off" }, start - 60_000), false, "postponed");
});

test("a month of lineup history is final only once it ended a few days ago", async () => {
  const { monthIsFinal } = await import("../lib/history.mjs");
  // 8 PM Eastern on November 30 is already December 1 in UTC.
  assert.equal(monthIsFinal("202611", new Date("2026-12-01T01:00:00Z")), false, "games still being played");
  assert.equal(monthIsFinal("202611", new Date("2026-12-03T23:00:00Z")), false);
  assert.equal(monthIsFinal("202611", new Date("2026-12-04T00:00:00Z")), true);
  assert.equal(monthIsFinal("202612", new Date("2027-01-04T00:00:00Z")), true, "December rolls into the next year");
  assert.equal(monthIsFinal("202612", new Date("2026-12-20T00:00:00Z")), false, "the current month");
});

test("lineups: a box score that failed to load is not counted as a missed game", async () => {
  const { rankPlayers } = await import("../lib/starters.mjs");
  const box = (starter) => ({
    boxscore: {
      players: [
        {
          team: { id: "1" },
          statistics: [
            {
              names: ["MIN", "PTS"],
              athletes: [{ athlete: { id: "9", displayName: "Test Player", position: { abbreviation: "G" } }, starter, stats: ["34", "20"] }],
            },
          ],
        },
      ],
    },
  });
  const games = [1, 2, 3].map((i) => ({ eventId: String(i), dateUtc: `2026-11-1${i}T00:00Z` }));
  // The most recent game's box score failed (null); he played the two before.
  const [p] = rankPlayers([null, box(true), box(true)], games, "1", null);
  assert.equal(p.name, "Test Player");
  assert.equal(p.missedRecent, 0, "unknown is not the same as missed");
});

test("lineups: one built around a failed download is not reused", async () => {
  const { teamStarters } = await import("../lib/starters.mjs");
  let summaryCalls = 0;
  let failNext = true;
  const espn = {
    getTeamCompletedGames: async () => [1, 2].map((i) => ({ eventId: `m${i}`, dateUtc: `2026-11-1${i}T00:00Z` })),
    getTeamRosterIds: async () => new Set(["9"]),
    getAthleteGamelog: async () => null,
    getGameSummary: async () => {
      summaryCalls++;
      if (failNext) throw new Error("simulated download failure");
      return { boxscore: { players: [] } };
    },
  };
  await teamStarters("memo-test", espn);
  const afterFirst = summaryCalls;
  failNext = false;
  await teamStarters("memo-test", espn);
  assert.ok(summaryCalls > afterFirst, "the second call downloads again instead of reusing the failed result");
  const afterSecond = summaryCalls;
  await teamStarters("memo-test", espn);
  assert.equal(summaryCalls, afterSecond, "a complete result is reused");
});

test("odd ESPN ids never reach a download address", async () => {
  const { getAthleteGamelog, getOdds } = await import("../lib/espn.mjs");
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("no network in this test");
  };
  try {
    await assert.rejects(getAthleteGamelog("../../teams/1"), /Not an ESPN athlete id/);
    assert.equal(await getOdds("1/../../x"), null);
    assert.equal(calls, 0, "nothing was downloaded");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("lineup history keeps each team's box-score totals and never loses a saved line", async () => {
  const { historyDb, syncGameDetails } = await import("../lib/history.mjs");
  const d = historyDb();
  d.prepare(`INSERT INTO games (event_id, season, season_type, date_utc, home_id, away_id, home_score, away_score, home_line, lineups_done, box_done)
    VALUES ('900', 2027, 2, '2026-11-10T00:00Z', '1', '2', 110, 100, -4.5, 1, 0)`).run();
  const stat = (name, displayValue) => ({ name, displayValue });
  const team = (id, fg, tp, ft, orb, drb, tov) => ({
    team: { id },
    statistics: [
      stat("fieldGoalsMade-fieldGoalsAttempted", fg),
      stat("threePointFieldGoalsMade-threePointFieldGoalsAttempted", tp),
      stat("freeThrowsMade-freeThrowsAttempted", ft),
      stat("offensiveRebounds", orb),
      stat("defensiveRebounds", drb),
      stat("totalTurnovers", tov),
    ],
  });
  const summary = {
    header: { competitions: [{ competitors: [{ team: { id: "1" }, score: "110" }, { team: { id: "2" }, score: "100" }] }] },
    boxscore: { players: [], teams: [team("1", "40-85", "12-30", "18-22", "10", "35", "12"), team("2", "37-88", "9-33", "17-20", "11", "33", "15")] },
  };
  const realFetch = globalThis.fetch;
  let oddsCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/odds")) {
      oddsCalls++;
      throw new Error("odds unavailable");
    }
    return new Response(JSON.stringify(summary), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await syncGameDetails("900");
  } finally {
    globalThis.fetch = realFetch;
  }
  const rows = d.prepare("SELECT * FROM team_box WHERE event_id = '900' ORDER BY team_id").all();
  assert.deepEqual(
    rows.map(({ team_id, pts, fgm, fga, tpm, tpa, fta, orb, drb, tov }) => [team_id, pts, fgm, fga, tpm, tpa, fta, orb, drb, tov]),
    [
      ["1", 110, 40, 85, 12, 30, 22, 10, 35, 12],
      ["2", 100, 37, 88, 9, 33, 20, 11, 33, 15],
    ],
  );
  const game = d.prepare("SELECT home_line, box_done FROM games WHERE event_id = '900'").get();
  assert.equal(game.box_done, 1, "marked as stored");
  assert.equal(game.home_line, -4.5, "the saved line is kept");
  assert.equal(oddsCalls, 0, "the line is not downloaded again");
});

/* ------------------------- the predictor study -------------------------- */

const P = await import("../lib/predictors.mjs");

// A season where team 1 hosts team 2 again and again, one day apart.
const series = (n, homeWins) =>
  Array.from({ length: n }, (_, i) => ({
    eventId: `s${i + 1}`,
    season: 2027,
    dateUtc: new Date(Date.UTC(2026, 10, 1 + i * 2, 23)).toISOString(),
    homeId: "1",
    awayId: "2",
    homeScore: homeWins(i) ? 110 : 90,
    awayScore: homeWins(i) ? 100 : 120,
    homeLine: 4,
  }));

test("predictor study: each game is scored only from games before it", () => {
  // Team 1 wins its first 11 games by 10, then loses the 12th by 30.
  const rows = P.scoreGames(series(12, (i) => i < 11));
  assert.deepEqual(rows.map((r) => r.eventId), ["s11", "s12"], "scored once both teams have 10 games");
  const last = rows.at(-1);
  assert.equal(last.home.seasonWinPct, 1, "the 12th game's loss is not counted before it is played");
  assert.equal(last.home.lastMargin, 10);
  assert.equal(last.homeMargin, -30, "the result being predicted");
});

test("predictor study: wins, underdog wins, and covers are counted correctly", () => {
  const row = (homeMargin, homeLine) => ({ homeMargin, homeLine });
  const t = P.tally([
    { row: row(8, 5), side: "home" }, // favorite wins and covers
    { row: row(3, 5), side: "home" }, // favorite wins, does not cover
    { row: row(5, 5), side: "home" }, // push: left out of the spread count
    { row: row(-2, 5), side: "away" }, // underdog wins
    { row: row(4, 5), side: "away" }, // underdog loses but covers
  ]);
  assert.equal(t.games, 5);
  assert.equal(t.wonPct, 80);
  assert.equal(t.dogGames, 2);
  assert.equal(t.dogWonPct, 50);
  assert.equal(t.atsGames, 4);
  assert.equal(t.atsPct, 75);
});

test("predictor study: the Line check replay follows the card's own rules", () => {
  const team = (net, restDays = 1, missing = null) => ({
    stats: { net, pace: 100 },
    restDays,
    freshMissing: 2, // the old rule's input: it must no longer count
    seasonMargin: 0,
    minutes: missing === null ? null : { missing },
  });
  const row = (home, away, injuryRate = 0.05) => ({ home, away, injuryRate });
  assert.equal(P.statsMargin(row(team(5, 1, 0), team(-5, 1, 0))), 12.5, "net gap at 100 possessions, plus 2.5 home court");
  assert.equal(P.statsMargin(row(team(5, 0, 0), team(-5, 1, 0))), 10.5, "home back-to-back costs 2");
  assert.equal(P.statsMargin(row(team(5, 1, 30), team(-5, 1, 0))), 11, "30 minutes missing at 0.05 a minute costs 1.5");
  assert.equal(P.statsMargin(row(team(5, 1, 30), team(-5, 1, 10))), 11.5, "only the difference between the teams counts");
  assert.equal(P.statsMargin(row(team(5, 1, 30), team(-5))), 12.5, "no adjustment when one team's minutes are unknown");
  assert.equal(P.statsMargin(row(team(5, 1, 30), team(-5, 1, 0), 0)), 12.5, "no adjustment before a rate is learned");
});

test("predictor study: back-to-backs are judged on Eastern dates", () => {
  const games = series(11, () => true);
  // The 11th game: 7:30 PM Eastern on November 21, which is already
  // November 22 in UTC. Then a game at 6 PM Eastern on November 22.
  games[10].dateUtc = "2026-11-22T00:30:00Z";
  games.push({ ...games[10], eventId: "s12", dateUtc: "2026-11-22T23:00:00Z" });
  const last = P.scoreGames(games).at(-1);
  assert.equal(last.home.restDays, 0, "consecutive Eastern days are a back-to-back");
});

// Close games (1.5-point spreads) where underdogs win half the time, and
// long shots (12 points) where they win 1 in 10.
const spreadGames = () => {
  const rows = [];
  for (let i = 0; i < 200; i++) rows.push({ homeLine: 1.5, homeMargin: i % 2 ? 4 : -4 });
  for (let i = 0; i < 200; i++) rows.push({ homeLine: 12, homeMargin: i % 10 === 0 ? -3 : 15 });
  return rows;
};

test("upsets: the usual underdog rate is fitted by spread size", () => {
  const usual = P.underdogCurve(spreadGames());
  assert.ok(Math.abs(usual(1.5) - 0.5) < 0.02, `close games: ${usual(1.5)}`);
  assert.ok(Math.abs(usual(12) - 0.1) < 0.02, `long shots: ${usual(12)}`);
  assert.ok(usual(6) < usual(3), "bigger spreads, fewer upsets");
});

test("upsets: a signal that only backs close-game underdogs gets no credit for it", () => {
  const rows = spreadGames();
  const usual = P.underdogCurve(rows);
  const closeOnly = P.upsetTally(rows.filter((r) => r.homeLine === 1.5), usual);
  // Its underdogs won 50%, far above the 30% of all underdogs, but exactly
  // what underdogs at that spread always do.
  assert.equal(closeOnly.wonPct, 50);
  assert.equal(closeOnly.standing, "About the usual rate");
  // Long shots that won 3 times as often as usual do stand out.
  const longShots = rows.filter((r) => r.homeLine === 12).slice(0, 60);
  for (const r of longShots.slice(0, 18)) r.homeMargin = -3;
  assert.equal(P.upsetTally(longShots, usual).standing, "Clearly more than usual");
});

test("upsets: the words for a gap follow fixed chance bars", () => {
  assert.equal(P.standing(2.0), "Clearly more than usual", "past about 1 in 40 by chance");
  assert.equal(P.standing(1.9), "More than usual, but could be chance");
  assert.equal(P.standing(1.0), "More than usual, but could be chance");
  assert.equal(P.standing(0.5), "About the usual rate");
  assert.equal(P.standing(-1.2), "Fewer than usual");
});

test("upsets: findings name a clear signal only past the chance bar, and list the ones that did nothing", () => {
  const sig = (key, label, z) => ({ key, label, z, games: 300, won: 120, wonPct: 40, usualPct: 35, diff: 5, standing: P.standing(z) });
  const base = {
    upsetPct: 31,
    lineGames: 1200,
    statCount: 13,
    bySpread: [{ label: "Under 3.5 points", wonPct: 50 }, { label: "10 points or more", wonPct: 15 }],
    stack: [{ label: "None", games: 100, wonPct: 15, usualPct: 19 }, { label: "7 or more", games: 150, wonPct: 46, usualPct: 41 }],
  };
  const none = P.verdicts({ ...base, upsetSignals: [sig("net", "Net rating", 1.5), sig("rest", "Rest", 0.1)] });
  assert.match(none.join(" "), /No single signal's underdogs have won clearly more often/);
  assert.match(none.join(" "), /One signal leans that way/);
  assert.match(none.join(" "), /No help at all for spotting upsets so far: "Rest"/);
  const clear = P.verdicts({ ...base, upsetSignals: [sig("net", "Net rating", 2.5)] });
  assert.match(clear.join(" "), /Clearly more upsets than usual: "Net rating"/);
  assert.doesNotMatch(clear.join(" "), /market/i, "no verdict about the market");
});

test("upsets: the Line check note says which side the stats back", () => {
  const study = {
    lineCheckUpsets: {
      dog: { games: 250, wonPct: 44.8, usualPct: 40.5 },
      favorite: { games: 949, wonPct: 27.9, usualPct: 29.1 },
    },
  };
  assert.equal(
    P.lineCheckNote(study, -2, 5),
    "The stats back the underdog here. In past games like that, the underdog won 45% of 250, against 41% usual at those spreads.",
  );
  assert.match(P.lineCheckNote(study, 8, 5), /^The stats back the favorite here\. In past games like that, the underdog won 28% of 949, against 29% usual/);
  assert.equal(P.lineCheckNote(study, 0, 5), null, "no note for a dead-even stats margin");
});

test("installs need no compiler: dependency install scripts stay off", async () => {
  const npmrc = await fs.readFile(new URL("../.npmrc", import.meta.url), "utf8");
  // Without this, npm compiles the database driver from source on a fresh
  // install, which fails on Windows unless Visual Studio is installed.
  assert.match(npmrc, /^ignore-scripts=true$/m);
  // ignore-scripts also skips "pre" and "post" scripts, so none may exist:
  // they would silently never run.
  const { scripts } = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));
  const skipped = Object.keys(scripts).filter((name) => /^(pre|post)/.test(name));
  assert.deepEqual(skipped, []);
  assert.match(scripts.test, /--import \.\/scripts\/check-node\.mjs/, "npm test still checks the Node version first");
});

/* ------------------------- syncing picks ------------------------------- */

const { planImport, changedAt } = await import("../lib/picksync.mjs");
const rec = (uid, gameId, createdAtUtc, extra = {}) => ({
  uid, gameId, createdAtUtc, pick: "home", pickTeam: "CLE", reasoning: `pick ${uid}`, predictedMargin: null, ...extra,
});

test("sync: new picks come in, newer edits win, older ones are ignored", () => {
  const local = [rec("a", "g1", "2026-11-10T20:00:00Z", { updatedAtUtc: "2026-11-10T21:00:00Z" })];
  const actions = planImport(local, [
    rec("b", "g2", "2026-11-11T20:00:00Z"),
    rec("a", "g1", "2026-11-10T20:00:00Z", { updatedAtUtc: "2026-11-10T20:30:00Z" }), // older edit
  ]);
  assert.deepEqual(actions.map((a) => a.type), ["insert"]);
  const newer = planImport(local, [rec("a", "g1", "2026-11-10T20:00:00Z", { retroAtUtc: "2026-11-12T09:00:00Z" })]);
  assert.deepEqual(newer.map((a) => a.type), ["update"], "notes added later count as a change");
  assert.equal(changedAt({ createdAtUtc: "1", updatedAtUtc: "3", retroAtUtc: "2" }), "3");
});

test("sync: when both computers picked the same game, the earlier pick is kept, with a note, on both", () => {
  const mac = rec("mac", "g1", "2026-11-10T18:00:00Z", { pickTeam: "CLE", reasoning: "Rested" });
  const pc = rec("pc", "g1", "2026-11-10T19:00:00Z", { pickTeam: "DAL", reasoning: "Healthier" });
  // On the PC, its own later pick is replaced by the Mac's earlier one.
  const onPc = planImport([pc], [mac, pc]);
  assert.deepEqual(onPc.map((a) => a.type), ["replace", "note"]);
  assert.equal(onPc[0].uid, "pc", "the PC's own pick is the one replaced");
  assert.equal(onPc[0].record.uid, "mac", "by the Mac's earlier pick");
  assert.match(onPc[0].note, /also picked on another computer.*DAL because Healthier/);
  // On the Mac, its own earlier pick stays, with the same kind of note.
  const onMac = planImport([mac], [mac, pc]);
  assert.deepEqual(onMac.map((a) => a.type), ["note"]);
  assert.equal(onMac[0].uid, "mac");
  assert.match(onMac[0].note, /DAL because Healthier/);
});

/* ------------------------- Line check flags ---------------------------- */

const F = await import("../lib/flags.mjs");
const team = (abbr, o = {}) => ({
  abbr,
  form: { wins: 5, losses: 5, avgPointsFor: 110, avgPointsAgainst: 110, lastTen: "5-5", ...o.form },
  stats: { net: 0, ortg: 110, drtg: 110, efg: 54, efgAllowed: 54, trbPct: 50, tovPct: 13, tovForcedPct: 13, tpPct: 36, ...o.stats },
  rest: { backToBack: false, ...o.rest },
  pair: o.pair ?? 10,
  replaced: o.replaced ?? 0,
});

test("flags: each stat lands on the side it favors, with lower-is-better where it should be", () => {
  const flags = F.sideFlags({
    away: team("DAL", { stats: { drtg: 105 }, replaced: 0, rest: { backToBack: false } }),
    home: team("CLE", { stats: { drtg: 112, net: 4 }, replaced: 2, rest: { backToBack: true } }),
  });
  const side = (key) => flags.find((f) => f.key === key)?.side;
  assert.equal(side("defense"), "away", "fewer points allowed is better");
  assert.equal(side("lineup"), "away", "fewer starters replaced is healthier");
  assert.equal(side("rest"), "away", "the team not on a back-to-back");
  assert.equal(side("net"), "home");
  assert.equal(side("record"), undefined, "a tie raises no flag");
  const home = flags.find((f) => f.key === "home");
  assert.equal(home.counted, false, "home court is shown but not counted with the stats");
  assert.equal(F.COUNTED_TOTAL, 13);
  assert.ok(flags.every((f) => f.label.split(" ").length <= 2), "flags are one or two words");
});

test("flags: research history is added only to flags that back the underdog", () => {
  const study = { upsetSignals: [{ key: "defense", games: 376, wonPct: 40.7, usualPct: 37.5, standing: "More than usual, but could be chance" }] };
  const flags = [
    { key: "defense", side: "away", detail: "D." },
    { key: "defense", side: "home", detail: "D." },
  ];
  const [dog, fav] = F.withHistory(flags, "away", study);
  assert.match(dog.detail, /When this favored the underdog in past games, the underdog won 41% of 376/);
  assert.equal(fav.detail, "D.");
});

test("Upset Alert: raised only when 9 of the 13 stats favor the underdog, with its record and caution", () => {
  const abbr = { away: "DAL", home: "CLE" };
  const counted = (n, side) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, side, counted: true }));
  const study = {
    alertTest: {
      since: "2026-11-30",
      all: { games: 60, wonPct: 65, usualPct: 44.9 },
      allAts: { atsGames: 60, atsPct: 68.3 },
      new: { games: 4, won: 3 },
    },
    stack: [{ lo: 7, games: 125, wonPct: 38.4, usualPct: 41.2, standing: "About the usual rate" }],
  };
  // The stats picking the underdog is no longer an alert by itself.
  assert.equal(F.upsetAlert({ flags: counted(3, "away"), statsHome: -2, marketHome: 5, abbr, study }), null);
  // Eight counted stats, plus an uncounted flag, is not enough.
  assert.equal(F.upsetAlert({ flags: [...counted(8, "away"), { key: "home", side: "away", counted: false }], statsHome: 2, marketHome: 5, abbr, study }), null);
  // Nine is.
  const a = F.upsetAlert({ flags: counted(9, "away"), statsHome: -2, marketHome: 5, abbr, study });
  assert.equal(a.team, "DAL");
  assert.deepEqual(a.reasons, [
    "9 of the 13 counted stats favor DAL, the underdog.",
    "In past games where 9 or more did, the underdog won 65% of 60, against 45% usual at those spreads, and covered the spread 68% of the time.",
    "Treat it as promising, not proven: that is only 60 games, and the 9-stat cutoff was picked after looking at them. On new games since November 30, 2026, the underdog won 3 of 4.",
    "The Line check's stats also pick DAL to win.",
  ]);
  const none = F.upsetAlert({ flags: counted(9, "away"), statsHome: 2, marketHome: 5, abbr, study: { ...study, alertTest: { ...study.alertTest, new: { games: 0 } } } });
  assert.match(none.reasons[2], /tracked on new games since November 30, 2026, and no finished game has met the rule yet\.$/);
  // No line, no alert.
  assert.equal(F.upsetAlert({ flags: counted(10, "away"), statsHome: -3, marketHome: 0, abbr, study }), null);
});

test("Upset Alert's old rule: 7 or 8 stats for the underdog is a quiet note with its plain record", () => {
  const abbr = { away: "DAL", home: "CLE" };
  const counted = (n, side) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, side, counted: true }));
  const study = { stack: [{ lo: 7, games: 125, wonPct: 38.4, usualPct: 41.2, standing: "About the usual rate" }] };
  assert.equal(
    F.stackNote({ flags: counted(7, "away"), marketHome: 5, abbr, study }),
    "7 of the 13 counted stats favor DAL, the underdog. In past games like that, the underdog won 38% of 125, against 41% usual (about the usual rate).",
  );
  assert.equal(F.stackNote({ flags: counted(6, "away"), marketHome: 5, abbr, study }), null, "6 is not enough");
  assert.equal(F.stackNote({ flags: counted(9, "away"), marketHome: 5, abbr, study }), null, "9 is the alert instead");
});

test("npm run dev opens the browser on Mac, Windows, and Linux, and only npm run dev does", async () => {
  const { openCommand } = await import("../lib/open-browser.mjs");
  const url = "http://localhost:3000";
  assert.deepEqual(openCommand("darwin", url), ["open", [url]]);
  assert.deepEqual(openCommand("win32", url), ["cmd", ["/c", "start", "", url]]);
  assert.deepEqual(openCommand("linux", url), ["xdg-open", [url]]);
  const { scripts } = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(scripts.dev, /--open/);
  assert.doesNotMatch(scripts.start, /--open/, "npm start and the tests never open a browser");
});

/* ------------------------------ watch list ----------------------------- */

const WL = await import("../lib/watchlist.mjs");

test("watch list: schedule, last result, streak, and cover record use earlier games only", () => {
  // Team 1 hosts team 2 every other day, winning by 10 and covering a
  // 4-point line, then plays 3 nights in a row and loses the 13th by 20.
  const games = series(11, () => true);
  const at = (d) => new Date(Date.UTC(2026, 11, d, 23)).toISOString(); // 6 PM Eastern
  games.push({ ...games[0], eventId: "x12", dateUtc: at(1) });
  games.push({ ...games[0], eventId: "x13", dateUtc: at(2), homeScore: 90, awayScore: 110 });
  games.push({ ...games[0], eventId: "x14", dateUtc: at(3) });
  const rows = P.scoreGames(games);
  const last = rows.find((r) => r.eventId === "x14").home.watch;
  assert.equal(last.gamesLast3Days, 2, "the 3rd game in 3 nights, with the 13th and 12th counted");
  assert.equal(last.prevMargin, -20, "the last result, not tonight's");
  assert.equal(last.streak, -1);
  assert.equal(last.coverRate, 0.9, "9 of the last 10 covered the 4-point line");
  assert.equal(last.meetingMargin, (12 * 10 - 20) / 13, "every earlier meeting, never tonight's");
});

test("watch list: an idea reaches the cards only by beating the market in both seasons", () => {
  const season = (atsPct, atsGames, z = 0, dogGames = 0) => ({
    ats: { atsGames, atsPct, atsLow: atsPct - 4, atsHigh: atsPct + 4 },
    upset: { games: dogGames, z },
  });
  const strong = season(57, 300);
  assert.equal(WL.watchStatus(strong, strong).ready, true);
  assert.match(WL.watchStatus(strong, season(57, 20)).text, /too few games this season/);
  assert.match(WL.watchStatus(strong, season(50, 200)).text, /not this season/);
  assert.match(WL.watchStatus(season(51, 300), season(51, 300)).text, /No edge so far/);
  // Upsets alone can also earn it, with enough underdog games.
  const upsets = season(50, 300, 2.2, 60);
  assert.equal(WL.watchStatus(upsets, upsets).ready, true);
  assert.equal(WL.watchStatus(upsets, season(50, 300, 2.2, 10)).ready, false, "too few underdog games");
});

test("watch list: card flags appear only for ideas that earned them, on the side they back", () => {
  const sig = (key, ready) => ({
    key, ready, flag: key, name: key,
    last: { ats: { atsPct: 56 } }, current: { ats: { atsPct: 55 } },
  });
  const watch = { seasons: ["2025-26", "2026-27"], signals: [sig("bounceBack", true), sig("winStreak", false)] };
  const views = {
    home: { prevMargin: -18, streak: 6 },
    away: { prevMargin: 3, streak: 1 },
  };
  const flags = WL.watchFlags(watch, views, -2);
  assert.deepEqual(flags.map((f) => [f.key, f.side, f.counted]), [["watch:bounceBack", "home", false]]);
  // The home-underdog idea reads the spread's sign correctly.
  const homeDog = WL.WATCH.find((s) => s.key === "homeDog");
  assert.equal(homeDog.pick({ homeLine: -3.5 }), "home");
  assert.equal(homeDog.pick({ homeLine: 3.5 }), null);
});

test("flags: strongest first, and the weak ones follow the research", () => {
  const study = {
    winners: [
      { key: "record", wonPct: 67.6 },
      { key: "net", wonPct: 65.0 },
      { key: "threes", wonPct: 54.4 },
      { key: "turnovers", wonPct: 56.1 },
      { key: "home", wonPct: 55.1 },
    ],
    upsetSignals: [{ key: "turnovers", z: 1.2 }],
  };
  const flags = ["threes", "net", "home", "record", "turnovers", "watch:afterRout"].map((key) => ({ key, side: "home" }));
  const ranked = F.rankFlags(flags, study);
  const strong = ranked.filter((f) => !f.weak).map((f) => f.key);
  const weak = ranked.filter((f) => f.weak).map((f) => f.key);
  assert.deepEqual(strong, ["watch:afterRout", "record", "net", "turnovers"], "a weak winner-picker with an upset lean stays");
  assert.deepEqual(weak, ["home", "threes"]);
  assert.deepEqual(F.rankFlags(flags, null).filter((f) => f.weak), [], "without research, nothing is called weak");
});

/* ---------------------------- track record ----------------------------- */

test("track record: you against the market and the stats, by confidence, side, and spread", async () => {
  const { trackRecord } = await import("../lib/trackrecord.mjs");
  // CLE (home) favored by 5. The snapshot's stats lean CLE too.
  const snap = JSON.stringify({
    game: { home: { abbreviation: "CLE" }, away: { abbreviation: "DAL" } },
    homeStats10: { net: 5, pace: 100 },
    awayStats10: { net: 0, pace: 100 },
  });
  const pick = (pickSide, confidence, home, away) => ({
    pick: pickSide, confidence, line_at_prediction: "CLE -5", snapshot_json: snap,
    reconciled_at_utc: "x", final_home_score: home, final_away_score: away,
    pick_correct: (pickSide === "home") === home > away ? 1 : 0,
  });
  const t = trackRecord(
    [
      pick("home", 4, 110, 100), // favorite, right, covers 10 > 5
      pick("home", 4, 103, 100), // favorite, right, does not cover
      pick("away", 2, 100, 104), // underdog, right
      pick("away", 3, 110, 99), // underdog, wrong
      { ...pick("home", 5, 0, 0), reconciled_at_utc: null }, // not graded yet
    ],
    { usualAt: (spread) => (spread === 5 ? 36 : 0) },
  );
  assert.equal(t.graded, 4);
  assert.deepEqual([t.you.right, t.you.games], [3, 4]);
  assert.deepEqual([t.market.right, t.market.games], [3, 4], "CLE won 3 of the 4");
  assert.deepEqual([t.stats.right, t.stats.games], [3, 4]);
  assert.deepEqual([t.favorite.right, t.favorite.games, t.underdog.right, t.underdog.games], [2, 2, 1, 2]);
  assert.equal(t.underdog.usualPct, 36);
  assert.deepEqual([t.home.games, t.away.games], [2, 2]);
  assert.deepEqual(t.byConfidence.find((c) => c.confidence === 4), { confidence: 4, games: 2, right: 2, pct: 100, expectedPct: 64 });
  assert.equal(t.byConfidence.find((c) => c.confidence === 2).expectedPct, 36, "an underdog pick is judged by the underdog's usual rate");
  assert.equal(t.byConfidence.find((c) => c.confidence === 5).expectedPct, null);
  assert.deepEqual([t.againstSpread.right, t.againstSpread.games], [2, 4]);
});

test("track record: quick picks against written-out ones, and by what backed them", async () => {
  const { trackRecord } = await import("../lib/trackrecord.mjs");
  const game = { home: { abbreviation: "CLE" }, away: { abbreviation: "DAL" } };
  const row = (quickPick, right) => ({
    pick: "home", confidence: 3, line_at_prediction: "CLE -5",
    snapshot_json: JSON.stringify({ game, ...(quickPick ? { quickPick } : {}) }),
    reconciled_at_utc: "x", final_home_score: right ? 110 : 90, final_away_score: 100, pick_correct: right ? 1 : 0,
  });
  const t = trackRecord([
    row({ from: "card", basis: ["market", "stats"] }, true),
    row({ from: "board", basis: ["market"] }, false),
    row({ from: "card", basis: [] }, true),
    row({ from: "card", basis: ["alert", "bogus"] }, false),
    row(null, true),
  ]);
  assert.deepEqual([t.quick.right, t.quick.games], [2, 4]);
  assert.deepEqual([t.written.right, t.written.games], [1, 1]);
  const by = Object.fromEntries(t.byBasis.map((b) => [b.basis, [b.right, b.games]]));
  assert.deepEqual(by, { alert: [0, 1], market: [1, 2], stats: [1, 1], none: [1, 1] });
  // The spread still reads from the same parser as the cards.
  assert.deepEqual([t.favorite.right, t.favorite.games], [3, 5]);
});

/* -------------------------------- charts ------------------------------- */

test("confidence chart: bars match the record, empty levels have none, the promise runs 50% to 100%", async () => {
  const C = await import("../lib/charts.mjs");
  const levels = [
    { confidence: 1, games: 0, right: 0, pct: null },
    { confidence: 2, games: 2, right: 1, pct: 50 },
    { confidence: 3, games: 22, right: 13, pct: 59.1 },
    { confidence: 4, games: 4, right: 4, pct: 100 },
    { confidence: 5, games: 0, right: 0, pct: null },
  ];
  const c = C.confidenceChart(levels);
  const bar = (n) => c.bars.find((b) => b.confidence === n);
  assert.equal(bar(1).has, false);
  assert.equal(bar(1).value, "none");
  assert.equal(bar(4).y, c.grid.find((g) => g.p === 100).y, "a 100% bar reaches the 100% line");
  assert.equal(bar(2).y, c.grid.find((g) => g.p === 50).y, "a 50% bar reaches the 50% line");
  assert.ok(c.valueY > c.axisY && c.countY > c.valueY, "values and counts sit below the bars, where nothing crosses them");
  assert.ok(c.titleY <= c.height, "and inside the chart");
  assert.equal(bar(3).count, "13 of 22");
  const [first, , , , last] = c.promise.split(" ").map((p) => Number(p.split(",")[1]));
  assert.equal(first, c.grid.find((g) => g.p === 50).y, "1 promises a coin flip");
  assert.equal(last, c.grid.find((g) => g.p === 100).y, "5 promises a lock");
  assert.equal(
    C.confidenceSummary(levels),
    "Confidence chart: you were right 50% at 2 (1 of 2), 59% at 3 (13 of 22), 100% at 4 (4 of 4). Your record climbs with your confidence, which is what a well-calibrated record does. The lines through the bars show each likely range, which is wide below 10 picks.",
  );
  assert.match(C.confidenceSummary(levels.map((l) => (l.confidence === 4 ? { ...l, pct: 25, right: 1 } : l))), /does not climb steadily/);
  // One lucky pick at a low level does not decide the verdict.
  const lucky = levels.map((l) => (l.confidence === 1 ? { ...l, games: 1, right: 1, pct: 100 } : l));
  assert.match(C.confidenceSummary(lucky), /climbs with your confidence/);
});

/* ---------------------------- upset potential -------------------------- */

test("Upset Potential: the model fits, the tier follows the number shown, and the reasons say why", async () => {
  const { tierOf, upsetPotential } = await import("../lib/potential.mjs");
  // Logistic fitting recovers a known rule from data made with it.
  const X = [];
  const y = [];
  for (let i = 0; i < 4000; i++) {
    const x = (i % 20) / 2;
    const p = 1 / (1 + Math.exp(-(0.5 - 0.2 * x)));
    X.push([1, x]);
    y.push(((i * 7919) % 1000) / 1000 < p ? 1 : 0);
  }
  const [a, b] = P.fitLogistic(X, y);
  assert.ok(Math.abs(a - 0.5) < 0.15 && Math.abs(b + 0.2) < 0.05, `fitted ${a.toFixed(2)}, ${b.toFixed(2)}`);

  assert.deepEqual([tierOf(40), tierOf(39), tierOf(25), tierOf(24)], ["High", "Moderate", "Moderate", "Low"]);
  // The number is the spread's: the stats are context and never move it.
  const study = { potentialAt: (spread) => (spread === 3.5 ? 39.6 : 20) };
  const up = upsetPotential({ study, spread: 3.5, statsPickDog: false, backing: 2, total: 13, dog: "CHA", fav: "MEM", marketDogPct: 41 });
  const backed = upsetPotential({ study, spread: 3.5, statsPickDog: true, backing: 11, total: 13, dog: "CHA", fav: "MEM", marketDogPct: 41 });
  assert.deepEqual([up.pct, up.tier], [40, "High"], "40% shown is never called Moderate");
  assert.equal(backed.pct, up.pct, "11 stats backing the underdog does not change the number");
  assert.match(up.reasons[0], /^The spread: MEM by 3\.5\. Underdogs at this spread have won about 40% of past games\. That is this number/);
  assert.match(up.reasons.join(" "), /For context: the Line check's stats pick MEM, the favorite/);
  assert.match(up.reasons.join(" "), /2 of the 13 counted stats favor CHA/);
  assert.match(up.reasons.join(" "), /The stats do not move this number/);
  assert.match(up.reasons.join(" "), /market's own estimate, from the moneylines: 41%\. About the same/);
  assert.match(up.reasons.at(-1), /a chance, not a call/);
  assert.equal(upsetPotential({ study, spread: 0, dog: "A", fav: "B" }), null, "no spread, no estimate");
});

test("anatomy: battles and shooting nights are counted from each team's own average", async () => {
  const A = await import("../lib/anatomy.mjs");
  const team = (fgm, fga, tpm, tpa, o = {}) => ({ fgm, fga, tpm, tpa, fta: 20, orb: 10, drb: 30, tov: 12, pts: 100, ...o });
  const s = A.shootingVsUsual(team(40, 85, 15, 33), team(38, 88, 8, 32), { tpm: 120, tpa: 360 }, { tpm: 130, tpa: 350 });
  assert.equal(Math.round(s.dogDelta), 12, "45% against a 33% season");
  assert.equal(Math.round(s.favDelta), -12, "25% against a 37% season");
  const both = A.shootingNightLine({ dogAbbr: "NY", favAbbr: "POR", s });
  assert.match(both[1], /^A shooting night at both ends decided it/);
  const coldOnly = A.shootingNightLine({ dogAbbr: "SAC", favAbbr: "BOS", s: { ...s, dogDelta: -8 } });
  assert.match(coldOnly[1], /^BOS's cold shooting night/);
  const none = A.shootingNightLine({ dogAbbr: "ATL", favAbbr: "DET", s: { ...s, dogDelta: -5, favDelta: -2 } });
  assert.match(none[1], /not a shooting night/);
  assert.equal(A.shootingVsUsual(team(1, 2, 1, 2), team(1, 2, 1, 2), { tpm: 10, tpa: 30 }, null).dogDelta, null, "too few attempts to judge");

  const row = (won, shot, margin, spread) => ({ won, shot, threes: shot, tov: !shot, orb: !shot, reb: false, fta: false, margin, spread, s: { dogDelta: won ? 4 : -2, favDelta: won ? -3 : 1 } });
  const a = A.summarize([row(true, true, 4, 3), row(true, false, 12, 8), row(false, false, -9, 5), row(false, true, -2, 2)]);
  assert.deepEqual([a.games, a.upsets], [4, 2]);
  assert.equal(a.battles[0].inUpsets, 50);
  assert.equal(a.battles[0].winWhenWon, 50, "won 1 of the 2 games it out-shot");
  assert.equal(a.withoutShooting, 1);
  assert.equal(a.closeWithin5, 50);
  assert.equal(a.swingInUpsets, 100);
});

/* ------------------------- injuries weighed by minutes ------------------------- */

// Fifteen games. "long" plays 30 minutes in the first five, then is hurt
// for the whole last 10. Of the last 10, "star" plays 30 minutes in all,
// "half" plays 20 in the first five and then gets hurt, "bench" plays 5.
const minutesHistory = () =>
  Array.from({ length: 15 }, (_, i) => ({
    mins: new Map([
      ["star", 30],
      ["bench", 5],
      ...(i < 5 ? [["long", 30]] : []),
      ...(i >= 5 && i < 10 ? [["half", 20]] : []),
    ]),
  }));

test("injuries: a player out for weeks costs nothing, one hurt in the last game costs his full share", () => {
  const out = new Set(["star", "half", "long"]);
  const m = P.minutesMissing(minutesHistory(), (id) => out.has(id));
  assert.equal(m.missing, 40, "star's 30 plus half's 10 (20 a game in 5 of 10), long adds nothing");
  assert.equal(m.fresh, 30, "only star played the last game");
  assert.deepEqual(m.players.map((p) => [p.id, p.perGame, p.fresh]), [["star", 30, true], ["half", 10, false]]);
  assert.equal(P.minutesMissing(minutesHistory(), () => false).missing, 0, "nobody out, nothing missing");
  const thin = minutesHistory().map((g, i) => (i < 11 ? { mins: null } : g));
  assert.equal(P.minutesMissing(thin, () => true), null, "fewer than 5 games with minutes: unknown, not zero");
});

test("injuries: the rate per minute is learned only from earlier games, and recovers the true cost", () => {
  // 300 games between two teams. Each third game one home player sits, and
  // the home team loses 0.1 points for each minute missing, plus noise.
  const players = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const played = new Map();
  const homeHist = [];
  const games = [];
  for (let i = 0; i < 300; i++) {
    const sits = i % 3 === 0 ? players[i % 8] : null;
    const home = new Map(players.filter((p) => p !== sits).map((p) => [p, 30]));
    const missing = homeHist.length >= 5 ? P.minutesMissing(homeHist, (id) => id === sits)?.missing ?? 0 : 0;
    const margin = Math.round(4 - 0.1 * missing + (((i * 7919) % 11) - 5));
    const id = `m${i}`;
    played.set(id, new Map([["1", home], ["2", new Map(players.map((p) => [p, 30]))]]));
    homeHist.push({ mins: home });
    games.push({
      eventId: id, season: 2027, dateUtc: new Date(Date.UTC(2026, 9, 1, 23) + i * 86_400_000).toISOString(),
      homeId: "1", awayId: "2", homeScore: 100 + margin, awayScore: 100, homeLine: 3,
    });
  }
  const rows = P.scoreGames(games, { played });
  assert.ok(rows.slice(0, 200).every((r) => r.injuryRate === 0), "no rate until 200 earlier games");
  assert.ok(rows.at(-1).injuryRate > 0, "then a rate is used");
  assert.ok(Math.abs(rows.injuryRate - 0.1) < 0.04, `recovers about 0.1 a minute (got ${rows.injuryRate.toFixed(3)})`);
  // Change the last game's result: no earlier game's rate may move.
  const changed = games.map((g, i) => (i === games.length - 1 ? { ...g, homeScore: 300 } : g));
  const again = P.scoreGames(changed, { played });
  assert.deepEqual(again.map((r) => r.injuryRate), rows.map((r) => r.injuryRate), "each rate comes from earlier games only");
  assert.notEqual(again.injuryRate, rows.injuryRate, "the final rate, for upcoming games, does include the last game");
});

test("injuries: the card counts only players listed Out, and says how much is new", async () => {
  const { minutesOut, minutesLine } = await import("../lib/minutes.mjs");
  const study = { minutesNow: ({ isOut }) => P.minutesMissing(minutesHistory(), isOut) };
  const team = { id: "1" };
  const items = [
    { athleteId: "star", athlete: "Star Player", status: "Out" },
    { athleteId: "half", athlete: "Half Player", status: "Questionable" },
  ];
  const m = minutesOut(study, team, "2026-11-28T00:00:00Z", items);
  assert.equal(m.missing, 30, "the questionable player is not counted");
  assert.deepEqual(m.players.map((p) => p.name), ["Star Player"]);
  assert.equal(
    minutesLine(m),
    "Out tonight: 30 minutes a game from the last 10 games, all of them new since the last game. The recent stats still count those minutes.",
  );
  const both = minutesOut(study, team, "2026-11-28T00:00:00Z", items.map((i) => ({ ...i, status: "Out" })));
  assert.match(minutesLine(both), /^Out tonight: 40 minutes a game from the last 10 games, 30 of them new since the last game\./);
  const earlier = minutesOut(study, team, "2026-11-28T00:00:00Z", [{ athleteId: "half", athlete: "Half Player", status: "Out" }]);
  assert.match(minutesLine(earlier), /^Out tonight: 10 minutes a game from the last 10 games, none of them new since the last game\./, "hurt a few games ago: half his share");
  const long = minutesOut(study, team, "2026-11-28T00:00:00Z", [{ athleteId: "long", athlete: "Long Gone", status: "Out" }]);
  assert.match(minutesLine(long), /none of the minutes from the last 10 games/, "out for weeks: already in the stats");
  assert.equal(minutesLine(minutesOut(study, team, "2026-11-28T00:00:00Z", [])), null, "nobody out, no line");
  assert.equal(minutesOut(null, team, "2026-11-28T00:00:00Z", items), null, "no research yet, no minutes");
});

test("injuries: the Line check takes the points off once, and falls back to the old rule without minutes", async () => {
  const { lineCheck } = await import("../lib/linecheck.mjs");
  const game = { home: { abbreviation: "CLE" }, away: { abbreviation: "DAL" } };
  const stats = { net: 0, pace: 100 };
  const injured = [{ athlete: "Star Player", status: "Out", tier: "Key player", missedStreak: 0 }];
  const base = { game, odds: { details: "CLE -4.5" }, homeStats: stats, awayStats: stats, homeInjuryItems: injured, awayInjuryItems: [] };
  const byMinutes = lineCheck({ ...base, minutes: { home: { missing: 30 }, away: { missing: 0 }, rate: 0.05 } });
  assert.equal(byMinutes.statsHome, 1, "2.5 home court, less 1.5 for 30 minutes, and not 3 more for the same player");
  assert.ok(byMinutes.parts.includes("CLE missing 30 minutes a game of its last-10 rotation (-1.5)"));
  assert.ok(!byMinutes.parts.some((p) => /newly without/.test(p)), "the old rule does not also apply");
  const awaySide = lineCheck({ ...base, homeInjuryItems: [], minutes: { home: { missing: 0 }, away: { missing: 20 }, rate: 0.05 } });
  assert.equal(awaySide.statsHome, 3.5, "the visitor's missing minutes help the home team");
  assert.ok(awaySide.parts.includes("DAL missing 20 minutes a game of its last-10 rotation (-1 for them)"));
  const fallback = lineCheck({ ...base, minutes: { home: null, away: { missing: 0 }, rate: 0.05 } });
  assert.equal(fallback.statsHome, -0.5, "without minutes, the old 3 points per newly-out key player");
});

test("research: the This season columns count only the latest season", () => {
  // Two seasons of the same matchup with the home team as a 3-point
  // underdog. Last season it won every game, this season only 2 of 5.
  const season = (year, n, homeWins) =>
    series(n, homeWins).map((g) => ({ ...g, eventId: `${year}-${g.eventId}`, season: year, homeLine: -3,
      dateUtc: g.dateUtc.replace("2026-", `${year - 1}-`) }));
  const games = [...season(2026, 20, () => true), ...season(2027, 15, (i) => i === 10 || i === 12)];
  const r = P.evaluate(P.scoreGames(games));
  assert.equal(r.currentSeason, 2027);
  const home = r.upsetSignals.find((s) => s.key === "home");
  assert.equal(home.games, 15, "all scored games: 10 last season, 5 this season");
  assert.equal(home.current.games, 5, "this season only");
  assert.equal(home.current.won, 2);
  const bands = r.lineCheck.reduce((t, b) => t + b.current.atsGames, 0);
  assert.equal(bands, 5, "the Line check's season column covers this season's 5 games");
  const lines = P.verdicts({
    upsetPct: 31, lineGames: 1200, statCount: 13, upsetSignals: [],
    bySpread: [{ label: "Under 3.5 points", wonPct: 52 }, { label: "10 points or more", wonPct: 16 }],
    stack: [{ label: "None", games: 0 }, { label: "7 or more", games: 0 }],
    seasonUpsets: [{ season: 2026, games: 1230, upsetPct: 30.9 }, { season: 2027, games: 281, upsetPct: 31.3 }],
  });
  assert.ok(lines.includes('This season so far, underdogs won 31.3% of 281 regular-season games, against 30.9% of 1,230 last regular season. The "This season" column under "Show the numbers" shows whether each lean is repeating. This season\'s numbers are still small, so read them as early signs only.'));
});

/* ------------------------------- trends ------------------------------- */

test("trends: a team's margins come only from games before the day, and need 10 of them", () => {
  // Team 1 wins its first 10 by 10 (season 2027, November 2026), then loses 3 by 20.
  const games = series(13, (i) => i < 10).map((g, i) => (i >= 10 ? { ...g, homeScore: 90, awayScore: 110 } : g));
  const { histories } = P.scoreGames(games);
  const at = (i) => P.trendAt(histories, { teamId: "1", dateUtc: games[i].dateUtc });
  assert.equal(at(9), null, "only 9 earlier games: no trend yet");
  assert.deepEqual(at(10), { season: 10, last10: 10, last3: 10, games: 10 }, "the 11th game's own result is not counted");
  const after = P.trendAt(histories, { teamId: "1", dateUtc: "2026-12-01T23:00:00Z" });
  assert.equal(after.games, 13);
  assert.equal(after.last3, -20);
  assert.equal(after.last10, (7 * 10 - 3 * 20) / 10);
});

test("trends: the card row says up, down, or steady to match the numbers", async () => {
  const { trendCell } = await import("../lib/trends.mjs");
  assert.equal(trendCell({ last10: 6.1, season: 2 }), "+6.1 last 10, +2.0 season: up 4.1");
  assert.equal(trendCell({ last10: -3, season: 1.5 }), "-3.0 last 10, +1.5 season: down 4.5");
  assert.equal(trendCell({ last10: 2.4, season: 2 }), "+2.4 last 10, +2.0 season: steady", "within a point is steady");
  assert.equal(trendCell(null), null);
});

test("trends: the research recovers a trend that really matters, and finds none in noise", () => {
  // Team 1 hosts team 2 all season. In the first version, each game's margin
  // follows the home team's last 3 games against its season; in the second,
  // it is noise only.
  const build = (k) => {
    const margins = [];
    // A seeded random sequence, so the test is the same every run. (A
    // simple step pattern would repeat, and could fake or hide a trend.)
    let seed = 12345;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    return Array.from({ length: 260 }, (_, i) => {
      const noise = Math.round((random() - 0.5) * 24);
      let m = noise;
      if (margins.length >= 10) {
        const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
        m = Math.round(noise + k * (avg(margins.slice(-3)) - avg(margins)));
      }
      margins.push(m);
      return {
        eventId: `t${i}`, season: 2027, dateUtc: new Date(Date.UTC(2026, 9, 1, 23) + i * 86_400_000).toISOString(),
        homeId: "1", awayId: "2", homeScore: 100 + m, awayScore: 100, homeLine: i % 2 ? 2 : 4,
      };
    });
  };
  const real = P.evaluate(P.scoreGames(build(0.8))).trend.trends.find((t) => t.key === "l3s");
  // The gap counts both teams, and team 2's trend is team 1's reversed, so
  // a 0.8 effect per point of one team's trend is about 0.4 per point of gap.
  assert.ok(real.perPoint > 0.25 && real.perPoint < 0.55, `recovers about 0.4 (got ${real.perPoint.toFixed(2)})`);
  assert.equal(real.steady, true);
  const none = P.evaluate(P.scoreGames(build(0))).trend.trends.find((t) => t.key === "l3s");
  assert.equal(none.steady, false, `noise is not called real (got ${none.perPoint.toFixed(2)}, t ${none.t.toFixed(1)})`);
  assert.equal(none.current.games, none.dogs.games, "one season: this season is all of it");
  // Split the same games across two seasons: the season column counts only the later one.
  const split = build(0).map((g, i) => (i < 130 ? { ...g, season: 2026 } : g));
  const two = P.evaluate(P.scoreGames(split)).trend.trends.find((t) => t.key === "l3s");
  assert.ok(two.current.games > 0 && two.current.games < two.dogs.games, `this season only (${two.current.games} of ${two.dogs.games})`);
});

/* --------------------------- the fitted Line check --------------------------- */

// A six-team league, one game a day, so season margins, last-10 form, and
// back-to-backs all vary. True strengths plus home court plus noise.
const league = (n = 420) => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const strength = [8, 4, 1, -1, -4, -8];
  return Array.from({ length: n }, (_, i) => {
    const h = Math.floor(random() * 6);
    const a = (h + 1 + Math.floor(random() * 5)) % 6;
    const margin = Math.round(3 + strength[h] - strength[a] + (random() - 0.5) * 24) || 1;
    return {
      eventId: `L${i}`, season: 2027, dateUtc: new Date(Date.UTC(2026, 9, 1, 23) + i * 86_400_000).toISOString(),
      homeId: String(h), awayId: String(a), homeScore: 100 + Math.max(margin, 0), awayScore: 100 + Math.max(-margin, 0),
      homeLine: Math.round(strength[h] - strength[a] + 3) || 1,
    };
  });
};

/** Least squares on the given rows, solved independently of the app's code. */
function leastSquares(rows) {
  const k = P.LINE_PARTS.length;
  const A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  for (const r of rows) {
    const x = P.lineInputs(r);
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) A[i][j] += x[i] * x[j];
      A[i][k] += x[i] * r.homeMargin;
    }
  }
  for (let i = 1; i < k; i++) A[i][i] += 1e-3; // the same tiny ridge as the app
  for (let c = 0; c < k; c++) {
    let p = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < k; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j]; }
  }
  return A.map((row, i) => row[k] / row[i]);
}

test("fitted Line check: weights come from earlier games only, and fall back before 300", () => {
  const games = league();
  const rows = P.scoreGames(games);
  assert.ok(rows.length > P.LINE_MODEL_GAMES + 20, `enough scored games (${rows.length})`);
  assert.ok(rows.slice(0, P.LINE_MODEL_GAMES).every((r) => r.lineCoef === null), "no fitted weights before 300 earlier games");
  assert.equal(P.statsMargin(rows[0]), P.legacyMargin(rows[0]), "the fixed formula until then");
  for (const i of [P.LINE_MODEL_GAMES, rows.length - 1]) {
    const want = leastSquares(rows.slice(0, i));
    rows[i].lineCoef.forEach((c, j) => assert.ok(Math.abs(c - want[j]) < 1e-6, `game ${i}, weight ${j}: ${c} vs ${want[j]}`));
    const dot = P.lineInputs(rows[i]).reduce((t, x, j) => t + x * rows[i].lineCoef[j], 0);
    assert.equal(P.statsMargin(rows[i]), dot, "the margin is the weighed sum of the inputs");
  }
  assert.ok(Math.abs(rows.lineModel.coef[0] - 3) < 1.5, `home court close to the true 3 (got ${rows.lineModel.coef[0].toFixed(2)})`);
  // Change the last game: no earlier game's weights may move.
  const changed = games.map((g, i) => (i === games.length - 1 ? { ...g, homeScore: 300 } : g));
  const again = P.scoreGames(changed);
  assert.deepEqual(again.map((r) => r.lineCoef), rows.map((r) => r.lineCoef));
  assert.notDeepEqual(again.lineModel.coef, rows.lineModel.coef, "the weights for upcoming games do include the last game");
});

test("fitted Line check on the card: named, weighed parts that add up, and the old formula without weights", async () => {
  const { lineCheck } = await import("../lib/linecheck.mjs");
  const game = { home: { abbreviation: "DET" }, away: { abbreviation: "ORL" } };
  const form = (pf, pa) => ({ avgPointsFor: pf, avgPointsAgainst: pa });
  const base = {
    game, odds: { details: "DET -5.5" },
    homeForm: form(116, 110), awayForm: form(108, 113),
    homeStats: { net: 3.5, pace: 100 }, awayStats: { net: -9.5, pace: 100 },
    homeRest: { backToBack: false }, awayRest: { backToBack: true },
    homeInjuryItems: [], awayInjuryItems: [],
  };
  const model = { coef: [1.5, 0.5, 0.25, 1, -0.08], games: 1292 };
  const lc = lineCheck({ ...base, model, minutes: { home: { missing: 20 }, away: { missing: 0 } } });
  // 1.5 home + 0.5 × (6 - -5) + 0.25 × 13 + 1 (ORL tired) - 0.08 × 20
  assert.equal(lc.statsHome, 9.7, "1.5 + 5.5 + 3.3 + 1 - 1.6, the rounded parts as shown");
  assert.deepEqual(lc.parts, [
    "home court for DET (+1.5)",
    "season scoring margins (DET +6 per game, ORL -5), weighed ×0.50 (+5.5)",
    "last-10 net ratings (DET +3.5, ORL -9.5 per 100, at ~100 possessions), weighed ×0.25 (+3.3)",
    "ORL's back-to-back (-1 for them)",
    "DET missing 20 minutes a game of its last-10 rotation (-1.6)",
    "weights learned from 1,292 past games, each fitted only on the games before it",
  ]);
  // Four parts of 1.04 each: shown as 1.0, so the margin must be 4.0, not 4.2.
  const even = lineCheck({
    ...base,
    homeForm: form(111, 110), awayForm: form(110, 110), homeStats: { net: 1, pace: 100 }, awayStats: { net: 0, pace: 100 },
    model: { coef: [1.04, 1.04, 1.04, 1.04, 0], games: 400 },
  });
  const shown = even.parts.map((p) => /\(([+-][\d.]+)( for them)?\)$/.exec(p)).filter(Boolean).map((m) => Number(m[1]) * (m[2] ? -1 : 1));
  assert.equal(even.statsHome, 4, "the margin is the sum of the parts as shown");
  assert.equal(shown.reduce((a, b) => a + b, 0), even.statsHome);
  const noMinutes = lineCheck({ ...base, model, minutes: { home: { missing: 20 }, away: null } });
  assert.ok(!noMinutes.parts.some((p) => /minutes a game/.test(p)), "minutes count only when both teams' are known");
  const fixed = lineCheck({ ...base, model: null });
  assert.equal(fixed.statsHome, 17.5, "without weights: the old formula (net gap, 2.5 home, 2 for a back-to-back)");
});

test("Upset Potential: the calibration check predicts each game from earlier games only, by the card's words", () => {
  // Two spreads: at 1.5 points underdogs win half the time, at 12 one in ten.
  const games = [];
  for (let i = 0; i < 600; i++) {
    const close = i % 2 === 0;
    const dogWins = close ? i % 4 === 0 : i % 20 === 1;
    games.push({ season: i < 450 ? 2026 : 2027, homeLine: close ? 1.5 : 12, homeMargin: dogWins ? -3 : 5 });
  }
  const r = P.evaluate(games.map((g) => ({ ...g, home: {}, away: {} })));
  const c = r.calibration;
  assert.equal(c.games, 300, "predictions start after 300 earlier games");
  const high = c.tiers.find((t) => t.tier === "High");
  const low = c.tiers.find((t) => t.tier === "Low");
  assert.equal(high.games, 150);
  assert.ok(Math.abs(high.predictedPct - 50) < 2 && Math.abs(high.wonPct - 50) < 1, `close games: ${high.predictedPct}, ${high.wonPct}`);
  assert.ok(Math.abs(low.predictedPct - 10) < 2 && Math.abs(low.wonPct - 10) < 1, `long shots: ${low.predictedPct}, ${low.wonPct}`);
  assert.equal(c.tiers.find((t) => t.tier === "Moderate").games, 0);
  assert.equal(high.current.games, 75, "this season: only the 2027 games");
  assert.ok(c.brier > 0.15 && c.brier < 0.2);
});

test("Upset Alert research: counts every game, and separately only games since the rule was added", () => {
  // The home team is a 3-point underdog but better on 12 of the 13 stats.
  const view = (good) => ({
    seasonMargin: good ? 5 : -5, seasonWinPct: good ? 0.7 : 0.3, lastWinPct: good ? 0.7 : 0.3, lastMargin: 0, last3Margin: 0,
    stats: { net: good ? 5 : -5, ortg: good ? 115 : 105, drtg: good ? 105 : 115, efgMargin: good ? 3 : -3, trbPct: good ? 52 : 48, tovMargin: good ? 2 : -2, tpPct: good ? 38 : 33, pace: 100 },
    missingRegulars: good ? 0 : 1, restDays: 1,
  });
  const days = ["2026-11-01", "2026-11-05", "2026-11-10", "2026-11-20", "2026-11-27", "2026-11-28", "2026-12-02", "2026-12-04"];
  const rows = days.map((etDay, i) => ({
    eventId: `a${i}`, season: 2027, etDay, homeLine: -3, homeMargin: i % 2 ? 4 : -4,
    home: view(true), away: view(false), cohesion: { homePair: 30, awayPair: 10 },
  }));
  const t = P.evaluate(rows).alertTest;
  assert.equal(t.since, P.ALERT_SINCE);
  assert.equal(t.all.games, 8);
  assert.equal(t.new.games, 3, "November 28 onward only");
  assert.equal(t.new.won, 2, "games 5 and 7 were won by the underdog");
});

/* ----------------------------- line movement ----------------------------- */

test("line movement: the opening spread is read from the team odds, and data errors are dropped", async () => {
  const { openLineFrom, MAX_LINE_MOVE } = await import("../lib/history.mjs");
  const odds = (open, live = false) => ({
    items: [
      ...(live ? [{ provider: { name: "ESPN Bet - Live Odds" }, awayTeamOdds: { open: { pointSpread: { american: "+20" } } } }] : []),
      { provider: { name: "DraftKings" }, awayTeamOdds: { open: { pointSpread: { american: open } } } },
    ],
  });
  assert.equal(openLineFrom(odds("+7.5"), 6.5), 7.5, "away +7.5 opening means home favored by 7.5");
  assert.equal(openLineFrom(odds("-2", true), 1), -2, "the live line is never used");
  assert.equal(openLineFrom(odds("-7.5"), 6.5), null, `a ${14}-point swing is a flipped sign, not a move (limit ${MAX_LINE_MOVE})`);
  assert.equal(openLineFrom({ items: [{ provider: { name: "DraftKings" } }] }, 3), null, "no opening line, nothing stored");
});

test("line movement: the card names a move of 2 or more points, toward the right team", async () => {
  const { lineMove } = await import("../lib/linemove.mjs");
  const game = { home: { abbreviation: "CLE" }, away: { abbreviation: "DAL" } };
  assert.equal(lineMove({ openAwaySpread: 2.5, currentAwaySpread: 4.5 }, game), "Spread moved from CLE -2.5 to CLE -4.5 since it opened: 2 points toward CLE.");
  assert.equal(lineMove({ openAwaySpread: 1, currentAwaySpread: -2 }, game), "Spread moved from CLE -1 to DAL -2 since it opened: 3 points toward DAL.");
  assert.equal(lineMove({ openAwaySpread: 2, currentAwaySpread: 0 }, game), "Spread moved from CLE -2 to even since it opened: 2 points toward DAL.");
  assert.equal(lineMove({ openAwaySpread: 3, currentAwaySpread: 4.5 }, game), null, "1.5 points is ordinary");
  assert.equal(lineMove({ openAwaySpread: -7.5, currentAwaySpread: 6.5 }, game), null, "a data error is not shown");
  assert.equal(lineMove({ openAwaySpread: null, currentAwaySpread: 6.5 }, game), null);
});

test("line movement: the watch-list idea backs the team the spread moved toward", async () => {
  const WL = await import("../lib/watchlist.mjs");
  const pick = WL.WATCH.find((s) => s.key === "lineMove").pick;
  assert.equal(pick({ openLine: 2, homeLine: 4.5 }), "home", "moved toward the home team");
  assert.equal(pick({ openLine: 2, homeLine: -0.5 }), "away");
  assert.equal(pick({ openLine: 2, homeLine: 3 }), null, "under 2 points");
  assert.equal(pick({ openLine: null, homeLine: 3 }), null, "no opening line");
});

/* --------------------------------- charts --------------------------------- */

test("charts data: likely ranges bracket the upset gap, and calibration tiers say where they sit", () => {
  const rows = spreadGames();
  const usual = P.underdogCurve(rows);
  const t = P.upsetTally(rows.filter((r) => r.homeLine === 12).slice(0, 60), usual);
  assert.ok(t.diffLow < t.diff && t.diff < t.diffHigh, "the range brackets the gap");
  assert.ok(Math.abs(t.diffHigh - t.diff - (t.diff - t.diffLow)) < 1e-9, "symmetric around it");
  // Wider with fewer games.
  const small = P.upsetTally(rows.filter((r) => r.homeLine === 12).slice(0, 20), usual);
  assert.ok(small.diffHigh - small.diffLow > t.diffHigh - t.diffLow);
});

test("Review: the learning series runs oldest first, only on games all three called, with the fitted stats", async () => {
  const { trackRecord, statsSide } = await import("../lib/trackrecord.mjs");
  const snap = (homeFor, awayFor) => JSON.stringify({
    game: { home: { abbreviation: "CLE" }, away: { abbreviation: "DAL" } },
    homeForm: { avgPointsFor: homeFor, avgPointsAgainst: 110 }, awayForm: { avgPointsFor: awayFor, avgPointsAgainst: 110 },
    homeRest: {}, awayRest: {},
  });
  const row = (id, date, homeScore, pick, line, s) => ({
    id, game_date_et: date, created_at_utc: `${date}T12:00:00Z`, reconciled_at_utc: "x", final_home_score: homeScore, final_away_score: 100,
    pick, pick_correct: (pick === "home") === homeScore > 100 ? 1 : 0, confidence: 3, line_at_prediction: line, snapshot_json: s,
  });
  // Newest first, as the database lists them. The 2nd has no line, so it is left out of the series.
  const rows = [
    row(3, "2026-11-20", 90, "home", "CLE -2.5", snap(120, 100)),
    row(2, "2026-11-10", 110, "home", null, snap(120, 100)),
    row(1, "2026-11-01", 110, "away", "CLE -2.5", snap(100, 120)),
  ];
  const model = { coef: [1.5, 0.5, 0.25, 1, -0.08] };
  const t = trackRecord(rows, { lineModel: model });
  assert.deepEqual(t.series.map((s) => s.date), ["2026-11-01", "2026-11-20"], "oldest first, all three had a pick");
  assert.deepEqual(t.series[0], { date: "2026-11-01", you: false, market: true, stats: false, withMarket: false });
  // The fitted weights: 1.5 + 0.5 × (10 - -10) = 11.5 for the home team.
  assert.equal(statsSide(JSON.parse(snap(120, 100)), model), "home");
  // A big road edge outweighs home court.
  assert.equal(statsSide(JSON.parse(snap(100, 120)), model), "away");
});

test("charts: the learning curve starts at pick 10, zooms its axis to the data, and keeps every label inside", async () => {
  const C = await import("../lib/charts.mjs");
  const series = Array.from({ length: 40 }, (_, i) => ({ date: `d${i}`, you: i % 4 !== 0, market: i % 5 !== 0, stats: i % 3 !== 0, withMarket: i % 6 !== 0 }));
  assert.equal(C.learningChart(series.slice(0, 14)), null, "no chart under 15 picks");
  for (const size of ["narrow", "wide"]) {
    const c = C.learningChart(series, size);
    assert.equal(c.ticks[0].label, String(C.LEARN_START), "the lines start at pick 10");
    assert.equal(c.lines.you.points.split(" ").length, 40 - C.LEARN_START + 1);
    // Running % right from pick 10 on: the lowest is 60% (stats, 6 of 10), so the axis starts at 50%.
    assert.equal(c.lo, 50, "the axis starts at the nearest 10% below the lowest point");
    assert.equal(c.grid[0].label, "50%");
    const y = (pct) => c.axisY + ((c.grid.at(-1).y - c.axisY) * (pct - c.lo)) / (Number(c.grid.at(-1).label.replace("%", "")) - c.lo);
    const lastY = Number(c.lines.you.points.split(" ").at(-1).split(",")[1]);
    assert.ok(Math.abs(lastY - y(75)) < 0.2, "30 of 40 right sits at 75%");
    const ys = c.labels.map((l) => l.y).sort((a, b) => a - b);
    assert.ok(ys.every((v, i) => i === 0 || v - ys[i - 1] >= 12.99), "end labels never overlap");
    // Every label fits inside the drawing, at about 7.4 units per bold character.
    for (const l of c.labels) assert.ok(l.x + 7.4 * l.text.length <= c.width, `${size}: "${l.text}" fits`);
    assert.ok(c.labels.every((l) => l.y > 10 && l.y < c.height), "and inside top to bottom");
  }
  assert.equal(C.learningChart(series, "wide").width, 640);
  // Tied results: the three labels sit centered on the shared line end.
  const tied = Array.from({ length: 30 }, (_, i) => ({ date: `d${i}`, you: i % 3 !== 0, market: i % 3 !== 0, stats: i % 3 !== 0, withMarket: true }));
  const t = C.learningChart(tied, "narrow");
  const lineEnd = Number(t.lines.you.points.split(" ").at(-1).split(",")[1]) + 4;
  assert.ok(Math.abs(t.labels.reduce((a, l) => a + l.y, 0) / 3 - lineEnd) < 0.2, "the tied group is centered on the line");
  const s = C.learningSummary(series);
  assert.equal(
    s,
    "Learning curve: on the 40 games where you, the market, and the stats all had a pick, you were right 30 times (75%), the market 32 (80%), and the stats 26 (65%). You picked the same team as the market in 33 of the 40, so your results and the market's mostly rise and fall together. In your last 20 picks: you 75%, the market 80%, the stats 65%. In your first 20: you 75%, the market 80%, the stats 65%.",
  );
  assert.match(C.learningSummary(tied), /each was right 20 times \(67%\)/, "identical records are said once");
  assert.match(C.learningSummary(series.map((x, i) => ({ ...x, withMarket: i % 2 === 0 }))), /in only 20 of the 40, so your results often differ/);
  assert.match(C.learningSummary(series.slice(0, 20)), /shaded range is wide/);
  const f = C.learningFacts(series);
  assert.deepEqual(f.against, { games: 7, you: 3, market: 5 }, "picks 0, 6, 12, 18, 24, 30, 36 went against the market");
});

test("charts: confidence bars carry likely ranges that contain them", async () => {
  const C = await import("../lib/charts.mjs");
  const c = C.confidenceChart([1, 2, 3, 4, 5].map((n) => ({ confidence: n, games: n === 2 ? 0 : 8, right: n === 2 ? 0 : 6, pct: n === 2 ? null : 75 })));
  for (const b of c.bars.filter((b) => b.has)) assert.ok(b.rangeTop < b.y && b.y < b.rangeBottom, "the bar top sits inside its range");
  assert.equal(c.bars[1].rangeTop, null, "no range without picks");
  assert.match(C.confidenceSummary([{ confidence: 3, games: 4, right: 3, pct: 75 }]), /likely range, which is wide below 10 picks/);
});

test("charts: the forest plot puts zero at the usual rate, ranges around dots, rings only at 30 games", async () => {
  const C = await import("../lib/charts.mjs");
  const sig = (label, diff, half, current = null) => ({ label, games: 200, diff, diffLow: diff - half, diffHigh: diff + half, current });
  const signals = [
    sig("Short", 2, 6, { games: 40, diff: 8 }),
    sig("A much longer signal label that cannot fit on one line at this width", -1, 4, { games: 12, diff: 3 }),
    sig("Clear", 9, 5),
  ];
  const c = C.forestChart(signals);
  assert.deepEqual(c.rows.map((r) => r.lines[0].text.split(" (")[0]), ["Clear", "Short", "A much longer signal label that"]);
  assert.ok(c.rows[2].lines.length > 1, "a long label wraps");
  assert.ok(c.rows.every((r) => r.lines.every((l) => l.text.length <= 34)), "every line short enough for wider spacing at 320px");
  assert.equal(c.rows[2].lines.map((l) => l.text).join(" "), "A much longer signal label that cannot fit on one line at this width (-1.0)", "nothing lost in the wrap");
  const tick = (label) => c.ticks.find((t) => t.label === label).x;
  assert.equal(c.zero, tick("0"), "the usual-rate line sits at the 0 tick");
  assert.ok(Math.abs(tick("+5") - tick("0") - (tick("0") - tick("-5"))) < 0.2, "an even scale on both sides of zero");
  for (const r of c.rows) assert.ok(r.low < r.x && r.x < r.high, "each dot inside its range");
  assert.notEqual(c.rows[1].ring, null, "40 games this season: a ring");
  assert.equal(c.rows[2].ring, null, "12 games: no ring");
  assert.match(C.forestSummary(signals), /^Upset signals chart: "Clear" \(\+9\.0 points\) clears the usual upset rate\. Every other signal's range includes it\./);
  assert.match(C.forestSummary(signals.slice(0, 2)), /^Upset signals chart: every signal's likely range includes the usual upset rate/);
});

test("charts: the stack chart and the calibration chart place dots, ranges, and the line where the numbers say", async () => {
  const C = await import("../lib/charts.mjs");
  const band = (label, wonPct, usualPct, diffLow) => ({ label, games: 60, wonPct, wonLow: wonPct - 10, wonHigh: wonPct + 10, usualPct, diffLow });
  const bands = [band("None", 16, 20, -9), band("1 to 3", 28, 29, -4), band("4 to 6", 37, 37, -5), band("7 to 8", 40, 41, -8), band("9 or more", 65, 45, 8)];
  const s = C.stackChart(bands);
  for (const col of s.cols) assert.ok(col.high < col.y && col.y < col.low, "each dot inside its range");
  assert.ok(s.cols[4].usualY > s.cols[4].y, "at 9 or more the dot sits above the usual bar");
  assert.equal(
    C.stackSummary(bands),
    "Stats backing the underdog chart: with 9 or more stats behind it, the underdog won 65% of 60 games, against 45% usual, clearly above the usual rate. At every other count the range includes the usual rate.",
  );
  const tier = (t, p, w, fit, current = { games: 0 }) => ({ tier: t, games: 300, predictedPct: p, wonPct: w, wonLow: w - 5, wonHigh: w + 5, fit, current });
  const tiers = [tier("Low", 16, 16, "on", { games: 35, predictedPct: 16, wonPct: 23 }), tier("Moderate", 32, 26, "below"), tier("High", 47, 45, "on")];
  const c = C.calibrationChart(tiers);
  const low = c.dots[0];
  // On the diagonal: predicted equals won, so the dot lies on the dashed line.
  const t = (low.x - c.diagonal.x1) / (c.diagonal.x2 - c.diagonal.x1);
  assert.ok(Math.abs(c.diagonal.y1 + t * (c.diagonal.y2 - c.diagonal.y1) - low.y) < 0.2, "16% predicted, 16% won: on the line");
  assert.ok(c.dots[1].y > c.diagonal.y1 + ((c.dots[1].x - c.diagonal.x1) / (c.diagonal.x2 - c.diagonal.x1)) * (c.diagonal.y2 - c.diagonal.y1), "Moderate sits below the line");
  const tick = (p) => c.ticks.find((t) => t.p === p);
  assert.ok(Math.abs((low.x - tick(0).x) / (tick(20).x - tick(0).x) - 16 / 20) < 0.01, "16% predicted sits 16/20 of the way to the 20% tick");
  assert.ok(Math.abs((c.dots[1].y - tick(0).y) / (tick(20).y - tick(0).y) - 26 / 20) < 0.01, "26% won sits at 26% on the up axis");
  assert.notEqual(c.dots[0].ring, null);
  assert.equal(c.dots[1].ring, null, "no ring without 30 games");
  assert.equal(C.calibrationSummary(tiers), "Calibration chart: Low and High sit on the line, within chance. Moderate sits below it: predicted 32%, won 26%.");
});

/* ----------------------- the slate's answer-first view ----------------------- */

const V = await import("../lib/slateview.mjs");
const SG = { home: { abbreviation: "SAC" }, away: { abbreviation: "MIN" } };
const SA = { away: "MIN", home: "SAC" };

test("slate view: the favorite and win chance come from the posted line and moneylines", () => {
  assert.equal(V.homeSpread("MIN -9.5", SG), -9.5);
  assert.equal(V.homeSpread("SAC -2", SG), 2);
  assert.equal(V.favoriteSide("MIN -9.5", SG), "away");
  assert.equal(V.favoriteSide("SAC -2", SG), "home");
  for (const d of ["EVEN", "", null, "BOS -3"]) assert.equal(V.favoriteSide(d, SG), null, `${d} has no favorite here`);
  // -400 / +320: 80% and 23.8% before the cut, 77% / 23% after.
  assert.deepEqual(V.winChance({ awayMoneyline: -400, homeMoneyline: 320 }), { away: 77, home: 23 });
  assert.equal(V.winChance({ awayMoneyline: null, homeMoneyline: 320 }), null);
});

test("slate view: stats against the line, in words for the card and the board", () => {
  assert.deepEqual(V.statsVsLine(-15, -9.5, SA), { big: "MIN by 15", small: "5.5 more than the market", short: "MIN by 15, 5.5 more", agree: false });
  assert.deepEqual(V.statsVsLine(-8, -9.5, SA), { big: "MIN by 8", small: "1.5 less than the market", short: "Agree", agree: true });
  assert.deepEqual(V.statsVsLine(-9.4, -9.5, SA), { big: "MIN by 9.5", small: "the same as the market", short: "Agree", agree: true });
  assert.equal(V.statsVsLine(2, -9.5, SA).short, "SAC by 2, against the market");
  assert.equal(V.statsVsLine(null, -9.5, SA), null);
});

test("slate view: the bottom line follows fixed rules from the card's numbers", () => {
  const base = { abbr: SA, marketHome: -9.5, win: { away: 76, home: 24 } };
  assert.equal(
    V.bottomLine({ ...base, statsHome: -15 }),
    "MIN is a heavy favorite, and the stats like MIN even more.",
  );
  assert.equal(V.bottomLine({ ...base, statsHome: -8 }), "MIN is a heavy favorite, and the stats agree.");
  assert.equal(V.bottomLine({ ...base, statsHome: -5 }), "MIN is a heavy favorite, but the stats see it closer.");
  assert.equal(V.bottomLine({ ...base, statsHome: null }), "MIN is a heavy favorite.");
  assert.equal(
    V.bottomLine({ ...base, win: { away: 69, home: 31 }, statsHome: -2, signals: ["alert", "injuries", "line"] }),
    "MIN is the favorite, but the Upset Alert, the injuries, and the line move point toward SAC.",
  );
  assert.equal(V.bottomLine({ ...base, win: { away: 57, home: 43 }, signals: ["stats"] }), "MIN is a slight favorite, but the stats point toward SAC.");
  assert.equal(V.bottomLine({ ...base, signals: ["line"] }), "MIN is a heavy favorite, but the line move points toward SAC.");
  assert.equal(
    V.bottomLine({ ...base, marketHome: -3.5, win: { away: 54, home: 46 }, statsHome: -4 }),
    "Close to a coin flip, with MIN favored, and the stats agree.",
  );
  // Without moneylines, the spread sets the strength.
  assert.equal(V.bottomLine({ abbr: SA, marketHome: 5, win: null }), "SAC is the favorite.");
  assert.equal(V.bottomLine({ abbr: SA, marketHome: 0 }), "The market sees a toss-up.");
  assert.equal(V.bottomLine({ abbr: SA, marketHome: null, statsHome: 3 }), "No line yet. The stats see SAC by 3.");
});

test("slate view: what points to the underdog needs the stats on its side, 15 more minutes out on the favorite, or a 2-point move", () => {
  const minutes = (fav, dog) => ({ away: { missing: fav }, home: { missing: dog } });
  const s = (o) => V.underdogSignals({ marketHome: -9.5, statsHome: -12, ...o });
  assert.deepEqual(s({}), []);
  assert.deepEqual(s({ statsHome: 1 }), ["stats"]);
  assert.deepEqual(s({ minutes: minutes(31, 16) }), ["injuries"]);
  assert.deepEqual(s({ minutes: minutes(30, 16) }), [], "14 more minutes is under the bar");
  assert.deepEqual(s({ move: { toward: "home", points: 2 } }), ["line"]);
  assert.deepEqual(s({ move: { toward: "away", points: 3 } }), [], "a move toward the favorite is not a signal for the underdog");
  assert.deepEqual(s({ alert: { team: "SAC" }, statsHome: 2 }), ["alert", "stats"]);
  assert.deepEqual(V.underdogSignals({ marketHome: null, statsHome: 2 }), []);
});

test("slate view: what backs each side, the saved note, and only known basis words", () => {
  assert.deepEqual(V.pickBasis({ marketHome: -9.5, statsHome: -15 }), { away: ["market", "stats"], home: [] });
  assert.deepEqual(V.pickBasis({ marketHome: 6.5, statsHome: -1, alertSide: "away" }), { away: ["alert", "stats"], home: ["market"] });
  assert.deepEqual(V.pickBasis({ marketHome: null, statsHome: 0.2 }), { away: [], home: [] });
  assert.equal(V.basisText(["market", "stats"]), "Market and stats");
  assert.equal(V.basisText(["stats", "alert"]), "Upset Alert and stats");
  assert.equal(V.basisText([]), "No signal");
  assert.deepEqual(V.cleanBasis("stats, market,market,evil,<b>"), ["market", "stats"]);
  assert.deepEqual(V.cleanBasis(null), []);
  assert.equal(V.quickReasoning(["market", "stats"]), "Quick pick: went with the market and the stats.");
  assert.equal(V.quickReasoning([], { underdog: true }), "Quick pick: took the underdog with no signal behind it.");
  for (const b of [[], ["market"], ["alert", "market", "stats"]]) assert.ok(V.quickReasoning(b).length >= 10, "long enough for the reasoning rule");
});

test("slate view: the board's groups, at their edges", () => {
  const g = (o) => V.boardGroup({ open: true, abbr: SA, marketHome: -9.5, statsHome: -10, ...o });
  assert.deepEqual(g({}), { group: "rest", why: null });
  assert.equal(g({ open: false }).group, "closed");
  assert.deepEqual(g({ alert: true, alertText: "Upset Alert: 9 of 13 stats back SAC" }), { group: "closer", why: "Upset Alert: 9 of 13 stats back SAC" });
  assert.deepEqual(g({ statsHome: -12.5 }), { group: "closer", why: "Stats and market 3 points apart" });
  assert.equal(g({ statsHome: -12 }).group, "rest", "2.5 apart is not enough");
  assert.deepEqual(g({ statsHome: 1 }), { group: "closer", why: "The stats pick SAC" });
  assert.deepEqual(g({ marketHome: -3.5, statsHome: -4 }), { group: "closer", why: "Close game" });
  assert.equal(g({ marketHome: -4, statsHome: -4 }).group, "rest", "4 points is not a close game");
  assert.equal(g({ marketHome: null, statsHome: null }).group, "rest", "no line yet stays with the rest");
});

test("line move: the direction and size behind the card's sentence", async () => {
  const { moveOf } = await import("../lib/linemove.mjs");
  assert.deepEqual(moveOf({ openAwaySpread: 3, currentAwaySpread: 5 }), { toward: "home", points: 2 });
  assert.deepEqual(moveOf({ openAwaySpread: 3, currentAwaySpread: 0.5 }), { toward: "away", points: 2.5 });
  assert.equal(moveOf({ openAwaySpread: 3, currentAwaySpread: 4 }), null);
});

test("slate view: the minutes tile says how many are listed out, so 0 minutes with players out reads right", () => {
  const abbr = { away: "WSH", home: "CHA" };
  const minutes = { away: { missing: 0 }, home: { missing: 3.2 } };
  assert.deepEqual(V.minutesTile({ abbr, minutes, listedOut: { away: 4, home: 2 } }), {
    label: "Recent minutes out",
    big: "WSH 0, CHA 3",
    small: "a game. Listed out: WSH 4, CHA 2",
  });
  assert.equal(V.minutesTile({ abbr, minutes, listedOut: { away: 0, home: 2 } }).small, "a game. Listed out: WSH none, CHA 2");
  assert.equal(V.minutesTile({ abbr, minutes: { away: null, home: { missing: 3 } }, listedOut: { away: 4, home: 2 } }), null, "nothing to show without lineup history");
});

/* ------------------------------ chart legends ------------------------------ */

test("chart legends: every mark a chart draws is explained, and nothing that is not drawn", async () => {
  const L = await import("../lib/legends.mjs");
  const C = await import("../lib/charts.mjs");
  const root = new URL("../site/", import.meta.url);
  const pages = (await Promise.all(["insights.njk", "review.njk"].map((f) => fs.readFile(new URL(f, root), "utf8")))).join("\n");
  const macro = await fs.readFile(new URL("_includes/chart-legend.njk", root), "utf8");

  const signal = (label, diff, current) => ({ label, games: 200, wonPct: 40 + diff, usualPct: 40, diff, diffLow: diff - 6, diffHigh: diff + 6, current });
  const season = { games: 40, diff: 1 };
  const few = { games: 5, diff: 1 };
  const band = (label) => ({ label, games: 60, wonPct: 40, wonLow: 30, wonHigh: 50, usualPct: 38, diffLow: -8 });
  const tier = (name, p, current) => ({ tier: name, games: 100, predictedPct: p, wonPct: p, wonLow: p - 5, wonHigh: p + 5, fit: "on", current });
  const series = Array.from({ length: 20 }, (_, i) => ({ you: i % 3 > 0, market: i % 4 > 0, stats: i % 5 > 0, withMarket: true, date: "2026-12-01" }));
  const levels = [1, 2, 3, 4, 5].map((c) => ({ confidence: c, games: 10, right: 6, pct: 60 }));

  const signals = [signal("Rested", 1.5, few), signal("Better record", 5.2, season)];
  const forest = L.forestLegend(signals, C.forestChart(signals));
  const calibration = L.calibrationLegend(C.calibrationChart([tier("Low", 16, { games: 40, predictedPct: 16, wonPct: 20 }), tier("High", 45, few)]));
  const legends = {
    "forest-chart": forest,
    "stack-chart": L.stackLegend(C.stackChart([band("None"), band("9 or more")]), 13),
    "calibration-chart": calibration,
    "learning-chart": L.learningLegend(C.learningChart(series, "wide"), C.LEARN_START),
    "confidence-chart": L.confidenceLegend(C.confidenceChart(levels)),
  };
  // Which drawing classes each legend symbol accounts for.
  const covers = {
    dot: ["dot"], ring: ["ring"], "range-across": ["range"], "range-up": ["range"],
    "reference-up": ["reference"], "reference-diagonal": ["reference"], usual: ["usual"], bar: ["bar"],
    "bar-range": ["range-halo", "range-on-bar"], promise: ["promise"],
    "line-you": ["line-you"], "line-market": ["line-market"], "line-stats": ["line-stats"], band: ["band"],
  };
  const furniture = ["svg", "label", "value", "grid"]; // text and gridlines read for themselves
  for (const [name, legend] of Object.entries(legends)) {
    const svg = new RegExp(`<svg class="[^"]*${name}[\\s\\S]*?</svg>`).exec(pages)[0];
    const drawn = [...new Set([...svg.matchAll(/chart-(dot|ring|range-halo|range-on-bar|range|reference|usual|bar|promise|line-\w+|band|svg|label|value|grid)\b(?!-)/g)].map((m) => m[1]))].filter((c) => !furniture.includes(c));
    const explained = legend.items.flatMap((i) => covers[i.mark]);
    assert.deepEqual([...explained].sort(), drawn.sort(), `${name}: marks drawn and marks explained`);
    for (const i of legend.items) {
      assert.ok(macro.includes(`mark == "${i.mark}"`), `${name}: a symbol is drawn for ${i.mark}`);
      assert.match(i.name, /^[A-Z]/, "each mark is named in words");
      assert.match(i.text, /\.$/);
    }
    assert.match(legend.about, /^(Each|This) /, `${name}: says what the chart shows`);
    assert.doesNotMatch(JSON.stringify(legend), /confidence interval|95%|calibrat|regress|statistical|percentile|undefined|NaN/i, `${name}: plain English`);
    assert.ok(pages.includes(`chartLegend("${name}"`), `${name}: the page shows its legend`);
  }
  // The example is the top row, with its own numbers.
  assert.deepEqual(forest.notes, ['Example: "Better record" is at +5.2. Underdogs with that stat on their side won 45.2% of their games, against 40.0% usual.']);
  assert.match(legends["stack-chart"].about, /the card's 13 stats/);
  assert.match(legends["learning-chart"].notes[0], /starts at pick 10,.* The scale starts at \d+%, not 0/);
  // No ring drawn, no ring explained.
  const noRing = signals.map((x) => ({ ...x, current: few }));
  assert.equal(L.forestLegend(noRing, C.forestChart(noRing)).items.some((i) => i.mark === "ring"), false);
  assert.equal(L.calibrationLegend(C.calibrationChart([tier("Low", 16, few)])).items.some((i) => i.mark === "ring"), false);
  assert.equal(L.forestLegend([], null), null, "no chart, no legend");
});

test("insights: every place the page sends you to on a card is a label cards really show", async () => {
  const { SIGNALS } = await import("../lib/predictors.mjs");
  const site = new URL("../site/", import.meta.url);
  const files = ["slate.njk", "_data/slates.js", ...(await fs.readdir(new URL("_includes/card/", site))).map((f) => `_includes/card/${f}`)];
  const card = (await Promise.all(files.map((f) => fs.readFile(new URL(f, site), "utf8")))).join("\n");
  for (const s of SIGNALS) {
    if (s.key === "home") continue; // "The team listed second" is a position, not a label
    const parts = s.where.replace(/ \(the team projected.*$/, "").replace(/, the last-10 number$/, "").split(": ");
    for (const label of parts.filter((x) => !/^(Under the win chances|the spread|Top of the card)$/.test(x))) {
      assert.ok(card.includes(label), `${s.label}: "${label}" is on the card`);
    }
  }
  const page = await fs.readFile(new URL("insights.njk", site), "utf8");
  for (const label of ["Stats vs the line", "Why the stats lean", "Full stats"]) {
    assert.ok(page.includes(label) && card.includes(label), `"${label}" is on the page and the card`);
  }
});

test("insights: the 9-stat finding always carries its record on new games", async () => {
  const { verdicts } = await import("../lib/predictors.mjs");
  const t = (label, won, games) => ({ label, won, games, wonPct: (100 * won) / games, usualPct: 45, diff: 1, z: 0 });
  const result = (fresh) => ({
    upsetPct: 33, lineGames: 1445, statCount: 13, upsetSignals: [],
    bySpread: [{ label: "Under 3.5 points", wonPct: 50 }, { label: "10 points or more", wonPct: 15 }],
    stack: [t("None", 24, 135), t("9 or more", 45, 75)],
    alertTest: { since: "2026-11-28", new: fresh },
  });
  const line = (fresh) => verdicts(result(fresh)).find((v) => v.startsWith("Counting the card's 13 stats"));
  assert.match(line({ games: 12, won: 4, usualPct: 46.6 }), /On new games since November 28, 2026, those underdogs won 4 of 12, against 46\.6% usual, too few to tell\.$/);
  assert.doesNotMatch(line({ games: 40, won: 20, usualPct: 45 }), /too few/);
  assert.doesNotMatch(line({ games: 0, won: 0, usualPct: null }), /new games/);
});

test("confidence check: each team's chance at this spread, the level it fits, and how a saved pick compares", async () => {
  assert.deepEqual([31, 50, 56, 57, 69, 75, 81, 82, 93, 94, 100].map(V.fitLevel), [1, 1, 1, 2, 3, 3, 3, 4, 4, 5, 5]);
  const { promiseAt } = await import("../lib/charts.mjs");
  for (const n of [1, 2, 3, 4, 5]) assert.equal(V.fitLevel(promiseAt(n)), n, "the same scale the Review page grades by");
  const c = V.confidenceCheck({ abbr: SA, marketHome: -9.5, usualDogPct: 23.4, win: { away: 70, home: 30 } });
  assert.equal(c.text, "MIN fits a 3, SAC fits a 1.", "short on the card, away team first");
  assert.equal(c.detail, "At this spread, MIN's side wins about 77% of the time, which fits a 3. SAC's wins 23%, which fits a 1.");
  assert.deepEqual(c.away, { pct: 77, level: 3 });
  const m = V.confidenceCheck({ abbr: SA, marketHome: 5, win: { away: 30, home: 70 } });
  assert.equal(m.detail, "By the moneylines, SAC's side wins about 70% of the time, which fits a 3. MIN's wins 30%, which fits a 1.");
  assert.equal(V.confidenceCheck({ abbr: SA, marketHome: 1.5, usualDogPct: 48 }).detail, "At this spread, SAC's side wins about 52% of the time and MIN's 48%. Both fit a 1.");
  assert.equal(V.confidenceCheck({ abbr: SA, marketHome: null, usualDogPct: 30 }), null);
  assert.equal(V.confidenceCheck({ abbr: SA, marketHome: 5 }), null);
  assert.equal(V.confidenceVerdict(c, "away"), "The spread fits a 3.");
  assert.equal(V.confidenceVerdict(m, "home"), "The moneylines fit a 3.");
  assert.equal(V.confidenceVerdict(null, "away"), null);
});

test("confidence check on Review: names the level that ran furthest ahead of the spread", async () => {
  const { overconfidence } = await import("../lib/trackrecord.mjs");
  const l = (confidence, right, games, expectedPct) => ({ confidence, right, games, pct: games ? (100 * right) / games : null, expectedPct });
  assert.equal(
    overconfidence([l(3, 22, 42, 58), l(4, 19, 28, 72), l(5, 10, 15, 82)]),
    "Confidence check: your 5s were right 67% of the time (10 of 15). Teams at those spreads usually win 82%, so that level has run ahead of your results. That is still few enough picks for luck to explain.",
  );
  assert.doesNotMatch(overconfidence([l(4, 20, 40, 72)]), /luck/);
  assert.equal(overconfidence([l(4, 28, 40, 72), l(5, 1, 9, 85), l(1, 0, 0, null)]), null, "small gaps and small samples stay quiet");
});

test("slate view: the Upset Alert's line gives the record on new games first", () => {
  const test = { all: { games: 75, won: 45 }, new: { games: 12, won: 4 } };
  const line = (t) => V.alertLine({ team: "TOR", count: 9, total: 13, test: t });
  assert.equal(line(test), "9 of 13 stats back TOR. On new games, alerts have won 4 of 12.");
  assert.equal(line({ ...test, new: { games: 0, won: 0 } }), "9 of 13 stats back TOR. In past games, alerts won 45 of 75.");
  assert.equal(line(null), "9 of 13 stats back TOR.");
});

test("insights: the short answers follow the numbers, in both directions", async () => {
  const A = await import("../lib/insightview.mjs");
  const sig = (label, standing, games = 100) => ({ label, standing, games });
  const CLEAR = "Clearly more than usual";
  const LEAN = "More than usual, but could be chance";
  assert.equal(A.upsetsAnswer([sig("Rest", "About the usual rate")]), "No single stat does yet.");
  assert.equal(A.upsetsAnswer([sig("Rest", LEAN), sig("Form", LEAN), sig("Tiny", LEAN, 20)]), "No single stat does yet. Two lean that way, but it could be chance.");
  assert.equal(A.upsetsAnswer([sig("Rest", CLEAR), sig("Form", LEAN)]), '"Rest" does so far, but with 2 tested, one can by luck.');
  assert.match(A.topLine([sig("Rest", CLEAR)]), /One or more stats add to it so far\.$/);
  assert.match(A.topLine([sig("Rest", CLEAR, 20)]), /No single stat clearly adds to it yet\.$/, "too few games to count");

  const all = { games: 75, won: 45, wonPct: 60, standing: CLEAR };
  assert.equal(A.alertAnswer({ all, new: { games: 12, won: 4 } }, 9), "Yes in past games: with 9 or more stats behind them, underdogs won 60%. On new games, 4 of 12, too few to tell.");
  assert.match(A.alertAnswer({ all, new: { games: 40, won: 20 } }, 9), /On new games, 20 of 40\.$/);
  assert.match(A.alertAnswer({ all: { ...all, standing: LEAN }, new: { games: 0 } }, 9), /^Not clearly .* No new games yet\.$/);
  assert.equal(A.alertAnswer(null, 9), "No past game has met the rule yet.");

  const tier = (name, fit, predictedPct, wonPct) => ({ tier: name, fit, predictedPct, wonPct, games: 100 });
  const low = tier("Low", "on", 16, 17);
  assert.equal(A.calibrationAnswer([low]), "Yes, within chance.");
  assert.equal(A.calibrationAnswer([low, tier("Moderate", "below", 32, 27.1)]), "Mostly. Moderate ran low: predicted 32%, won 27%.");
  assert.equal(A.calibrationAnswer([tier("Low", "above", 16, 30), tier("High", "below", 47, 30)]), "Not quite. Low ran high: predicted 16%, won 30%.");

  const band = (atsPct, atsLow) => ({ label: "Strong", ats: { atsPct, atsLow } });
  assert.equal(A.lineCheckAnswer([band(53, 47)], 52.4), "No. None of its verdicts clearly tops the 52.4% needed to profit.");
  assert.match(A.lineCheckAnswer([band(60, 53), band(50, 45)], 52.4), /^Maybe\. "Strong" covered 60%/);
  assert.equal(A.injuryAnswer(0.54, 0.33), "About 1.6 points for a 30-minute starter. The spread already counts most of it.");
  assert.match(A.injuryAnswer(0.5, 0.1), /counts some of it\.$/);
  assert.equal(A.injuryAnswer(0.5, null), "About 1.5 points for a 30-minute starter.");
  const tracks = (season, last10, last3) => [{ key: "season", r: season }, { key: "last10", r: last10 }, { key: "last3", r: last3 }];
  assert.match(A.trendAnswer(tracks(0.42, 0.4, 0.3)), /^Not much\./);
  assert.equal(A.trendAnswer(tracks(0.3, 0.4, 0.2)), "Yes. The last 10 games predict better than the full season.");
  const groups = (low, wonPct = 60) => [{ key: "all", wonPct }, { key: "large", low, coverPct: 56 }];
  assert.equal(A.cohesionAnswer(groups(46), 52.4), "It wins games, but it does not beat the spread.");
  assert.match(A.cohesionAnswer(groups(51), 52.4), /^Maybe\./);
  assert.match(A.cohesionAnswer(groups(53), 52.4), /^Yes, so far/);
  assert.equal(A.watchAnswer(0, 12), "None of the 12 ideas has earned a place on the cards yet.");
  assert.equal(A.watchAnswer(1, 12), "1 of 12 ideas has earned a place on the cards.");
});
