// The slate's answer-first view: the numbers each card leads with, the
// bottom-line sentence, what backs each side for a quick pick, and the
// "Tonight at a glance" board. Pure functions, so every rule is tested.
//
// Margins are from the home team's side: positive means the home team is
// favored by that many points.

import { MOVE_BAR } from "./linemove.mjs";
import { STEADY_WITHIN } from "./trends.mjs";

export const SPREAD_RE = /^([A-Z]{2,4})\s*-([\d.]+)$/;
// The stats and the market this many points apart is worth a closer look.
export const GAP_BAR = 3;
// A spread this small is close to a coin flip.
export const CLOSE_SPREAD = 3.5;
// The favorite missing this many more minutes a game than the underdog.
export const MINUTES_BAR = 15;

/** The market's margin for the home team from "DET -6.5", or null. */
export function homeSpread(details, game) {
  const m = SPREAD_RE.exec(details ?? "");
  if (!m) return null;
  if (m[1] === game.home.abbreviation) return Number(m[2]);
  if (m[1] === game.away.abbreviation) return -Number(m[2]);
  return null;
}

/** "home" or "away" for the market's favorite, or null (no line, or even). */
export function favoriteSide(details, game) {
  const h = homeSpread(details, game);
  return h ? (h > 0 ? "home" : "away") : null;
}

/** American moneyline -> implied probability (0..1), before devigging. */
export function impliedProb(ml) {
  if (ml === null || ml === undefined || !Number.isFinite(ml)) return null;
  return ml < 0 ? -ml / (-ml + 100) : 100 / (ml + 100);
}

/** Each team's chance to win from the moneylines, cut removed: { away, home } in whole percents. */
export function winChance(odds) {
  const a = impliedProb(odds?.awayMoneyline);
  const h = impliedProb(odds?.homeMoneyline);
  if (a === null || h === null || a + h <= 0) return null;
  const away = Math.round((100 * a) / (a + h));
  return { away, home: 100 - away };
}

const half = (n) => Math.round(Math.abs(n) * 2) / 2;
const other = (side) => (side === "home" ? "away" : "home");
const sideOf = (homeMargin) => (homeMargin > 0 ? "home" : homeMargin < 0 ? "away" : null);

/** "MIN by 15", or "a toss-up". */
export function marginText(homeMargin, abbr) {
  const m = half(homeMargin);
  if (m < 0.5) return "a toss-up";
  return `${abbr[sideOf(homeMargin)]} by ${m}`;
}

/**
 * How the stats compare with the line: { big, small, short, agree }.
 * `short` is the board's version. Null without both margins.
 */
export function statsVsLine(statsHome, marketHome, abbr) {
  if (!Number.isFinite(statsHome) || !Number.isFinite(marketHome)) return null;
  const big = marginText(statsHome, abbr);
  const statsSide = half(statsHome) < 0.5 ? null : sideOf(statsHome);
  const marketSide = sideOf(marketHome);
  if (marketSide && statsSide && statsSide !== marketSide) {
    return { big, small: "picks a different winner than the market", short: `${big}, against the market`, agree: false };
  }
  const gap = Math.abs(statsHome) - Math.abs(marketHome);
  const diff = half(gap);
  if (diff < 0.5) return { big, small: "the same as the market", short: "Agree", agree: true };
  const word = gap > 0 ? "more" : "less";
  const agree = Math.abs(gap) < GAP_BAR;
  return { big, small: `${diff} ${word} than the market`, short: agree ? "Agree" : `${big}, ${diff} ${word}`, agree };
}

/**
 * What points toward the underdog tonight, in the order the sentence
 * names them: the Upset Alert, the stats, the injuries, the line move.
 */
export function underdogSignals({ marketHome, statsHome, alert, minutes, move }) {
  const fav = sideOf(marketHome ?? 0);
  if (!fav) return [];
  const dog = other(fav);
  const out = [];
  if (alert) out.push("alert");
  if (Number.isFinite(statsHome) && half(statsHome) >= 0.5 && sideOf(statsHome) === dog) out.push("stats");
  const favMin = minutes?.[fav]?.missing;
  const dogMin = minutes?.[dog]?.missing;
  if (Number.isFinite(favMin) && Number.isFinite(dogMin) && favMin - dogMin >= MINUTES_BAR) out.push("injuries");
  if (move && move.toward === dog && move.points >= MOVE_BAR) out.push("line");
  return out;
}

const SIGNAL_WORDS = { alert: "the Upset Alert", stats: "the stats", injuries: "the injuries", line: "the line move" };

