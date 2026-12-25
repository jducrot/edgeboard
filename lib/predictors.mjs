// Which signals on a game card have predicted the winner, and which have
// beaten the spread?
//
// Every stored game is scored using only games played before it, the way
// the card would have looked that day, so nothing here sees the future.
// Each signal picks a side by the same rule a reader of the card would use
// ("the team with the better last-10 net rating"), and we count how often
// that side won outright, won as the market's underdog, and covered.

import { historyDb, historyVersion, currentSeasonYear } from "./history.mjs";
import { evaluateWatch, evaluateCombos } from "./watchlist.mjs";
import { cohesionIndex } from "./cohesion.mjs";

export const BREAK_EVEN = 52.38; // Win rate needed to profit at standard -110 pricing.
const MIN_GAMES = 10; // Games a team must have played this season to be scored.
const LAST = 10;

// The Line check's own constants (lib/linecheck.mjs).
const HOME_COURT = 2.5;
const B2B_PENALTY = 2;
const FRESH_KEY_ABSENCE = 3; // The old rule, kept only for the before-and-after test.
const MAX_ABSENCE_ADJ = 6;
const MIN_RATE_GAMES = 200; // Earlier games needed before the injury rate is used.
// The Upset Alert: this many of the counted stats backing the underdog.
// Found by looking at past games through November 27, 2026, so it is also
// tracked on new games only, from the next Eastern date.
export const ALERT_STATS = 9;
export const ALERT_SINCE = "2026-11-28";
export const LINE_MODEL_GAMES = 300; // Earlier games needed before the fitted Line check is used.
// The fitted Line check's inputs, in order. Home team's view throughout.
export const LINE_PARTS = ["homeCourt", "season", "net", "rest", "minutes"];

/** 95% Wilson interval for a proportion, in percent. */
export function wilson(successes, n) {
  if (n === 0) return null;
  const z = 1.96;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [100 * (center - half), 100 * (center + half)];
}

const etDay = (dateUtc) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(dateUtc),
  );
const dayNumber = (ymd) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000;
const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Last-10 box-score analytics, computed the way lib/teamstats.mjs does. */
function analytics(past) {
  const withBox = past.filter((g) => g.my && g.opp);
  if (withBox.length < 5) return null;
  const my = {};
  const opp = {};
  for (const g of withBox) {
    for (const k of Object.keys(g.my)) my[k] = (my[k] ?? 0) + g.my[k];
    for (const k of Object.keys(g.opp)) opp[k] = (opp[k] ?? 0) + g.opp[k];
  }
  const poss = (t) => t.fga - t.orb + t.tov + 0.44 * t.fta;
  const myPoss = poss(my);
  const oppPoss = poss(opp);
  if (myPoss <= 0 || oppPoss <= 0 || my.fga <= 0 || opp.fga <= 0) return null;
  const ortg = (my.pts / myPoss) * 100;
  const drtg = (opp.pts / oppPoss) * 100;
  return {
    ortg,
    drtg,
    net: ortg - drtg,
    pace: (myPoss + oppPoss) / 2 / withBox.length,
    efgMargin: (100 * (my.fgm + 0.5 * my.tpm)) / my.fga - (100 * (opp.fgm + 0.5 * opp.tpm)) / opp.fga,
    tovMargin: (100 * opp.tov) / oppPoss - (100 * my.tov) / myPoss,
    trbPct: (100 * (my.orb + my.drb)) / (my.orb + my.drb + opp.orb + opp.drb),
    tpPct: my.tpa > 0 ? (100 * my.tpm) / my.tpa : null,
  };
}

/** The five players with the most starts in the last 10 games. */
function regularStarters(past) {
  const starts = new Map();
  past.forEach((g, i) => {
    for (const id of g.starters ?? []) {
      const s = starts.get(id) ?? { n: 0, last: -1 };
      starts.set(id, { n: s.n + 1, last: i });
    }
  });
  return [...starts.entries()]
    .sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last)
    .slice(0, 5)
    .map(([id]) => id);
}

/**
 * Watch-list measures for one team before a game: schedule, recent
 * results, streaks, results against the spread, venue record, earlier
 * meetings. Built from earlier games only. Null before 10 games.
 */
export function watchView(history, game, opp, isHome) {
  if (history.length < MIN_GAMES) return null;
  const day = dayNumber(game.etDay);
  const last = history.at(-1);
  let streak = 0;
  for (let i = history.length - 1; i >= 0 && history[i].won === last.won; i--) streak++;
  const lined = history.filter((g) => g.ats != null).slice(-LAST);
  const venue = history.filter((g) => g.home === isHome);
  const meetings = history.filter((g) => g.oppId === opp);
  return {
    gamesLast3Days: history.filter((g) => day - dayNumber(g.etDay) <= 3).length,
    gamesLast5Days: history.filter((g) => day - dayNumber(g.etDay) <= 5).length,
    prevMargin: last.margin,
    streak: last.won ? streak : -streak,
    coverRate: lined.length >= 6 ? lined.filter((g) => g.ats > 0).length / lined.length : null,
    venueWinPct: venue.length >= 5 ? venue.filter((g) => g.won).length / venue.length : null,
    meetingMargin: meetings.length ? avg(meetings.map((g) => g.margin)) : null,
    surge: avg(history.slice(-LAST).map((g) => g.margin)) - avg(history.map((g) => g.margin)),
  };
}

/**
 * Minutes that a team's last-10 stats still include from players who are
 * out tonight, as minutes per game. A player out for a month adds nothing,
 * because his minutes have already left the last 10. A starter hurt in the
 * last game adds his full share. `fresh` is the part from players who
 * played the team's previous game. `isOut(athleteId)` decides who is out.
 * Null when fewer than 5 of the last 10 games have minutes recorded.
 */
export function minutesMissing(history, isOut) {
  const last = history.slice(-LAST).filter((g) => g.mins);
  if (last.length < 5) return null;
  const prev = history.at(-1).mins;
  const total = new Map();
  for (const g of last) for (const [id, m] of g.mins) total.set(id, (total.get(id) ?? 0) + m);
  let missing = 0;
  let fresh = 0;
  const players = [];
  for (const [id, sum] of total) {
    if (!isOut(id)) continue;
    const perGame = sum / last.length;
    const isFresh = Boolean(prev?.has(id));
    missing += perGame;
    if (isFresh) fresh += perGame;
    players.push({ id, perGame, fresh: isFresh });
  }
  players.sort((a, b) => b.perGame - a.perGame);
  return { missing, fresh, players, games: last.length };
}

