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
  // The full form sits in the card's last disclosure, opened by keyboard.
  await page.locator(`#game-${game.gameId} details:has(form.predict-form) > summary`).focus();
  await page.keyboard.press("Enter");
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
  assert.match(await pick.locator(".your-pick").textContent(), /^Your pick: [^0-9]+$/);
  assert.match(await pick.locator(".confidence-check").textContent(), /^Confidence 4\./);
  assert.match(await page.locator(`#game-${game.gameId} .my-reasoning`).textContent(), /^Test: home team has the rest edge /, "your reasoning sits with the form that changes it");
  const details = page.locator(`#game-${game.gameId} details.game-details`);
  assert.equal(await details.locator(":scope > summary").textContent(), "Change your pick");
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
  assert.match(await page.locator(`#game-${game.gameId} .my-reasoning`).textContent(), /^Test update: road team is healthier /);

  // Simulate news after the pick, then refresh: the line moving (which
  // counts only once a line is posted) and a player who has since left the
  // injury report (which counts at any time of day).
  const db = new Database(path.join(sandbox.data, "edgeboard.db"));
  const row = db.prepare("SELECT id, snapshot_json FROM predictions WHERE game_id = ?").get(game.gameId);
  const snap = JSON.parse(row.snapshot_json);
  if (snap.odds) snap.odds.details = "XYZ -1.5";
  else snap.odds = { details: "XYZ -1.5" };
  snap.homeInjuries = [...(snap.homeInjuries ?? []), { athlete: "Test Player", athleteId: "999999999", status: "Out" }];
  db.prepare("UPDATE predictions SET snapshot_json = ? WHERE id = ?").run(JSON.stringify(snap), row.id);
  db.close();
  await page.locator("footer button").click();
  await page.waitForLoadState("networkidle");
  await page.goto(server.base + game.path, { waitUntil: "networkidle" });
  const summary = await page.locator(`#pick-${game.gameId} details.changes > summary`).textContent();
  assert.match(summary, /^\d+ changes? since your pick$/);

  assert.deepEqual(securityErrors, [], "the browser safety rules must not break the page");
  await page.close();
});

test("quick picks: confidence by arrow keys with a visible focus ring, then one team button saves the pick", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let form = null;
  for (const p of await slatePaths(server)) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    if (await page.locator("form.decide").count()) {
      form = page.locator("form.decide").first();
      break;
    }
  }
  if (!form) {
    await page.close();
    return t.skip("no games open for picks on the current slates");
  }
  const gameId = await form.locator("input[name=gameId]").inputValue();
  // The two team buttons look the same: neither is styled as the one to press.
  const looks = await form.locator(".pair button").evaluateAll((bs) => bs.map((b) => { const c = getComputedStyle(b); return [c.backgroundColor, c.borderColor, c.color, b.getBoundingClientRect().width].join(); }));
  assert.equal(looks.length, 2);
  assert.equal(looks[0], looks[1], "both team buttons have the same colors and width");
  assert.match(await form.locator(".pick-away").textContent(), /^Pick [A-Z]+/, "each names its team");
  // With a posted line, the confidence check sits above the five buttons.
  const check = form.locator(".confidence-check");
  if (/^[A-Z]+ by /.test(await page.locator(`#game-${gameId} .win-source`).textContent())) {
    assert.match(await check.textContent(), /^Confidence check: [A-Z]+ fits a [1-5], [A-Z]+ fits a [1-5]\.$/);
    assert.ok((await check.boundingBox()).y < (await form.locator(".seg").boundingBox()).y, "read before choosing");
  } else assert.equal(await check.count(), 0, "no check without a line");
  // Without a confidence, the browser refuses to send it.
  await form.locator(".pick-away").click();
  assert.equal(new URL(page.url()).hash, "", "not sent without a confidence");
  // Arrow keys move through the five, and the focused one shows a ring.
  const radios = form.locator(".seg input");
  assert.equal(await radios.count(), 5);
  await radios.first().focus();
  await page.keyboard.press("Space");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  assert.equal(await form.locator(".seg input:checked").inputValue(), "4");
  const ring = await form.locator(".seg label:has(input:checked)").evaluate((l) => { const c = getComputedStyle(l); return [c.outlineStyle, parseFloat(c.outlineWidth)]; });
  assert.deepEqual(ring, ["solid", 3], "the focused segment shows a 3px ring");
  const fill = await form.locator(".seg label:has(input:checked)").evaluate((l) => [getComputedStyle(l).backgroundColor, getComputedStyle(l.nextElementSibling ?? l.previousElementSibling).backgroundColor]);
  assert.notEqual(fill[0], fill[1], "the chosen segment is filled");
  await form.locator(".pick-home").click();
  await page.waitForLoadState("networkidle");
  assert.equal(new URL(page.url()).hash, `#pick-${gameId}`, "returns to the card");
  const pick = page.locator(`#pick-${gameId}`);
  assert.match(await pick.locator(".your-pick").textContent(), /^Your pick: .+$/);
  assert.match(await pick.locator(".confidence-check").textContent(), /^Confidence 4\./);
  assert.match(await page.locator(`#game-${gameId} .my-reasoning`).textContent(), /^Quick pick: /);
  await page.close();
});

