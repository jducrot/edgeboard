// Line movement: how far the spread moved from when it opened to now. A
// move is the market's own reaction to news, such as an injury report or
// heavy betting on one side. Shown on the card only when it is large.

import { MAX_LINE_MOVE } from "./history.mjs";

// Half of all spreads move a point or more, so a 1-point move says little.
// About a third move 2 or more.
export const MOVE_BAR = 2;

/** "CLE -4.5", "DAL -2", or "even", from the home team's expected margin. */
function spreadText(homeLine, home, away) {
  if (homeLine === 0) return "even";
  return homeLine > 0 ? `${home} -${homeLine}` : `${away} -${Math.abs(homeLine)}`;
}

/**
 * One sentence about a large move, or null. `odds` is getOdds() output:
 * the away team's opening and current point spreads, which are the home
 * team's expected margin. Implausible moves (data errors) are ignored.
 */
export function lineMove(odds, game) {
  const open = odds?.openAwaySpread;
  const now = odds?.currentAwaySpread;
  if (!Number.isFinite(open) || !Number.isFinite(now)) return null;
  const move = now - open;
  if (Math.abs(move) < MOVE_BAR || Math.abs(move) > MAX_LINE_MOVE) return null;
  const home = game.home.abbreviation;
  const away = game.away.abbreviation;
  const toward = move > 0 ? home : away;
  const pts = Math.abs(move);
  return `Spread moved from ${spreadText(open, home, away)} to ${spreadText(now, home, away)} since it opened: ${pts} ${pts === 1 ? "point" : "points"} toward ${toward}.`;
}
