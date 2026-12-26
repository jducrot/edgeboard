// Prediction journal data: grades any finished games first, then returns
// every prediction with display fields precomputed for the template.

import { getScoreboard, pastFillIn } from "../../lib/espn.mjs";
import { trackRecord, overconfidence, promiseAt } from "../../lib/trackrecord.mjs";
import { gameThreesSwing } from "../../lib/anatomy.mjs";
import { predictorStudy, SIGNALS } from "../../lib/predictors.mjs";
import * as R from "../../lib/reviewview.mjs";
import { leftOut } from "../../lib/problems.mjs";

/** The track record, worded and formatted for the Review page. */
function trackView(t, { signalSides = null, retros }) {
  if (t.graded === 0) return null;
  const pc = (x) => (x.games ? `${x.pct.toFixed(0)}%` : "–");
  const of = (x) => (x.games ? `${x.right} of ${x.games}` : "none yet");
  const row = (label, x, note = "") => ({ label, right: pc(x), count: of(x), note });
  const share = (right, games) => ({ games, right, pct: games ? (100 * right) / games : null });

  // What the odds, the stats, and the game itself say about each pick.
  const swing = (p) => {
    let threes = null;
    try {
      threes = gameThreesSwing(p.gameId, p.pick);
    } catch (e) {
      leftOut("Review's shooting check", e);
    }
    return { low: comebackLow(retros.get(p.id)), threes };
  };
  const picks = t.picks.map((p) => ({ ...p, signals: signalSides?.(p.gameId) ?? null, swing: swing(p) }));
  const overall = R.vsOdds(picks);
  const misses = R.missReview(picks);
  const stats = R.statReview(picks, SIGNALS.filter((x) => x.stat));
  const chance = (p) => (p.chance == null ? "No odds" : `${Math.round(p.chance)}%`);
  const oneDp = (x) => (x.games ? `${x.right} of ${x.games} (odds said ${x.expected.toFixed(1)})` : "None yet");

  // You, the market, and the stats, counted on the same games.
  const n = t.series.length;
  const same = (key) => share(t.series.filter((x) => x[key]).length, n);
  const lined = picks.filter((p) => p.onFavorite !== null);
  const you = share(lined.filter((p) => p.right).length, lined.length);
  const market = share(lined.filter((p) => p.right === p.onFavorite).length, lined.length);

  return {
    graded: t.graded,
    early: t.graded < 30,
    top: {
      you: lined.length ? pc(you) : pc(t.you),
      market: lined.length ? pc(market) : null,
      games: lined.length || t.graded,
      note: R.overallNote(picks),
      answer: R.overallAnswer(picks),
      tiles: [
        { label: "Every graded pick", big: of(t.you), small: `right, ${pc(t.you)}` },
        overall.games ? { label: "The odds expected", big: `${Math.round(overall.expected)} of ${overall.games}`, small: `you got ${overall.right}` } : null,
        n ? { label: "The card's stats", big: pc(same("stats")), small: `right, on ${n} games` } : null,
        t.againstSpread.games ? { label: "Covered the spread", big: pc(t.againstSpread), small: "needs 52.4% to profit" } : null,
      ].filter(Boolean),
    },
    misses: misses && {
      ...misses,
      groups: misses.groups.map((g) => ({ ...g, show: g.title.endsWith("lost clearly") ? g.picks.map((p) => ({ label: p.label, story: R.missStory(p) })) : [] })),
      rows: misses.groups.flatMap((g) => g.picks.map((p) => ({ id: p.id, order: p.order, label: p.label, date: p.date, pick: p.team, chance: chance(p), story: R.missStory(p) }))).sort((a, b) => (a.order < b.order ? 1 : -1)),
    },
    stats: stats && { ...stats, rows: stats.rows.map((r) => ({ label: r.label, backed: oneDp(r.backed), against: oneDp(r.against) })) },
    habits: R.habitReview(picks),
    sure: R.confidenceReview(picks),
    trend: R.trendReview(picks),
    compareGames: n,
    compare: [
      ...(n
        ? [
            row("You", same("you")),
            row("The market's favorite", same("market")),
            row("The Line check's stats", same("stats"), "Rebuilt from each pick's snapshot with the Line check's fitted weights, without minutes missing"),
          ]
        : []),
      row("You, on every graded pick", t.you, "Includes games without a line or a stats pick"),
    ],
    confidence: t.byConfidence.map((c) => row(`Confidence ${c.confidence}`, c, `Promises about ${promiseAt(c.confidence)}%${c.expectedPct != null ? `. Teams at those spreads usually win ${Math.round(c.expectedPct)}%` : ""}`)),
    overconfidence: overconfidence(t.byConfidence),
    learningRows: (() => {
      let right = 0;
      const word = (ok) => (ok ? "Right" : "Wrong");
      return t.series.map((x, i) => {
        if (x.you) right++;
        return {
          n: i + 1,
          date: x.date,
          side: x.withMarket ? "With the market" : "Against",
          you: word(x.you),
          market: word(x.market),
          stats: word(x.stats),
          running: `${Math.round((100 * right) / (i + 1))}%`,
        };
      });
    })(),
    howPicked: t.quick.games
      ? (() => {
          const few = (x) => (x.games && x.games < 10 ? "Under 10 picks: too few to tell" : "");
          const words = { alert: "the Upset Alert", market: "the market", stats: "the stats", none: "no signal" };
          return [
            row("Quick picks", t.quick, few(t.quick)),
            row("Picks you wrote out", t.written, few(t.written)),
            ...t.byBasis.map((b) => row(`Quick, backed by ${words[b.basis]}`, b, few(b))),
          ];
        })()
      : null,
    sides: [
      row("You picked the favorite", t.favorite),
      row("You picked the underdog", t.underdog, t.underdog.usualPct != null ? `Underdogs at those spreads usually win ${t.underdog.usualPct.toFixed(0)}%` : ""),
      row("You picked the home team", t.home),
      row("You picked the road team", t.away),
      row("Your pick covered the spread", t.againstSpread, "Needs 52.4% to profit at standard odds"),
    ],
  };
}
import { getGameRecap, comebackLow } from "../../lib/recap.mjs";
import {
  listPredictions,
  listUnreconciled,
  reconcilePrediction,
  saveAutoRetro,
} from "../../lib/db.mjs";

