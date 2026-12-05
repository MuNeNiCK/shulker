// Bedrock servers made in the web app, in Chromium (headless): the edge (with its Bedrock port) and the dev server on
// this computer. The page creates two Bedrock (BDS) servers, which run in the tab at once, each holding its own name at
// the edge; a RakNet Bedrock bot (bedrock-protocol) reaches each through the edge and its tab, and is told the server
// takes Bedrock 26.60 and later only (BDS speaks NetherNet: a NetherNet join needs a real client's identity); a command
// typed in the page's console, the server chosen there, reaches that server only; the edge restarts, and the page
// comes back to it by itself; the page stops the servers, and the edge answers "offline".
// Prints `RESULT {...}`.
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
const startEdge = () => {
  const e = run(`${root}edge/target/release/shulker-edge`, [
    "--http",
    "127.0.0.1:8787",
    "--java",
    "127.0.0.1:25597",
    "--bedrock",
    `127.0.0.1:${BEDROCK}`,
    "--names",
    NAMES,
  ]);
  e.stderr.on("data", (d) => edgeLog.push(String(d)));
  return e;
};
let edge = startEdge();
const vite = run("npx", ["vite", "--port", "5199", "--strictPort"], { cwd: `${root}web` });
await new Promise((ok) => vite.stdout.on("data", (d) => /Local:/.test(String(d)) && ok()));

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage();
const pageLog = [];
page.on("pageerror", (e) => pageLog.push(`error: ${e.message}`.slice(0, 300)));
try {
  const ui = host(page, "http://localhost:5199/");
  const servers = {};
  // two servers, both running in this tab
  for (const label of ["Bedrock A", "Bedrock B"]) {
    await ui.create("bedrock", "latest", label);
    const ready = await ui.running();
    servers[label] = { ready, address: await ui.address() };
    say(`${label} running at ${servers[label].address} after ${ready} s`);
  }
  result.servers = servers;
  for (const label of Object.keys(servers)) {
    await ui.select(label);
    const { client, ...join } = await bot(servers[label].address);
    servers[label].join = join;
    if (join.outcome === "spawned") {
      for (const until = at() + 60; !/Players 1 \//.test(await ui.players()); ) {
        if (at() > until) break;
        await sleep(2000);
      }
      servers[label].pagePlayers = await ui.players();
      try {
        client.close();
      } catch {}
    }
    say(`${label}: joined through the edge ${JSON.stringify(join)}; the page said "${servers[label].pagePlayers}"`);
  }
  // a command typed in the page's console, B chosen there (A was shown last)
  await ui.select("Bedrock A");
  const before = (await ui.said("Bedrock B")).length;
  const beforeA = (await ui.said("Bedrock A")).length;
  await ui.type("list", "Bedrock B");
  for (const until = at() + 30; !/There are \d+/.test((await ui.said("Bedrock B")).slice(before)); ) {
    if (at() > until) break;
    await sleep(1000);
  }
  result.typed = ((await ui.said("Bedrock B")).slice(before).match(/There are [^\n]*/) ?? ["(no answer)"])[0];
  result.typedReachedA = /There are \d+/.test((await ui.said("Bedrock A")).slice(beforeA));
  say(`typed "list" in the page's console, B chosen there: ${result.typed}; A answered too: ${result.typedReachedA}`);
  // the edge restarts: the page comes back to it and holds its names again, with nothing done in it
  edge.kill();
  await sleep(1000);
  edge = startEdge();
  const back = at();
  let rejoin;
  for (let tries = 1; ; tries++) {
    const { client: again, ...r } = await bot(servers["Bedrock A"].address, 120_000);
    rejoin = { ...r, tries };
    // (reaching the tab again is the point: BDS speaks NetherNet, so the bot's RakNet is refused there, by the tab)
    if (r.outcome === "spawned" || /26\.60/.test(r.message ?? "") || at() - back > 180) break;
    await sleep(2000);
  }
  result.afterEdgeRestart = { ...rejoin, sinceRestart: +(at() - back).toFixed(1) };
  say(`after the edge restarted: ${JSON.stringify(result.afterEdgeRestart)}`);
  for (const label of Object.keys(servers)) {
    await ui.select(label);
    await ui.stop();
    const { client: _, ...offline } = await bot(servers[label].address, 30_000);
    servers[label].offline = offline.message;
  }
  say(`stopped: ${Object.values(servers).map((x) => x.offline).join(" / ")}`);
  await ui.remove();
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
