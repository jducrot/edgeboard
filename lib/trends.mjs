// A team's trend for the card: its scoring margin over the last 10 games
// against its season, with the direction in words. Context only: not one
// of the 13 counted stats, and not a flag.

// Within this many points a game, the trend reads "steady".
export const STEADY_WITHIN = 1;

const signed = (n) => {
  const r = Math.round(n * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)}`;
};

/** "+6.1 last 10, +2.0 season: up 4.1", or null without a trend. */
export function trendCell(t) {
  if (!t || !Number.isFinite(t.last10) || !Number.isFinite(t.season)) return null;
  const gap = Math.round((t.last10 - t.season) * 10) / 10;
  const word = Math.abs(gap) < STEADY_WITHIN ? "steady" : gap > 0 ? `up ${gap.toFixed(1)}` : `down ${Math.abs(gap).toFixed(1)}`;
  return `${signed(t.last10)} last 10, ${signed(t.season)} season: ${word}`;
}
