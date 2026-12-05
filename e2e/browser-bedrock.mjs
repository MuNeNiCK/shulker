// A Bedrock server made in the web app, in Chromium (headless): the edge (with its Bedrock port) and the dev server on
// this computer; the page creates a Bedrock (BDS) server, which runs in the tab and holds a name at the edge; a Bedrock
// bot (bedrock-protocol, offline: the page's online mode is turned off) joins at its address through the edge, and the
// page counts it; the page stops the server, and the edge answers "offline". Prints `RESULT {...}`.
//
//   npm install --prefix e2e/out/bedrock-bot bedrock-protocol@3.61.0     (once)
//   node e2e/browser-bedrock.mjs
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { rmSync } from "node:fs";
import { at, host, root, say, sleep } from "./lib.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT ??
    "/home/munenick/.local/share/mise/installs/npm-playwright/1.64.1/node_modules/.mise/playwright@1.64.1/node_modules/playwright",
);
const bedrock = require(`${root}e2e/out/bedrock-bot/node_modules/bedrock-protocol`);
const BEDROCK = 19198;
const CLIENT_VERSION = process.env.CLIENT_VERSION ?? "1.26.60";
const result = { kind: "bedrock" };
const children = [];
const run = (cmd, args, opts) => {
  const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
  children.push(c);
  return c;
};

/** A Bedrock bot that joins the edge having typed `address`: what happened. */
function bot(address, ms = 300_000) {
  return new Promise((done) => {
    const t = at();
    const client = bedrock.createClient({
      host: "127.0.0.1",
      port: BEDROCK,
      offline: true,
      username: "shulker_bot",
      version: CLIENT_VERSION,
      raknetBackend: "jsp-raknet",
      skipPing: true,
    });
    client.options.host = address;
    client.options.port = 19132;
    let ended = false;
    const end = (r, close = true) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      done({ ...r, seconds: +(at() - t).toFixed(1), client });
      if (close)
        try {
          client.close();
        } catch {}
    };
    const timer = setTimeout(() => end({ outcome: "timeout" }), ms);
    // (on spawn the bot stays in, for the page to count; it is closed after)
    client.on("spawn", () => end({ outcome: "spawned" }, false));
    client.on("kick", (p) => end({ outcome: "kicked", message: p.message }));
    client.on("error", (e) => end({ outcome: "error", message: String(e).slice(0, 300) }));
    client.on("close", () => end({ outcome: "closed" }));
  });
}

const NAMES = `${process.env.TMPDIR ?? "/tmp"}/shulker-browser-bedrock-names.json`;
rmSync(NAMES, { force: true });
const edgeLog = [];
const edge = run(`${root}edge/target/release/shulker-edge`, [
  "--http",
  "127.0.0.1:8787",
  "--java",
  "127.0.0.1:25597",
  "--bedrock",
  `127.0.0.1:${BEDROCK}`,
  "--names",
  NAMES,
]);
edge.stderr.on("data", (d) => edgeLog.push(String(d)));
const vite = run("npx", ["vite", "--port", "5199", "--strictPort"], { cwd: `${root}web` });
await new Promise((ok) => vite.stdout.on("data", (d) => /Local:/.test(String(d)) && ok()));

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage();
const pageLog = [];
page.on("pageerror", (e) => pageLog.push(`error: ${e.message}`.slice(0, 300)));
try {
  const ui = host(page, "http://localhost:5199/");
  await ui.create("bedrock", "latest");
  result.ready = await ui.running();
  const address = await ui.address();
  result.address = address;
  say(`running at ${address} after ${result.ready} s`);
  const joined = await bot(address);
  const { client, ...join } = joined;
  result.join = join;
  say(`joined through the edge: ${JSON.stringify(join)}`);
  if (join.outcome === "spawned") {
    for (const until = at() + 60; !/Players 1 \//.test(await ui.players()); ) {
      if (at() > until) break;
      await sleep(2000);
    }
    result.pagePlayers = await ui.players();
    say(`the page said "${result.pagePlayers}"`);
    try {
      client.close();
    } catch {}
  }
  await ui.stop();
  const { client: _, ...offline } = await bot(address, 30_000);
  result.offline = offline;
  say(`stopped; a player now: ${JSON.stringify(offline)}`);
  await ui.remove();
} catch (e) {
  result.error = String(e?.stack ?? e);
  await page.screenshot({ path: `${process.env.TMPDIR ?? "/tmp"}/shulker-browser-bedrock.png` }).catch(() => {});
}
result.pageLog = pageLog.slice(-10);
result.edgeLog = edgeLog.join("").split("\n").filter((l) => /bedrock|refused/.test(l)).slice(-10);
result.seconds = at();
await browser.close();
for (const c of children) c.kill();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
