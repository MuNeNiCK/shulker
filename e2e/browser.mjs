// The web app end to end, in a browser (Chromium, headless, through Playwright): the edge (edge/, built) and the dev
// server (web/) on this computer; the page creates a server, which boots, installs and starts in the tab and holds a
// name at the edge; a bot joins at its address through the edge; the page stops it, and the edge answers "offline".
// Prints `RESULT {...}`.
//
//   node e2e/browser.mjs [KIND VERSION]      (default: paper 26.1.2; CHROMIUM: the browser, /usr/bin/chromium)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { rmSync } from "node:fs";
import { at, join, root, say, sleep, status } from "./lib.mjs";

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
const edge = run(`${root}edge/target/release/shulker-edge`, [
  "--http",
  "127.0.0.1:8787",
  "--java",
  `127.0.0.1:${JAVA}`,
  "--names",
  `/tmp/shulker-browser-names.json`,
]);
edge.stderr.on("data", (d) => edgeLog.push(String(d)));
const vite = run("npx", ["vite", "--port", "5199", "--strictPort"], { cwd: `${root}web` });
await new Promise((ok) => vite.stdout.on("data", (d) => /Local:/.test(String(d)) && ok()));

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage();
const pageLog = [];
page.on("console", (m) => pageLog.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
page.on("pageerror", (e) => pageLog.push(`error: ${e.message}`.slice(0, 300)));
try {
  await page.goto("http://localhost:5199/");
  result.isolated = await page.evaluate(() => crossOriginIsolated);
  await page.getByText("サーバーを作る").first().waitFor();
  await page.locator('.create select[name="kind"]').selectOption(kind);
  const versions = page.locator('.create select[name="version"]');
  await versions.locator(`option[value="${version}"]`).waitFor({ state: "attached", timeout: 30_000 });
  await versions.selectOption(version);
  // (the bot has no Minecraft account)
  await page.locator('.create input[name="online-mode"]').uncheck();
  await page.locator('.create input[name="eula"]').check();
  await page.getByRole("button", { name: "作る", exact: true }).click();
  const t = at();
  say("created; waiting for it to run");
  let last = "";
  for (;;) {
    const phase = await page.locator(".detail .title .phase").innerText();
    if (phase !== last) {
      say(`phase: ${phase}`);
      last = phase;
    }
    if (phase === "稼働中") break;
    if (phase === "失敗") throw new Error(`failed: ${await page.locator(".detail-text").innerText().catch(() => "")}`);
    if (at() - t > 1800) throw new Error("not running in 30 minutes");
    await sleep(2000);
  }
  result.ready = +(at() - t).toFixed(1);
  const address = (await page.locator(".address code").innerText()).trim();
  result.address = address;
  await sleep(2000);
  const online = await status({ host: "127.0.0.1", port: JAVA, address });
  result.online = online.version?.name;
  say(`running at ${address} (${result.online}) after ${result.ready} s`);
  const joining = join({ host: "127.0.0.1", port: JAVA, fakeHost: address, version });
  // (the page's player count, while the bot is in)
  for (const until = at() + 300; !/プレイヤー 1 \//.test(await page.locator(".players").innerText().catch(() => "")); ) {
    if (at() > until) break;
    await sleep(2000);
  }
  result.pagePlayers = await page.locator(".players").innerText().catch(() => "");
  result.join = await joining;
  say(`joined through the edge: ${JSON.stringify(result.join)}; the page said "${result.pagePlayers}"`);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  for (const until = at() + 600; (await page.locator(".detail .title .phase").innerText()) !== "停止中"; ) {
    if (at() > until) throw new Error("not stopped in 10 minutes");
    await sleep(1000);
  }
  result.offline = (await status({ host: "127.0.0.1", port: JAVA, address })).description?.text;
  say(`stopped; the edge says: ${result.offline}`);
} catch (e) {
  result.error = String(e?.stack ?? e);
  await page.screenshot({ path: `/tmp/shulker-browser.png` }).catch(() => {});
}
result.pageLog = pageLog.slice(-20);
result.edgeLog = edgeLog.join("").split("\n").slice(-10);
result.seconds = at();
await browser.close();
for (const c of children) c.kill();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
