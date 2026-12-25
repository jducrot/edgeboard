// The short answers on the Insights page: one plain line per question,
// built by fixed rules from the research, so each stays true as games
// finish. The full findings and every table sit behind them on the page.

const p0 = (n) => `${Math.round(n)}%`;
const FEW = 30; // Below this many games, say the sample is too small.
const WORDS = ["None", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const howMany = (n) => WORDS[n] ?? String(n);

const MIN_SIGNAL = 50; // fewer games than this and a signal is not judged
const CLEAR = "Clearly more than usual";
const LEAN = "More than usual, but could be chance";
const names = (xs) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")}, and ${xs.at(-1)}`);

/** Does any single stat flag upsets? `signals` carry the study's standing. */
export function upsetsAnswer(signals) {
  const clear = signals.filter((s) => s.games >= MIN_SIGNAL && s.standing === CLEAR);
  if (!clear.length) return "No single stat reliably flags an upset yet.";
  return clear.length === 1 ? `One stat clearly flags upsets so far: ${clear[0].label}.` : `${howMany(clear.length)} stats clearly flag upsets so far.`;
}

/** The line under it: how much to trust the sorting below. */
export function upsetsNote(signals) {
  const judged = signals.filter((s) => s.games >= MIN_SIGNAL);
  if (judged.some((s) => s.standing === CLEAR)) return `With ${signals.length} tested, one can look this good by luck.`;
  const lean = judged.filter((s) => s.standing === LEAN).length;
  if (!lean) return "Underdogs with these edges win about as often as usual.";
  return `${howMany(lean)} ${lean === 1 ? "leans" : "lean"} the right way, but ${lean === 1 ? "the gap is" : "every gap is"} small enough to be luck.`;
}

/**
 * Every signal sorted by what it has shown, strongest first, so the group
 * itself is the finding and there is no chart to decode.
 */
export function signalGroups(signals) {
  const judged = signals.filter((s) => s.games >= MIN_SIGNAL).sort((a, b) => b.diff - a.diff);
  const is = (standing) => (s) => s.standing === standing;
  const extra = (s) => {
    const n = Math.round(s.diff);
    return { label: s.label, more: n > 0 ? `${n} more ${n === 1 ? "upset" : "upsets"} in 100 games` : null };
  };
  const plain = (s) => ({ label: s.label, more: null });
  const clear = judged.filter(is(CLEAR));
  const lean = judged.filter(is(LEAN));
  const rest = judged.filter((s) => !is(CLEAR)(s) && !is(LEAN)(s));
  const few = signals.filter((s) => s.games < MIN_SIGNAL);
  return [
    { title: clear.length === 1 ? "clearly helps" : "clearly help", rows: clear.map(extra) },
    { title: "might help, but it could be luck", rows: lean.map(extra) },
    { title: rest.length === 1 ? "does not help" : "do not help", rows: rest.map(plain) },
    ...(few.length ? [{ title: "too few games to tell", rows: few.map(plain) }] : []),
  ].map((g) => ({ ...g, count: g.rows.length }));
}

/** The Upset Alert, on the games it was picked from. */
export function alertAnswer(test, stats) {
  if (!test?.all?.games) return "No past game has met the rule yet.";
  return test.all.standing === CLEAR
    ? `In past games, upsets jumped when ${stats} or more stats backed the underdog.`
    : `In past games, ${stats} or more stats behind the underdog did not clearly mean more upsets.`;
}

/** The honest test: only games played since the rule was chosen. */
export function alertNote(test, since) {
  if (!test?.all?.games) return null;
  const fresh = test.new;
  if (!fresh?.games) return `No new games since ${since} yet.`;
  return `On new games since ${since}, alerts won ${fresh.won} of ${fresh.games}${fresh.games < FEW ? ", too few to tell" : `, against ${p0(fresh.usualPct)} usual`}.`;
}

/** One hundred squares, ten to a row, the first `won` of them filled. */
export function hundred(won) {
  return Array.from({ length: 100 }, (_, i) => ({ x: (i % 10) * 11 + 1, y: Math.floor(i / 10) * 11 + 1, won: i < Math.round(won) }));
}

/** The alert as two sets of 100 games, and what every lower count shows. */
export function alertPicture(bands, stats) {
  const at = bands.find((b) => b.lo === stats);
  if (!at?.games) return null;
  const below = bands.filter((b) => b.lo < stats && b.games);
  const flat = below.length > 0 && below.every((b) => b.diffLow <= 0 && b.diffHigh >= 0);
  const side = (n, text) => ({ count: Math.round(n), squares: hundred(n), text });
  return {
    sides: [side(at.wonPct, `with ${stats} or more stats behind them`), side(at.usualPct, "usually, at the same spreads")],
    below: flat ? `With ${stats - 1} stats or fewer, underdogs win about as often as usual.` : null,
  };
}

/** Do Upset Potential's chances come true? */
export function calibrationAnswer(tiers) {
  const have = tiers.filter((t) => t.games);
  if (!have.length) return "No games to check yet.";
  const on = have.filter((t) => t.fit === "on").map((t) => t.tier);
  const word = (fit, verb) => {
    const xs = have.filter((t) => t.fit === fit).map((t) => t.tier);
    return xs.length ? `${names(xs)} ${xs.length === 1 ? `${verb}s` : verb} upsets.` : null;
  };
  return [on.length ? `${names(on)} ${on.length === 1 ? "comes" : "come"} true.` : null, word("below", "overstate"), word("above", "understate")].filter(Boolean).join(" ");
}

/** Each word on the card: what it said, and what happened. */
export function calibrationRows(tiers) {
  return tiers.filter((t) => t.games).map((t) => {
    const said = Math.round(t.predictedPct);
    const won = Math.round(t.wonPct);
    const size = Math.abs(said - won) <= 5 ? "A little" : "Too";
    const verdict = t.fit === "on" ? "Matches" : `${size} ${t.fit === "below" ? "high" : "low"}`;
    return { tier: t.tier, said, won, verdict };
  });
}

/** Where a stat combination stands, on new games only. */
export function comboStatus(fresh, min) {
  if (!fresh.games) return "No new games yet";
  if (fresh.games < min) return "Too few new games to tell";
  if (fresh.standing === CLEAR) return "Clearly beating the usual rate";
  return "No clear edge on new games";
}

export function watchAnswer(ready, total) {
  return ready ? `${ready} of ${total} ideas ${ready === 1 ? "has" : "have"} earned a place on the cards.` : `None of the ${total} ideas has earned a place on the cards yet.`;
}

/** Does siding with the stats beat the spread? A yes needs the whole likely range to clear break-even. */
export function lineCheckAnswer(bands, breakEven) {
  const clears = bands.filter((b) => b.ats.atsLow != null && b.ats.atsLow > breakEven);
  if (!clears.length) return `No. None of its verdicts clearly tops the ${breakEven.toFixed(1)}% needed to profit.`;
  return `Maybe. "${clears[0].label}" covered ${p0(clears[0].ats.atsPct)}, but one of ${bands.length} can by luck.`;
}

export function injuryAnswer(perTen, marketPerTen) {
  const cost = `About ${(perTen * 3).toFixed(1)} points for a 30-minute starter`;
  const share = marketPerTen == null || perTen <= 0 ? 0 : marketPerTen / perTen;
  if (share <= 0) return `${cost}.`;
  return `${cost}. The spread already counts ${share >= 1 ? "all" : share > 0.5 ? "most" : "some"} of it.`;
}

/** Do recent games say more than the whole season? */
export function trendAnswer(tracks) {
  const r = (key) => tracks.find((t) => t.key === key)?.r ?? -Infinity;
  if (r("season") >= Math.max(r("last10"), r("last3"))) return "Not much. The full season predicts better than recent games.";
  return `Yes. The last ${r("last10") >= r("last3") ? "10" : "3"} games predict better than the full season.`;
}

/** The same bars as the cohesion verdict in lib/cohesion.mjs. */
export function cohesionAnswer(groups, breakEven) {
  const all = groups.find((g) => g.key === "all");
  const large = groups.find((g) => g.key === "large");
  if (large?.low > breakEven) return `Yes, so far: with a large gap, it covered ${p0(large.coverPct)}.`;
  if (large?.low > 50) return `Maybe. With a large gap it covered ${p0(large.coverPct)}, not clearly enough to profit.`;
  return all?.wonPct > 50 ? "It wins games, but it does not beat the spread." : "No.";
}

/** The one line under the scoreboard at the top. */
export function topLine(signals) {
  const clear = signals.some((s) => s.games >= 50 && s.standing === "Clearly more than usual");
  return `The size of the spread tells you the most. ${clear ? "One or more stats add to it so far." : "No single stat clearly adds to it yet."}`;
}
