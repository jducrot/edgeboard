// Charts drawn when pages are built: plain SVG geometry for the templates,
// with no JavaScript in the page. Each chart comes with a one-sentence
// summary that names it, for the visible caption and for screen readers.

import { wilson } from "./predictors.mjs";

/** What each confidence level promises: 1 is a coin flip, 5 is a lock. */
export const promiseAt = (c) => 50 + (c - 1) * 12.5;

const W = 320;
const H = 236;
// Values and pick counts sit under the bars, next to the confidence number,
// so no line or bar ever crosses a label.
const PLOT = { left: 40, right: 12, top: 12, bottom: 76 };

/**
 * Bars for how often you were right at each confidence level, and the
 * dashed line of what each level promises. `levels` are
 * [{ confidence, games, right, pct }] for 1 to 5.
 */
export function confidenceChart(levels) {
  const plotW = W - PLOT.left - PLOT.right;
  const plotH = H - PLOT.top - PLOT.bottom;
  const slot = plotW / 5;
  const yOf = (p) => PLOT.top + plotH * (1 - p / 100);
  const xMid = (c) => PLOT.left + slot * (c - 0.5);
  const bars = levels.map((l) => {
    const has = l.games > 0;
    const top = has ? yOf(l.pct) : yOf(0);
    // The likely range (95%): with few picks at a level, it is wide.
    const ci = has ? wilson(l.right, l.games) : null;
    return {
      confidence: l.confidence,
      rangeTop: ci ? round(yOf(ci[1])) : null,
      rangeBottom: ci ? round(yOf(ci[0])) : null,
      capLeft: round(xMid(l.confidence) - 6),
      capRight: round(xMid(l.confidence) + 6),
      x: round(xMid(l.confidence) - slot * 0.3),
      width: round(slot * 0.6),
      y: round(top),
      height: round(yOf(0) - top),
      labelX: round(xMid(l.confidence)),
      value: has ? `${Math.round(l.pct)}%` : "none",
      count: has ? `${l.right} of ${l.games}` : "",
      has,
    };
  });
  const promise = [1, 2, 3, 4, 5].map((c) => `${round(xMid(c))},${round(yOf(promiseAt(c)))}`).join(" ");
  const grid = [0, 50, 100].map((p) => ({ p, y: round(yOf(p)), label: `${p}%` }));
  const axisY = round(yOf(0));
  return {
    width: W,
    height: H,
    left: PLOT.left,
    right: W - PLOT.right,
    axisY,
    xLabelY: axisY + 16,
    valueY: axisY + 32,
    countY: axisY + 46,
    titleY: H - 4,
    bars,
    promise,
    grid,
  };
}

/** The visible summary, which also names the chart. */
export function confidenceSummary(levels) {
  const used = levels.filter((l) => l.games > 0);
  if (used.length === 0) return "Confidence chart: no graded picks yet.";
  const parts = used.map((l) => `${Math.round(l.pct)}% at ${l.confidence} (${l.right} of ${l.games})`);
  // Only levels with a few picks count toward the verdict: one lucky pick
  // must not decide whether your confidence means something.
  const solid = used.filter((l) => l.games >= 3);
  const climbs = solid.every((l, i) => i === 0 || l.pct >= solid[i - 1].pct);
  const verdict =
    solid.length < 2
      ? "Too few picks at most levels to see a pattern yet."
      : climbs
        ? "Your record climbs with your confidence, which is what a well-calibrated record does."
        : "Your record does not climb steadily with your confidence yet.";
  const thin = used.some((l) => l.games < 10) ? " The lines through the bars show each likely range, which is wide below 10 picks." : "";
  return `Confidence chart: you were right ${parts.join(", ")}. ${verdict}${thin}`;
}

function round(n) {
  return Math.round(n * 10) / 10;
}

/* ------------------------------ learning curve ------------------------------ */

