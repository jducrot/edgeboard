// Security and data checks against a real running server in a sandbox.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { makeSandbox, startServer, request, postForm, slatePaths, findOpenGame } from "./harness.mjs";
import { wordmarkViolations } from "../lib/wordmark.mjs";

let sandbox;
let server;

before(async () => {
  sandbox = await makeSandbox();
  server = await startServer(sandbox);
});

after(async () => {
  await server?.stop();
  await sandbox?.cleanup();
});

test("only this computer can connect", async (t) => {
  const outward = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address);
  if (outward.length === 0) return t.skip("this machine has no network address to test from");
  for (const address of outward) {
    const refused = await new Promise((resolve) => {
      const s = net.connect({ host: address, port: server.port, timeout: 2000 });
      s.on("connect", () => {
        s.destroy();
        resolve(false);
      });
      s.on("error", () => resolve(true));
      s.on("timeout", () => {
        s.destroy();
        resolve(true);
      });
    });
    assert.ok(refused, `the app must not answer on ${address}`);
  }
});

test("requests addressed to another host are refused", async () => {
  const res = await request(server, "/review/", { headers: { host: "attacker.example" } });
  assert.equal(res.status, 403);
});

test("forms from other websites are refused; the app's own are accepted", async () => {
  const forged = [
    {},
    { origin: "https://evil.example" },
    { origin: "null" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { referer: "https://evil.example/page" },
  ];
  for (const headers of forged) {
    for (const route of ["/refresh", "/predict/quick"]) {
      const res = await postForm(server, route, { slateDate: "20261130", confidence: "3", from: "board", game: "1" }, headers);
      assert.equal(res.status, 403, `${route} should refuse ${JSON.stringify(headers)}`);
    }
  }
  const own = await postForm(server, "/refresh", {}, { "sec-fetch-site": "same-origin" });
  assert.equal(own.status, 303);
  const ownByOrigin = await postForm(server, "/refresh", {}, { origin: `http://localhost:${server.port}` });
  assert.equal(ownByOrigin.status, 303);
});

test("browser safety rules are sent with every response", async () => {
  for (const p of ["/review/", "/insights/", "/styles.css", "/fonts/sofia-sans-extra-condensed.woff2", "/export.csv", "/no-such-page/"]) {
    const { headers } = await request(server, p);
    // The whole policy, word for word: fonts and styles only from the app
    // itself, and nothing that lets a script run.
    assert.equal(
      headers["content-security-policy"],
      "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      p,
    );
    assert.match(headers["content-security-policy"] ?? "", /frame-ancestors 'none'/, p);
    assert.equal(headers["x-frame-options"], "DENY", p);
    assert.equal(headers["x-content-type-options"], "nosniff", p);
  }
});

test("pages and files that show your picks are never kept by the browser", async () => {
  const home = (await request(server, "/")).headers.location;
  for (const p of [home, "/review/", "/export.csv", "/no-such-page/"]) {
    assert.equal((await request(server, p)).headers["cache-control"], "no-store", p);
  }
});

test("a form with far too much text is refused in plain words, and the app stays up", async () => {
  const res = await postForm(server, "/retro", { predictionId: "1", notes: "x".repeat(200_000) });
  assert.equal(res.status, 413);
  assert.match(res.body, /too long, so nothing was saved/);
  assert.equal((await request(server, "/insights/")).status, 200);
});

test("a malformed address gets a clean error, not a crash", async () => {
  const res = await request(server, "/%E0%A4%A");
  assert.equal(res.status, 400);
  assert.equal((await request(server, "/insights/")).status, 200, "server still up");
});

test("text you type is shown as text, never run as code", async (t) => {
  const game = await findOpenGame(server);
  if (!game) return t.skip("no games open for picks on the current slates");
  const probe = 'Probe <script>alert(1)</script><img src=x onerror=alert(2)> "q" & done';
  const saved = await postForm(server, "/predict", {
    gameId: game.gameId,
    slateDate: game.slateDate,
    pick: "home",
    predictedMargin: "",
    confidence: "3",
    reasoning: probe,
  });
  assert.equal(saved.status, 303);
  assert.match(saved.headers.location, new RegExp(`#pick-${game.gameId}$`), "returns to the game's card");
  for (const p of [game.path, "/review/"]) {
    const { body } = await request(server, p);
    assert.ok(!body.includes("<script>alert"), `raw script tag on ${p}`);
    assert.ok(!body.includes("<img src=x"), `raw image tag on ${p}`);
    assert.ok(body.includes("Probe &lt;script&gt;alert(1)&lt;/script&gt;"), `escaped text on ${p}`);
  }
  const csv = await request(server, "/export.csv");
  assert.equal(csv.status, 200);
  assert.match(csv.headers["content-type"], /^text\/csv/);
  assert.match(csv.headers["content-disposition"], /attachment; filename="edgeboard-picks-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.ok(csv.body.includes("Probe <script>"), "the CSV keeps your exact text");
});

test("your picks are backed up when the app starts", async () => {
  const dir = path.join(sandbox.data, "backups");
  let files = [];
  for (let i = 0; i < 50 && files.length === 0; i++) {
    files = await fs.readdir(dir).catch(() => []);
    if (files.length === 0) await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(files.length, 1);
  assert.match(files[0], /^edgeboard-picks-\d{4}-\d{2}-\d{2}\.db$/);
});

test("the wordmark is exact on every page", async () => {
  for (const p of [...(await slatePaths(server)), "/review/", "/insights/"]) {
    const { body } = await request(server, p);
    assert.deepEqual(wordmarkViolations(body), [], p);
  }
});

test("only page and style files are served, never Windows device names", async () => {
  // Files that should never be handed out, placed where pages live.
  await fs.writeFile(path.join(sandbox.out, "secret.json"), '{"leak": true}');
  await fs.writeFile(path.join(sandbox.out, "nul.html"), "<p>device name</p>");
  await fs.mkdir(path.join(sandbox.out, "aux"), { recursive: true });
  await fs.writeFile(path.join(sandbox.out, "aux", "index.html"), "<p>device folder</p>");
  // A refresh picks up what is in the folder, so these get their chance.
  assert.equal((await postForm(server, "/refresh", {})).status, 303);
  for (const p of ["/secret.json", "/nul.html", "/NUL.html", "/aux/", "/CON", "/com1.css"]) {
    const res = await request(server, p);
    assert.equal(res.status, 404, `${p} must not be served`);
  }
  assert.equal((await request(server, "/styles.css")).status, 200, "the stylesheet still loads");
});

test("the Refresh button can only send you back to a page on EdgeBoard", async () => {
  const res = await request(server, "/refresh", {
    method: "POST",
    headers: {
      "sec-fetch-site": "same-origin",
      "content-type": "application/x-www-form-urlencoded",
      referer: `http://localhost:${server.port}//evil.example/`,
    },
  });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/", "a // path would leave the site");
});

test("a pick without a confidence is refused with a plain message", async (t) => {
  const game = await findOpenGame(server);
  if (!game) return t.skip("no games open for picks on the current slates");
  const res = await postForm(server, "/predict", {
    gameId: game.gameId,
    slateDate: game.slateDate,
    pick: "home",
    confidence: "",
    reasoning: "Testing the missing confidence",
  });
  assert.equal(res.status, 400);
  assert.match(res.body, /Choose your confidence, from 1 \(coin flip\) to 5 \(lock\)/);
});
