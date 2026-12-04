// The public deployment end to end: the web app at https://shulker.munenick.me in Chromium (headless), a server made
// in the page (its kernel from jsDelivr, its disk image from the app's host, its way out the edge on mNi); a bot joins
// at its address, <name>.shulker.munenick.me:25565, through the edge, as a player on the internet would; the page
// stops it, and the edge answers "offline". Prints `RESULT {...}`.
//
//   node e2e/public.mjs [KIND VERSION]      (default: paper 26.1.2; SITE: another site)
import { createRequire } from "node:module";
import { at, join, say, sleep, status } from "./lib.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT ??
    "/home/munenick/.local/share/mise/installs/npm-playwright/1.64.1/node_modules/.mise/playwright@1.64.1/node_modules/playwright",
);

const [kind = "paper", version = "26.1.2"] = process.argv.slice(2);
const SITE = process.env.SITE ?? "https://shulker.munenick.me/";
const result = { site: SITE, kind, version };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage();
const pageLog = [];
page.on("console", (m) => pageLog.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
page.on("pageerror", (e) => pageLog.push(`error: ${e.message}`.slice(0, 300)));
const phase = () => page.locator(".detail .title .phase").innerText();
try {
  await page.goto(SITE);
  result.isolated = await page.evaluate(() => crossOriginIsolated);
  await page.locator('.create select[name="kind"]').selectOption(kind);
  const versions = page.locator('.create select[name="version"]');
  await versions.locator(`option[value="${version}"]`).waitFor({ state: "attached", timeout: 30_000 });
  await versions.selectOption(version);
  // (the bot has no Minecraft account)
  await page.locator('.create input[name="online-mode"]').uncheck();
  await page.locator('.create input[name="eula"]').check();
  await page.getByRole("button", { name: "作る", exact: true }).click();
  const t = at();
  let last = "";
  for (;;) {
    const p = await phase();
    if (p !== last) say(`phase: ${(last = p)}`);
    if (p === "稼働中") break;
    if (p === "失敗") throw new Error(`failed: ${await page.locator(".detail-text").innerText().catch(() => "")}`);
    if (at() - t > 1800) throw new Error("not running in 30 minutes");
    await sleep(2000);
  }
  result.ready = +(at() - t).toFixed(1);
  const address = (await page.locator(".address code").innerText()).trim();
  result.address = address;
  await sleep(2000);
  result.online = (await status({ host: address, port: 25565, address })).version?.name;
  say(`running at ${address} (${result.online}) ${result.ready} s after "create"`);
  result.join = await join({ host: address, port: 25565, version });
  say(`joined at ${address}: ${JSON.stringify(result.join)}`);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  for (const until = at() + 600; (await phase()) !== "停止中"; ) {
    if (at() > until) throw new Error("not stopped in 10 minutes");
    await sleep(1000);
  }
  result.offline = (await status({ host: address, port: 25565, address })).description?.text;
  say(`stopped; the edge says: ${result.offline}`);
  // (the server and its world are removed from this browser)
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "削除", exact: true }).click();
} catch (e) {
  result.error = String(e?.stack ?? e);
  await page.screenshot({ path: "/tmp/shulker-public.png" }).catch(() => {});
}
result.pageLog = pageLog.filter((l) => !/\[vite\]/.test(l)).slice(-15);
result.seconds = at();
await browser.close();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
