// Your track record: how your graded picks compare with the market and the
// stats on the same games, and where your picks go right or wrong. Built
// from your own saved picks and each pick's frozen snapshot.

import { homeSpread, winChance, BASIS } from "./slateview.mjs";

/** What each confidence level promises: 1 is a coin flip, 5 is a lock. */
export const promiseAt = (c) => 50 + (c - 1) * 12.5;

const pct = (a, b) => (b ? (100 * a) / b : null);

/** The spread at the moment of the pick, from the home team's side. */
function homeLineAtPick(row, snap) {
  if (!snap?.game?.home || !snap?.game?.away) return null;
  return homeSpread(row.line_at_prediction, snap.game);
}

const seasonMargin = (form) =>
  form && Number.isFinite(form.avgPointsFor) && Number.isFinite(form.avgPointsAgainst) ? form.avgPointsFor - form.avgPointsAgainst : null;

/**
 * The Line check's side, rebuilt from the snapshot. With the research's
 * fitted weights (`model.coef`, in the order of LINE_PARTS in
 * predictors.mjs): home court, season margins, last-10 net ratings at the
 * game's pace when the snapshot kept them, and back-to-backs, the same
 * inputs as the cards. Minutes missing are left out, because the snapshot
 * does not keep minutes. Without weights, the old fixed formula.
 */
export function statsSide(snap, model = null) {
  const h = snap?.homeStats10;
  const a = snap?.awayStats10;
  const rest = snap?.homeRest?.backToBack && !snap?.awayRest?.backToBack ? -1 : snap?.awayRest?.backToBack && !snap?.homeRest?.backToBack ? 1 : 0;
  const c = model?.coef;
  const hs = seasonMargin(snap?.homeForm);
  const as = seasonMargin(snap?.awayForm);
  if (c && hs !== null && as !== null) {
    const net = h && a ? ((h.net - a.net) * (h.pace + a.pace)) / 200 : 0;
    const m = c[0] + c[1] * (hs - as) + c[2] * net + c[3] * rest;
    return m === 0 ? null : m > 0 ? "home" : "away";
  }
  if (!h || !a) return null;
  let m = ((h.net - a.net) * ((h.pace + a.pace) / 2)) / 100 + 2.5;
  if (snap.homeRest?.backToBack && !snap.awayRest?.backToBack) m -= 2;
  if (snap.awayRest?.backToBack && !snap.homeRest?.backToBack) m += 2;
  return m === 0 ? null : m > 0 ? "home" : "away";
}

/**
 * The chance your team had before tip-off, in percent: from the moneylines
 * saved with the pick, or from how often teams at that spread usually win.
 */
function pickChance(row, snap, homeLine, usualAt) {
  const fromOdds = winChance(snap?.odds)?.[row.pick];
  if (fromOdds != null) return fromOdds;
  if (!homeLine || !usualAt) return null;
  const underdog = usualAt(Math.abs(homeLine));
  return (homeLine > 0 ? "home" : "away") === row.pick ? 100 - underdog : underdog;
}

/**
 * `rows` are saved picks (database rows). `usualAt(spread)` gives the
 * percent of games underdogs usually win at that spread, from the research.
 */