/** What the card would have shown for one team before a game. */
function teamView(history, game, starters, opp, isHome, tonight) {
  if (history.length < MIN_GAMES) return null;
  const last = history.slice(-LAST);
  const wins = (gs) => gs.filter((g) => g.won).length;
  const regulars = regularStarters(last);
  const now = new Set(starters ?? []);
  const lineupKnown = now.size === 5;
  const missing = lineupKnown ? regulars.filter((id) => !now.has(id)) : null;
  const prev = new Set(history.at(-1).starters ?? []);
  return {
    seasonWinPct: wins(history) / history.length,
    seasonMargin: avg(history.map((g) => g.margin)),
    lastWinPct: wins(last) / last.length,
    lastMargin: avg(last.map((g) => g.margin)),
    last3Margin: avg(history.slice(-3).map((g) => g.margin)),
    stats: analytics(last),
    restDays: dayNumber(game.etDay) - dayNumber(history.at(-1).etDay) - 1,
    missingRegulars: missing ? missing.length : null,
    // Who actually played tonight is known after the fact. The card uses
    // the injury report's "Out" list instead.
    minutes: tonight ? minutesMissing(history, (id) => !tonight.has(id)) : null,
    // Newly out: a regular who started the previous game but not this one.
    freshMissing: missing ? missing.filter((id) => prev.has(id)).length : null,
    watch: watchView(history, game, opp, isHome),
  };
}

/**
 * Score every game from earlier games only. `games` must be in date order.
 * boxes: Map eventId -> Map teamId -> totals. starters: Map eventId -> Map
 * teamId -> athlete ids. cohesion: Map eventId -> { homePair, awayPair }.
 */