function listWords(words) {
  if (words.length <= 1) return words.join("");
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  return `${words.slice(0, -1).join(", ")}, and ${words.at(-1)}`;
}

/** "about 1 time in 4", or "close to half the time" from 40% up. */
export function naturalFrequency(pct) {
  if (!Number.isFinite(pct) || pct < 1) return null;
  if (pct >= 40) return "close to half the time";
  return `about 1 time in ${Math.round(100 / pct)}`;
}

/** How strong the favorite is, from its chance to win, or from the spread without moneylines. */
export function favoriteStrength(favPct, spread) {
  if (Number.isFinite(favPct)) return favPct >= 75 ? "heavy" : favPct >= 60 ? "favorite" : favPct >= 55 ? "slight" : "coin";
  const s = Math.abs(spread ?? 0);
  return s >= 9 ? "heavy" : s >= 4.5 ? "favorite" : s >= 2 ? "slight" : "coin";
}

/**
 * The bottom line: one or two sentences built from the card's own numbers
 * by fixed rules, so it never says more than they do.
 */
export function bottomLine({ abbr, marketHome, statsHome, win, signals = [], potentialPct = null }) {
  if (!Number.isFinite(marketHome)) {
    return Number.isFinite(statsHome) ? `No line posted yet. The stats see ${marginText(statsHome, abbr)}.` : "No line posted yet.";
  }
  const fav = sideOf(marketHome);
  if (!fav) return "The market sees a toss-up.";
  const dog = other(fav);
  const F = abbr[fav];
  const D = abbr[dog];
  const strength = favoriteStrength(win?.[fav], marketHome);
  const lead = {
    heavy: `${F} is a heavy favorite`,
    favorite: `${F} is the favorite`,
    slight: `${F} is a slight favorite`,
    coin: `Close to a coin flip, with ${F} favored`,
  }[strength];
  let first;
  if (signals.length) {
    const words = signals.map((s) => SIGNAL_WORDS[s]);
    // "the stats point", "the line move points": the verb follows the noun.
    const singular = signals.length === 1 && (signals[0] === "alert" || signals[0] === "line");
    first = `${lead}, but ${listWords(words)} ${singular ? "points" : "point"} toward ${D}.`;
  } else if (Number.isFinite(statsHome)) {
    const gap = Math.abs(statsHome) - Math.abs(marketHome);
    first =
      Math.abs(gap) < GAP_BAR
        ? `${lead}, and the stats agree.`
        : gap > 0
          ? `${lead}, and the stats like ${F} even more.`
          : `${lead}, but the stats see it closer.`;
  } else {
    first = `${lead}.`;
  }
  const often = naturalFrequency(potentialPct);
  return often ? `${first} ${D} wins a game like this ${often}.` : first;
}

/**
 * What backs each side for a quick pick: the market (the favorite), the
 * stats (the side the Line check picks), the Upset Alert (the underdog it
 * names). { away: [...], home: [...] }, Upset Alert first.
 */
export function pickBasis({ marketHome, statsHome, alertSide = null }) {
  const out = { away: [], home: [] };
  if (alertSide) out[alertSide].push("alert");
  const fav = sideOf(marketHome ?? 0);
  if (fav) out[fav].push("market");
  if (Number.isFinite(statsHome) && half(statsHome) >= 0.5) out[sideOf(statsHome)].push("stats");
  return out;
}

export const BASIS = ["alert", "market", "stats"];
const BASIS_WORDS = { alert: "Upset Alert", market: "market", stats: "stats" };

/** "Market and stats", "Upset Alert and stats", or "No signal". */
export function basisText(basis) {
  const list = BASIS.filter((b) => basis?.includes(b));
  if (!list.length) return "No signal";
  const text = listWords(list.map((b) => BASIS_WORDS[b]));
  return text[0].toUpperCase() + text.slice(1);
}

/** Only known basis words, once each, in the standard order. */
export function cleanBasis(value) {
  const words = String(value ?? "").split(",").map((s) => s.trim());
  return BASIS.filter((b) => words.includes(b));
}

/** The reasoning saved with a quick pick, naming what backed it. */
export function quickReasoning(basis, { underdog = false } = {}) {
  const list = BASIS.filter((b) => basis?.includes(b));
  if (!list.length) return underdog ? "Quick pick: took the underdog with no signal behind it." : "Quick pick: no signal behind it.";
  const words = list.map((b) => ({ alert: "the Upset Alert", market: "the market", stats: "the stats" })[b]);
  return `Quick pick: went with ${listWords(words)}.`;
}

/**
 * Where a game sits on the board: "closer" (worth a closer look), "rest",
 * or "closed" (started, finished, or off). With a reason for "closer".
 */