test("the board: a named table at every width, its groups, and the bulk pick of favorites", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let found = null;
  for (const p of await slatePaths(server)) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    if (await page.locator("#glance").count()) {
      found = p;
      break;
    }
  }
  if (!found) {
    await page.close();
    return t.skip("no slate with games still to play");
  }
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const table = page.getByRole("table", { name: "Tonight at a glance" });
    assert.equal(await table.count(), 1, `a table named by its heading at ${width}px`);
    assert.equal(await table.getByRole("columnheader").count(), 7, `seven column headers at ${width}px`);
    const rows = await table.locator("tbody tr:not(.glance-group)").count();
    assert.equal(await table.getByRole("rowheader").count(), rows + (await table.locator(".glance-group").count()), "each game row is headed by its game");
  }
  // Chromium keeps table semantics when CSS restacks the rows, but Safari
  // drops them, so the markup must name every part's role itself.
  const missing = await page.locator("table.glance").evaluate((t) => {
    const want = [["table", "table"], ["thead, tbody", "rowgroup"], ["tr", "row"], ["thead th", "columnheader"], ["tbody th", "rowheader"], ["td", "cell"]];
    const bad = [];
    for (const [sel, role] of want) for (const e of t.matches(sel) ? [t] : t.querySelectorAll(sel)) if (e.getAttribute("role") !== role) bad.push(`${sel} without role=${role}`);
    return [...new Set(bad)];
  });
  assert.deepEqual(missing, [], "explicit table roles on every part");
  await page.setViewportSize({ width: 1280, height: 900 });
  const groups = await page.locator(".glance-group th").allTextContents();
  for (const g of groups) assert.match(g, /^(Worth a closer look|The rest|Started or finished) \(\d+\)$/);
  const boxes = page.locator('#glance input[type=checkbox][name=game]');
  const n = await boxes.count();
  if (!n) {
    await page.close();
    return t.skip("no game in The rest with a posted favorite");
  }
  for (let i = 0; i < n; i++) assert.equal(await boxes.nth(i).isChecked(), true, "boxes start checked");
  for (let i = 1; i < n; i++) await boxes.nth(i).uncheck();
  const id = await boxes.first().getAttribute("value");
  const label = (await boxes.first().locator("xpath=..").textContent()).trim();
  await page.locator(".batch .seg label").nth(1).click();
  await page.locator(".batch button[type=submit]").click();
  await page.waitForLoadState("networkidle");
  if (new URL(page.url()).hash === "#glance") {
    const cell = page.locator(`#glance tr:has(a[href="#game-${id}"]) td`).last();
    assert.match(await cell.textContent(), new RegExp(`${label.replace("Pick ", "")}, saved`), "the board shows the saved favorite");
    const note = page.locator("#saved-note");
    assert.equal(await note.textContent(), `Saved: 1 pick with confidence 2: ${label.replace("Pick ", "")}.`);
    assert.equal(await page.locator("#glance").getAttribute("aria-describedby"), "saved-note", "read with the board, where focus lands");
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await note.count(), 0, "shown once");
  } else {
    assert.match(await page.locator("main").textContent(), /picks? saved|skipped|picked/i, "a page lists what was saved and skipped");
  }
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
    // "rgb(r, g, b)" uses 0 to 255. "color(srgb r g b)", which color-mix()
    // produces, uses 0 to 1.
    const scale = /^color\(srgb/.test(c) ? 1 : 255;
    const [r, g, bl] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map((v) => {
      const x = Number(v) / scale;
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
    await checkLegend(page, "svg.confidence-chart", "Confidence chart");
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
/**
 * The legend under a chart: visible, inside the figure, after the drawing;
 * what the chart shows, then a named list with one hidden symbol and one
 * worded meaning per mark, in the chart's own colors.
 */
async function checkLegend(page, svgSelector, name) {
  const got = await page.locator(`figure:has(${svgSelector})`).evaluate((fig) => {
    const legend = fig.querySelector(".chart-legend");
    if (!legend) return null;
    const ul = legend.querySelector("ul");
    const drawings = [...fig.querySelectorAll('svg[role="img"]')];
    const paint = (el) => { const c = getComputedStyle(el); return [c.fill, c.stroke, c.strokeDasharray].join(); };
    return {
      shown: legend.getBoundingClientRect().height > 0,
      after: drawings.every((d) => d.compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING),
      about: legend.querySelector("p").textContent,
      role: ul.getAttribute("role"),
      named: document.getElementById(ul.getAttribute("aria-labelledby"))?.textContent,
      items: [...ul.children].map((li) => {
        const svg = li.querySelector("svg.legend-symbol");
        return {
          hidden: svg?.getAttribute("aria-hidden"),
          text: li.textContent.trim(),
          mismatched: [...(svg?.children ?? [])]
            .filter((m) => {
              const real = drawings.map((d) => d.querySelector(`.${m.getAttribute("class")}`)).find(Boolean);
              return !real || paint(real) !== paint(m);
            })
            .map((m) => m.getAttribute("class")),
          marks: svg?.children.length ?? 0,
        };
      }),
    };
  });
  assert.ok(got, `${name}: has a legend`);
  assert.ok(got.shown && got.after, `${name}: the legend shows below the chart`);
  assert.match(got.about, /^What this chart shows: \S/);
  assert.equal(got.role, "list");
  assert.equal(got.named, "How to read it:");
  assert.ok(got.items.length >= 3, `${name}: explains each mark`);
  for (const i of got.items) {
    assert.equal(i.hidden, "true", `${name}: the symbol is hidden, the words are not`);
    assert.match(i.text, /^[A-Z][a-z ]+: \S/, `${name}: names the mark in words`);
    assert.ok(i.marks > 0, `${name}: "${i.text.slice(0, 30)}" draws a symbol`);
    assert.deepEqual(i.mismatched, [], `${name}: symbols look like the chart's marks`);
  }
}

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
  await checkLegend(page, svgSelector, name);
  // The first "Show the numbers" after the chart (notes may sit between).
  const details = page.locator(`figure:has(${svgSelector}) ~ details.chart-data, figure:has(${svgSelector}) ~ .disclosures > details.chart-data`).first();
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

test("insights: the findings need no legend, and the squares match their number", async (t) => {
  if (!sandbox.hasHistory) return t.skip("no lineup history on this computer to copy");
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
    await page.goto(server.base + "/insights/", { waitUntil: "networkidle" });
    assert.equal(await page.locator(".chart-legend").count(), 0, "nothing on this page needs a legend");
    // Every signal in the table is in exactly one group, and each group's
    // count is the number of signals listed under it.
    const groups = await page.locator("#upsets .verdict").evaluateAll((els) =>
      els.map((g) => ({ count: Number(g.querySelector(".verdict-count").textContent), rows: g.querySelectorAll("li").length })),
    );
    for (const g of groups) assert.equal(g.count, g.rows);
    assert.equal(groups.reduce((n, g) => n + g.rows, 0), await page.locator("#upsets .chart-data tbody tr").count());
    const sides = await page.locator(".hundreds > div").evaluateAll((els) =>
      els.map((d) => ({ hidden: d.querySelector("svg").getAttribute("aria-hidden"), filled: d.querySelectorAll(".square-won").length, all: d.querySelectorAll("rect").length, said: Number(d.querySelector(".hundred-count").textContent) })),
    );
    assert.equal(sides.length, 2);
    for (const s of sides) {
      assert.equal(s.hidden, "true", "the number is the text, the squares are its picture");
      assert.equal(s.all, 100);
      assert.equal(s.filled, s.said);
    }
    assert.equal(await page.locator("#calibration .said li").count(), 3);
    assert.equal(await page.locator("#watch .combos > li").count(), 2);
    for (const id of ["upsets", "alert", "calibration"]) {
      assert.ok((await page.locator(`#${id} .chart-data tbody tr`).count()) >= 3, `${id}: the full table is still there`);
    }
    await checkMarks(page, "#alert", [[".square-won", "fill"], [".square-lost", "stroke"]], scheme);
    await page.close();
  }
  const forced = await browser.newPage({ forcedColors: "active" });
  await forced.goto(server.base + "/insights/", { waitUntil: "networkidle" });
  const paint = (sel) => forced.locator(sel).first().evaluate((el) => [getComputedStyle(el).fill, getComputedStyle(el).stroke]);
  const [won, lost] = [await paint(".square-won"), await paint(".square-lost")];
  assert.notEqual(won[0], "none");
  assert.equal(lost[0], "none", "filled or hollow tells them apart without color");
  assert.notEqual(lost[1], "none");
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
      await checkLegend(page, "svg.confidence-chart", "Confidence chart");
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
      // WCAG text spacing (1.4.12): no chart label is lost, at either width.
      for (const width of [320, 1280]) {
        const spaced = await browser.newContext({ bypassCSP: true, colorScheme: scheme, viewport: { width, height: 900 } });
        const sp = await spaced.newPage();
        await sp.goto(ownServer.base + "/review/", { waitUntil: "networkidle" });
        await sp.addStyleTag({ content: "*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}" });
        const lost = await sp.evaluate(() => {
          const out = [];
          if (document.documentElement.scrollWidth > document.documentElement.clientWidth) out.push("page scrolls sideways");
          for (const svg of document.querySelectorAll("svg.learning-chart, svg.confidence-chart")) {
            const box = svg.getBoundingClientRect();
            if (!box.width) continue;
            const clips = getComputedStyle(svg).overflow !== "visible";
            for (const t of svg.querySelectorAll("text")) {
              const b = t.getBoundingClientRect();
              if ((clips && (b.left < box.left || b.right > box.right)) || b.left < 0 || b.right > document.documentElement.clientWidth) out.push(`"${t.textContent}" lost`);
            }
          }
          return out;
        });
        await spaced.close();
        assert.deepEqual(lost, [], `${scheme} at ${width}px with WCAG text spacing`);
      }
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
    "How often the underdog wins",
    "Short answers",
    "What flags an upset?",
    "Does the Upset Alert work?",
    "Anatomy of an upset",
    "Is 40% really 40%?",
    "Does the Line check's verdict beat the spread?",
    "Watch list: ideas still being tested",
    "How much do injuries cost?",
    "Do hot and cold streaks matter?",
    "Does cohesion help?",
    "How often each signal picked the winner",
  ]);
  // Every card has a short answer at the top of the page, in the same
  // order, saying what the card itself says.
  const answers = await page.locator(".answers li").evaluateAll((els) =>
    els.map((li) => {
      const card = document.querySelector(li.querySelector("a").getAttribute("href"));
      return { link: li.querySelector("a").textContent, text: li.querySelector("span").textContent, heading: card?.querySelector("h2").textContent, answer: card?.querySelector(".answer").textContent };
    }),
  );
  assert.deepEqual(answers.map((a) => a.link), headings.slice(2));
  for (const a of answers) {
    assert.equal(a.heading, a.link, "the link goes to its card");
    assert.equal(a.text, a.answer, `${a.link}: the same answer in both places`);
    assert.ok(a.text.length > 2 && !/undefined|NaN|null/.test(a.text), a.text);
  }
  // The page once said about 4,000 words before anything was opened.
  const words = await page.evaluate(() => {
    const face = document.querySelector("main").cloneNode(true);
    face.querySelectorAll("details > :not(summary), svg").forEach((e) => e.remove());
    return face.innerHTML.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
  });
  assert.ok(words <= 1300, `${words} words up front, over 1,300`);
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
    // On pregame cards the Line check sits in the "Why the stats lean" disclosure.
    await page.evaluate(() => document.querySelectorAll("details.lean").forEach((d) => (d.open = true)));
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
  const why = first.locator("xpath=ancestor::details[contains(@class, 'lean')]");
  if ((await why.count()) && !(await why.evaluate((d) => d.open))) {
    await why.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
  }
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

test("reflow: no sideways scrolling at 320px, or at 200% zoom (WCAG 1.4.10, 1.4.4)", async () => {
  const overflowing = [];
  // 640px is a 1280px window at 200% zoom.
  for (const width of [320, 640]) {
  const page = await browser.newPage({ viewport: { width, height: 640 } });
  for (const p of await pages()) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
    const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (scroll > client) overflowing.push(`${p}: ${scroll}px wide in a ${client}px window`);
  }
  await page.close();
  }
  assert.deepEqual(overflowing, []);
});

// Shared by the checks below, injected into each page: colors, contrast,
// the background behind an element, and a short description.
const PAGE_HELPERS = `
  window.__rgb = (c) => { const n = (c.match(/[\\d.]+/g) || []).map(Number); return /^color\\(srgb/.test(c) ? n.map((v, i) => (i < 3 ? v * 255 : v)) : n; };
  window.__lum = (c) => { const [r, g, b] = __rgb(c).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  window.__ratio = (a, b) => { const [x, y] = [__lum(a), __lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  window.__bg = (el) => { for (let e = el; e; e = e.parentElement) { const a = __rgb(getComputedStyle(e).backgroundColor); if (a.length && (a.length < 4 || a[3] > 0.5)) return getComputedStyle(e).backgroundColor; } return getComputedStyle(document.body).backgroundColor; };
  window.__desc = (el) => el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\\s+/).join(".") : "") + ' "' + (el.textContent || el.value || "").trim().replace(/\\s+/g, " ").slice(0, 40) + '"';
  // Screen-reader-only: inside a box clipped to 1px or less, like the
  // board's column headers on narrow screens.
  window.__srOnly = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); if (r.width <= 1 && r.height <= 1 && (cs.overflow === "hidden" || cs.clipPath !== "none")) return true; } return false; };
  // Shown: a control whose every enclosing disclosure is open, except that
  // a disclosure's own summary shows while the disclosure is closed.
  window.__shown = (e) => {
    for (let d = e.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) {
      const ownSummary = e.tagName === "SUMMARY" && e.parentElement === d;
      if (!d.open && !ownSummary) return false;
    }
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  window.__controls = () => [...document.querySelectorAll("a[href], button, summary, input:not([type=hidden]), select, textarea, [tabindex='0']")].filter(__shown);
`;

test("text spacing: WCAG spacing loses no content on any page (1.4.12)", async () => {
  const problems = [];
  for (const width of [320, 1280]) {
    // The pages forbid inline styles, so the spacing override needs that rule set aside.
    const context = await browser.newContext({ bypassCSP: true, viewport: { width, height: 900 } });
    const page = await context.newPage();
    await page.addInitScript(PAGE_HELPERS);
    for (const p of await pages()) {
      await page.goto(server.base + p, { waitUntil: "networkidle" });
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      await page.addStyleTag({ content: "*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}" });
      const found = await page.evaluate(() => {
        const out = [];
        if (document.documentElement.scrollWidth > document.documentElement.clientWidth) out.push(`scrolls sideways (${document.documentElement.scrollWidth}px)`);
        for (const e of document.querySelectorAll("body *")) {
          if (e.closest(".visually-hidden, .skip-link") || __srOnly(e)) continue;
          const cs = getComputedStyle(e);
          if (!/hidden|clip/.test(cs.overflowX + cs.overflowY)) continue;
          if ((e.scrollWidth > e.clientWidth + 1 && !e.matches(".table-scroll")) || e.scrollHeight > e.clientHeight + 1) out.push(`cut off: ${__desc(e)}`);
        }
        // Chart text: never clipped by its drawing, and never off the screen.
        for (const svg of document.querySelectorAll("svg[viewBox]")) {
          const box = svg.getBoundingClientRect();
          if (!box.width) continue;
          const clips = getComputedStyle(svg).overflow !== "visible";
          for (const t of svg.querySelectorAll("text")) {
            const b = t.getBoundingClientRect();
            if ((clips && (b.left < box.left - 0.5 || b.right > box.right + 0.5)) || b.left < 0 || b.right > document.documentElement.clientWidth) out.push(`chart text lost: "${t.textContent}"`);
          }
        }
        return out;
      });
      for (const f of found) problems.push(`${p} at ${width}px: ${f}`);
    }
    await context.close();
  }
  assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
});

test("target size: every control is 24 by 24px or has the spacing to match (2.5.8)", async () => {
  const problems = [];
  for (const width of [320, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.addInitScript(PAGE_HELPERS);
    for (const p of await pages()) {
     // As first seen (disclosures closed), then with every disclosure open.
     for (const opened of [false, true]) {
      await page.goto(server.base + p, { waitUntil: "networkidle" });
      if (opened) await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      const small = await page.evaluate(() => {
        const all = __controls();
        return all
          .filter((e) => {
            const r = e.getBoundingClientRect();
            if (r.width >= 24 && r.height >= 24) return false;
            // Inline links in a sentence are exempt.
            if (e.tagName === "A" && getComputedStyle(e).display === "inline" && /\S/.test((e.parentElement?.textContent || "").replace(e.textContent, ""))) return false;
            // Spacing: a 24px circle on the target's center touches no other
            // target, and no other undersized target's circle.
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            return all.some((o) => {
              if (o === e || o.contains(e) || e.contains(o)) return false;
              const b = o.getBoundingClientRect();
              if (Math.hypot(Math.max(b.left - cx, 0, cx - b.right), Math.max(b.top - cy, 0, cy - b.bottom)) < 12) return true;
              const small = b.width < 24 || b.height < 24;
              return small && Math.hypot(b.left + b.width / 2 - cx, b.top + b.height / 2 - cy) < 24;
            });
          })
          .map((e) => { const r = e.getBoundingClientRect(); return `${__desc(e)} ${r.width.toFixed(0)}x${r.height.toFixed(0)}`; });
      });
      for (const f of small) problems.push(`${p} at ${width}px${opened ? ", details open" : ""}: ${f}`);
     }
    }
    await page.close();
  }
  assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
});

test("keyboard: Tab reaches every control, with a visible, contrasting, uncovered focus ring (2.1.1, 2.4.7, 2.4.11, 1.4.11)", async () => {
  const problems = [];
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
    await page.addInitScript(PAGE_HELPERS);
    for (const p of await pages()) {
      await page.goto(server.base + p, { waitUntil: "networkidle" });
      const expected = await page.evaluate(() => {
        const list = __controls();
        list.forEach((e, i) => e.setAttribute("data-tab-check", String(i)));
        // A radio group (same name, same form) is one Tab stop.
        const groups = new Map();
        return list.filter((e) => {
          if (e.type !== "radio") return true;
          const names = groups.get(e.form) ?? new Set();
          groups.set(e.form, names);
          if (names.has(e.name)) return false;
          names.add(e.name);
          return true;
        }).length;
      });
      const reached = new Set();
      for (let i = 0; i < expected + 3; i++) {
        await page.keyboard.press("Tab");
        const f = await page.evaluate(() => {
          const e = document.activeElement;
          if (!e || e === document.body) return null;
          e.scrollIntoView({ block: "center" });
          const cs = getComputedStyle(e);
          const r = e.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          const ring = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2;
          return {
            id: e.getAttribute("data-tab-check"),
            d: __desc(e),
            ring,
            contrast: ring ? __ratio(cs.outlineColor, __bg(e.parentElement)) : 0,
            covered: !(top === e || e.contains(top) || top?.contains(e)),
          };
        });
        if (!f) continue;
        if (f.id !== null) reached.add(f.id);
        if (!f.ring) problems.push(`${p} (${scheme}): no visible focus ring on ${f.d}`);
        else if (f.contrast < 3) problems.push(`${p} (${scheme}): focus ring on ${f.d} at ${f.contrast.toFixed(2)}:1`);
        if (f.covered) problems.push(`${p} (${scheme}): focused ${f.d} is covered`);
      }
      if (reached.size < expected) problems.push(`${p} (${scheme}): Tab reached ${reached.size} of ${expected} controls`);
    }
    await page.close();
  }
  assert.deepEqual([...new Set(problems)], [], `\n${[...new Set(problems)].join("\n")}`);
});

test("error pages: the same header, navigation, and skip link as every page, and no axe violations", async () => {
  // The stylesheet exists once the first build has finished.
  await request(server, "/review/");
  const responses = [await request(server, "/no-such-page"), await postForm(server, "/predict", { gameId: "1", slateDate: "20260101", pick: "home", reasoning: "" })];
  assert.deepEqual(responses.map((r) => r.status), [404, 400]);
  for (const scheme of ["light", "dark"]) {
    const context = await browser.newContext({ bypassCSP: true, colorScheme: scheme, viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    for (const r of responses) {
      await page.route(server.base + "/error-check", (route) => route.fulfill({ body: r.body, contentType: "text/html" }));
      await page.goto(server.base + "/error-check", { waitUntil: "networkidle" });
      assert.equal(await page.locator("a.skip-link[href='#main']").count(), 1);
      assert.equal(await page.locator("main#main h1").count(), 1);
      assert.deepEqual(await page.locator("nav[aria-label=Primary] a").allTextContents(), ["Slate", "Review", "Insights"]);
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.className), "skip-link", "the skip link is the first Tab stop");
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 320);
      await page.addScriptTag({ path: AXE });
      const result = await page.evaluate((tags) => axe.run(document, { runOnly: { type: "tag", values: tags } }), WCAG_TAGS);
      assert.deepEqual(result.violations.map((v) => v.id), [], `${scheme}: ${r.status} page`);
      await page.unroute(server.base + "/error-check");
    }
    await context.close();
  }
});

