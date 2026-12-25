// What the Review page says about your graded picks, in plain words built
// by fixed rules. Every result is held against the same yardstick: how many
// of those picks the odds said would be right before tip-off. Swings during
// games are counted on right picks as well as misses, because luck that is
// only noticed when it hurts is an excuse, not a finding.

import { hundred } from "./insightview.mjs";

const p0 = (n) => `${Math.round(n)}%`;
/** "a", "a and b", "a, b, and c". */
const list = (x) => (x.length < 3 ? x.join(" and ") : `${x.slice(0, -1).join(", ")}, and ${x.at(-1)}`);
const s = (n, one, many = `${one}s`) => (n === 1 ? one : many);
export const MIN_JUDGED = 10; // fewer picks than this are not judged
const CLEAR_MIN = 20; // and a stat needs this many before it is called a problem
const CLOSE = 5; // points
const BLOCK = 20; // picks to a row in "Are you getting better?"

/**
 * Right picks against what the odds expected. `picks` carry `right` and
 * `chance`, the percent your team had before tip-off. Picks without odds
 * are left out, so both numbers count the same games.
 */
export function vsOdds(picks) {
  const list = picks.filter((p) => p.chance != null);
  const right = list.filter((p) => p.right).length;
  const expected = list.reduce((t, p) => t + p.chance / 100, 0);
  const spread = Math.sqrt(list.reduce((t, p) => t + (p.chance / 100) * (1 - p.chance / 100), 0));
  return { games: list.length, right, expected, spread, z: spread ? (right - expected) / spread : 0 };
}

export function oddsVerdict(t) {
  if (t.games < MIN_JUDGED) return "Too few to tell";
  return t.z >= 1.96 ? "Better than the odds" : t.z <= -1.96 ? "Worse than the odds" : "As expected";
}

/** One line for a kind of pick: right, expected, and the verdict in words. */
const oddsRow = (label, picks) => {
  const t = vsOdds(picks);
  return t.games ? { label, right: t.right, games: t.games, expected: Math.round(t.expected), verdict: oddsVerdict(t) } : null;
};

/** The headline: are your picks good, given what could be known? */
export function overallAnswer(picks) {
  const t = vsOdds(picks);
  if (!t.games) return "No graded pick had odds saved yet, so there is nothing to compare with.";
  if (t.games < MIN_JUDGED) return "Too few graded picks to judge yet.";
  if (t.z >= 1.96) return "You are beating the pregame odds.";
  if (t.z <= -1.96) return "You are right less often than the pregame odds say you should be.";
  return "Your picks do about as well as the pregame odds allow.";
}

export function overallNote(picks) {
  const t = vsOdds(picks);
  if (t.games < MIN_JUDGED) return null;
  const miss = Math.round(t.games - t.expected);
  return `The odds expected about ${miss} ${s(miss, "miss", "misses")} in ${t.games} picks. You had ${t.games - t.right}.`;
}

/* ------------------------------- in-game swings ------------------------------- */

/**
 * What turned a game against your pick (or, for a right pick, toward it).
 * `swing.low` is the winner's lowest live win chance when it fell to 20% or
 * less, and `swing.threes` is how many points your team gained from both
 * teams shooting above or below their usual from 3.
 */
export function gameSwings(p) {
  const margin = Math.abs(p.margin);
  const threes = p.swing?.threes ?? null;
  const toward = threes == null ? null : p.right ? threes : -threes;
  return {
    comeback: p.swing?.low != null,
    shooting: toward != null && toward > margin,
    close: margin <= CLOSE,
  };
}
const swung = (p) => Object.values(gameSwings(p)).some(Boolean);
// Without a box score, a game that shows no swing might still have had one.
const known = (p) => swung(p) || p.swing?.threes != null;

/** One plain sentence on how a miss got away. */
export function missStory(p) {
  const by = Math.abs(p.margin);
  const g = gameSwings(p);
  const parts = [];
  if (g.comeback) parts.push(`${p.team}'s live chance reached ${100 - p.swing.low}%, then it lost by ${by}`);
  if (g.shooting) parts.push(`3-point shooting cost about ${Math.round(-p.swing.threes)} points, and it lost by ${by}`);
  if (!parts.length) parts.push(known(p) && !g.close ? `Lost by ${by}, with no swing to blame` : `Lost by ${by}`);
  return `${parts.join(". ")}.`;
}