export function scoreGames(games, { boxes = new Map(), starters = new Map(), cohesion = new Map(), played = new Map() } = {}) {
  const seasons = new Map(); // "<season>|<team>" -> past games this season
  const rows = [];
  for (const raw of games) {
    const g = { ...raw, etDay: etDay(raw.dateUtc) };
    const past = (team) => seasons.get(`${g.season}|${team}`) ?? [];
    const lineup = starters.get(g.eventId);
    const mins = played.get(g.eventId);
    const home = teamView(past(g.homeId), g, lineup?.get(g.homeId), g.awayId, true, mins?.get(g.homeId));
    const away = teamView(past(g.awayId), g, lineup?.get(g.awayId), g.homeId, false, mins?.get(g.awayId));
    if (home && away) {
      rows.push({
        eventId: g.eventId,
        season: g.season,
        etDay: g.etDay,
        homeMargin: g.homeScore - g.awayScore,
        homeLine: g.homeLine,
        openLine: g.openLine ?? null,
        home,
        away,
        cohesion: cohesion.get(g.eventId) ?? null,
      });
    }
    // Only now does this game join the history.
    const box = boxes.get(g.eventId);
    for (const [team, other, margin] of [
      [g.homeId, g.awayId, g.homeScore - g.awayScore],
      [g.awayId, g.homeId, g.awayScore - g.homeScore],
    ]) {
      const key = `${g.season}|${team}`;
      if (!seasons.has(key)) seasons.set(key, []);
      seasons.get(key).push({
        etDay: g.etDay,
        won: margin > 0,
        margin,
        my: box?.get(team) ?? null,
        opp: box?.get(other) ?? null,
        starters: lineup?.get(team) ?? null,
        mins: mins?.get(team) ?? null,
        home: team === g.homeId,
        oppId: other,
        // Margin against the spread, from this team's side.
        ats: g.homeLine == null ? null : team === g.homeId ? margin - g.homeLine : margin + g.homeLine,
      });
    }
  }
  // How many points each minute missing costs, beyond what the last-10
  // stats show. Each game uses only the games before it, so the research
  // never sees the answer it is graded on.
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  const slope = () => (n >= MIN_RATE_GAMES && sxx - (sx * sx) / n > 0 ? (sxy - (sx * sy) / n) / (sxx - (sx * sx) / n) : 0);
  for (const row of rows) {
    // A negative slope means missing minutes cost points. Never apply the
    // opposite sign: that would reward a team for being shorthanded.
    row.injuryRate = Math.max(0, -slope());
    const x = minutesGap(row);
    if (x === null) continue;
    const y = row.homeMargin - baseMargin(row);
    n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  rows.injuryRate = Math.max(0, -slope());

  // The fitted Line check: home court, season margins, last-10 net ratings,
  // back-to-backs, and minutes missing, each weighed by a least-squares fit
  // on earlier games only. Running sums keep it to one pass.
  const k = LINE_PARTS.length;
  const xtx = Array.from({ length: k }, () => new Array(k).fill(0));
  const xty = new Array(k).fill(0);
  let fitted = 0;
  const fit = () => {
    if (fitted < LINE_MODEL_GAMES) return null;
    // A tiny ridge keeps the fit solvable when an input never varies
    // (minutes before lineup history, say). It does not move real weights.
    const A = xtx.map((r, i) => r.map((v, j) => (i === j && i > 0 ? v + 1e-3 : v)));
    return solve(A, xty);
  };
  for (const row of rows) {
    row.lineCoef = fit();
    const x = lineInputs(row);
    for (let i = 0; i < k; i++) {
      xty[i] += x[i] * row.homeMargin;
      for (let j = 0; j < k; j++) xtx[i][j] += x[i] * x[j];
    }
    fitted++;
  }
  rows.lineModel = { coef: fit(), games: fitted };
  // Each team's games so far, for measuring upcoming games the same way.
  rows.histories = seasons;
  return rows;
}

/** Home minutes missing minus away minutes missing, or null when either is unknown. */
const minutesGap = (row) =>
  row.home.minutes && row.away.minutes ? row.home.minutes.missing - row.away.minutes.missing : null;

/** The stats margin before any injury adjustment, home perspective. */
function baseMargin(row) {
  const { home, away } = row;
  let base;
  if (home.stats && away.stats) {
    const pace = (home.stats.pace + away.stats.pace) / 2;
    base = ((home.stats.net - away.stats.net) * pace) / 100;
  } else {
    base = home.seasonMargin - away.seasonMargin;
  }
  let m = base + HOME_COURT;
  if (home.restDays === 0 && away.restDays !== 0) m -= B2B_PENALTY;
  if (away.restDays === 0 && home.restDays !== 0) m += B2B_PENALTY;
  return m;
}

/** The old rule: 3 points for each newly-out regular starter, at most 6. */
function oldRuleMargin(row) {
  const { home, away } = row;
  let m = baseMargin(row);
  if (home.freshMissing) m -= Math.min(MAX_ABSENCE_ADJ, home.freshMissing * FRESH_KEY_ABSENCE);
  if (away.freshMissing) m += Math.min(MAX_ABSENCE_ADJ, away.freshMissing * FRESH_KEY_ABSENCE);
  return m;
}

/**
 * The fixed-weight formula the Line check used before it was fitted: the
 * base, less a learned rate for each team's minutes missing. Still the
 * fallback until enough games exist to fit the weights.
 */
export function legacyMargin(row) {
  const gap = minutesGap(row);
  return baseMargin(row) - (gap === null ? 0 : (row.injuryRate ?? 0) * gap);
}

/**
 * The fitted Line check's inputs for one game, home team's view, in
 * LINE_PARTS order: 1 for home court, the season scoring margin gap, the
 * last-10 net rating gap at the game's pace (last-10 scoring margin when
 * box scores are missing), -1/0/+1 for a back-to-back, and the minutes gap.
 */
export function lineInputs(row) {
  const { home, away } = row;
  const net =
    home.stats && away.stats
      ? ((home.stats.net - away.stats.net) * (home.stats.pace + away.stats.pace)) / 200
      : home.lastMargin - away.lastMargin;
  const rest = home.restDays === 0 && away.restDays !== 0 ? -1 : away.restDays === 0 && home.restDays !== 0 ? 1 : 0;
  return [1, home.seasonMargin - away.seasonMargin, net, rest, minutesGap(row) ?? 0];
}

/**
 * The Line check's stats margin, home perspective, as the card would
 * compute it: the fitted weights once 300 earlier games exist, else the
 * fixed-weight formula.
 */
export function statsMargin(row) {
  if (!row.lineCoef) return legacyMargin(row);
  return lineInputs(row).reduce((t, x, i) => t + x * row.lineCoef[i], 0);
}

/** Pick the side with the higher value, or null on a tie or missing data. */
const higher = (h, a) => (h == null || a == null || h === a ? null : h > a ? "home" : "away");
const lower = (h, a) => (h == null || a == null || h === a ? null : h < a ? "home" : "away");

/**
 * Each signal, the card row it lives on, and the side it picks. `stat`
 * marks the ones counted when stacking signals: stats a reader can find on
 * the card, not the market itself, home court, or the Line check (which is
 * built from several of them).
 */
export const SIGNALS = [
  { key: "market", label: "The market's favorite", where: "Under the win chances: the spread", pick: (r) => (r.homeLine > 0 ? "home" : r.homeLine < 0 ? "away" : null) },
  { key: "lineCheck", label: "The Line check's stats estimate", where: "Top of the card: Stats vs the line", group: true, pick: (r) => (statsMargin(r) > 0 ? "home" : statsMargin(r) < 0 ? "away" : null) },
  { key: "seasonMargin", stat: true, label: "Better scoring margin this season", where: "Full stats: Offense vs their defense (the team projected to score more)", pick: (r) => higher(r.home.seasonMargin, r.away.seasonMargin) },
  { key: "record", stat: true, label: "Better record this season", where: "Full stats: Record", pick: (r) => higher(r.home.seasonWinPct, r.away.seasonWinPct) },
  { key: "lastMargin", label: "Better scoring margin, last 10", where: "Full stats: Trend, the last-10 number", pick: (r) => higher(r.home.lastMargin, r.away.lastMargin) },
  { key: "net", stat: true, label: "Better net rating, last 10", where: "Full stats: Last 10 analytics: Net rating (per 100)", pick: (r) => higher(r.home.stats?.net, r.away.stats?.net) },
  { key: "offense", stat: true, label: "Better offense, last 10", where: "Full stats: League rank: Offense (points per 100)", pick: (r) => higher(r.home.stats?.ortg, r.away.stats?.ortg) },
  { key: "defense", stat: true, label: "Better defense, last 10", where: "Full stats: League rank: Defense (points allowed per 100)", pick: (r) => lower(r.home.stats?.drtg, r.away.stats?.drtg) },
  { key: "shooting", stat: true, label: "Better shooting margin, last 10", where: "Full stats: Last 10 analytics: eFG% for / against", pick: (r) => higher(r.home.stats?.efgMargin, r.away.stats?.efgMargin) },
  { key: "lastRecord", stat: true, label: "Better record, last 10", where: "Full stats: Last 10 / streak", pick: (r) => higher(r.home.lastWinPct, r.away.lastWinPct) },
  { key: "rebounding", stat: true, label: "Bigger share of rebounds, last 10", where: "Full stats: League rank: Rebounding (share of all boards)", pick: (r) => higher(r.home.stats?.trbPct, r.away.stats?.trbPct) },
  { key: "turnovers", stat: true, label: "Better turnover margin, last 10", where: "Full stats: Last 10 analytics: Turnover battle (%)", pick: (r) => higher(r.home.stats?.tovMargin, r.away.stats?.tovMargin) },
  { key: "cohesion", stat: true, label: "More cohesive starting five", where: "Full stats: Cohesion: Average pair, starts together", pick: (r) => higher(r.cohesion?.homePair, r.cohesion?.awayPair) },
  { key: "lineup", stat: true, label: "Fewer regular starters missing", where: "Injuries and lineups", pick: (r) => lower(r.home.missingRegulars, r.away.missingRegulars) },
  { key: "threes", stat: true, label: "Better 3-point %, last 10", where: "Full stats: League rank: 3-point shooting %", pick: (r) => higher(r.home.stats?.tpPct, r.away.stats?.tpPct) },
  { key: "home", label: "Home court", where: "The team listed second", pick: () => "home" },
  {
    key: "rest",
    stat: true,
    label: "Rested team against a team on a back-to-back",
    where: "Full stats: Rest",
    pick: (r) => (r.home.restDays === 0 && r.away.restDays !== 0 ? "away" : r.away.restDays === 0 && r.home.restDays !== 0 ? "home" : null),
  },
];

/** Outcome counts for a set of (row, picked side) pairs. */
export function tally(picks) {
  let won = 0;
  let dogGames = 0;
  let dogWon = 0;
  let atsGames = 0;
  let covered = 0;
  for (const { row, side } of picks) {
    const homeWon = row.homeMargin > 0;
    const sideWon = side === "home" ? homeWon : !homeWon;
    if (sideWon) won++;
    if (row.homeLine != null && row.homeLine !== 0) {
      const favorite = row.homeLine > 0 ? "home" : "away";
      if (side !== favorite) {
        dogGames++;
        if (sideWon) dogWon++;
      }
      const homeAts = row.homeMargin - row.homeLine;
      if (homeAts !== 0) {
        atsGames++;
        if ((homeAts > 0) === (side === "home")) covered++;
      }
    }
  }
  const pct = (a, b) => (b ? (100 * a) / b : null);
  const wr = wilson(won, picks.length);
  const ar = wilson(covered, atsGames);
  return {
    games: picks.length,
    wonPct: pct(won, picks.length),
    wonLow: wr?.[0] ?? null,
    wonHigh: wr?.[1] ?? null,
    dogGames,
    dogWonPct: pct(dogWon, dogGames),
    atsGames,
    atsPct: pct(covered, atsGames),
    atsLow: ar?.[0] ?? null,
    atsHigh: ar?.[1] ?? null,
  };
}

/* -------------------------------- upsets -------------------------------- */

const hasLine = (r) => r.homeLine != null && r.homeLine !== 0;
const underdogSide = (r) => (r.homeLine > 0 ? "away" : "home");
const underdogWon = (r) => (r.homeLine > 0 ? r.homeMargin < 0 : r.homeMargin > 0);

/**
 * How often an underdog usually wins at a given spread, fitted to the
 * games themselves (a logistic curve on the spread's size). It is the yard
 * stick for upsets: small spreads produce far more of them, so a signal
 * must beat the usual rate at the spreads it backed, not the overall rate.
 */
export function underdogCurve(rows) {
  const games = rows.filter(hasLine);
  let a = 0;
  let b = 0;
  for (let i = 0; i < 50 && games.length; i++) {
    let ga = 0, gb = 0, haa = 0, hab = 0, hbb = 0;
    for (const r of games) {
      const x = Math.abs(r.homeLine);
      const p = 1 / (1 + Math.exp(-(a + b * x)));
      const y = underdogWon(r) ? 1 : 0;
      const w = p * (1 - p);
      ga += y - p;
      gb += (y - p) * x;
      haa += w;
      hab += w * x;
      hbb += w * x * x;
    }
    const det = haa * hbb - hab * hab;
    if (!det) break;
    a += (hbb * ga - hab * gb) / det;
    b += (haa * gb - hab * ga) / det;
  }
  return (spread) => 1 / (1 + Math.exp(-(a + b * Math.abs(spread))));
}

/**
 * Logistic regression by Newton's method: the chance of an outcome from a
 * few numbers. `X` rows start with 1 (the intercept); `y` is 0 or 1.
 * Returns the coefficients. Small and dependency-free on purpose.
 */
export function fitLogistic(X, y, iterations = 50) {
  const k = X[0]?.length ?? 0;
  let b = new Array(k).fill(0);
  for (let it = 0; it < iterations && X.length; it++) {
    const g = new Array(k).fill(0);
    const H = Array.from({ length: k }, () => new Array(k).fill(0));
    X.forEach((x, i) => {
      const p = 1 / (1 + Math.exp(-x.reduce((t, v, j) => t + v * b[j], 0)));
      const w = p * (1 - p);
      for (let j = 0; j < k; j++) {
        g[j] += (y[i] - p) * x[j];
        for (let l = 0; l < k; l++) H[j][l] += w * x[j] * x[l];
      }
    });
    const step = solve(H, g);
    if (!step) break;
    b = b.map((v, j) => v + step[j]);
    if (step.every((s) => Math.abs(s) < 1e-9)) break;
  }
  return b;
}

/** Solve A x = v by Gaussian elimination; null if singular. */
function solve(A, v) {
  const n = v.length;
  const M = A.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[pivot][c])) pivot = r;
    if (Math.abs(M[pivot][c]) < 1e-12) return null;
    [M[c], M[pivot]] = [M[pivot], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Plain words for how far a set of underdogs beat their usual rate. */
export function standing(z) {
  if (z >= 1.96) return "Clearly more than usual";
  if (z >= 1) return "More than usual, but could be chance";
  if (z > -1) return "About the usual rate";
  return "Fewer than usual";
}

/** Underdog results for a set of games, against the usual rate at their spreads. */
export function upsetTally(rows, usual) {
  const won = rows.filter(underdogWon).length;
  const expected = rows.reduce((t, r) => t + usual(r.homeLine), 0);
  const spread = Math.sqrt(rows.reduce((t, r) => t + usual(r.homeLine) * (1 - usual(r.homeLine)), 0));
  const ci = wilson(won, rows.length);
  const z = spread ? (won - expected) / spread : 0;
  return {
    games: rows.length,
    won,
    wonPct: rows.length ? (100 * won) / rows.length : null,
    wonLow: ci?.[0] ?? null,
    wonHigh: ci?.[1] ?? null,
    usualPct: rows.length ? (100 * expected) / rows.length : null,
    diff: rows.length ? (100 * (won - expected)) / rows.length : null,
    // The gap's likely range (95%), from the same spread as z.
    diffLow: rows.length ? (100 * (won - expected - 1.96 * spread)) / rows.length : null,
    diffHigh: rows.length ? (100 * (won - expected + 1.96 * spread)) / rows.length : null,
    z,
    standing: standing(z),
  };
}

/** Everything the Insights page reports, from scored games. */
export function evaluate(rows) {
  // How often each signal picked the winner, for reference.
  const winners = SIGNALS.map((s) => {
    const picks = [];
    for (const row of rows) {
      const side = s.pick(row);
      if (side) picks.push({ row, side });
    }
    return { key: s.key, label: s.label, where: s.where, group: Boolean(s.group), ...tally(picks) };
  }).sort((a, b) => (b.wonPct ?? 0) - (a.wonPct ?? 0));

  const withLine = rows.filter(hasLine);
  const usual = underdogCurve(withLine);
  const totalUpsets = withLine.filter(underdogWon).length;
  // The latest season on its own, to see whether a lean is repeating.
  const currentSeason = withLine.length ? Math.max(...withLine.map((r) => r.season)) : null;
  const thisSeason = (rs) => rs.filter((r) => r.season === currentSeason);

  // Each signal when it backed the underdog.
  const upsetSignals = SIGNALS.filter((s) => s.key !== "market")
    .map((s) => {
      const backed = withLine.filter((r) => s.pick(r) === underdogSide(r));
      return {
        key: s.key,
        label: s.label,
        where: s.where,
        group: Boolean(s.group),
        ...upsetTally(backed, usual),
        current: upsetTally(thisSeason(backed), usual),
      };
    })
    .filter((s) => s.games > 0)
    .sort((a, b) => b.z - a.z);

  // Stacking: how many of the card's stats backed the underdog.
  const stats = SIGNALS.filter((s) => s.stat);
  const backing = (r) => stats.filter((s) => s.pick(r) === underdogSide(r)).length;
  const stackBands = [
    { label: "None", lo: 0, hi: 0 },
    { label: "1 to 3", lo: 1, hi: 3 },
    { label: "4 to 6", lo: 4, hi: 6 },
    { label: `7 to ${ALERT_STATS - 1}`, lo: 7, hi: ALERT_STATS - 1 },
    { label: `${ALERT_STATS} or more`, lo: ALERT_STATS, hi: stats.length },
  ];
  const stack = stackBands.map((b) => ({
    label: b.label,
    lo: b.lo,
    ...upsetTally(withLine.filter((r) => backing(r) >= b.lo && backing(r) <= b.hi), usual),
  }));

  // How often underdogs won, by the size of the spread.
  const bySpread = [
    { label: "Under 3.5 points", lo: 0, hi: 3.5 },
    { label: "3.5 to 6.5 points", lo: 3.5, hi: 7 },
    { label: "7 to 9.5 points", lo: 7, hi: 10 },
    { label: "10 points or more", lo: 10, hi: Infinity },
  ].map((b) => {
    const g = withLine.filter((r) => Math.abs(r.homeLine) >= b.lo && Math.abs(r.homeLine) < b.hi);
    const won = g.filter(underdogWon).length;
    return { label: b.label, games: g.length, wonPct: g.length ? (100 * won) / g.length : null };
  });

  // The Line check: when its stats margin backed the underdog, and when it
  // backed the favorite.
  const statsBackDog = (r) => (statsMargin(r) > 0 ? "home" : "away") === underdogSide(r);
  const lineCheckUpsets = {
    dog: upsetTally(withLine.filter(statsBackDog), usual),
    favorite: upsetTally(withLine.filter((r) => !statsBackDog(r)), usual),
  };

  // Upset Potential: the underdog's chance from the spread alone. Nudging
  // it with the stats made it less accurate on new games, so they stay on
  // the card as context. The calibration check below keeps it honest.
  const calibration = calibrationTest(withLine, thisSeason);

  // The Upset Alert's rule, on every game and on new games since it was added.
  const alerted = withLine.filter((r) => backing(r) >= ALERT_STATS);
  const dogCovers = (rs) => tally(rs.map((row) => ({ row, side: underdogSide(row) })));
  const sinceAdded = alerted.filter((r) => r.etDay >= ALERT_SINCE);
  const alertTest = {
    since: ALERT_SINCE,
    all: upsetTally(alerted, usual),
    allAts: dogCovers(alerted),
    new: upsetTally(sinceAdded, usual),
    newAts: dogCovers(sinceAdded),
  };

  // The Line check's verdict bands, against the spread, as the card words them.
  const band = (lo, hi) =>
    withLine.filter((r) => {
      const gap = Math.abs(statsMargin(r) - r.homeLine);
      return gap >= lo && gap < hi;
    });
  const statsSide = (r) => (statsMargin(r) - r.homeLine > 0 ? "home" : "away");
  const lineCheck = [
    { label: "In line with the stats (under 3 points apart)", rows: band(0, 3) },
    { label: "Stats mildly disagree (3 to 6 points)", rows: band(3, 6) },
    { label: "Stats strongly disagree (6 points or more)", rows: band(6, Infinity) },
  ].map((b) => ({
    label: b.label,
    ats: tally(b.rows.map((row) => ({ row, side: statsSide(row) }))),
    current: tally(thisSeason(b.rows).map((row) => ({ row, side: statsSide(row) }))),
  }));

  const injury = injuryTest(rows, withLine, usual);
  const trend = trendTest(withLine, usual, thisSeason);
  const lineTest = lineModelTest(withLine, usual);

  return {
    injury,
    trend,
    lineTest,
    currentSeason,
    games: rows.length,
    lineGames: withLine.length,
    totalUpsets,
    upsetPct: withLine.length ? (100 * totalUpsets) / withLine.length : null,
    usualAt: (spread) => 100 * usual(spread),
    potentialAt: (spread) => 100 * usual(spread),
    calibration,
    alertTest,
    statCount: stats.length,
    winners,
    upsetSignals,
    stack,
    bySpread,
    lineCheckUpsets,
    lineCheck,
  };
}

/** Least-squares slope of y on x, with its t-statistic. */
function slopeOf(xs, ys) {
  const n = xs.length;
  if (n < 3) return { slope: null, t: null };
  const mx = avg(xs);
  const my = avg(ys);
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
  }
  if (sxx === 0) return { slope: null, t: null };
  const b = sxy / sxx;
  const a = my - b * mx;
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (ys[i] - a - b * xs[i]) ** 2;
  return { slope: b, t: b / Math.sqrt(sse / (n - 2) / sxx) };
}

