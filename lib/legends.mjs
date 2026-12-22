// The legend under each chart, in plain English: the question the chart
// answers, then what each mark in it means. Kept as data, apart from the
// templates, so tests can check that every mark a chart draws is explained.
//
// Each legend is { about, items: [{ mark, name, text }], notes }. `mark`
// names a symbol in site/_includes/chart-legend.njk, which draws it with
// the chart's own classes. `name` says in words what the symbol looks
// like, so nothing depends on seeing it.

const pct1 = (n) => `${n.toFixed(1)}%`;
const signed = (n) => `${n > 0 ? "+" : ""}${n.toFixed(1)}`;

/** Upset signals. `signals` are the research's; `chart` is forestChart(signals). */
export function forestLegend(signals, chart) {
  if (!chart) return null;
  const top = signals.filter((s) => s.games > 0 && s.diffLow != null).sort((a, b) => b.diff - a.diff)[0];
  return {
    about:
      "Each row is one stat from the game cards. The chart asks: when that stat favored the underdog, did the underdog win more often than underdogs usually do at the same point spread?",
    items: [
      {
        mark: "dot",
        name: "Filled dot",
        text: "all past games. To the right of the dashed mark, those underdogs won more often than usual. To the left, less often. The number in brackets says by how many percentage points.",
      },
      {
        mark: "range-across",
        name: "Line with end caps",
        text: "the likely range. The true answer is probably somewhere on this line. If it touches or crosses the dashed mark, the difference could be luck.",
      },
      {
        mark: "reference-up",
        name: "Dashed mark",
        text: "the usual rate, which is how often underdogs win at the same spreads, whatever the stats say.",
      },
      ...(chart.rows.some((r) => r.ring !== null)
        ? [{ mark: "ring", name: "Ring", text: "this season alone. It rests on fewer games, so it moves around more." }]
        : []),
    ],
    notes: [
      `Example: "${top.label}" is at ${signed(top.diff)}. Underdogs with that stat on their side won ${pct1(top.wonPct)} of their games, against ${pct1(top.usualPct)} usual.`,
    ],
  };
}

/** Stats backing the underdog. `total` is how many stats a card counts. */
export function stackLegend(chart, total) {
  if (!chart) return null;
  return {
    about: `Each column groups past games by how many of the card's ${total} stats favored the underdog. The chart asks: does the underdog win more often when more stats line up behind it?`,
    items: [
      { mark: "dot", name: "Filled dot", text: "how often the underdog won." },
      {
        mark: "usual",
        name: "Short bar",
        text: "how often underdogs usually win at those spreads. A dot above the bar means they did better than usual.",
      },
      {
        mark: "range-up",
        name: "Line with end caps",
        text: "the likely range. If it reaches the short bar, the difference could be luck.",
      },
    ],
    notes: ["Under each column: the share of games the underdog won, then the usual share."],
  };
}

/** Is 40% really 40%? */
export function calibrationLegend(chart) {
  if (!chart) return null;
  return {
    about:
      "This checks whether Upset Potential keeps its word. If the cards give underdogs a 40% chance, about 40 of every 100 of those underdogs should win.",
    items: [
      {
        mark: "dot",
        name: "Filled dot",
        text: "one for each word: Low, Moderate, and High. Farther right means a higher predicted chance. Higher up means the underdog won more often.",
      },
      {
        mark: "reference-diagonal",
        name: "Dashed diagonal",
        text: "a perfect match. Below it, upsets happened less often than predicted. Above it, more often.",
      },
      {
        mark: "range-up",
        name: "Line with end caps",
        text: "the likely range. If it crosses the diagonal, the miss could be luck.",
      },
      ...(chart.dots.some((d) => d.ring)
        ? [{ mark: "ring", name: "Ring", text: "this season alone. It rests on fewer games, so it moves around more." }]
        : []),
    ],
    notes: [],
  };
}

/** Your learning curve. `start` is the first pick plotted, `axisStart` the lowest percent on the scale. */
export function learningLegend(chart, start) {
  if (!chart) return null;
  return {
    about:
      "This tracks your share of correct picks as you make more of them, next to the market's favorite and the stats on the same games. Your line goes up after a right pick and down after a wrong one.",
    items: [
      { mark: "line-you", name: "Solid line", text: "you." },
      { mark: "line-market", name: "Dashed line", text: "the market's favorite." },
      { mark: "line-stats", name: "Dotted line", text: "the Line check's stats." },
      {
        mark: "band",
        name: "Shaded area",
        text: "your likely range. It narrows as you make more picks. Where another line runs inside it, the gap between you could be luck.",
      },
    ],
    notes: [
      `The chart starts at pick ${start}, because before that one pick moves the line 10 points or more.${
        chart.lo > 0 ? ` The scale starts at ${chart.lo}%, not 0, so changes look bigger than they would on a full scale.` : ""
      }`,
    ],
  };
}

/** Your confidence, against what each level promises. */
export function confidenceLegend(chart) {
  if (!chart) return null;
  return {
    about:
      "This checks whether your confidence means something. If it does, the bars climb from left to right, because the picks you felt surest about are right most often.",
    items: [
      { mark: "bar", name: "Bar", text: "how often you were right at that level." },
      {
        mark: "promise",
        name: "Dashed line",
        text: "what each level promises, from 50% (a coin flip) at 1 to 100% (a lock) at 5. A bar below it means you were too sure. Above it, not sure enough.",
      },
      {
        mark: "bar-range",
        name: "Thin line through a bar",
        text: "the likely range. It is long when you have few picks at that level.",
      },
    ],
    notes: ["Under each bar: the confidence level, how often you were right, then how many picks."],
  };
}
