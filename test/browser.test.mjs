// Real-browser checks: the pick flow, accessibility (WCAG 2.2 A and AA via
// axe-core) in light and dark schemes, and reflow at 320px.
//
// First run on a new computer: npx playwright install chromium

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";
import pw from "playwright";
import Database from "better-sqlite3";
import { makeSandbox, startServer, slatePaths, findOpenGame, request, postForm, ROOT } from "./harness.mjs";

const require = createRequire(import.meta.url);
const AXE = require.resolve("axe-core/axe.min.js");
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
// A slate page for a date long gone, left over as if from an earlier run.
const OLD_SLATE = "20000101";

let sandbox;
let server;
let browser;

before(async () => {
  try {
    browser = await pw.chromium.launch({ executablePath: process.env.EDGEBOARD_CHROMIUM_PATH || undefined });
  } catch (e) {
    throw new Error(
      `Could not start the test browser. On a new computer, run this once:\n\n  npx playwright install chromium\n\n(${e.message.split("\n")[0]})`,
    );
  }
  sandbox = await makeSandbox();
  await fs.mkdir(path.join(sandbox.out, "slate", OLD_SLATE), { recursive: true });
  await fs.writeFile(path.join(sandbox.out, "slate", OLD_SLATE, "index.html"), "<p>Old data</p>");
  server = await startServer(sandbox);
});

after(async () => {
  await browser?.close();
  await server?.stop();
  await sandbox?.cleanup();
});

/** Pages to check: every slate day, plus Review and Insights. */
async function pages() {
  return [...(await slatePaths(server)), "/review/", "/insights/"];
}

test("a pick is saved in place, updated, and changes since it are flagged", async (t) => {
  const game = await findOpenGame(server);
  if (!game) return t.skip("no games open for picks on the current slates");
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const securityErrors = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) securityErrors.push(m.text());
  });

  await page.goto(server.base + game.path, { waitUntil: "networkidle" });
  const form = page.locator(`form.predict-form:has(input[name=gameId][value="${game.gameId}"])`);
  // No confidence is chosen for you, and there is no margin field.
  assert.equal(await form.locator("select[name=confidence]").inputValue(), "", "no default confidence");
  assert.equal(await form.locator("input[name=predictedMargin]").count(), 0, "no margin field");
  await form.locator("input[value=home]").check();
  await form.locator("textarea").fill("Test: home team has the rest edge");
  // The browser itself refuses to submit without a confidence.
  await form.locator("button[type=submit]").click();
  assert.equal(new URL(page.url()).hash, "", "not submitted without a confidence");
  await form.locator("select[name=confidence]").selectOption("4");
  await form.locator("button[type=submit]").click();
  await page.waitForLoadState("networkidle");

  const url = new URL(page.url());
  assert.equal(url.pathname, game.path, "stays on the slate");
  assert.equal(url.hash, `#pick-${game.gameId}`, "returns to the game's card");
  const pick = page.locator(`#pick-${game.gameId}`);
  assert.match(await pick.locator("p").first().textContent(), /^Your pick: [^0-9]+ because Test: home team has the rest edge\.$/);
  const details = page.locator(`#game-${game.gameId} details.game-details`);
  assert.equal(await details.evaluate((d) => d.open), false, "details start collapsed");

  // Update through the form inside the disclosure, opened by keyboard.
  await details.locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  const update = details.locator('form[action="/predict/update"]');
  await update.locator("input[value=away]").check();
  assert.equal(await update.locator("select[name=confidence]").inputValue(), "4", "the update form keeps your confidence");
  await update.locator("textarea").fill("Test update: road team is healthier");
  await update.locator("button[type=submit]").click();
  await page.waitForLoadState("networkidle");
  assert.match(await pick.locator("p").first().textContent(), /because Test update: road team is healthier\.$/);

  // Simulate the line moving after the pick, then refresh.
  const db = new Database(path.join(sandbox.data, "edgeboard.db"));
  const row = db.prepare("SELECT id, snapshot_json FROM predictions WHERE game_id = ?").get(game.gameId);
  const snap = JSON.parse(row.snapshot_json);
  if (snap.odds) snap.odds.details = "XYZ -1.5";
  else snap.odds = { details: "XYZ -1.5" };
  db.prepare("UPDATE predictions SET snapshot_json = ? WHERE id = ?").run(JSON.stringify(snap), row.id);
  db.close();
  await page.locator("footer button").click();
  await page.waitForLoadState("networkidle");
  await page.goto(server.base + game.path, { waitUntil: "networkidle" });
  const summary = await page.locator(`#game-${game.gameId} details.game-details > summary`).textContent();
  assert.match(summary, /View game details \(\d+ changes? since your pick\)/);

  assert.deepEqual(securityErrors, [], "the browser safety rules must not break the page");
  await page.close();
});

