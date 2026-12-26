// Parts of a page are optional: when one fails, the rest is still shown.
// This names what was left out and why, so a bug never just looks like
// missing data.

// Said once per run, not on every refresh.
const said = new Set();

/** Trouble reaching ESPN is normal, and the page's own notice covers it. */
const isDownload = (e) =>
  ["TimeoutError", "AbortError"].includes(e?.name) ||
  /^(fetch failed|Bad response for |ESPN )/.test(e?.message ?? "");

/** Report that `part` was left out because of `e`. */
export function leftOut(part, e) {
  const debug = process.env.EDGEBOARD_DEBUG === "1";
  if (isDownload(e) && !debug) return;
  const reason = String(e?.message ?? e).split("\n")[0].slice(0, 160);
  const line = `Left out of ${part}: ${reason}.`;
  if (said.has(line)) return;
  said.add(line);
  console.error(`${line} Everything else still works.${debug ? "" : " (Set EDGEBOARD_DEBUG=1 for technical details.)"}`);
  if (debug) console.error(e);
}

/** For `.catch(orNull("..."))`: report the problem and carry on with null. */
export const orNull = (part) => (e) => {
  leftOut(part, e);
  return null;
};