/**
 * Before and after: the Line check's stats margin with no injury
 * adjustment, with the old rule, and with minutes missing. Each is graded
 * on the same games: how far off it was, how often it picked the winner,
 * how its disagreements with the spread did, and how its underdog picks did.
 */
function injuryTest(rows, withLine, usual) {
  const scored = rows.filter((r) => minutesGap(r) !== null);
  const lined = scored.filter(hasLine);
  if (scored.length < MIN_RATE_GAMES) return null;
  const grade = (label, margin) => {
    const miss = avg(scored.map((r) => Math.abs(r.homeMargin - margin(r))));
    const picks = scored.filter((r) => r.homeMargin !== 0 && margin(r) !== 0);
    const right = picks.filter((r) => margin(r) > 0 === r.homeMargin > 0).length;
    const disagree = lined
      .filter((r) => Math.abs(margin(r) - r.homeLine) >= 3)
      .map((row) => ({ row, side: margin(row) - row.homeLine > 0 ? "home" : "away" }));
    const backsDog = lined.filter((r) => (margin(r) > 0 ? "home" : "away") === underdogSide(r));
    return {
      label,
      miss,
      winnerPct: picks.length ? (100 * right) / picks.length : null,
      disagree: tally(disagree),
      dog: upsetTally(backsDog, usual),
    };
  };
  // On all games: what each 10 minutes missing did to the result, and how
  // far the spread already moved for it, both beyond the last-10 stats.
  const gaps = scored.map(minutesGap);
  const result = slopeOf(gaps, scored.map((r) => r.homeMargin - baseMargin(r)));
  const market = slopeOf(lined.map(minutesGap), lined.map((r) => r.homeLine - baseMargin(r)));
  return {
    games: scored.length,
    perTen: result.slope === null ? null : -10 * result.slope,
    t: result.t === null ? null : -result.t,
    marketPerTen: market.slope === null ? null : -10 * market.slope,
    variants: [
      grade("No injury adjustment", baseMargin),
      grade("Old rule: 3 points per newly-out regular starter, up to 6", oldRuleMargin),
      grade("Minutes missing, weighed by the rate above", legacyMargin),
    ],
  };
}