test("finished games: one heading with both scores, the winner bold and named in words", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let checked = 0;
  for (const p of await slatePaths(server)) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    const headings = await page.locator("h2.final-score").evaluateAll((els) =>
      els.map((h) => ({
        text: h.textContent,
        visible: h.innerText,
        bold: [...h.querySelectorAll("strong")].map((s) => ({
          text: s.textContent,
          weight: getComputedStyle(s).fontWeight,
          color: getComputedStyle(s).color,
          size: parseFloat(getComputedStyle(s).fontSize),
        })),
        weight: getComputedStyle(h).fontWeight,
        next: h.nextElementSibling?.textContent ?? "",
      })),
    );
    for (const h of headings) {
      checked++;
      const m = /^(.+) (\d+) at (.+) (\d+)$/.exec(h.text.replace(" (winner)", ""));
      assert.ok(m, `heading reads "Team score at Team score": ${h.text}`);
      const [away, home] = [Number(m[2]), Number(m[4])];
      const winner = away > home ? `${m[1]} ${away}` : `${m[3]} ${home}`;
      assert.equal(h.bold.length, 1, `exactly one side is bold: ${h.text}`);
      assert.equal(h.bold[0].text, `${winner} (winner)`, "the bold side is the higher score and says so in words");
      assert.equal(h.weight, "400", "the rest of the heading is regular weight");
      assert.equal(h.bold[0].weight, "700", "the winner is bold");
      assert.equal(h.bold[0].color, "rgb(234, 88, 12)", "the winner is orange");
      // The orange passes only as large text (3:1): bold at 18.66px or more.
      assert.ok(h.bold[0].size >= 18.67, `the winner is large text (${h.bold[0].size}px)`);
      assert.doesNotMatch(h.next, /^Final —/, "the score is not repeated on a second line");
    }
  }
  await page.close();
  if (checked === 0) t.skip("no finished games on the current slates");
});