/**
 * Grade picks on games played to the end. Returns pick id -> status for
 * picks whose game was postponed or canceled, which are never graded.
 */
async function reconcilePending() {
  const notPlayed = new Map();
  const pending = listUnreconciled();
  if (pending.length === 0) return notPlayed;
  const dates = [...new Set(pending.map((p) => p.game_date_et.replaceAll("-", "")))];
  for (const d of dates) {
    let games;
    try {
      games = await getScoreboard(d);
    } catch (e) {
      leftOut("grading your picks", e);
      continue;
    }
    for (const p of pending.filter((x) => x.game_date_et.replaceAll("-", "") === d)) {
      const g = games.find((x) => x.id === p.game_id);
      if (g?.statusState === "off") notPlayed.set(p.id, g.statusDetail || "Postponed");
      if (!g || g.statusState !== "post") continue;
      if (g.home.score === null || g.away.score === null) continue;
      const homeWon = g.home.score > g.away.score;
      const correct = (p.pick === "home") === homeWon;
      reconcilePrediction(p.id, g.home.score, g.away.score, correct);
    }
  }
  return notPlayed;
}

function snapshotSummary(json) {
  let snap;
  try {
    snap = JSON.parse(json);
  } catch {
    return null;
  }
  if (!snap?.game) return null;
  const inj = (items) =>
    !items || items.length === 0
      ? "none listed"
      : items.map((i) => `${i.athlete} (${i.status})`).join(", ");
  const formLine = (f) =>
    f
      ? `${f.wins}-${f.losses}, last 10: ${f.lastTen ?? "–"}, diff ${f.pointDifferential ?? "–"}`
      : "–";
  return {
    line: snap.odds
      ? `${snap.odds.details ?? "no spread"}, total ${snap.odds.overUnder ?? "–"} (${snap.odds.provider})`
      : "none posted",
    awayAbbr: snap.game.away.abbreviation,
    homeAbbr: snap.game.home.abbreviation,
    awayForm: formLine(snap.awayForm),
    homeForm: formLine(snap.homeForm),
    awayInjuries: inj(snap.awayInjuries),
    homeInjuries: inj(snap.homeInjuries),
  };
}

/**
 * The computed retrospective: your pick against the market's pick and the
 * result, plus how the game was actually decided. `complete` is false when
 * the game's details could not be read, so the caller asks again next time.
 */