test("chart text contrast: every word in every chart at 4.5:1 or better, both schemes (1.4.3)", async () => {
  const problems = [];
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
    await page.addInitScript(PAGE_HELPERS);
    for (const p of await pages()) {
      await page.goto(server.base + p, { waitUntil: "networkidle" });
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      const low = await page.evaluate(() =>
        [...document.querySelectorAll("svg text")]
          .filter((t) => t.getBoundingClientRect().width > 0)
          .map((t) => ({ t: t.textContent, r: __ratio(getComputedStyle(t).fill, __bg(t.closest("svg"))) }))
          .filter((x) => x.r < 4.5)
          .map((x) => `"${x.t}" at ${x.r.toFixed(2)}:1`),
      );
      for (const l of low) problems.push(`${p} (${scheme}): ${l}`);
    }
    await page.close();
  }
  assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
});

test("hover: every button's text stays at 4.5:1 in both schemes, which axe does not check (1.4.3)", async () => {
  const problems = [];
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
    await page.addInitScript(PAGE_HELPERS);
    for (const p of await pages()) {
      await page.goto(server.base + p, { waitUntil: "networkidle" });
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      const seen = new Set();
      for (const button of await page.locator("button").all()) {
        const kind = await button.evaluate((b) => b.className + (b.closest("form")?.className ?? ""));
        if (seen.has(kind)) continue;
        seen.add(kind);
        await button.hover();
        const [ratio, name] = await button.evaluate((b) => [__ratio(getComputedStyle(b).color, __bg(b)), __desc(b)]);
        if (ratio < 4.5) problems.push(`${p} ${scheme}: ${name} ${ratio.toFixed(2)}:1`);
      }
      assert.ok(seen.size > 0, `${p} has a button to check`);
    }
    await page.close();
  }
  assert.deepEqual(problems, []);
});