export function trackRecord(rows, { usualAt, lineModel = null } = {}) {
  const graded = rows
    .filter((r) => r.reconciled_at_utc && r.final_home_score != null && r.final_away_score != null)
    .map((r) => {
      let snap = null;
      try {
        snap = JSON.parse(r.snapshot_json);
      } catch {
        // An unreadable snapshot just leaves the comparisons out.
      }
      const homeWon = r.final_home_score > r.final_away_score;
      const homeLine = homeLineAtPick(r, snap);
      const fav = homeLine ? (homeLine > 0 ? "home" : "away") : null;
      const ats = homeLine == null ? null : r.final_home_score - r.final_away_score - homeLine;
      return {
        id: r.id,
        gameId: r.game_id,
        label: r.game_label,
        team: r.pick_team,
        margin: (r.final_home_score - r.final_away_score) * (r.pick === "home" ? 1 : -1),
        onFavorite: fav ? r.pick === fav : null,
        chance: pickChance(r, snap, homeLine, usualAt),
        date: r.game_date_et,
        order: `${r.game_date_et}|${r.created_at_utc ?? ""}|${String(r.id ?? 0).padStart(8, "0")}`,
        right: r.pick_correct === 1,
        pick: r.pick,
        confidence: r.confidence,
        homeWon,
        homeLine,
        fav,
        stats: statsSide(snap, lineModel),
        // A quick pick (a card's team button or the board's bulk pick)
        // keeps what backed it; a written-out pick has no quickPick.
        quick: Boolean(snap?.quickPick),
        basis: snap?.quickPick ? BASIS.filter((b) => snap.quickPick.basis?.includes(b)) : [],
        covered: ats == null || ats === 0 ? null : (r.pick === "home") === ats > 0,
      };
    })
    // Oldest first, so the learning curve runs in the order picks were made.
    .sort((x, y) => (x.order < y.order ? -1 : x.order > y.order ? 1 : 0));
  const tally = (list, ok = (x) => x.right) => ({ games: list.length, right: list.filter(ok).length, pct: pct(list.filter(ok).length, list.length) });
  const lined = graded.filter((g) => g.fav);
  const withStats = graded.filter((g) => g.stats);
  const onDog = lined.filter((g) => g.pick !== g.fav);
  const usual = usualAt && onDog.length ? onDog.reduce((t, g) => t + usualAt(Math.abs(g.homeLine)), 0) / onDog.length : null;
  // How often teams at the spreads you picked usually win, on your side.
  const expected = (list) => {
    const lines = usualAt ? list.filter((g) => g.fav) : [];
    if (!lines.length) return null;
    return lines.reduce((t, g) => t + (g.pick === g.fav ? 100 - usualAt(Math.abs(g.homeLine)) : usualAt(Math.abs(g.homeLine))), 0) / lines.length;
  };
  return {
    picks: graded, // every graded pick, oldest first
    graded: graded.length,
    you: tally(graded),
    market: tally(lined, (g) => (g.fav === "home") === g.homeWon),
    stats: tally(withStats, (g) => (g.stats === "home") === g.homeWon),
    byConfidence: [1, 2, 3, 4, 5].map((c) => {
      const at = graded.filter((g) => g.confidence === c);
      return { confidence: c, ...tally(at), expectedPct: expected(at) };
    }),
    favorite: tally(lined.filter((g) => g.pick === g.fav)),
    underdog: { ...tally(onDog), usualPct: usual },
    home: tally(graded.filter((g) => g.pick === "home")),
    away: tally(graded.filter((g) => g.pick === "away")),
    againstSpread: tally(graded.filter((g) => g.covered != null), (g) => g.covered),
    quick: tally(graded.filter((g) => g.quick)),
    written: tally(graded.filter((g) => !g.quick)),
    byBasis: [...BASIS.map((b) => ({ basis: b, ...tally(graded.filter((g) => g.quick && g.basis.includes(b))) })), { basis: "none", ...tally(graded.filter((g) => g.quick && !g.basis.length)) }],
    // Pick by pick, oldest first, on games where all three had a pick:
    // were you, the market's favorite, and the stats right, and did you
    // pick the same team as the market?
    series: graded
      .filter((g) => g.fav && g.stats)
      .map((g) => ({
        date: g.date,
        you: g.right,
        market: (g.fav === "home") === g.homeWon,
        stats: (g.stats === "home") === g.homeWon,
        withMarket: g.pick === g.fav,
      })),
  };
}

/**
 * Where your confidence ran furthest ahead of the spread: the level, with
 * 10 or more picks, whose teams won at least 5 points less often than teams
 * at those spreads usually do. One sentence, or null when none did.
 */
export function overconfidence(byConfidence) {
  const worst = byConfidence
    .filter((c) => c.games >= 10 && c.expectedPct != null && c.expectedPct - c.pct >= 5)
    .sort((a, b) => b.expectedPct - b.pct - (a.expectedPct - a.pct))[0];
  if (!worst) return null;
  return `Confidence check: your ${worst.confidence}s were right ${Math.round(worst.pct)}% of the time (${worst.right} of ${worst.games}). Teams at those spreads usually win ${Math.round(worst.expectedPct)}%, so that level has run ahead of your results.${worst.games < 30 ? " That is still few enough picks for luck to explain." : ""}`;
}
