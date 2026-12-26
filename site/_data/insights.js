// Research results shown on the Insights page, already worded and
// formatted, so the template only lays them out.

import { cohesionIndex, cohesionBacktest } from "../../lib/cohesion.mjs";
import { predictorStudy, verdicts, BREAK_EVEN, SIGNALS, TREND_BAR, ALERT_STATS } from "../../lib/predictors.mjs";
import { upsetAnatomy } from "../../lib/anatomy.mjs";
import { COMBO_SINCE, COMBO_MIN } from "../../lib/watchlist.mjs";
import * as V from "../../lib/insightview.mjs";
import { leftOut } from "../../lib/problems.mjs";

function anatomySection() {
  const a = upsetAnatomy();
  if (!a.upsets) return null;
  const p0 = (n) => (n == null ? "–" : `${n.toFixed(0)}%`);
  const pts = (n) => (n == null ? "–" : `${Math.abs(n).toFixed(1)} points`);
  return {
    answer: `The underdog out-shot the favorite in ${p0(a.battles[0].inUpsets)} of upsets.`,
    tiles: [
      { label: "Out-shot the favorite", big: p0(a.battles[0].inUpsets), small: `${p0(a.battles[0].inLosses)} when it lost` },
      { label: "Hot from 3 while the favorite was cold", big: p0(a.swingInUpsets), small: `${p0(a.swingInLosses)} when it lost` },
      { label: "Won by 5 or fewer", big: p0(a.closeWithin5), small: "of upsets" },
      { label: "Spread under 7 points", big: p0(a.under7), small: "of upsets" },
    ],
    games: count(a.games),
    upsets: count(a.upsets),
    battles: a.battles.map((b) => ({ label: b.label, inUpsets: p0(b.inUpsets), inLosses: p0(b.inLosses), winWhenWon: p0(b.winWhenWon) })),
    shotInUpsets: p0(a.battles[0].inUpsets),
    dogAbove: pts(a.dogAboveUsual),
    favBelow: pts(a.favBelowUsual),
    swingInUpsets: p0(a.swingInUpsets),
    swingInLosses: p0(a.swingInLosses),
    withoutShooting: count(a.withoutShooting),
    withoutShootingTov: p0(a.withoutShootingTov),
    withoutShootingOrb: p0(a.withoutShootingOrb),
    within5: p0(a.closeWithin5),
    within10: p0(a.closeWithin10),
    under7: p0(a.under7),
  };
}