/**
 * Before and after for the Line check: the fixed-weight formula against the
 * fitted weights, on the same games, each fitted only on games before it.
 * Also how many games each called a strong disagreement (6 points or more).
 */
function lineModelTest(withLine, usual) {
  const lined = withLine.filter((r) => r.lineCoef);
  if (lined.length < 100) return null;
  const grade = (label, margin) => {
    const picks = lined.filter((r) => r.homeMargin !== 0 && margin(r) !== 0);
    const right = picks.filter((r) => margin(r) > 0 === r.homeMargin > 0).length;
    const disagree = lined
      .filter((r) => Math.abs(margin(r) - r.homeLine) >= 3)
      .map((row) => ({ row, side: margin(row) - row.homeLine > 0 ? "home" : "away" }));
    return {
      label,
      miss: avg(lined.map((r) => Math.abs(r.homeMargin - margin(r)))),
      winnerPct: picks.length ? (100 * right) / picks.length : null,
      strong: lined.filter((r) => Math.abs(margin(r) - r.homeLine) >= 6).length,
      disagree: tally(disagree),
      dog: upsetTally(lined.filter((r) => (margin(r) > 0 ? "home" : "away") === underdogSide(r)), usual),
    };
  };
  return {
    games: lined.length,
    variants: [
      grade("Fixed weights (the old formula)", legacyMargin),
      grade("Fitted weights (on the cards now)", statsMargin),
      grade("The spread itself, for comparison", (r) => r.homeLine),
    ],
  };
}

