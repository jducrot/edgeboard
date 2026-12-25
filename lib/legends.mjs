// The legend under each chart, in plain English: the question the chart
// answers, then what each mark in it means. Kept as data, apart from the
// templates, so tests can check that every mark a chart draws is explained.
//
// Each legend is { about, items: [{ mark, name, text }], notes }. `mark`
// names a symbol in site/_includes/chart-legend.njk, which draws it with
// the chart's own classes. `name` says in words what the symbol looks
// like, so nothing depends on seeing it.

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