const pct = (n) => (n === null || n === undefined ? "–" : `${n.toFixed(1)}%`);
const range = (lo, hi) => (lo === null || lo === undefined ? "–" : `${lo.toFixed(1)} to ${hi.toFixed(1)}%`);
const count = (n) => n.toLocaleString("en-US");
const signed = (n) => `${n > 0 ? "+" : ""}${n.toFixed(1)}`;
/** The gap from the usual rate in points, with its likely range. */
const gap = (t) => (t.diff == null ? "" : `. ${signed(t.diff)} points, likely ${signed(t.diffLow)} to ${signed(t.diffHigh)}`);
const longDate = (ymd) =>
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${ymd}T12:00:00Z`));
const seasonLabel = (season) => (season ? `${season - 1}-${String(season).slice(2)}` : null);
// Below this many games, a season's result is shown with a warning.
const SEASON_MIN = 30;

/** One season's underdog result for a table cell, with a warning when the sample is small. */
function seasonDogs(t) {
  if (!t?.games) return "No games yet";
  const base = `${pct(t.wonPct)} of ${count(t.games)} (usual ${pct(t.usualPct)})`;
  return t.games < SEASON_MIN ? `${base}, too few to tell` : base;
}

/** One season's cover rate for a table cell, with the same warning. */
function seasonCover(t) {
  if (!t?.atsGames) return "No games yet";
  const base = `${pct(t.atsPct)} of ${count(t.atsGames)}`;
  return t.atsGames < SEASON_MIN ? `${base}, too few to tell` : base;
}

function cohesionSection(index, study) {
  const bt = cohesionBacktest(index);
  const group = (key) => bt.groups.find((g) => g.key === key);
  const large = group("large");
  const small = group("small");
  const typical = index.typicalPair !== null ? Math.round(index.typicalPair) : 18;
  // A worked example whose gap always lands in the large third.
  const exampleHigh = typical + Math.ceil(bt.cutoffs.large) + 5;
  const all = group("all");
  const asUnderdog = study?.upsetSignals.find((s) => s.key === "cohesion");
  return {
    answer: V.cohesionAnswer(bt.groups, bt.breakEven),
    tiles: [
      { label: "Beat the spread", big: pct(all.coverPct), small: `of ${count(all.games)}. Profit needs ${bt.breakEven.toFixed(1)}%` },
      { label: "Won the game", big: pct(all.wonPct), small: "the more cohesive team" },
      { label: "Won, large gap", big: pct(large.wonPct), small: `of ${count(large.games)}` },
      { label: "Won, small gap", big: pct(small.wonPct), small: `of ${count(small.games)}` },
    ],
    verdict: bt.verdict,
    caution: bt.caution,
    breakEven: bt.breakEven.toFixed(1),
    typical,
    smallCutoff: bt.cutoffs.small.toFixed(0),
    largeCutoff: bt.cutoffs.large.toFixed(0),
    example: { low: typical, high: exampleHigh, gap: exampleHigh - typical },
    large: { won: pct(large.wonPct), cover: pct(large.coverPct) },
    small: { won: pct(small.wonPct) },
    underdog: asUnderdog?.games
      ? { won: pct(asUnderdog.wonPct), games: count(asUnderdog.games), usual: pct(asUnderdog.usualPct) }
      : null,
    groups: bt.groups.map((g) => ({
      label: g.label,
      games: count(g.games),
      cover: pct(g.coverPct),
      range: range(g.low, g.high),
      won: pct(g.wonPct),
    })),
  };
}

function lineCheckVerdict(bands) {
  const thisSeason = (b) =>
    b.current?.atsGames ? ` This season so far it covered ${pct(b.current.atsPct)} of ${count(b.current.atsGames)}${b.current.atsGames < SEASON_MIN ? ", too few to tell" : ""}.` : "";
  const clears = bands.filter((b) => b.ats.atsLow !== null && b.ats.atsLow > BREAK_EVEN);
  if (clears.length) {
    return `"${clears[0].label}" has covered ${pct(clears[0].ats.atsPct)}, and even the low end of its range clears the ${BREAK_EVEN.toFixed(1)}% needed to profit. Promising, but with three groups tested, one can look this good by luck.${thisSeason(clears[0])}`;
  }
  const none = `None of the three verdicts clears the ${BREAK_EVEN.toFixed(1)}% needed to profit, not even strong disagreement. When the stats and the line disagree, treat it as a reason to look closer, not as a bet on its own.`;
  // A lean worth naming: the whole likely range above a coin flip, but not above break-even.
  const leans = bands.filter((b) => b.ats.atsLow !== null && b.ats.atsLow > 50);
  if (!leans.length) return none;
  const b = leans[0];
  return `${none} One lean: in games marked "${b.label}", the side the stats leaned toward covered ${pct(b.ats.atsPct)}. Its whole likely range is above 50%, but not above ${BREAK_EVEN.toFixed(1)}%, and with three groups tested, one can look this good by luck.${thisSeason(b)}`;
}

function injurySection(inj) {
  if (!inj || inj.perTen == null) return null;
  const pts = (n) => `${n.toFixed(1)} points`;
  // Two decimals where the three versions differ by less than one tenth.
  const fine = (n) => `${n.toFixed(2)} points`;
  const [none, old, minutes] = inj.variants;
  const row = (v) => ({
    label: v.label,
    miss: fine(v.miss),
    winner: pct(v.winnerPct),
    disagree: v.disagree.atsGames ? `${pct(v.disagree.atsPct)} of ${count(v.disagree.atsGames)}` : "–",
    dog: v.dog.games ? `${pct(v.dog.wonPct)} of ${count(v.dog.games)} (usual ${pct(v.dog.usualPct)})` : "–",
  });
  const leftover = inj.perTen - (inj.marketPerTen ?? 0);
  const best = [...inj.variants].sort((a, b) => a.miss - b.miss)[0];
  const spread = Math.max(...inj.variants.map((v) => v.miss)) - Math.min(...inj.variants.map((v) => v.miss));
  return {
    answer: V.injuryAnswer(inj.perTen, inj.marketPerTen),
    tiles: [
      { label: "Cost of 10 minutes missing", big: pts(inj.perTen), small: "a game" },
      inj.marketPerTen == null ? null : { label: "Already in the spread", big: pts(inj.marketPerTen), small: "for the same 10 minutes" },
    ].filter(Boolean),
    games: count(inj.games),
    perTen: pts(inj.perTen),
    chance: inj.t >= 1.96 ? "too steady to be chance" : "but chance could produce it",
    starter: pts((inj.perTen * 30) / 10),
    market: inj.marketPerTen == null ? null : pts(inj.marketPerTen),
    leftover: leftover > 0 ? pts(leftover) : null,
    leftoverStarter: leftover > 0 ? pts((leftover * 30) / 10) : null,
    verdict:
      best === minutes
        ? `Weighing minutes is the most accurate of the three. The cards' Line check now weighs minutes inside its fitted model, shown in the section above. The gains are small: the three are within ${fine(spread)} of each other, on games that are hard to call within ${pts(minutes.miss)}.`
        : `"${best.label}" is the most accurate of the three right now, so weighing minutes has not yet earned its place. The three are within ${fine(spread)} of each other.`,
    rows: [none, old, minutes].map(row),
  };
}