test("finished games you picked: a check for a correct pick, an X for a wrong one", async (t) => {
  // Finished games, and which side won, read from the pages themselves.
  const finals = [];
  for (const p of await slatePaths(server)) {
    const { body } = await request(server, p);
    for (const m of body.matchAll(/<h2 id="game-(\d+)-heading" class="final-score">(.*?)<\/h2>/g)) {
      finals.push({ gameId: m[1], ymd: p.match(/\d{8}/)[0], path: p, homeWon: m[2].indexOf("<strong>") > m[2].indexOf(" at ") });
    }
  }
  if (finals.length < 2) return t.skip("fewer than two finished games on the current slates");
  const [right, wrong] = finals;
  const db = new Database(path.join(sandbox.data, "edgeboard.db"));
  const insert = db.prepare(`INSERT INTO predictions (game_id, game_date_et, game_label, pick, pick_team,
    confidence, reasoning, snapshot_json, created_at_utc) VALUES (?, ?, ?, ?, 'TST', 3, 'Icon test', '{}', ?)`);
  const etDate = (ymd) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}`;
  const side = (homeWon, correct) => (homeWon === correct ? "home" : "away");
  insert.run(right.gameId, etDate(right.ymd), "Icon test right", side(right.homeWon, true), new Date().toISOString());
  insert.run(wrong.gameId, etDate(wrong.ymd), "Icon test wrong", side(wrong.homeWon, false), new Date().toISOString());
  db.close();
  assert.equal((await postForm(server, "/refresh", {})).status, 303);

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pickLine = async (g) => {
    await page.goto(server.base + g.path, { waitUntil: "networkidle" });
    return page.locator(`#pick-${g.gameId} p`).first().evaluate((p) => ({
      text: p.textContent.replace(/\s+/g, " ").trim(),
      icons: [...p.querySelectorAll(".result-icon")].map((i) => i.className),
      hidden: [...p.querySelectorAll(".result-icon svg")].every((s) => s.getAttribute("aria-hidden") === "true"),
    }));
  };
  const r = await pickLine(right);
  assert.match(r.text, /^Your pick: Correct, /, "screen readers hear the result");
  assert.deepEqual(r.icons, ["result-icon correct"], "a check mark, and only one");
  assert.ok(r.hidden, "the drawing itself is hidden from screen readers");
  const w = await pickLine(wrong);
  assert.match(w.text, /^Your pick: Incorrect, /);
  assert.deepEqual(w.icons, ["result-icon incorrect"], "an X, and only one");

  // The Review page shows the same marks next to each graded pick.
  await page.goto(server.base + "/review/", { waitUntil: "networkidle" });
  const reviewIcon = (label) =>
    page.locator(`article:has(h2:text-is("${label}, ${label === "Icon test right" ? etDate(right.ymd) : etDate(wrong.ymd)}"))`).locator("p", { hasText: "Pick:" }).locator(".result-icon").getAttribute("class");
  assert.equal(await reviewIcon("Icon test right"), "result-icon correct");
  assert.equal(await reviewIcon("Icon test wrong"), "result-icon incorrect");
  await page.close();
});