test("slate structure: forms named by their game, no skipped headings, required said up front, the chosen number survives forced colors", async (t) => {
  const page = await browser.newPage({ forcedColors: "active", viewport: { width: 1280, height: 900 } });
  let checked = 0;
  for (const p of await slatePaths(server)) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    const got = await page.evaluate(() => ({
      names: [...document.querySelectorAll("form.decide")].map((f) => f.getAttribute("aria-labelledby").split(" ").map((id) => document.getElementById(id)?.textContent.trim()).join(" ")),
      levels: [...document.querySelectorAll("main :is(h1,h2,h3,h4)")].map((h) => Number(h.tagName[1])),
      legends: [...document.querySelectorAll("fieldset legend")].map((l) => l.textContent),
    }));
    for (const n of got.names) assert.match(n, /^Your call .+ at .+/, "each pick form is named by its game");
    assert.equal(new Set(got.names).size, got.names.length, "no two pick forms share a name");
    got.levels.forEach((l, i) => assert.ok(i === 0 || l <= got.levels[i - 1] + 1, `${p}: heading ${i} skips a level`));
    for (const l of got.legends) assert.match(l, /\(required\)/, "says it is required before you submit");
    const first = page.locator(".seg input").first();
    if (!(await first.count())) continue;
    checked++;
    await first.check();
    assert.equal(await page.locator(".seg label").first().evaluate((l) => getComputedStyle(l).forcedColorAdjust), "none");
  }
  await page.close();
  if (!checked) return t.skip("no open games to check the confidence buttons on");
});