function trendSection(trend) {
  if (!trend) return null;
  const r2 = (n) => (n == null ? "–" : n.toFixed(2));
  const windows = trend.tracks.filter((t) => t.key !== "spread");
  const spread = trend.tracks.find((t) => t.key === "spread");
  const best = [...windows].sort((a, b) => b.r - a.r)[0];
  const ordered = windows.every((t, i) => i === 0 || windows[i - 1].r >= t.r);
  const findings = [];
  findings.push(
    `${ordered ? "The longer the window, the better it predicts" : `${best.label} predicts best`}: ${windows.map((t) => `${t.label.replace("Scoring margin, ", "")} ${r2(t.r)}`).join(", ")}.${spread.r > best.r ? ` The spread, at ${r2(spread.r)}, beats all three.` : ""}${ordered ? " A short stretch swings on one hot or cold shooting night." : ""}`,
  );
  const steady = trend.trends.filter((t) => t.steady && t.perPoint > 0);
  if (steady.length) {
    const t = steady[0];
    findings.push(
      `Beyond the spread, only "${t.label}" clears the chance bar: about ${t.perPoint.toFixed(2)} points per point of gap, so a team playing 5 points a game above that level gains about ${(5 * t.perPoint).toFixed(1)} points. With three trends tested, one can clear the bar by luck.`,
    );
  } else {
    findings.push("Beyond the spread, no trend adds anything chance could not explain. The market already prices how teams are playing lately.");
  }
  const clear = trend.trends.filter((t) => t.dogs.standing === "Clearly more than usual");
  findings.push(
    clear.length
      ? `As an upset sign, "${clear[0].label}" stands out: underdogs trending up won ${pct(clear[0].dogs.wonPct)} of ${count(clear[0].dogs.games)}, against ${pct(clear[0].dogs.usualPct)} usual.`
      : `No trend helps spot upsets: underdogs trending up by ${TREND_BAR} or more points a game more than the favorite won about as often as any underdog at the same spread.`,
  );
  return {
    answer: V.trendAnswer(trend.tracks),
    tiles: trend.tracks.map((t) => ({ label: t.label.replace("Scoring margin, ", "").replace(/^./, (c) => c.toUpperCase()), big: r2(t.r) })),
    games: count(trend.games),
    bar: TREND_BAR,
    findings,
    tracks: trend.tracks.map((t) => ({ label: t.label, r: r2(t.r) })),
    trends: trend.trends.map((t) => ({
      label: t.label,
      beyond: t.perPoint == null ? "–" : `${t.perPoint >= 0 ? "+" : ""}${t.perPoint.toFixed(2)} points`,
      chance: t.steady ? "Too steady to be chance" : "Could be chance",
      dogs: t.dogs.games ? `${pct(t.dogs.wonPct)} of ${count(t.dogs.games)} (usual ${pct(t.dogs.usualPct)})` : "–",
      standing: t.dogs.games ? t.dogs.standing : "–",
      current: seasonDogs(t.current),
    })),
  };
}

function alertSection(t, stack) {
  if (!t) return null;
  const since = longDate(t.since);
  return {
    answer: V.alertAnswer(t, ALERT_STATS),
    note: V.alertNote(t, since),
    picture: V.alertPicture(stack, ALERT_STATS),
    stats: ALERT_STATS,
    since,
    all: t.all.games ? `${pct(t.all.wonPct)} of ${count(t.all.games)} (usual ${pct(t.all.usualPct)})` : null,
    allAts: t.allAts.atsGames ? `${pct(t.allAts.atsPct)} of ${count(t.allAts.atsGames)}, likely range ${range(t.allAts.atsLow, t.allAts.atsHigh)}` : null,
    fresh: t.new.games
      ? `the underdog won ${count(t.new.won)} of ${count(t.new.games)} (${pct(t.new.wonPct)}, usual ${pct(t.new.usualPct)})${t.new.games < SEASON_MIN ? ", too few to tell yet" : ""}`
      : "no finished game has met the rule yet",
  };
}