const LEARN_MIN = 15; // graded picks before the chart is drawn
export const LEARN_START = 10; // the first pick plotted: before it, one pick moves the line 10 points or more
const LAST = 20; // the recent stretch the summary compares
// Two drawings of the same chart, so text stays about 12px on a phone and
// on a desktop alike. CSS shows the one that fits.
const LEARN_SIZES = { narrow: { w: 320, h: 230 }, wide: { w: 640, h: 270 } };
// Width of one character of a bold 12px label, set for the widest common
// fallback font (Linux's DejaVu Sans Bold runs about 8px), so labels fit
// on every system. Charts also let text show past their edge (see
// styles.css), so wider spacing never cuts a label off.
const CHAR_W = 9;

/**
 * Running percent right after each pick, from pick LEARN_START on, for you,
 * the market's favorite, and the stats, on the same games. Your line
 * carries a shaded likely range (95%). The axis is zoomed to the data, from
 * the nearest 10% below the lowest point, and says where it starts. End
 * labels get a margin sized to fit them. Null under LEARN_MIN picks.
 * `size` is "narrow" (phones) or "wide" (desktop).
 */
export function learningChart(series, size = "narrow") {
  const n = series.length;
  if (n < LEARN_MIN) return null;
  const { w: W, h: H } = LEARN_SIZES[size];
  const running = (key) => {
    let right = 0;
    return series.map((s, i) => {
      if (s[key]) right++;
      return { i, right, games: i + 1, pct: (100 * right) / (i + 1) };
    });
  };
  const from = LEARN_START - 1;
  const runs = Object.fromEntries(["you", "market", "stats"].map((k) => [k, running(k).slice(from)]));
  const shown = Object.values(runs).flat().map((p) => p.pct);
  const lo = Math.max(0, Math.floor((Math.min(...shown) - 2) / 10) * 10);
  const hi = Math.min(100, Math.ceil((Math.max(...shown) + 2) / 10) * 10);
  const names = { you: "You", market: "Market", stats: "Stats" };
  const last = (k) => runs[k].at(-1).pct;
  const texts = ["you", "market", "stats"].map((k) => `${names[k]} ${Math.round(last(k))}%`);
  const pad = { left: 42, top: 12, bottom: 40, right: Math.ceil(10 + CHAR_W * Math.max(...texts.map((t) => t.length))) };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const xOf = (i) => pad.left + (plotW * (i - from)) / (n - 1 - from);
  const clamp = (p) => Math.min(hi, Math.max(lo, p));
  const yOf = (p) => pad.top + plotH * (1 - (clamp(p) - lo) / (hi - lo));
  const lines = {};
  for (const k of ["you", "market", "stats"]) {
    lines[k] = { points: runs[k].map((p) => `${round(xOf(p.i))},${round(yOf(p.pct))}`).join(" "), last: runs[k].at(-1) };
  }
  const upper = runs.you.map((p) => `${round(xOf(p.i))},${round(yOf(wilson(p.right, p.games)[1]))}`);
  const lower = runs.you.map((p) => `${round(xOf(p.i))},${round(yOf(wilson(p.right, p.games)[0]))}`).reverse();
  // End labels: placed at their line's end, then nudged at least 13 apart,
  // rounded first so rounding cannot pull them back together, and kept
  // inside the drawing.
  const labels = ["you", "market", "stats"]
    .map((k, j) => ({ key: k, text: texts[j], y: round(yOf(last(k)) + 4) }))
    .sort((a, b) => a.y - b.y);
  for (const l of labels) l.at = l.y;
  for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 13) labels[i].y = round(labels[i - 1].y + 13);
  // Center each group of nudged labels on where its lines end.
  for (let i = 0; i < labels.length; ) {
    let j = i;
    while (j + 1 < labels.length && round(labels[j + 1].y - labels[j].y) === 13) j++;
    const group = labels.slice(i, j + 1);
    const shift = round(group.reduce((t, l) => t + l.at - l.y, 0) / group.length);
    const prev = labels[i - 1];
    const room = prev ? labels[i].y + shift - (prev.y + 13) : Infinity;
    if (room >= 0) for (const l of group) l.y = round(l.y + shift);
    i = j + 1;
  }
  // Keep every label inside the drawing.
  const top = pad.top + 10;
  if (labels[0].y < top) for (const l of labels) l.y = round(l.y + top - labels[0].y);
  const overflow = labels.at(-1).y - (H - pad.bottom + 4);
  if (overflow > 0) for (const l of labels) l.y = round(l.y - overflow);
  for (const l of labels) delete l.at;
  const grid = [];
  for (let p = lo; p <= hi; p += 10) grid.push({ y: round(yOf(p)), label: `${p}%` });
  const mid = Math.round((from + n - 1) / 2);
  const axisY = round(yOf(lo));
  return {
    size,
    width: W,
    height: H,
    left: pad.left,
    right: W - pad.right,
    axisY,
    lo,
    grid,
    band: [...upper, ...lower].join(" "),
    lines,
    labels: labels.map((l) => ({ ...l, x: W - pad.right + 8 })),
    ticks: [from, mid, n - 1].map((i) => ({ x: round(xOf(i)), label: String(i + 1) })),
    tickY: axisY + 16,
    titleY: H - 4,
    games: n,
  };
}