// Upset Potential's words, shared by the card and the calibration check.
export const tierOf = (pct) => (pct >= 40 ? "High" : pct >= 25 ? "Moderate" : "Low");
const CALIBRATION_START = 300; // earlier games before the first prediction
const CALIBRATION_REFIT = 50; // games between refits

/**
 * Is 40% really 40%? Upset Potential predicted for each game from a spread
 * curve fitted only on earlier games, then compared with what happened, by
 * the word the card would have shown. Also the latest season on its own.
 */
function calibrationTest(withLine, thisSeason) {
  if (withLine.length < CALIBRATION_START + 100) return null;
  const predicted = new Map();
  let curve = null;
  for (let i = CALIBRATION_START; i < withLine.length; i++) {
    if (curve === null || (i - CALIBRATION_START) % CALIBRATION_REFIT === 0) curve = underdogCurve(withLine.slice(0, i));
    predicted.set(withLine[i], 100 * curve(withLine[i].homeLine));
  }
  const rows = [...predicted.keys()];
  const group = (rs) => {
    const won = rs.filter(underdogWon).length;
    const ci = wilson(won, rs.length);
    const predictedPct = rs.length ? avg(rs.map((r) => predicted.get(r))) : null;
    // On the line when the result is within about two standard errors of
    // the prediction; otherwise upsets came more or less often than predicted.
    let fit = null;
    if (rs.length) {
      const p = predictedPct / 100;
      const se = 100 * Math.sqrt((p * (1 - p)) / rs.length);
      const gap = (100 * won) / rs.length - predictedPct;
      fit = Math.abs(gap) <= 2 * se ? "on" : gap > 0 ? "above" : "below";
    }
    return {
      games: rs.length,
      won,
      fit,
      predictedPct,
      wonPct: rs.length ? (100 * won) / rs.length : null,
      wonLow: ci?.[0] ?? null,
      wonHigh: ci?.[1] ?? null,
    };
  };
  const tiers = ["Low", "Moderate", "High"].map((tier) => {
    const rs = rows.filter((r) => tierOf(Math.round(predicted.get(r))) === tier);
    return { tier, ...group(rs), current: group(thisSeason(rs)) };
  });
  // Accuracy score for chances (Brier): the average squared miss, 0 is perfect.
  const brier = avg(rows.map((r) => (predicted.get(r) / 100 - (underdogWon(r) ? 1 : 0)) ** 2));
  return { games: rows.length, tiers, brier };
}