function calibrationSection(cal) {
  if (!cal) return null;
  const tierName = { Low: "Low (under 25%)", Moderate: "Moderate (25 to 40%)", High: "High (40% or more)" };
  // The research decides whether each tier sits on the line, so the chart
  // summary and this column always agree.
  const judge = (t) =>
    !t.games ? "No games yet" : t.fit === "on" ? "Matches, within chance" : t.fit === "above" ? "Upsets came more often than predicted" : "Upsets came less often than predicted";
  const tiers = cal.tiers.map((t) => ({
    tier: tierName[t.tier],
    games: count(t.games),
    predicted: t.games ? pct(t.predictedPct) : "–",
    won: t.games ? `${pct(t.wonPct)} (likely ${range(t.wonLow, t.wonHigh)})` : "–",
    verdict: judge(t),
    current: !t.current.games
      ? "No games yet"
      : `${pct(t.current.wonPct)} of ${count(t.current.games)} (predicted ${pct(t.current.predictedPct)})${t.current.games < SEASON_MIN ? ", too few to tell" : ""}`,
  }));
  return {
    answer: V.calibrationAnswer(cal.tiers),
    games: count(cal.games),
    rows: V.calibrationRows(cal.tiers),
    tiers,
  };
}

function lineTestSection(study) {
  const t = study.lineTest;
  const c = study.lineModel?.coef;
  if (!t || !c) return null;
  const pts = (n) => `${n.toFixed(2)} points`;
  const [fixed, fitted] = t.variants;
  return {
    games: count(t.games),
    trained: count(study.lineModel.games),
    weights: [
      { label: "Home court", value: `${c[0] >= 0 ? "+" : ""}${c[0].toFixed(1)} points for the home team` },
      { label: "Season scoring margin gap", value: `×${c[1].toFixed(2)}: each point a game of season gap is worth ${c[1].toFixed(2)} points` },
      { label: "Last-10 net rating gap, at the game's pace", value: `×${c[2].toFixed(2)}` },
      { label: "Back-to-back", value: `${Math.abs(c[3]).toFixed(1)} points ${c[3] >= 0 ? "against" : "in favor of"} the tired team` },
      { label: "Minutes missing", value: `${(Math.max(0, -c[4]) * 10).toFixed(1)} points for every 10 minutes a game of its last-10 rotation` },
    ],
    summary: `Fitted weights miss the final margin by ${pts(fitted.miss)} on average, against ${pts(fixed.miss)} for the fixed weights, and pick the winner ${pct(fitted.winnerPct)} of the time, against ${pct(fixed.winnerPct)}. They call a strong disagreement with the spread (6 points or more) on ${count(fitted.strong)} games instead of ${count(fixed.strong)}.${fitted.strong < fixed.strong / 2 ? " Most of the old strong disagreements came from the fixed weights being overconfident, not from the market missing something." : ""}`,
    rows: t.variants.map((v) => ({
      label: v.label,
      miss: pts(v.miss),
      winner: pct(v.winnerPct),
      strong: v.label.startsWith("The spread") ? "–" : count(v.strong),
      disagree: v.disagree.atsGames ? `${pct(v.disagree.atsPct)} of ${count(v.disagree.atsGames)}` : "–",
    })),
  };
}

function watchSection(watch, combos) {
  if (!watch?.signals?.length) return null;
  const covered = (t) => (t.atsGames ? `${pct(t.atsPct)} of ${count(t.atsGames)}` : "No games yet");
  const dogs = (u) => (u.games ? `${pct(u.wonPct)} of ${count(u.games)} (usual ${pct(u.usualPct)})` : "None yet");
  const ready = watch.signals.filter((s) => s.ready).length;
  return {
    answer: V.watchAnswer(ready, watch.signals.length + combos.length),
    comboSince: longDate(COMBO_SINCE),
    comboMin: COMBO_MIN,
    combos: combos.map((c) => ({
      name: c.name,
      backs: c.backs,
      fresh: c.new.games ? `${count(c.new.won)} of ${count(c.new.games)} (usual ${pct(c.new.usualPct)})` : "None yet",
      past: c.past.games ? `${count(c.past.won)} of ${count(c.past.games)}, ${pct(c.past.wonPct)} (usual ${pct(c.past.usualPct)})` : "None",
      status: V.comboStatus(c.new, COMBO_MIN),
    })),
    seasons: watch.seasons,
    rows: watch.signals.map((s) => ({
      name: s.name,
      flag: s.flag,
      lastCovered: covered(s.last.ats),
      currentCovered: covered(s.current.ats),
      lastDogs: dogs(s.last.upset),
      currentDogs: dogs(s.current.upset),
      status: s.text,
    })),
  };
}

