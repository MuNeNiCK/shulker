// The web app end to end, in a browser (Chromium, headless, through Playwright): the edge (edge/, built) and the dev
// server (web/) on this computer; the page creates a server, which boots, installs and starts in the tab and holds a
// name at the edge; a bot joins at its address through the edge; the page stops it, and the edge answers "offline".
// Prints `RESULT {...}`.
//
//   node e2e/browser.mjs [KIND VERSION]      (default: paper 26.1.2; CHROMIUM: the browser, /usr/bin/chromium)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { rmSync } from "node:fs";
import { at, host, join, root, say, sleep, status } from "./lib.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT ??
    "/home/munenick/.local/share/mise/installs/npm-playwright/1.64.1/node_modules/.mise/playwright@1.64.1/node_modules/playwright",
);

const [kind = "paper", version = "26.1.2"] = process.argv.slice(2);
const JAVA = 25599;
const result = { kind, version };
const children = [];
const run = (cmd, args, opts) => {
  const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
  children.push(c);
  return c;
};

rmSync(`${root}e2e/out/browser`, { recursive: true, force: true });
const edgeLog = [];
const NAMES = `${process.env.TMPDIR ?? "/tmp"}/shulker-browser-names.json`;
rmSync(NAMES, { force: true });
const startEdge = () => {
  const e = run(`${root}edge/target/release/shulker-edge`, [
    "--http",
    "127.0.0.1:8787",
    "--java",
    `127.0.0.1:${JAVA}`,
    "--bedrock",
    "127.0.0.1:19198",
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
page.on("console", (m) => pageLog.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
page.on("pageerror", (e) => pageLog.push(`error: ${e.message}`.slice(0, 300)));
try {
  const ui = host(page, "http://localhost:5199/");
  await ui.create(kind, version);
  result.isolated = await page.evaluate(() => crossOriginIsolated);
  say("created; waiting for it to run");
  result.ready = await ui.running();
  const address = await ui.address();
  result.address = address;
  await sleep(2000);
  result.online = (await status({ host: "127.0.0.1", port: JAVA, address })).version?.name;
  say(`running at ${address} (${result.online}) after ${result.ready} s`);
  const joining = join({ host: "127.0.0.1", port: JAVA, fakeHost: address, version });
  // (the page's player count, while the bot is in)
  for (const until = at() + 300; !/Players 1 \//.test(await ui.players()); ) {
    if (at() > until) break;
    await sleep(2000);
  }
  result.pagePlayers = await ui.players();
  result.join = await joining;
  say(`joined through the edge: ${JSON.stringify(result.join)}; the page said "${result.pagePlayers}"`);
  result.firstSeenAs = ((await ui.said()).match(/shulker_bot\[\/([^\]]+)\]/) ?? [])[1];
  await ui.stop();
  result.offline = (await status({ host: "127.0.0.1", port: JAVA, address })).description?.text;
  say(`stopped; the edge says: ${result.offline}; the server saw the bot at ${result.firstSeenAs}`);
  // the second start: the server reads the players' addresses (PROXY protocol) from now on
  await ui.start();
  result.secondReady = await ui.running();
  result.secondJoin = await join({ host: "127.0.0.1", port: JAVA, fakeHost: address, version });
  result.secondSeenAs = ((await ui.said()).match(/shulker_bot\[\/([^\]]+)\]/) ?? [])[1];
  say(`second start: ready ${result.secondReady} s, joined ${JSON.stringify(result.secondJoin)}, seen at ${result.secondSeenAs}`);
  // the edge restarts: the page connects again and claims its name, with nothing done in it
  edge.kill();
  await sleep(1000);
  edge = startEdge();
  const back = at();
  for (;;) {
    const st = await status({ host: "127.0.0.1", port: JAVA, address }).catch(() => undefined);
    if (st?.version?.name && st.version.name !== "Shulker") break;
    if (at() - back > 120) throw new Error("the page did not come back to the edge in 2 minutes");
    await sleep(1000);
  }
  result.backAfterEdgeRestart = +(at() - back).toFixed(1);
  say(`the edge restarted: the server answered through it again ${result.backAfterEdgeRestart} s later`);
  await ui.stop();
  await ui.remove();
} catch (e) {
  result.error = String(e?.stack ?? e);
  await page.screenshot({ path: `${process.env.TMPDIR ?? "/tmp"}/shulker-browser.png` }).catch(() => {});
}
result.pageLog = pageLog.slice(-20);
result.edgeLog = edgeLog.join("").split("\n").slice(-10);
result.seconds = at();
await browser.close();
for (const c of children) c.kill();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