/** Pearson correlation of two lists, or null when either does not vary. */
function correlation(xs, ys) {
  if (xs.length < 3) return null;
  const mx = avg(xs);
  const my = avg(ys);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < xs.length; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

// A trend gap this big (points per game) counts as one team trending up
// more than the other: the same bar as the watch list's "Surging".
export const TREND_BAR = 3;

/** The three trends tested, each a team's recent margin minus a longer one. */
export const TRENDS = [
  { key: "l3l10", label: "Last 3 games vs last 10", of: (t) => t.last3Margin - t.lastMargin },
  { key: "l3s", label: "Last 3 games vs the season", of: (t) => t.last3Margin - t.seasonMargin },
  { key: "l10s", label: "Last 10 games vs the season", of: (t) => t.lastMargin - t.seasonMargin },
];

/**
 * Do hot and cold streaks matter? How closely each window tracks the final
 * margin, and for each trend: what it adds beyond the spread, and how
 * underdogs trending up did. Every game is judged from earlier games only.
 */
function trendTest(withLine, usual, thisSeason) {
  if (withLine.length < 100) return null;
  const margins = withLine.map((r) => r.homeMargin);
  const tracks = [
    { key: "spread", label: "The spread", r: correlation(withLine.map((r) => r.homeLine), margins) },
    { key: "season", label: "Scoring margin, season", r: correlation(withLine.map((r) => r.home.seasonMargin - r.away.seasonMargin), margins) },
    { key: "last10", label: "Scoring margin, last 10 games", r: correlation(withLine.map((r) => r.home.lastMargin - r.away.lastMargin), margins) },
    { key: "last3", label: "Scoring margin, last 3 games", r: correlation(withLine.map((r) => r.home.last3Margin - r.away.last3Margin), margins) },
  ];
  const afterSpread = withLine.map((r) => r.homeMargin - r.homeLine);
  const trends = TRENDS.map((t) => {
    const gaps = withLine.map((r) => t.of(r.home) - t.of(r.away));
    const beyond = slopeOf(gaps, afterSpread);
    // The underdog trending up by the bar or more than the favorite.
    const dogUp = withLine.filter((r) => {
      const gap = t.of(r.home) - t.of(r.away);
      return underdogSide(r) === "home" ? gap >= TREND_BAR : -gap >= TREND_BAR;
    });
    return {
      key: t.key,
      label: t.label,
      perPoint: beyond.slope,
      t: beyond.t,
      steady: beyond.t !== null && Math.abs(beyond.t) >= 1.96,
      dogs: upsetTally(dogUp, usual),
      current: upsetTally(thisSeason(dogUp), usual),
    };
  });
  return { games: withLine.length, tracks, trends };
}

/**
 * One team's scoring margins before a date: season, last 10, last 3, from
 * games on earlier Eastern days of that season. Null under 10 games.
 * `histories` is scoreGames' rows.histories.
 */
export function trendAt(histories, { teamId, dateUtc }) {
  const day = etDay(dateUtc);
  const past = (histories.get(`${currentSeasonYear(new Date(dateUtc))}|${teamId}`) ?? []).filter((g) => g.etDay < day);
  if (past.length < MIN_GAMES) return null;
  const m = (gs) => avg(gs.map((g) => g.margin));
  return { season: m(past), last10: m(past.slice(-LAST)), last3: m(past.slice(-3)), games: past.length };
}

/** Plain-English findings about upsets, from the results, so the text never goes stale. */
export function verdicts(result) {
  const f = (n) => `${n.toFixed(1)}%`;
  const lines = [];
  const close = result.bySpread[0];
  const long = result.bySpread.at(-1);
  lines.push(
    `Underdogs won ${f(result.upsetPct)} of ${result.lineGames.toLocaleString("en-US")} games. How big the spread is matters most: underdogs won ${f(close.wonPct)} when it was ${close.label.toLowerCase()}, and ${f(long.wonPct)} at ${long.label.toLowerCase()}. So every signal is compared with how often underdogs usually win at the spreads it backed.`,
  );
  const [last, now] = result.seasonUpsets ?? [];
  if (last && now) {
    lines.push(
      `This season so far, underdogs won ${f(now.upsetPct)} of ${now.games.toLocaleString("en-US")} regular-season games, against ${f(last.upsetPct)} of ${last.games.toLocaleString("en-US")} last regular season. The "This season" column under "Show the numbers" shows whether each lean is repeating. This season's numbers are still small, so read them as early signs only.`,
    );
  }
  // One rule for the words, shared with the table: standing().
  const isNow = (label) => (s) => s.games >= 50 && standing(s.z) === label;
  const clear = result.upsetSignals.filter(isNow("Clearly more than usual"));
  const maybe = result.upsetSignals.filter(isNow("More than usual, but could be chance"));
  const words = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  const howMany = (n) => words[n] ?? String(n);
  if (clear.length) {
    lines.push(
      `Clearly more upsets than usual: ${clear.map((s) => `"${s.label}" (its underdogs won ${f(s.wonPct)} of ${s.games}, against ${f(s.usualPct)} usual)`).join(", and ")}. With ${result.upsetSignals.length} signals tested, one can clear this bar by luck, so watch whether it holds as games are added.`,
    );
  } else {
    lines.push("No single signal's underdogs have won clearly more often than usual yet.");
  }
  if (maybe.length) {
    const diffs = maybe.map((s) => s.diff);
    const top = maybe[0];
    lines.push(
      `${howMany(maybe.length)} ${maybe.length === 1 ? "signal leans" : "signals lean"} that way: their underdogs won ${Math.min(...diffs).toFixed(1)} to ${Math.max(...diffs).toFixed(1)} points more often than usual, which chance alone could still produce. The strongest lean is "${top.label}": its underdogs won ${f(top.wonPct)} of ${top.games}, against ${f(top.usualPct)} usual. Most of these measure the same thing, which team has been better lately, so they tend to back the same underdogs and are not separate pieces of evidence.`,
    );
  }
  const stacked = result.stack.at(-1);
  const none = result.stack[0];
  if (stacked.games && none.games) {
    // The record on games played after the rule was chosen is the honest test.
    const fresh = result.alertTest?.new;
    const day = (ymd) => new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${ymd}T12:00:00Z`));
    const since = fresh?.games
      ? ` That ${ALERT_STATS}-stat cutoff was picked after looking at past games. On new games since ${day(result.alertTest.since)}, those underdogs won ${fresh.won} of ${fresh.games}, against ${f(fresh.usualPct)} usual${fresh.games < 30 ? ", too few to tell" : ""}.`
      : "";
    lines.push(
      `Counting the card's ${result.statCount} stats together: when ${stacked.label.toLowerCase()} backed the underdog, it won ${f(stacked.wonPct)} of ${stacked.games} games (${f(stacked.usualPct)} usual). When none did, it won only ${f(none.wonPct)} of ${none.games} (${f(none.usualPct)} usual), so those were the games where the favorite was safest.${since}`,
    );
  }
  const flat = result.upsetSignals.filter(isNow("About the usual rate"));
  if (flat.length) {
    lines.push(`No help at all for spotting upsets so far: ${flat.map((s) => `"${s.label}"`).join(", ")}. Their underdogs won about as often as any underdog at the same spread.`);
  }
  return lines;
}

