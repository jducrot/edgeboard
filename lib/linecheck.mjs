// Line check: a transparent stats-only estimate of the margin, compared
// against the market's spread, with every component shown. The model is
// deliberately simple: last-10 net ratings, home court, rest, and the
// minutes each team is missing tonight that its last-10 stats still count.
// It knows less than the market; the point is to see where and by how
// much they disagree.

const HOME_COURT = 2.5;
const B2B_PENALTY = 2;
// The fallback when minutes are unknown (no lineup history yet): a fixed
// guess per newly-out key player.
const FRESH_KEY_ABSENCE = 3;
const MAX_ABSENCE_ADJ = 6;

function net(form) {
  if (!form || form.avgPointsFor === null || form.avgPointsAgainst === null) return null;
  return form.avgPointsFor - form.avgPointsAgainst;
}

function freshKeyAbsences(injuryItems) {
  return injuryItems.filter(
    (i) =>
      (i.status ?? "").toLowerCase() === "out" &&
      i.tier === "Key player" &&
      i.missedStreak === 0,
  );
}

function questionableKeys(injuryItems) {
  return injuryItems.filter(
    (i) => (i.status ?? "").toLowerCase() !== "out" && i.tier === "Key player",
  );
}

function fmtSigned(n) {
  const r = Math.round(n * 10) / 10;
  return r > 0 ? `+${r}` : `${r}`;
}

function marginPhrase(homeAbbr, awayAbbr, homeMargin) {
  const m = Math.round(Math.abs(homeMargin) * 2) / 2;
  if (m < 0.5) return "a toss-up";
  return `${homeMargin > 0 ? homeAbbr : awayAbbr} by ${m}`;
}

/**
 * The fitted stats margin, home perspective, with each part named and
 * weighed. `model` is the research's { coef, games }, coefficients in
 * LINE_PARTS order: home court, season margin gap, last-10 net gap at the
 * game's pace, back-to-back, minutes gap. Each part is rounded once, so the
 * parts add up to the margin shown. Null when anything is missing.
 */
export function fittedStats({ model, homeAbbr, awayAbbr, homeForm, awayForm, homeStats, awayStats, homeRest, awayRest, minutes }) {
  const c = model?.coef;
  const homeSeason = net(homeForm);
  const awaySeason = net(awayForm);
  if (!c || !homeStats || !awayStats || homeSeason === null || awaySeason === null) return null;
  const r1 = (n) => Math.round(n * 10) / 10;
  const w = (n) => `×${n.toFixed(2)}`;
  const parts = [];
  let stats = 0;
  const add = (value, text) => {
    const v = r1(value);
    stats += v;
    parts.push(text(v));
  };
  add(c[0], (v) => `home court for ${homeAbbr} (${fmtSigned(v)})`);
  add(c[1] * (homeSeason - awaySeason), (v) =>
    `season scoring margins (${homeAbbr} ${fmtSigned(homeSeason)} per game, ${awayAbbr} ${fmtSigned(awaySeason)}), weighed ${w(c[1])} (${fmtSigned(v)})`);
  const pace = (homeStats.pace + awayStats.pace) / 2;
  add((c[2] * (homeStats.net - awayStats.net) * pace) / 100, (v) =>
    `last-10 net ratings (${homeAbbr} ${fmtSigned(homeStats.net)}, ${awayAbbr} ${fmtSigned(awayStats.net)} per 100, at ~${Math.round(pace)} possessions), weighed ${w(c[2])} (${fmtSigned(v)})`);
  const homeB2b = Boolean(homeRest?.backToBack);
  const awayB2b = Boolean(awayRest?.backToBack);
  if (homeB2b !== awayB2b) {
    const tired = homeB2b ? homeAbbr : awayAbbr;
    add(c[3] * (homeB2b ? -1 : 1), (v) => `${tired}'s back-to-back (${homeB2b ? fmtSigned(v) : `${fmtSigned(-v)} for them`})`);
  }
  // Minutes count only when both teams' are known, as in the research.
  if (minutes?.home && minutes?.away) {
    for (const [side, abbr, sign] of [["home", homeAbbr, 1], ["away", awayAbbr, -1]]) {
      const missing = minutes[side].missing;
      const cost = r1(Math.max(0, -c[4]) * missing);
      if (cost < 0.1) continue;
      stats += sign > 0 ? -cost : cost;
      parts.push(`${abbr} missing ${Math.round(missing)} minutes a game of its last-10 rotation (-${cost}${sign > 0 ? "" : " for them"})`);
    }
  }
  parts.push(`weights learned from ${model.games.toLocaleString("en-US")} past games, each fitted only on the games before it`);
  return { stats: r1(stats), parts };
}

/**
 * All inputs are the card's own data. `minutes` is { home, away, rate }:
 * each team's minutes missing (from the research's minutesMissing) and the
 * points each minute costs. `model` is the research's fitted weights (see
 * fittedStats). Returns null when there is no line or not
 * enough form data to say anything.
 */