/**
 * The learning curve's numbers, on the games where all three had a pick:
 * how often each was right, how often you picked the market's team, how
 * the picks against the market went, and the last 20 picks against the
 * ones before. `series` is trackRecord().series.
 */
export function learningFacts(series) {
  const n = series.length;
  if (!n) return null;
  const count = (list, key) => list.filter((s) => s[key]).length;
  const period = (list) =>
    list.length ? { games: list.length, you: count(list, "you"), market: count(list, "market"), stats: count(list, "stats") } : null;
  const against = series.filter((s) => !s.withMarket);
  return {
    all: period(series),
    sameAsMarket: count(series, "withMarket"),
    against: { games: against.length, you: count(against, "you"), market: count(against, "market") },
    last: n >= LAST + 10 ? period(series.slice(-LAST)) : null,
    first: n >= LAST + 10 ? period(series.slice(0, -LAST)) : null,
  };
}

const pctOf = (right, games) => Math.round((100 * right) / games);

/**
 * The visible summary: it names the chart, gives each side's record on the
 * same games, says why the records move together, and compares the last
 * 20 picks with the ones before.
 */
export function learningSummary(series) {
  if (series.length < LEARN_MIN) return null;
  const f = learningFacts(series);
  const { games, you, market, stats } = f.all;
  const record =
    you === market && market === stats
      ? `each was right ${you} times (${pctOf(you, games)}%)`
      : `you were right ${you} times (${pctOf(you, games)}%), the market ${market} (${pctOf(market, games)}%), and the stats ${stats} (${pctOf(stats, games)}%)`;
  const together =
    f.sameAsMarket / games >= 0.6
      ? `You picked the same team as the market in ${f.sameAsMarket} of the ${games}, so your results and the market's mostly rise and fall together.`
      : `You picked the same team as the market in only ${f.sameAsMarket} of the ${games}, so your results often differ from the market's.`;
  const trend = f.last
    ? ` In your last ${f.last.games} picks: you ${pctOf(f.last.you, f.last.games)}%, the market ${pctOf(f.last.market, f.last.games)}%, the stats ${pctOf(f.last.stats, f.last.games)}%. In your first ${f.first.games}: you ${pctOf(f.first.you, f.first.games)}%, the market ${pctOf(f.first.market, f.first.games)}%, the stats ${pctOf(f.first.stats, f.first.games)}%.`
    : " With so few picks the shaded range is wide, so the lines can still move a lot.";
  return `Learning curve: on the ${games} games where you, the market, and the stats all had a pick, ${record}. ${together}${trend}`;
}