/** Were your misses bad reads or bad breaks? Null without a miss. */
export function missReview(picks) {
  const misses = picks.filter((p) => !p.right);
  const wins = picks.filter((p) => p.right);
  if (!misses.length) return null;
  const turned = misses.filter(swung).length;
  const helped = wins.filter(swung).length;
  const has = (list, key) => list.filter((p) => gameSwings(p)[key]).length;
  const group = (title, note, list) => ({ title, note, count: list.length, picks: list });
  const withOdds = misses.filter((p) => p.onFavorite === true);
  const groups = [
    group("went with the odds, then the game turned", "Nothing to fix here. The read was sound.", withOdds.filter(swung)),
    group("went with the odds and lost clearly", "The ones worth a second look.", withOdds.filter((p) => !swung(p) && known(p))),
    group("went against the odds", "You took the underdog, so most of these should miss.", misses.filter((p) => p.onFavorite === false)),
    group("had no odds saved", "No way to say how good the read was.", misses.filter((p) => p.onFavorite == null)),
    group("not sorted yet, waiting for a box score", "Too soon to say what happened.", withOdds.filter((p) => !known(p))),
  ].filter((g, i) => g.count || i < 3);
  const share = turned / misses.length;
  return {
    answer:
      share >= 0.5
        ? `Mostly bad breaks: ${turned} of your ${misses.length} ${s(misses.length, "miss", "misses")} turned during the game.`
        : `Mostly not bad breaks: only ${turned} of your ${misses.length} ${s(misses.length, "miss", "misses")} turned during the game.`,
    note: wins.length ? `It cuts both ways: ${helped} of your ${wins.length} right ${s(wins.length, "pick")} turned your way.` : null,
    sides: [
      { count: turned, of: misses.length, text: "misses turned against you", ...squares(misses.length, turned) },
      ...(wins.length ? [{ count: helped, of: wins.length, text: `right ${s(wins.length, "pick")} turned your way`, ...squares(wins.length, helped) }] : []),
    ],
    swings: [
      { label: "Big comeback", against: has(misses, "comeback"), toward: has(wins, "comeback"), text: "The winner's live chance had dropped to 20% or less." },
      { label: "3-point shooting", against: has(misses, "shooting"), toward: has(wins, "shooting"), text: "With both teams at their usual from 3, the other team would have won." },
      { label: "Close finish", against: has(misses, "close"), toward: has(wins, "close"), text: `Decided by ${CLOSE} points or fewer.` },
    ],
    groups,
  };
}

/** One square a pick, ten to a row, the first `filled` of them filled. */
export function squares(total, filled) {
  const rows = Math.ceil(total / 10);
  const all = Array.from({ length: Math.ceil(rows / 10) }, (_, i) => hundred(100).map((q) => ({ ...q, y: q.y + i * 110 }))).flat();
  return { height: rows * 11, squares: all.slice(0, total).map((q, i) => ({ x: q.x, y: q.y, won: i < filled })) };
}

/* ------------------------------- stats and habits ------------------------------- */

/**
 * For each counted stat: your picks when it backed your team, and when it
 * went against you. `stats` are { key, label }, and each pick's `signals`
 * maps a stat to the side it favored before tip-off.
 */
export function statReview(picks, stats) {
  const seen = picks.filter((p) => p.signals && p.chance != null);
  if (!seen.length) return null;
  const rows = stats.map(({ key, label }) => {
    const backed = vsOdds(seen.filter((p) => p.signals[key] === p.pick));
    const against = vsOdds(seen.filter((p) => p.signals[key] && p.signals[key] !== p.pick));
    const both = [
      { t: backed, when: "when it backed you" },
      { t: against, when: "when it was against you" },
    ];
    const worst = both.filter((b) => b.t.games >= MIN_JUDGED).sort((a, b) => a.t.z - b.t.z)[0] ?? null;
    const state = !worst ? "few" : worst.t.z <= -1.96 && worst.t.games >= CLEAR_MIN ? "trip" : worst.t.z <= -1 ? "watch" : "fine";
    const more = state === "few" ? null : state === "fine" ? (backed.games ? `Backed you: ${backed.right} of ${backed.games} right` : null) : `${worst.t.right} of ${worst.t.games} right ${worst.when}, odds said ${Math.round(worst.t.expected)}`;
    return { label, state, more, backed, against, z: worst?.t.z ?? 0 };
  });
  const of = (state) => rows.filter((r) => r.state === state).sort((a, b) => a.z - b.z);
  const trip = of("trip");
  const watch = of("watch");
  const few = of("few");
  return {
    answer: trip.length
      ? `${trip.length === 1 ? "One stat is" : `${trip.length} stats are`} costing you picks: ${list(trip.map((r) => r.label.toLowerCase()))}.`
      : rows.length === few.length
        ? "Too few graded picks to say yet."
        : "No. None of the card's stats is clearly costing you picks.",
    note: `Each stat is checked twice, when it backed your team and when it went against you.${trip.length || watch.length ? ` That is ${2 * stats.length} checks, so one can look bad by luck.` : ""}`,
    games: seen.length,
    groups: [
      { title: trip.length === 1 ? "is tripping you up" : "are tripping you up", rows: trip },
      { title: "worth watching, but it could be luck", rows: watch },
      { title: trip.length + watch.length ? "are fine" : "are fine: right about as often as the odds said", rows: of("fine") },
      ...(few.length ? [{ title: "too few picks to tell", rows: few }] : []),
    ].map((g) => ({ ...g, count: g.rows.length })),
    rows,
  };
}