function upsetRow(s, total) {
  return {
    label: s.label,
    where: s.where,
    group: s.group,
    games: count(s.games),
    won: pct(s.wonPct),
    usual: pct(s.usualPct),
    standing: `${s.standing}${gap(s)}`,
    caught: `${count(s.won)} of ${count(total)}`,
    current: seasonDogs(s.current),
  };
}

function predictorSection(study) {
  if (!study || study.games === 0) return null;
  const by = (key) => study.upsetSignals.find((s) => s.key === key);
  const record = by("record");
  const dogPct = Math.round(study.upsetPct);
  const [last, now] = study.seasonUpsets ?? [];
  return {
    // The scoreboard at the top: every game with a spread, underdog
    // against favorite, then the same split by the size of the spread.
    top: {
      dog: dogPct,
      favorite: 100 - dogPct,
      line: V.topLine(study.upsetSignals),
      seasons: last && now ? `Regular season: ${pct(now.upsetPct)} this season, ${pct(last.upsetPct)} last season.` : null,
      tiles: study.bySpread.map((b) => ({ label: b.label, big: b.games ? `${Math.round(b.wonPct)}%` : "–", small: `of ${count(b.games)} games` })),
    },
    answer: V.upsetsAnswer(study.upsetSignals),
    note: V.upsetsNote(study.upsetSignals),
    groups: V.signalGroups(study.upsetSignals),
    lineCheckAnswer: V.lineCheckAnswer(study.lineCheck, BREAK_EVEN),
    lineCheckTiles: study.lineCheck.map((b, i) => ({
      label: ["Stats agree with the line", "Mildly disagree", "Strongly disagree"][i] ?? b.label,
      big: pct(b.ats.atsPct),
      small: `of ${count(b.ats.atsGames)}`,
    })).concat({ label: "Needed to profit", big: `${BREAK_EVEN.toFixed(1)}%`, small: "at standard odds" }),
    games: count(study.games),
    lineGames: count(study.lineGames),
    totalUpsets: count(study.totalUpsets),
    breakEven: BREAK_EVEN.toFixed(1),
    statCount: study.statCount,
    stats: SIGNALS.filter((s) => s.stat).map((s) => ({ label: s.label, where: s.where })),
    verdicts: verdicts(study),
    usualAt35: pct(study.usualAt(3.5)),
    record: record ? upsetRow(record, study.totalUpsets) : null,
    lineCheckDog: {
      won: pct(study.lineCheckUpsets.dog.wonPct),
      games: count(study.lineCheckUpsets.dog.games),
      usual: pct(study.lineCheckUpsets.dog.usualPct),
    },
    lineCheckFavorite: {
      won: pct(study.lineCheckUpsets.favorite.wonPct),
      games: count(study.lineCheckUpsets.favorite.games),
    },
    upsets: study.upsetSignals.map((s) => upsetRow(s, study.totalUpsets)),
    stack: study.stack.map((b) => ({
      label: b.lo === ALERT_STATS ? `${b.label} (the Upset Alert)` : b.label,
      games: count(b.games),
      won: pct(b.wonPct),
      usual: pct(b.usualPct),
      standing: b.games ? `${b.standing}${gap(b)}` : "–",
    })),
    winners: study.winners.map((s) => ({
      label: s.label,
      where: s.where,
      group: s.group,
      games: count(s.games),
      won: pct(s.wonPct),
      ats: pct(s.atsPct),
      atsRange: range(s.atsLow, s.atsHigh),
    })),
    watch: watchSection(study.watch, study.combos),
    injury: injurySection(study.injury),
    trend: trendSection(study.trend),
    lineTest: lineTestSection(study),
    alert: alertSection(study.alertTest, study.stack),
    calibration: calibrationSection(study.calibration),
    lineCheckVerdict: lineCheckVerdict(study.lineCheck),
    lineCheck: study.lineCheck.map((b) => ({
      label: b.label,
      games: count(b.ats.atsGames),
      cover: pct(b.ats.atsPct),
      range: range(b.ats.atsLow, b.ats.atsHigh),
      current: seasonCover(b.current),
    })),
    season: seasonLabel(study.currentSeason),
  };
}

export default function () {
  try {
    const index = cohesionIndex();
    if (index.gamesCovered === 0) return { cohesion: null, predictors: null };
    const study = predictorStudy();
    return { cohesion: cohesionSection(index, study), predictors: predictorSection(study), anatomy: anatomySection() };
  } catch (e) {
    leftOut("the Insights page", e);
    return { cohesion: null, predictors: null };
  }
}