// Contrast between two computed colors ("rgb(r, g, b)"), per WCAG.
function contrast(a, b) {
  const lum = (c) => {
    const [r, g, bl] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map((v) => {
      const x = Number(v) / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

test("confidence chart: named by its visible summary, numbers in a table, 3:1 marks in both schemes", async (t) => {
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
    await page.goto(server.base + "/review/", { waitUntil: "networkidle" });
    const svg = page.locator("svg.confidence-chart");
    if (!(await svg.count())) {
      await page.close();
      return t.skip("no graded picks in this copy");
    }
    assert.equal(await svg.getAttribute("role"), "img");
    const caption = page.locator(`#${await svg.getAttribute("aria-labelledby")}`);
    assert.match(await caption.textContent(), /^Confidence chart: /, "the visible summary names the chart");
    assert.ok(await caption.isVisible());
    assert.equal(await svg.locator(":scope > g").getAttribute("aria-hidden"), "true", "inner marks stay out of the way");
    assert.equal(await svg.evaluate((el) => el.tabIndex), -1, "not a keyboard stop");
    const rows = page.locator("figure:has(svg.confidence-chart) + details.chart-data table tbody tr");
    assert.equal(await rows.count(), 5, "every level is in the table");
    const colors = await page.evaluate(() => {
      const card = getComputedStyle(document.querySelector("section.track")).backgroundColor;
      const bar = document.querySelector(".chart-bar");
      return {
        card,
        bar: bar ? getComputedStyle(bar).fill : null,
        line: getComputedStyle(document.querySelector(".chart-promise")).stroke,
      };
    });
    if (colors.bar) assert.ok(contrast(colors.bar, colors.card) >= 3, `${scheme}: bars ${contrast(colors.bar, colors.card).toFixed(2)}:1`);
    assert.ok(contrast(colors.line, colors.card) >= 3, `${scheme}: line ${contrast(colors.line, colors.card).toFixed(2)}:1`);
    await page.close();
  }
  // Windows High Contrast: the marks switch to system colors and stay visible.
  const forced = await browser.newPage({ forcedColors: "active" });
  await forced.goto(server.base + "/review/", { waitUntil: "networkidle" });
  const fill = await forced.locator(".chart-bar").first().evaluate((el) => getComputedStyle(el).fill).catch(() => null);
  if (fill) assert.notEqual(fill, "none");
  await forced.close();
});

/**
 * One chart's accessibility: an image named by its visible summary (which
 * starts with the chart's name), marks hidden from screen readers, not a
 * keyboard stop, followed by a "Show the numbers" table with `rows` rows.
 */
async function checkChart(page, svgSelector, name, rows) {
  const svg = page.locator(svgSelector);
  assert.equal(await svg.count(), 1, `${name}: one chart`);
  assert.equal(await svg.getAttribute("role"), "img");
  const caption = page.locator(`#${await svg.getAttribute("aria-labelledby")}`);
  assert.equal(await caption.evaluate((el) => el.tagName), "FIGCAPTION");
  assert.ok((await caption.textContent()).startsWith(`${name}: `), `${name}: the visible summary names the chart`);
  assert.ok(await caption.isVisible());
  assert.equal(await svg.locator(":scope > g").getAttribute("aria-hidden"), "true");
  assert.equal(await svg.evaluate((el) => el.tabIndex), -1, "not a keyboard stop");
  // The first "Show the numbers" after the chart (notes may sit between).
  const details = page.locator(`figure:has(${svgSelector}) ~ details.chart-data`).first();
  assert.equal((await details.locator("summary").textContent()).trim(), "Show the numbers");
  assert.equal(await details.locator("table tbody tr").count(), rows, `${name}: every row is in the table`);
}

/**
 * Every piece of text in a chart sits fully inside its drawing, so nothing
 * is clipped at the edges (the learning curve's end labels once were).
 */
async function checkTextInside(page, svgSelector) {
  const outside = await page.locator(svgSelector).evaluate((svg) => {
    const [, , w, h] = svg.getAttribute("viewBox").split(" ").map(Number);
    return [...svg.querySelectorAll("text")]
      .map((t) => ({ text: t.textContent, b: t.getBBox() }))
      .filter(({ b }) => b.x < -0.5 || b.y < -0.5 || b.x + b.width > w + 0.5 || b.y + b.height > h + 0.5)
      .map(({ text, b }) => `"${text}" at ${b.x.toFixed(0)},${b.y.toFixed(0)} size ${b.width.toFixed(0)}x${b.height.toFixed(0)} in ${w}x${h}`);
  });
  assert.deepEqual(outside, [], `${svgSelector}: text outside the drawing`);
}

/** Each listed mark's color against the card it sits on, at 3:1 or better. */
async function checkMarks(page, cardSelector, marks, scheme) {
  const colors = await page.evaluate(
    ({ cardSelector, marks }) => {
      const card = getComputedStyle(document.querySelector(cardSelector)).backgroundColor;
      return marks.map(([sel, prop]) => {
        const el = document.querySelector(sel);
        return { sel, card, color: el ? getComputedStyle(el)[prop] : null };
      });
    },
    { cardSelector, marks },
  );
  for (const c of colors) {
    assert.ok(c.color, `${c.sel} is drawn`);
    assert.ok(contrast(c.color, c.card) >= 3, `${scheme}: ${c.sel} ${contrast(c.color, c.card).toFixed(2)}:1`);
  }
}

test("insights charts: upset signals, stats backing the underdog, and calibration, each named and readable", async (t) => {
  if (!sandbox.hasHistory) return t.skip("no lineup history on this computer to copy");
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
    await page.goto(server.base + "/insights/", { waitUntil: "networkidle" });
    await checkChart(page, "svg.forest-chart", "Upset signals chart", await page.locator("svg.forest-chart circle.chart-dot").count());
    await checkChart(page, "svg.stack-chart", "Stats backing the underdog chart", 5);
    await checkChart(page, "svg.calibration-chart", "Calibration chart", 3);
    await checkMarks(page, "section[aria-labelledby=upsets-heading]", [
      [".forest-chart .chart-dot", "fill"],
      [".forest-chart .chart-range", "stroke"],
      [".forest-chart .chart-reference", "stroke"],
      [".stack-chart .chart-usual", "stroke"],
    ], scheme);
    await checkMarks(page, "section[aria-labelledby=calibration-heading]", [
      [".calibration-chart .chart-dot", "fill"],
      [".calibration-chart .chart-reference", "stroke"],
    ], scheme);
    await page.close();
  }
  const forced = await browser.newPage({ forcedColors: "active" });
  await forced.goto(server.base + "/insights/", { waitUntil: "networkidle" });
  for (const sel of [".forest-chart .chart-dot", ".stack-chart .chart-dot", ".calibration-chart .chart-dot"]) {
    assert.notEqual(await forced.locator(sel).first().evaluate((el) => getComputedStyle(el).fill), "none", `${sel} stays visible in forced colors`);
  }
  await forced.close();
});

test("learning curve: picks graded from real finished games draw a named, readable curve", async () => {
  // A copy of its own: picks on finished games from March 10, 2026, which
  // EdgeBoard grades from ESPN when it starts. Works with or without history.
  const own = await makeSandbox({ withHistory: false });
  const seed = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const { getScoreboard } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "lib", "espn.mjs")).href)});
    const { importPrediction } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "lib", "db.mjs")).href)});
    const games = [];
    for (const date of ["20260310", "20260311", "20260312"]) {
      const day = await getScoreboard(date);
      games.push(...(day.games ?? day).filter((g) => g.statusState === "post").map((g) => ({ ...g, et: date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6) })));
    }
    games.forEach((g, i) => {
      const snap = {
        game: { home: { abbreviation: g.home.abbreviation }, away: { abbreviation: g.away.abbreviation } },
        homeForm: { avgPointsFor: 114, avgPointsAgainst: 110 }, awayForm: { avgPointsFor: 111, avgPointsAgainst: 112 },
        homeStats10: { net: 3, pace: 100 }, awayStats10: { net: -1, pace: 100 }, homeRest: {}, awayRest: {},
      };
      importPrediction({
        uid: "learn-" + g.id, gameId: g.id, gameDateEt: g.et, gameLabel: g.away.abbreviation + " at " + g.home.abbreviation,
        pick: i % 3 ? "home" : "away", pickTeam: i % 3 ? g.home.abbreviation : g.away.abbreviation, predictedMargin: null,
        confidence: 3, reasoning: "Test pick.", lineAtPrediction: g.home.abbreviation + " -3.5", snapshotJson: JSON.stringify(snap),
        createdAtUtc: g.et + "T12:" + String(i).padStart(2, "0") + ":00Z", updatedAtUtc: g.et + "T12:00:00Z", retroTags: null, retroNotes: null, retroAtUtc: null,
      });
    });
    console.log(games.length);
  `], { env: { ...process.env, EDGEBOARD_DATA_DIR: own.data }, encoding: "utf8" });
  const seeded = Number(seed.stdout.trim().split("\n").at(-1));
  assert.ok(seeded >= 15, `at least 15 finished games to pick (got ${seeded}; ${seed.stderr.slice(0, 300)})`);
  const ownServer = await startServer(own);
  try {
    for (const scheme of ["light", "dark"]) {
      const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
      await page.goto(ownServer.base + "/review/", { waitUntil: "networkidle" });
      // The wide drawing on a desktop, the narrow one hidden.
      assert.ok(await page.locator("svg.learning-wide").isVisible());
      assert.ok(!(await page.locator("svg.learning-narrow").isVisible()), "only one drawing is shown");
      await checkChart(page, "svg.learning-wide", "Learning curve", seeded);
      assert.match(await page.locator("#learning-chart-summary").textContent(), new RegExp(`^Learning curve: on the ${seeded} games where you, the market, and the stats all had a pick`));
      assert.match(await page.locator("#t-compare").textContent(), new RegExp(`on the same ${seeded} games$`), "the table counts the same games as the chart");
      await checkTextInside(page, "svg.learning-wide");
      const labels = await page.locator("svg.learning-wide text.chart-value").allTextContents();
      assert.deepEqual(labels.map((l) => l.split(" ")[0]).sort(), ["Market", "Stats", "You"], "each line is labelled in words");
      await checkMarks(page, "section.track", [
        [".chart-line-you", "stroke"],
        [".chart-line-market", "stroke"],
        [".chart-line-stats", "stroke"],
        [".confidence-chart .chart-range-on-bar", "stroke"],
      ], scheme);
      // The three lines differ in shape, not only color.
      const dashes = await page.evaluate(() => [".chart-line-you", ".chart-line-market", ".chart-line-stats"].map((c) => getComputedStyle(document.querySelector(c)).strokeDasharray));
      assert.equal(new Set(dashes).size, 3, `solid, dashed, and dotted (${dashes.join(" | ")})`);
      await page.close();
      // The whole Review page with the curve on it, details open, through axe.
      const context = await browser.newContext({ bypassCSP: true, colorScheme: scheme, viewport: { width: 1280, height: 900 } });
      const axePage = await context.newPage();
      await axePage.goto(ownServer.base + "/review/", { waitUntil: "networkidle" });
      await axePage.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      await axePage.addScriptTag({ path: AXE });
      const result = await axePage.evaluate((tags) => axe.run(document, { runOnly: { type: "tag", values: tags } }), WCAG_TAGS);
      await context.close();
      assert.deepEqual(result.violations.map((v) => `${v.id}: ${v.help}`), [], `${scheme}: no WCAG 2.2 A or AA violations with the curve on the page`);
      // And no sideways scrolling at 320px.
      const narrow = await browser.newPage({ colorScheme: scheme, viewport: { width: 320, height: 640 } });
      await narrow.goto(ownServer.base + "/review/", { waitUntil: "networkidle" });
      assert.ok((await narrow.evaluate(() => document.documentElement.scrollWidth)) <= 320, `${scheme}: no sideways scroll at 320px`);
      assert.ok(await narrow.locator("svg.learning-narrow").isVisible(), "the narrow drawing on a phone");
      assert.ok(!(await narrow.locator("svg.learning-wide").isVisible()));
      await checkTextInside(narrow, "svg.learning-narrow");
      await narrow.close();
    }
  } finally {
    await ownServer.stop();
    await own.cleanup();
  }
});

test("insights: the upset study shows, and every table is labelled", async (t) => {
  // Skip only when this test copy has no lineup history at all. With
  // history present, a "still downloading" page means the study broke.
  if (!sandbox.hasHistory) return t.skip("no lineup history on this computer to copy");
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(server.base + "/insights/", { waitUntil: "networkidle" });
  const headings = await page.locator("h2").allTextContents();
  assert.deepEqual(headings, [
    "What flags an upset?",
    "Is 40% really 40%?",
    "Anatomy of an upset",
    "Watch list: ideas still being tested",
    "Does the Line check's verdict beat the spread?",
    "How much do injuries cost?",
    "Do hot and cold streaks matter?",
    "Does cohesion help?",
    "How often each signal picked the winner",
  ]);
  const tables = await page.locator("table").evaluateAll((ts) =>
    ts.map((t) => ({
      caption: t.querySelector("caption")?.textContent.trim() ?? "",
      rows: t.querySelectorAll("tbody tr").length,
      rowHeaders: t.querySelectorAll('tbody th[scope="row"]').length,
    })),
  );
  assert.ok(tables.length >= 6, `${tables.length} tables`);
  for (const tb of tables) {
    assert.ok(tb.caption, "every table has a caption");
    assert.ok(tb.rows > 0, `"${tb.caption}" has rows`);
    assert.equal(tb.rowHeaders, tb.rows, `"${tb.caption}" labels every row`);
  }
  // The market is reported, never crowned.
  assert.doesNotMatch(await page.locator("#upsets-heading").locator("..").textContent(), /best (single )?predictor/i);
  await page.close();
});

test("Line check: flags by side open from the keyboard, and any Upset Alert says why", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let checked = 0;
  for (const p of await slatePaths(server)) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    for (const lc of await page.locator("section.linecheck").all()) {
      checked++;
      const sides = await lc.locator("h4").allTextContents();
      assert.equal(sides.length, 2, "one column per team");
      for (const h of sides) assert.match(h, /^Favors [A-Z]+ \((away|home)(, underdog)?\): \d+ of 13 stats$/);
      assert.match(await lc.locator(".lc-margins").textContent(), /Market.+Stats/s);
      // Weak flags come after their label, never mixed in.
      for (const col of await lc.locator(".lc-sides > div").all()) {
        const order = await col.evaluate((el) =>
          [...el.querySelectorAll(".flags-weak-label, details.flag")].map((n) => (n.matches(".flags-weak-label") ? "label" : n.matches(".weak") ? "weak" : "strong")),
        );
        const firstWeak = order.indexOf("weak");
        if (firstWeak >= 0) assert.equal(order[firstWeak - 1] === "label" || order.slice(0, firstWeak).includes("label"), true, "a Weak: label leads the weak flags");
        assert.ok(!order.slice(order.indexOf("label") + 1).includes("strong") || order.indexOf("label") < 0, "no strong flag after the Weak: label");
      }
      // The card that holds this Line check folds its stat tables and shows no total.
      const card = lc.locator("xpath=ancestor::article[1]");
      // Upset Potential: a number and a matching word, with its reasons.
      // It is fitted on lineup history, so a copy without history shows none.
      const up = card.locator("section.upset-potential");
      if (sandbox.hasHistory) {
        assert.equal(await up.count(), 1, "every card with a spread shows Upset Potential");
        const m = /^Upset Potential: [A-Z]+ (\d+)%, (High|Moderate|Low)/.exec((await up.locator(".up-stat").textContent()).trim());
        assert.ok(m, "a number and a word");
        const pctShown = Number(m[1]);
        assert.equal(m[2], pctShown >= 40 ? "High" : pctShown >= 25 ? "Moderate" : "Low", "the word matches the number shown");
        assert.ok((await up.locator("details li").count()) >= 5, "the reasons are listed");
      } else {
        assert.equal(await up.count(), 0, "no Upset Potential without history to fit it on");
      }
      assert.equal(await card.locator("details.full-stats table").count() >= 1, true, "the tables sit inside Full stats");
      assert.equal(await card.locator("table").count(), await card.locator("details.full-stats table").count(), "no table outside Full stats");
      assert.doesNotMatch(await card.locator(".fact-list").first().textContent(), /Total/, "no total on a pregame card");
      const alert = lc.locator("details.upset-alert");
      if (await alert.count()) {
        assert.match(await alert.locator("summary").textContent(), /^Upset Alert: [A-Z]+$/);
        assert.ok((await alert.locator("li").count()) >= 1, "the alert gives its reasons");
      }
    }
  }
  if (checked === 0) {
    await page.close();
    return t.skip("no Line checks on the current slates");
  }
  // One flag, by keyboard only.
  const flag = page.locator("section.linecheck details.flag").first();
  if (!(await flag.count())) {
    for (const p of await slatePaths(server)) {
      await page.goto(server.base + p, { waitUntil: "networkidle" });
      if (await page.locator("section.linecheck details.flag").count()) break;
    }
  }
  const first = page.locator("section.linecheck details.flag").first();
  await first.locator("summary").focus();
  await page.keyboard.press("Enter");
  assert.equal(await first.evaluate((d) => d.open), true, "Enter opens a flag");
  assert.ok((await first.locator("p").textContent()).length > 10, "with the numbers behind it");
  await page.close();
});

test("trends: pregame Full stats show each team's trend in words, only with lineup history", async (t) => {
  const page = await browser.newPage();
  let rows = 0;
  const label = "Trend: points per game, last 10 vs season";
  for (const p of await slatePaths(server)) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    for (const tr of await page.locator(`details.full-stats tr:has(th:text-is("${label}"))`).all()) {
      rows++;
      for (const raw of await tr.locator("td").allTextContents()) {
        const cell = raw.trim();
        if (cell === "–") continue;
        const m = /^([+-]?\d+\.\d) last 10, ([+-]?\d+\.\d) season: (?:(up|down) (\d+\.\d)|steady)$/.exec(cell);
        assert.ok(m, `the trend reads plainly: "${cell}"`);
        const gap = Number(m[1]) - Number(m[2]);
        if (!m[3]) assert.ok(Math.abs(gap) < 1.15, `"steady" only within about a point: "${cell}"`);
        else {
          assert.equal(m[3], gap > 0 ? "up" : "down", `the word matches the numbers: "${cell}"`);
          assert.ok(Math.abs(Math.abs(gap) - Number(m[4])) < 0.15, `the size matches the numbers: "${cell}"`);
        }
      }
    }
  }
  await page.close();
  if (!sandbox.hasHistory) return assert.equal(rows, 0, "no trend row without lineup history");
  if (rows === 0) return t.skip("no pregame cards on the current slates");
});

test("slate pages for dates outside the window are removed after a build", async () => {
  const paths = await slatePaths(server);
  assert.ok(paths.length > 0);
  for (const p of paths) {
    await assert.doesNotReject(fs.access(path.join(sandbox.out, p, "index.html")), `${p} was built`);
  }
  await assert.rejects(fs.access(path.join(sandbox.out, "slate", OLD_SLATE)), "the old slate folder is gone");
});

for (const scheme of ["light", "dark"]) {
  test(`accessibility: no WCAG 2.2 A or AA violations (${scheme})`, async () => {
    // The page forbids scripts, so the checker needs that rule set aside.
    const context = await browser.newContext({ bypassCSP: true, colorScheme: scheme, viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const problems = [];
    for (const p of await pages()) {
      await page.goto(server.base + p, { waitUntil: "networkidle" });
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      await page.addScriptTag({ path: AXE });
      const result = await page.evaluate((tags) => axe.run(document, { runOnly: { type: "tag", values: tags } }), WCAG_TAGS);
      for (const v of result.violations) {
        problems.push(`${p}: ${v.id} (${v.nodes.length}) ${v.help}\n    e.g. ${v.nodes[0]?.target?.join(" ")}`);
      }
    }
    await context.close();
    assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
  });
}

test("narrow screens: research tables scroll in a named box the keyboard can reach", async (t) => {
  if (!sandbox.hasHistory) return t.skip("no lineup history on this computer to copy");
  const context = await browser.newContext({ bypassCSP: true, viewport: { width: 320, height: 640 } });
  const page = await context.newPage();
  await page.goto(server.base + "/insights/", { waitUntil: "networkidle" });
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
  const boxes = await page.locator(".table-scroll").evaluateAll((els) =>
    els.map((el) => ({
      scrolls: el.scrollWidth > el.clientWidth,
      role: el.getAttribute("role"),
      tabindex: el.getAttribute("tabindex"),
      named: document.getElementById(el.getAttribute("aria-labelledby"))?.tagName,
    })),
  );
  assert.ok(boxes.length >= 6);
  for (const b of boxes) {
    assert.deepEqual(b, { scrolls: true, role: "region", tabindex: "0", named: "CAPTION" });
  }
  await page.addScriptTag({ path: AXE });
  const result = await page.evaluate((tags) => axe.run(document, { runOnly: { type: "tag", values: tags } }), WCAG_TAGS);
  assert.deepEqual(result.violations.map((v) => `${v.id}: ${v.help}`), []);
  await context.close();
});

test("reflow: no sideways scrolling at 320px (WCAG 1.4.10)", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  const overflowing = [];
  for (const p of await pages()) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
    const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (scroll > client) overflowing.push(`${p}: ${scroll}px wide in a ${client}px window`);
  }
  await page.close();
  assert.deepEqual(overflowing, []);
});