export function lineCheck({ game, odds, homeForm, awayForm, homeRest, awayRest, homeInjuryItems, awayInjuryItems, homeStats, awayStats, unlistedAbsences = [], minutes = null, model = null }) {
  const spread = /^([A-Z]{2,4})\s*-([\d.]+)$/.exec(odds?.details ?? "");
  if (!spread) return null;

  const homeAbbr = game.home.abbreviation;
  const awayAbbr = game.away.abbreviation;

  // Market margin, home perspective.
  const marketHome = spread[1] === homeAbbr ? Number(spread[2]) : -Number(spread[2]);

  // The fitted model when the research has weights and both teams' stats
  // are known; otherwise the fixed-weight formula below.
  const fitted = fittedStats({ model, homeAbbr, awayAbbr, homeForm, awayForm, homeStats, awayStats, homeRest, awayRest, minutes });
  const parts = fitted ? fitted.parts : [];
  let stats = fitted ? fitted.stats : null;
  if (!fitted) {
    // Stats margin, home perspective, built from named components. Prefer
    // possession-adjusted last-10 net ratings; fall back to season scoring
    // margins when analytics are unavailable.
    let base;
    if (homeStats && awayStats) {
      const pace = (homeStats.pace + awayStats.pace) / 2;
      base = ((homeStats.net - awayStats.net) * pace) / 100;
      parts.push(
        `last-10 net ratings (${homeAbbr} ${fmtSigned(homeStats.net)}, ${awayAbbr} ${fmtSigned(awayStats.net)} per 100, at ~${Math.round(pace)} possessions)`,
      );
    } else {
      const homeNet = net(homeForm);
      const awayNet = net(awayForm);
      if (homeNet === null || awayNet === null) return null;
      base = homeNet - awayNet;
      parts.push(
        `season scoring margins (${homeAbbr} ${fmtSigned(homeNet)} per game, ${awayAbbr} ${fmtSigned(awayNet)})`,
      );
    }
    stats = base + HOME_COURT;
    parts.push(`home court for ${homeAbbr} (+${HOME_COURT})`);
    if (homeRest?.backToBack && !awayRest?.backToBack) {
      stats -= B2B_PENALTY;
      parts.push(`${homeAbbr}'s back-to-back (-${B2B_PENALTY})`);
    } else if (awayRest?.backToBack && !homeRest?.backToBack) {
      stats += B2B_PENALTY;
      parts.push(`${awayAbbr}'s back-to-back (-${B2B_PENALTY} for them)`);
    }

    const byMinutes = Boolean(minutes?.home && minutes?.away && minutes.rate > 0);
    if (byMinutes) {
      // Each team's cost, rounded once so the parts add up to what is shown.
      for (const [side, abbr, sign] of [["home", homeAbbr, -1], ["away", awayAbbr, 1]]) {
        const m = minutes[side];
        const cost = Math.round(minutes.rate * m.missing * 10) / 10;
        if (cost < 0.1) continue;
        stats += sign * cost;
        parts.push(
          `${abbr} missing ${Math.round(m.missing)} minutes a game of its last-10 rotation (-${cost}${sign > 0 ? " for them" : ""})`,
        );
      }
    }
    const homeFresh = byMinutes ? [] : freshKeyAbsences(homeInjuryItems ?? []);
    const awayFresh = byMinutes ? [] : freshKeyAbsences(awayInjuryItems ?? []);
    if (homeFresh.length > 0) {
      const adj = Math.min(MAX_ABSENCE_ADJ, homeFresh.length * FRESH_KEY_ABSENCE);
      stats -= adj;
      parts.push(
        `${homeAbbr} newly without ${homeFresh.map((i) => i.athlete).join(", ")} (-${adj})`,
      );
    }
    if (awayFresh.length > 0) {
      const adj = Math.min(MAX_ABSENCE_ADJ, awayFresh.length * FRESH_KEY_ABSENCE);
      stats += adj;
      parts.push(
        `${awayAbbr} newly without ${awayFresh.map((i) => i.athlete).join(", ")} (-${adj} for them)`,
      );
    }
  }

  const gap = stats - marketHome;
  const absGap = Math.abs(gap);
  const statsPhrase = marginPhrase(homeAbbr, awayAbbr, stats);
  const marketPhrase = marginPhrase(homeAbbr, awayAbbr, marketHome);

  let verdict;
  let meaning;
  if (absGap < 3) {
    verdict = "The line is in line with the stats.";
    meaning = "No obvious edge either way from the numbers alone.";
  } else {
    const leanTeam = gap > 0 ? homeAbbr : awayAbbr;
    const strength = absGap >= 6 ? "strongly" : "mildly";
    verdict = `The stats ${strength} disagree with the line: they lean ${leanTeam} against this number, by about ${Math.round(absGap)} points.`;
    meaning =
      "A gap like this usually means the market is pricing something the season numbers cannot see, such as tonight's lineup news or sharper injury detail. Decide which you believe before siding with the stats.";
  }

  const sentences = [
    `Market: ${marketPhrase}. Stats: ${statsPhrase}.`,
    `The stats number comes from ${parts.join(", ")}.`,
    verdict,
    meaning,
  ];

  const gtd = [...questionableKeys(homeInjuryItems ?? []), ...questionableKeys(awayInjuryItems ?? [])];
  const uncertain = [
    ...gtd.map((i) => `${i.athlete} (${i.status})`),
    ...unlistedAbsences.map((name) => `${name} (missed recent games, no injury listed)`),
  ];
  if (uncertain.length > 0) {
    sentences.push(`Unpriced uncertainty: ${uncertain.join(", ")}.`);
  }

  // The pieces, for a card that lays them out instead of listing them.
  // Margins are from the home team's side.
  return {
    items: sentences,
    statsHome: stats,
    marketHome,
    market: marketPhrase,
    stats: statsPhrase,
    verdict,
    meaning,
    parts,
    uncertain,
  };
}
