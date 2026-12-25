// The short answers on the Insights page: one plain line per question,
// built by fixed rules from the research, so each stays true as games
// finish. The full findings and every table sit behind them on the page.

const p0 = (n) => `${Math.round(n)}%`;
const FEW = 30; // Below this many games, say the sample is too small.
const WORDS = ["None", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const howMany = (n) => WORDS[n] ?? String(n);

/** Does any single stat flag upsets? `signals` carry the study's standing. */
export function upsetsAnswer(signals) {
  const counted = signals.filter((s) => s.games >= 50);
  const clear = counted.filter((s) => s.standing === "Clearly more than usual");
  if (clear.length) {
    return `${clear.length === 1 ? `"${clear[0].label}" does` : `${howMany(clear.length)} stats do`} so far, but with ${signals.length} tested, one can by luck.`;
  }
  const lean = counted.filter((s) => s.standing === "More than usual, but could be chance").length;
  return `No single stat does yet.${lean ? ` ${howMany(lean)} ${lean === 1 ? "leans" : "lean"} that way, but it could be chance.` : ""}`;
}

/** The Upset Alert: past games, then games played since its rule was chosen. */
export function alertAnswer(test, stats) {
  if (!test?.all?.games) return "No past game has met the rule yet.";
  const { all, new: fresh } = test;
  const past = `${all.standing === "Clearly more than usual" ? "Yes" : "Not clearly"} in past games: with ${stats} or more stats behind them, underdogs won ${p0(all.wonPct)}.`;
  if (!fresh?.games) return `${past} No new games yet.`;
  return `${past} On new games, ${fresh.won} of ${fresh.games}${fresh.games < FEW ? ", too few to tell" : ""}.`;
}

/** Do Upset Potential's chances come true? */
export function calibrationAnswer(tiers) {
  const have = tiers.filter((t) => t.games);
  if (!have.length) return "No games to check yet.";
  const off = have.filter((t) => t.fit !== "on");
  if (!off.length) return "Yes, within chance.";
  const t = off[0];
  return `${off.length === 1 && have.length > 1 ? "Mostly" : "Not quite"}. ${t.tier} ran ${t.fit === "below" ? "low" : "high"}: predicted ${p0(t.predictedPct)}, won ${p0(t.wonPct)}.`;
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
