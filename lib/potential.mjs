// Upset Potential: the underdog's chance to win, from the spread alone,
// shown on every pregame card that has a spread, with its reasons.
//
// The number is how often underdogs at this spread have won, fitted to past
// games. Tested on new games, nudging it with the stats made it less
// accurate, so the stats appear only as context. Insights checks that its
// chances come true ("Is 40% really 40%?").

import { tierOf } from "./predictors.mjs";

export { tierOf };

const r0 = (n) => Math.round(n);

/**
 * `study` is the research (predictorStudy). `spread` is the size of the
 * spread in points. `marketDogPct` is the market's own chance for the
 * underdog from the moneylines, when posted.
 */
export function upsetPotential({ study, spread, statsPickDog, backing, total, dog, fav, marketDogPct = null }) {
  if (!study?.potentialAt || !spread) return null;
  const pct = study.potentialAt(spread);
  const reasons = [
    `The spread: ${fav} by ${spread}. Underdogs at this spread have won about ${r0(pct)}% of past games. That is this number: three in four upsets come at spreads under 7 points.`,
    statsPickDog
      ? `For context: the Line check's stats pick ${dog} to win, against the market.`
      : `For context: the Line check's stats pick ${fav}, the favorite.`,
    `${backing} of the ${total} counted stats favor ${dog}.`,
    "The stats do not move this number. Tested on past games, adding them made the estimate less accurate, not more.",
  ];
  if (marketDogPct != null) {
    const gap = pct - marketDogPct;
    reasons.push(
      `The market's own estimate, from the moneylines: ${r0(marketDogPct)}%. ${
        gap >= 3 ? "EdgeBoard rates the upset chance higher than the market does." : gap <= -3 ? "EdgeBoard rates it lower than the market does." : "About the same as EdgeBoard's."
      }`,
    );
  }
  reasons.push(
    "Why this is flagged: most upsets are decided by an unusual shooting night that no stat can see coming, so this is a chance, not a call. Even High means the favorite still wins more often than not.",
  );
  // The tier follows the number shown, so "40%" never reads "Moderate".
  return { dog, pct: r0(pct), tier: tierOf(r0(pct)), market: marketDogPct == null ? null : r0(marketDogPct), reasons };
}