/**
 * One line for a card's Line check: did the stats back the underdog or the
 * favorite, and how did underdogs do in past games like that?
 */
export function lineCheckNote(study, statsHome, marketHome) {
  if (!study || !statsHome || !marketHome) return null;
  const backsDog = statsHome > 0 !== marketHome > 0;
  const t = backsDog ? study.lineCheckUpsets.dog : study.lineCheckUpsets.favorite;
  if (!t?.games) return null;
  const won = `${t.wonPct.toFixed(0)}%`;
  const usualPct = `${t.usualPct.toFixed(0)}%`;
  return backsDog
    ? `The stats back the underdog here. In past games like that, the underdog won ${won} of ${t.games.toLocaleString("en-US")}, against ${usualPct} usual at those spreads.`
    : `The stats back the favorite here. In past games like that, the underdog won ${won} of ${t.games.toLocaleString("en-US")}, against ${usualPct} usual at those spreads.`;
}

let cached = null;

/** The study over everything in lineup history, rebuilt when history changes. */
export function predictorStudy() {
  const version = historyVersion();
  if (cached?.version === version) return cached.result;
  const d = historyDb();
  const games = d
    .prepare(
      `SELECT event_id AS eventId, season, date_utc AS dateUtc, home_id AS homeId, away_id AS awayId,
              home_score AS homeScore, away_score AS awayScore, home_line AS homeLine, open_line AS openLine
       FROM games ORDER BY date_utc`,
    )
    .all();
  const boxes = new Map();
  for (const b of d.prepare("SELECT * FROM team_box").iterate()) {
    if (!boxes.has(b.event_id)) boxes.set(b.event_id, new Map());
    boxes.get(b.event_id).set(b.team_id, {
      pts: b.pts, fgm: b.fgm, fga: b.fga, tpm: b.tpm, tpa: b.tpa, fta: b.fta, orb: b.orb, drb: b.drb, tov: b.tov,
    });
  }
  const starters = new Map();
  for (const a of d.prepare("SELECT event_id, team_id, athlete_id FROM appearances WHERE started = 1").iterate()) {
    if (!starters.has(a.event_id)) starters.set(a.event_id, new Map());
    const m = starters.get(a.event_id);
    if (!m.has(a.team_id)) m.set(a.team_id, []);
    m.get(a.team_id).push(a.athlete_id);
  }
  const played = new Map();
  for (const a of d.prepare("SELECT event_id, team_id, athlete_id, minutes FROM appearances WHERE minutes > 0").iterate()) {
    if (!played.has(a.event_id)) played.set(a.event_id, new Map());
    const m = played.get(a.event_id);
    if (!m.has(a.team_id)) m.set(a.team_id, new Map());
    m.get(a.team_id).set(a.athlete_id, a.minutes);
  }
  const cohesion = new Map(cohesionIndex().backtest.map((b) => [b.eventId, { homePair: b.homePair, awayPair: b.awayPair }]));
  const rows = scoreGames(games, { boxes, starters, cohesion, played });
  const result = evaluate(rows);
  result.watch = evaluateWatch(rows);
  result.combos = evaluateCombos(rows);
  // The side each counted stat favored before one past game, for Review.
  const byEvent = new Map(rows.map((r) => [String(r.eventId), r]));
  result.signalSides = (eventId) => {
    const row = byEvent.get(String(eventId));
    return row ? Object.fromEntries(SIGNALS.filter((s) => s.stat).map((s) => [s.key, s.pick(row)])) : null;
  };
  // Underdog wins by regular season, over every game with a line, including
  // the early weeks the study leaves out.
  result.seasonUpsets = d
    .prepare(
      `SELECT season, COUNT(*) AS games,
              100.0 * SUM(CASE WHEN home_line > 0 THEN home_score < away_score ELSE home_score > away_score END) / COUNT(*) AS upsetPct
       FROM games
       WHERE season_type = 2 AND home_line IS NOT NULL AND home_line != 0 AND home_score IS NOT NULL
       GROUP BY season ORDER BY season`,
    )
    .all()
    .slice(-2);
  // Points per minute missing, from every game so far, for upcoming games.
  result.injuryRate = rows.injuryRate;
  // The fitted Line check's weights from every game so far, for upcoming games.
  result.lineModel = rows.lineModel;
  // Minutes missing for one team in an upcoming game, from this season's
  // games. `isOut(athleteId)` comes from tonight's injury report.
  result.minutesNow = ({ teamId, dateUtc, isOut }) =>
    minutesMissing(rows.histories.get(`${currentSeasonYear(new Date(dateUtc))}|${teamId}`) ?? [], isOut);
  // Scoring margins for an upcoming game: season, last 10, last 3, from
  // this season's games played before that day. Null under 10 games.
  result.trendNow = ({ teamId, dateUtc }) => trendAt(rows.histories, { teamId, dateUtc });
  // Watch-list measures for an upcoming game, from this season's games.
  result.watchNow = ({ homeId, awayId, dateUtc }) => {
    const season = currentSeasonYear(new Date(dateUtc));
    const game = { etDay: etDay(dateUtc) };
    const past = (team) => rows.histories.get(`${season}|${team}`) ?? [];
    return {
      home: watchView(past(homeId), game, awayId, true),
      away: watchView(past(awayId), game, homeId, false),
    };
  };
  cached = { version, result };
  return result;
}