export function boardGroup({ open, alert, alertText = null, marketHome, statsHome, abbr }) {
  if (!open) return { group: "closed", why: null };
  if (alert) return { group: "closer", why: alertText ?? "Upset Alert" };
  if (Number.isFinite(marketHome) && Number.isFinite(statsHome)) {
    const fav = sideOf(marketHome);
    const statsSide = half(statsHome) < 0.5 ? null : sideOf(statsHome);
    if (fav && statsSide && statsSide !== fav) return { group: "closer", why: `The stats pick ${abbr[statsSide]}, the market ${abbr[fav]}` };
    const gap = Math.abs(statsHome - marketHome);
    if (gap >= GAP_BAR) return { group: "closer", why: `Stats and market ${half(gap)} points apart` };
  }
  if (Number.isFinite(marketHome) && Math.abs(marketHome) <= CLOSE_SPREAD) {
    return { group: "closer", why: `Close game: ${CLOSE_SPREAD} points or less` };
  }
  return { group: "rest", why: null };
}

/** A team's trend in one word or two: "up", "down", or "steady", with the gap. */
export function trendWord(t) {
  if (!t || !Number.isFinite(t.last10) || !Number.isFinite(t.season)) return null;
  const gap = Math.round((t.last10 - t.season) * 10) / 10;
  if (Math.abs(gap) < STEADY_WITHIN) return { word: "steady", gap };
  return { word: gap > 0 ? "up" : "down", gap };
}

/**
 * The card's minutes tile. Minutes count only what players listed Out
 * played over the last 10 games, so a team can show 0 with players out
 * who have not played lately. The listed-out count says so on the tile.
 */
export function minutesTile({ abbr, minutes, listedOut }) {
  const a = minutes?.away?.missing;
  const h = minutes?.home?.missing;
  if (!Number.isFinite(a) || !Number.isFinite(h)) {
    return { label: "Recent minutes out", big: "Not available", small: "needs lineup history" };
  }
  const n = (k) => listedOut?.[k] || "none";
  return {
    label: "Recent minutes out",
    big: `${abbr.away} ${Math.round(a)} · ${abbr.home} ${Math.round(h)}`,
    small: `a game, of the last 10 · listed out: ${abbr.away} ${n("away")}, ${abbr.home} ${n("home")}`,
  };
}

/**
 * The confidence level a chance to win supports, on the same scale the
 * Review page grades you by: 50% is a 1, 75% is a 3, 100% is a 5, and
 * anything under a coin flip is a 1.
 */
export const fitLevel = (pct) => Math.min(5, Math.max(1, Math.round(1 + (pct - 50) / 12.5)));

/**
 * The confidence check: each team's usual chance at this spread, and the
 * level it fits. `usualDogPct` is how often underdogs win at this spread in
 * past games; without that history, the moneylines (`win`) stand in. Null
 * without a favorite or any chance to go on.
 */
export function confidenceCheck({ abbr, marketHome, usualDogPct = null, win = null }) {
  const fav = sideOf(marketHome ?? 0);
  if (!fav) return null;
  const dog = other(fav);
  const past = Number.isFinite(usualDogPct);
  if (!past && !win) return null;
  const dogPct = past ? Math.round(usualDogPct) : win[dog];
  const at = (pct) => ({ pct, level: fitLevel(pct) });
  const sides = { [fav]: at(100 - dogPct), [dog]: at(dogPct) };
  const lead = past ? "At this spread," : "By the moneylines,";
  const [f, d] = [sides[fav], sides[dog]];
  const line = (side) => `${lead} ${abbr[side]}'s side wins about ${sides[side].pct}% of the time, which fits a ${sides[side].level}.`;
  const text =
    f.level === d.level
      ? `${lead} ${abbr[fav]}'s side wins about ${f.pct}% of the time and ${abbr[dog]}'s ${d.pct}%. Both fit a ${f.level}.`
      : `${line(fav)} ${abbr[dog]}'s wins ${d.pct}%, which fits a ${d.level}.`;
  return { ...sides, fav, lines: { [fav]: line(fav), [dog]: line(dog) }, text };
}

/** After a pick is saved: how its confidence compares with the level that fits. */
export function confidenceVerdict(check, pick, confidence) {
  if (!check?.[pick]) return null;
  const gap = confidence - check[pick].level;
  const verdict = gap === 0 ? "Your confidence matches." : `Your ${confidence} is ${Math.abs(gap) > 1 ? "well " : ""}${gap > 0 ? "above" : "below"} that.`;
  return `${check.lines[pick]} ${verdict}`;
}
