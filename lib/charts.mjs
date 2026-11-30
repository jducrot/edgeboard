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

/* ---------------------------- Insights charts ---------------------------- */

// A season's ring is drawn only with this many games behind it.
export const RING_MIN = 30;

const signedPts = (n) => `${n > 0 ? "+" : ""}${(Math.round(n * 10) / 10).toFixed(1)}`;

/**
 * Split a label at a space so each line fits at 320px even when a reader
 * widens letter and word spacing (WCAG 1.4.12 adds about 15% width).
 */
function wrap(text, max = 34) {
  const lines = [];
  let rest = text;
  while (rest.length > max) {
    const cut = rest.lastIndexOf(" ", max);
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut + 1);
  }
  return [...lines, rest];
}

/**
 * Forest plot of upset signals: for each, how far its underdogs beat the
 * usual rate at their spreads, with a likely range (95%), around a zero
 * line for "the usual rate". A ring marks the latest season when it has
 * RING_MIN games. `signals` are the research's upsetSignals.
 */
export function forestChart(signals) {
  const rows = signals.filter((s) => s.games > 0 && s.diffLow != null).sort((a, b) => b.diff - a.diff);
  if (!rows.length) return null;
  const W = 320;
  const pad = { left: 16, right: 16, top: 22, bottom: 36 };
  const vals = rows.flatMap((s) => [s.diffLow, s.diffHigh, ...(s.current?.games >= RING_MIN ? [s.current.diff] : [])]);
  const lo = Math.min(0, Math.floor(Math.min(...vals) / 5) * 5);
  const hi = Math.max(0, Math.ceil(Math.max(...vals) / 5) * 5);
  const xOf = (v) => pad.left + ((W - pad.left - pad.right) * (v - lo)) / (hi - lo);
  let y = pad.top;
  const out = rows.map((s) => {
    const lines = wrap(`${s.label} (${signedPts(s.diff)})`);
    const labelY = y + 12;
    const markY = y + 12 * lines.length + 10;
    y = markY + 12;
    const ring = s.current?.games >= RING_MIN ? round(xOf(s.current.diff)) : null;
    return { lines: lines.map((t, i) => ({ text: t, y: labelY + 12 * i })), markY, x: round(xOf(s.diff)), low: round(xOf(s.diffLow)), high: round(xOf(s.diffHigh)), ring };
  });
  const axisY = y + 2;
  const ticks = [];
  for (let v = lo; v <= hi; v += 5) ticks.push({ x: round(xOf(v)), label: v === 0 ? "0" : signedPts(v).replace(".0", "") });
  return { width: W, height: axisY + pad.bottom, left: pad.left, right: W - pad.right, zero: round(xOf(0)), top: pad.top - 6, axisY, rows: out, ticks, tickY: axisY + 14, titleY: axisY + 30 };
}

/** The forest plot's visible summary, naming it and saying what clears the usual rate. */
export function forestSummary(signals) {
  const rows = signals.filter((s) => s.games > 0 && s.diffLow != null);
  if (!rows.length) return null;
  const clear = rows.filter((s) => s.diffLow > 0).sort((a, b) => b.diff - a.diff);
  if (!clear.length) {
    const top = [...rows].sort((a, b) => b.diff - a.diff)[0];
    return `Upset signals chart: every signal's likely range includes the usual upset rate, so none is clearly better than chance yet. The highest is "${top.label}", ${signedPts(top.diff)} points.`;
  }
  return `Upset signals chart: ${clear.map((s) => `"${s.label}" (${signedPts(s.diff)} points)`).join(" and ")} ${clear.length === 1 ? "clears" : "clear"} the usual upset rate. Every other signal's range includes it. With ${rows.length} signals tested, one can clear it by luck.`;
}

/**
 * How often underdogs won, by how many of the counted stats backed them:
 * a dot with its likely range (95%), and a bar at the usual rate at those
 * spreads. `bands` are the research's stack bands.
 */
export function stackChart(bands) {
  const used = bands.filter((b) => b.games > 0);
  if (!used.length) return null;
  const W = 320;
  const H = 250;
  const pad = { left: 36, right: 8, top: 12, bottom: 64 };
  const top = Math.max(60, Math.ceil(Math.max(...used.map((b) => Math.max(b.wonHigh, b.usualPct))) / 20) * 20);
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const slot = plotW / bands.length;
  const yOf = (p) => pad.top + plotH * (1 - p / top);
  const short = (label) => label.replace(/ to /, " to ").replace(/ \(.*\)$/, "");
  const cols = bands.map((b, i) => {
    const x = pad.left + slot * (i + 0.5);
    const has = b.games > 0;
    return {
      has,
      x: round(x),
      y: has ? round(yOf(b.wonPct)) : null,
      low: has ? round(yOf(b.wonLow)) : null,
      high: has ? round(yOf(b.wonHigh)) : null,
      usualY: has ? round(yOf(b.usualPct)) : null,
      usualLeft: round(x - 11),
      usualRight: round(x + 11),
      label: short(b.label),
      value: has ? `${Math.round(b.wonPct)}%` : "none",
      usual: has ? `vs ${Math.round(b.usualPct)}%` : "",
    };
  });
  const axisY = round(yOf(0));
  const grid = [];
  for (let p = 0; p <= top; p += 20) grid.push({ y: round(yOf(p)), label: `${p}%` });
  return { width: W, height: H, left: pad.left, right: W - pad.right, axisY, grid, cols, labelY: axisY + 15, valueY: axisY + 30, usualLabelY: axisY + 44, titleY: H - 4 };
}