test("slate cards stay short, and set their numbers in the app's own font", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const outside = [];
  page.on("request", (r) => {
    if (!r.url().startsWith(server.base)) outside.push(r.url());
  });
  let cards = 0;
  for (const p of await slatePaths(server)) {
    await page.goto(server.base + p, { waitUntil: "networkidle" });
    // What a card says before anything is opened. The refresh cut a full
    // card from about 250 words to 140, and this keeps it there.
    const counts = await page.locator(".card-pre").evaluateAll((els) =>
      els.map((c) => {
        const face = c.cloneNode(true);
        face.querySelectorAll(".disclosures, details > :not(summary), svg").forEach((e) => e.remove());
        return { id: c.id, words: face.innerHTML.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length };
      }),
    );
    for (const c of counts) assert.ok(c.words <= 150, `${p} ${c.id}: ${c.words} words, over 150`);
    if (!counts.length) continue;
    cards += counts.length;
    const font = await page.evaluate(async () => {
      await document.fonts.ready;
      return { loaded: [...document.fonts].some((f) => f.status === "loaded"), score: getComputedStyle(document.querySelector(".score")).fontFamily, name: getComputedStyle(document.querySelector(".brand a")).fontFamily };
    });
    assert.ok(font.loaded, "the font loads under the Content-Security-Policy");
    assert.match(font.score, /Sofia Sans Extra Condensed/);
    assert.doesNotMatch(font.name, /Sofia/, "the name in the header is never restyled");
  }
  await page.close();
  assert.deepEqual(outside, [], "nothing is fetched from outside the app");
  if (!cards) return t.skip("no pregame cards on the current slates");
});