/** Kinds of picks, each against the odds. */
export function habitReview(picks) {
  const rows = [
    oddsRow("Favorites", picks.filter((p) => p.onFavorite === true)),
    oddsRow("Underdogs", picks.filter((p) => p.onFavorite === false)),
    oddsRow("Home teams", picks.filter((p) => p.pick === "home")),
    oddsRow("Road teams", picks.filter((p) => p.pick === "away")),
    oddsRow("Written picks", picks.filter((p) => !p.quick)),
    oddsRow("Quick picks", picks.filter((p) => p.quick)),
  ].filter(Boolean);
  if (!rows.length) return null;
  const named = (verdict) => rows.filter((r) => r.verdict === verdict).map((r) => r.label.toLowerCase());
  const good = named("Better than the odds");
  const bad = named("Worse than the odds");
  const judged = rows.some((r) => r.verdict !== "Too few to tell");
  const parts = [good.length ? `You beat the odds on ${list(good)}.` : null, bad.length ? `You fall short on ${list(bad)}.` : null].filter(Boolean);
  return { rows, answer: parts.length ? parts.join(" ") : judged ? "All of them, about equally. No kind of pick stands out." : "Too few graded picks to say yet." };
}

/** Do your higher levels win more often than your lower ones? */
export function confidenceReview(picks) {
  const at = (...levels) => picks.filter((p) => p.chance != null && levels.includes(p.confidence));
  const rows = [5, 4, 3, 2, 1].map((c) => oddsRow(`Confidence ${c}`, at(c))).filter(Boolean);
  if (!rows.length) return null;
  const rate = (list) => (100 * list.filter((p) => p.right).length) / list.length;
  const [low, high] = [at(1, 2), at(4, 5)];
  if (low.length < MIN_JUDGED || high.length < MIN_JUDGED) return { rows, answer: "Too few high and low picks to say yet." };
  const [l, h] = [rate(low), rate(high)];
  const se = 100 * Math.sqrt(((l / 100) * (1 - l / 100)) / low.length + ((h / 100) * (1 - h / 100)) / high.length);
  const pair = `Your 4s and 5s were right ${p0(h)} of the time, your 1s and 2s ${p0(l)}.`;
  const note = low.length < 30 ? `Only ${low.length} of these are 1s and 2s, so this can still change.` : null;
  return { rows, note, answer: h - l >= 1.96 * se && h > l ? `Yes. ${pair}` : `Not yet. ${pair}` };
}

/** Blocks of 20 picks, oldest first, and whether the latest differ. */
export function trendReview(picks) {
  const list = picks.filter((p) => p.chance != null);
  if (list.length < BLOCK + MIN_JUDGED) return null;
  const rows = [];
  for (let i = 0; i < list.length; i += BLOCK) {
    const end = list.length - (i + BLOCK) < MIN_JUDGED ? list.length : i + BLOCK;
    rows.push(oddsRow(`Picks ${i + 1} to ${end}`, list.slice(i, end)));
    if (end === list.length) break;
  }
  const last = vsOdds(list.slice(-BLOCK));
  const before = vsOdds(list.slice(0, -BLOCK));
  const gap = (t) => (t.right - t.expected) / t.games;
  const z = (gap(last) - gap(before)) / Math.hypot(last.spread / last.games, before.spread / before.games);
  return {
    rows,
    answer: z >= 1.96 ? `Yes. Your last ${BLOCK} picks beat your earlier ones, even after allowing for the odds.` : z <= -1.96 ? `Not lately. Your last ${BLOCK} picks fell short of your earlier ones.` : "No clear change yet. The ups and downs fit normal luck.",
  };
}