async function generateAutoRetro(p) {
  const winMargin = Math.abs(p.final_home_score - p.final_away_score);
  const youRight = p.pick_correct === 1;

  const items = [];
  let marginNote = "";
  if (youRight && p.predicted_margin !== null) {
    marginNote = ` (final margin ${winMargin} against your ${p.predicted_margin})`;
  }
  items.push(
    `Your pick: ${p.pick_team} at ${p.confidence}/5 confidence, ${youRight ? "correct" : "wrong"}${marginNote}`,
  );

  // Compare your read with the market's.
  const m = /^([A-Z]{2,4})\s*-([\d.]+)$/.exec(p.line_at_prediction ?? "");
  if (m) {
    const fav = m[1];
    // If your pick was right, the winner is your team; otherwise the other
    // side won. The favorite won when it matches the winner.
    const favoriteWon = youRight ? fav === p.pick_team : fav !== p.pick_team;
    if (youRight && !favoriteWon) {
      items.push(`Market: had ${fav} -${m[2]} and missed, so your read beat the line`);
    } else if (youRight && favoriteWon) {
      items.push(`Market: agreed with you (${fav} -${m[2]}), so no edge proven either way`);
    } else if (!youRight && favoriteWon) {
      items.push(`Market: had ${fav} -${m[2]} and was right, and your read went against it`);
    } else {
      items.push(`Market: ${fav} -${m[2]} missed this one too, so nobody saw it coming`);
    }
  }

  let complete = false;
  try {
    const recap = await getGameRecap(p.game_id);
    complete = Boolean(recap?.complete) || pastFillIn(p.game_date_et);
    if (recap?.analysis) items.push(recap.analysis);
    for (const f of recap?.factors ?? []) items.push(`Factor: ${f}`);
    for (const s of recap?.surprise ?? []) items.push(s);
  } catch (e) {
    leftOut("Review's game explanations", e);
    // Recap is enrichment, and tried again on the next build.
  }
  return { items, complete };
}

// Bump when the generated content gets smarter or changes shape, so
// existing retrospectives regenerate once.
const RETRO_GEN = 4;

/** Stored retrospectives are JSON arrays; older rows may hold plain text. */
function parseRetroItems(stored) {
  if (!stored) return null;
  try {
    const v = JSON.parse(stored);
    return Array.isArray(v) && v.length > 0 ? v : null;
  } catch {
    return [stored];
  }
}

export default async function () {
  const notPlayed = await reconcilePending();
  const rows = listPredictions();

  for (const p of rows) {
    if (p.reconciled_at_utc !== null && (!p.auto_retro || (p.retro_gen ?? 0) < RETRO_GEN)) {
      try {
        const { items, complete } = await generateAutoRetro(p);
        // An earlier explanation is better than a new one with gaps.
        if (complete || !p.auto_retro) p.auto_retro = JSON.stringify(items);
        if (complete) saveAutoRetro(p.id, p.auto_retro, RETRO_GEN);
      } catch (e) {
        leftOut("Review's game explanations", e); // Tried again next build.
      }
    }
  }

  const predictions = rows.map((p) => {
    const graded = p.reconciled_at_utc !== null;
    return {
      id: p.id,
      gameLabel: p.game_label,
      gameDateEt: p.game_date_et,
      pickLine:
        `${p.pick_team} to win` +
        (p.predicted_margin !== null ? ` by ${p.predicted_margin}` : "") +
        `, confidence ${p.confidence}/5`,
      lineAtPrediction: p.line_at_prediction ?? "none posted",
      reasoning: p.reasoning,
      graded,
      outcome: graded ? (p.pick_correct ? "correct" : "incorrect") : null,
      resultLine: !graded
        ? notPlayed.has(p.id)
          ? `Not graded: the game was ${notPlayed.get(p.id).toLowerCase()}`
          : "Awaiting result"
        : `Final ${p.final_away_score}–${p.final_home_score}`,
      snapshot: snapshotSummary(p.snapshot_json),
      autoRetroItems: parseRetroItems(p.auto_retro),
      retroNotes: p.retro_notes ?? "",
      syncNote: p.sync_note ?? null,
      canAddNotes: graded && !p.retro_notes,
    };
  });

  const graded = predictions.filter((p) => p.graded);
  const correct = rows.filter((p) => p.pick_correct === 1).length;

  let usualAt = null;
  let lineModel = null;
  let signalSides = null;
  try {
    const study = predictorStudy();
    usualAt = study.usualAt;
    lineModel = study.lineModel;
    signalSides = study.signalSides;
  } catch (e) {
    leftOut("Review's comparison with past games", e);
    // Without lineup history, the underdog comparison is left out, and the
    // stats side falls back to the fixed weights.
  }
  const retros = new Map(predictions.map((p) => [p.id, p.autoRetroItems]));
  const track = trackView(trackRecord(rows, { usualAt, lineModel }), { signalSides, retros });
  const stories = new Map((track?.misses?.rows ?? []).map((r) => [r.id, r.story]));
  for (const p of predictions) p.story = p.outcome === "incorrect" ? (stories.get(p.id) ?? null) : null;
  // Newest first within each group. Only picks still waiting start open.
  const groups = [
    { title: "Waiting for a result", open: true, picks: predictions.filter((p) => !p.graded) },
    { title: "Misses", open: false, picks: predictions.filter((p) => p.outcome === "incorrect") },
    { title: "Right picks", open: false, picks: predictions.filter((p) => p.outcome === "correct") },
  ].filter((g) => g.picks.length);
  return {
    predictions,
    track,
    groups,
    summary:
      predictions.length === 0
        ? "No predictions logged yet. Pick a game on the slate to start."
        : `Record so far: ${correct} correct of ${graded.length} graded (${predictions.length - graded.length} awaiting results).`,
  };
}