/** The stack chart's visible summary. */
export function stackSummary(bands) {
  const used = bands.filter((b) => b.games > 0);
  if (!used.length) return null;
  const clear = used.filter((b) => b.diffLow > 0);
  const name = (b) => b.label.replace(/ \(.*\)$/, "").toLowerCase();
  if (!clear.length) {
    return "Stats backing the underdog chart: at every count, underdogs won about as often as usual at their spreads, so the count alone is not a sign of an upset yet.";
  }
  const parts = clear.map((b) => `with ${name(b)} stats behind it, the underdog won ${Math.round(b.wonPct)}% of ${b.games} games, against ${Math.round(b.usualPct)}% usual`);
  return `Stats backing the underdog chart: ${parts.join(", and ")}, clearly above the usual rate. At every other count the range includes the usual rate.`;
}

/**
 * Calibration chart: each Upset Potential tier's predicted chance (across)
 * against how often the underdog won (up), with a likely range (95%) and a
 * dashed diagonal where they would be equal. A ring marks the latest season
 * when it has RING_MIN games. `tiers` are the research's calibration tiers.
 */
export function calibrationChart(tiers) {
  const used = tiers.filter((t) => t.games > 0);
  if (!used.length) return null;
  const W = 320;
  const pad = { left: 56, right: 16, top: 12, bottom: 44 };
  const plot = W - pad.left - pad.right;
  const H = plot + pad.top + pad.bottom;
  const max = Math.max(60, Math.ceil(Math.max(...used.map((t) => Math.max(t.wonHigh, t.predictedPct))) / 10) * 10);
  const xOf = (p) => pad.left + (plot * p) / max;
  const yOf = (p) => pad.top + plot * (1 - p / max);
  const dots = used.map((t) => {
    const x = xOf(t.predictedPct);
    // Labels sit right of the dot, below the diagonal, unless the dot is
    // at the far right.
    const right = x < pad.left + plot * 0.85;
    return {
      x: round(x),
      y: round(yOf(t.wonPct)),
      low: round(yOf(t.wonLow)),
      high: round(yOf(t.wonHigh)),
      capLeft: round(x - 5),
      capRight: round(x + 5),
      label: t.tier,
      labelX: round(right ? x + 9 : x - 9),
      anchor: right ? "start" : "end",
      ring: t.current?.games >= RING_MIN ? { x: round(xOf(t.current.predictedPct)), y: round(yOf(t.current.wonPct)) } : null,
    };
  });
  const ticks = [];
  for (let p = 0; p <= max; p += 20) ticks.push({ p, x: round(xOf(p)), y: round(yOf(p)), label: `${p}%` });
  return {
    width: W,
    height: H,
    left: pad.left,
    right: W - pad.right,
    top: pad.top,
    axisY: round(yOf(0)),
    diagonal: { x1: round(xOf(0)), y1: round(yOf(0)), x2: round(xOf(max)), y2: round(yOf(max)) },
    // "Perfect" runs along the low end of the diagonal, just above it,
    // where no tier's dot sits.
    perfect: { x: round(xOf(max * 0.04)), y: round(yOf(max * 0.04) - 6) },
    dots,
    ticks,
    xTitleY: H - 4,
    yTitleX: 14,
    yTitleY: round(pad.top + plot / 2),
  };
}

/** The calibration chart's visible summary. */
export function calibrationSummary(tiers) {
  const used = tiers.filter((t) => t.games > 0);
  if (!used.length) return null;
  const on = used.filter((t) => t.fit === "on").map((t) => t.tier);
  const off = used.filter((t) => t.fit !== "on");
  const join = (xs) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")}, and ${xs.at(-1)}`);
  const parts = [];
  if (on.length) parts.push(`${join(on)} ${on.length === 1 ? "sits" : "sit"} on the line, within chance`);
  for (const t of off) {
    parts.push(`${t.tier} sits ${t.fit === "below" ? "below" : "above"} it: predicted ${Math.round(t.predictedPct)}%, won ${Math.round(t.wonPct)}%`);
  }
  return `Calibration chart: ${parts.join("; ")}.`;
}
