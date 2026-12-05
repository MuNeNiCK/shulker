// The files tab, in Chromium (headless): the edge and the dev server on this computer. A Paper server made in the
// page, started once and stopped; then its machine started alone from the files tab (the server stays off); a plugin
// (Chunky, from Modrinth) added to plugins/ through the page's file chooser; a text file added, edited in the page and
// saved, then deleted; the server started from the files tab: the plugin is loaded, and a bot joins through the edge.
// Prints `RESULT {...}`.
//
//   node e2e/browser-files.mjs [VERSION]      (default 26.1.2)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { rmSync, writeFileSync } from "node:fs";
import { at, host, join, nav, root, say, sleep } from "./lib.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT ??
    "/home/munenick/.local/share/mise/installs/npm-playwright/1.64.1/node_modules/.mise/playwright@1.64.1/node_modules/playwright",
);
const version = process.argv[2] ?? "26.1.2";
const JAVA = 25594;
const TMP = process.env.TMPDIR ?? "/tmp";
const PLUGIN = {
  url: "https://cdn.modrinth.com/data/fALzjamp/versions/RBuKjN4k/Chunky-Paper-1.5.66.jar",
  file: "Chunky-Paper-1.5.66.jar",
};
const result = { kind: "paper", version };
const children = [];
const run = (cmd, args, opts) => {
  const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
  children.push(c);
  return c;
};

// the plugin, as a host downloads it on their computer
const jar = `${TMP}/${PLUGIN.file}`;
writeFileSync(jar, Buffer.from(await (await fetch(PLUGIN.url, { headers: { "User-Agent": "shulker-e2e" } })).arrayBuffer()));
const text = `${TMP}/shulker-test.txt`;
writeFileSync(text, "before\n");

const NAMES = `${TMP}/shulker-browser-files-names.json`;
rmSync(NAMES, { force: true });
const edge = run(`${root}edge/target/release/shulker-edge`, [
  "--http", "127.0.0.1:8787", "--java", `127.0.0.1:${JAVA}`, "--bedrock", "127.0.0.1:19193",
  "--signaling", "127.0.0.1:19192", "--webrtc", "127.0.0.1:19191", "--names", NAMES,
]);
const edgeLog = [];
edge.stderr.on("data", (d) => edgeLog.push(String(d)));
const vite = run("npx", ["vite", "--port", "5199", "--strictPort"], { cwd: `${root}web` });
await new Promise((ok) => vite.stdout.on("data", (d) => /Local:/.test(String(d)) && ok()));

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageLog = [];
page.on("pageerror", (e) => pageLog.push(`error: ${e.message}`.slice(0, 300)));
// (the page's confirmations accepted, until the server is removed: lib.mjs accepts that one itself)
const accept = (d) => void d.accept().catch(() => {});
page.on("dialog", accept);
const runner = (f, ...args) => page.evaluate(f, ...args);
const phase = () => runner(() => window.shulker.runners()[0].phase[0]());
const until = async (what, check, ms) => {
  for (const end = at() + ms / 1000; ; ) {
    const v = await check();
    if (v) return v;
    if (at() > end) throw new Error(`${what}: not in ${ms / 1000} s`);
    await sleep(1000);
  }
};
const rows = () => page.getByTestId("file-row").allInnerTexts();
try {
  const ui = host(page, "http://localhost:5199/");
  await ui.create("paper", version, "Files test");
  result.firstReady = await ui.running();
  say(`running after ${result.firstReady} s`);
  await ui.stop();
  say("stopped");

  // the machine alone, from the files tab
  await nav(page, "/servers/files");
  const t0 = at();
  await page.getByTestId("open-machine").click();
  await until("the machine alone", async () => (await phase()) === "open", 300_000);
  result.machineAlone = +(at() - t0).toFixed(1);
  await sleep(15_000);
  result.serverWhileOpen = await runner(async () => {
    const r = window.shulker.runners()[0];
    return new TextDecoder().decode((await r.vm.exec("/bin/systemctl", ["is-active", "shulker"])).stdout).trim();
  });
  result.phaseAfter15s = await phase();
  say(`the machine alone after ${result.machineAlone} s; the server: ${result.serverWhileOpen}, phase ${result.phaseAfter15s}`);

  // a plugin into plugins/
  await page.getByTestId("files-shortcut").click();
  await until("plugins/", async () => (await page.getByTestId("crumbs").innerText()).includes("plugins"), 30_000);
  let [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("files-add").click()]);
  await chooser.setFiles(jar);
  await until("the plugin listed", async () => (await rows()).some((r) => r.includes(PLUGIN.file)), 120_000);
  result.pluginsFolder = (await rows()).map((r) => r.split("\n")[0].replace(/^[▸·]\s*/, ""));
  say(`plugins/: ${JSON.stringify(result.pluginsFolder)}`);

  // a text file: added, edited and saved, then deleted
  await page.getByTestId("crumbs").locator("button").first().click();
  await until("the server's folder", async () => (await rows()).some((r) => r.includes("server.properties")), 30_000);
  [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("files-add").click()]);
  await chooser.setFiles(text);
  await until("the text file listed", async () => (await rows()).some((r) => r.includes("shulker-test.txt")), 60_000);
  await page.getByTestId("file-row").filter({ hasText: "shulker-test.txt" }).locator(".files-name").click();
  await page.getByTestId("files-text").waitFor();
  result.textOpened = await page.getByTestId("files-text").inputValue();
  await page.getByTestId("files-text").fill("after\nedited in the page\n");
  await page.getByTestId("files-save").click();
  await until("saved", async () => (await page.locator(".files-editor").innerText()).includes("Saved"), 30_000);
  result.textSaved = await runner(async () =>
    new TextDecoder().decode(await window.shulker.runners()[0].readServerFile(["shulker-test.txt"])),
  );
  await page.locator(".files-editor button", { hasText: "Close" }).click();
  await page.getByTestId("file-row").filter({ hasText: "shulker-test.txt" }).locator("button", { hasText: "Delete" }).click();
  await until("the text file gone", async () => !(await rows()).some((r) => r.includes("shulker-test.txt")), 30_000);
  result.textDeleted = true;
  say(`text: opened ${JSON.stringify(result.textOpened)}, saved ${JSON.stringify(result.textSaved)}, deleted`);

  // the server, started from the files tab: the plugin loaded
  const t1 = at();
  await page.getByTestId("start-server").click();
  await until("running", async () => (await phase()) === "running", 1_800_000);
  result.secondReady = +(at() - t1).toFixed(1);
  const said = await ui.said();
  result.pluginLoaded = (said.match(/\[Chunky\] Enabling Chunky[^\n]*/) ?? [""])[0].trim();
  say(`running again after ${result.secondReady} s; ${result.pluginLoaded || "Chunky not loaded"}`);
  const address = await runner(() => window.shulker.runners()[0].name[0]() + ".shulker.munenick.me");
  result.join = await join({ host: "127.0.0.1", port: JAVA, fakeHost: address, version });
  say(`joined through the edge: ${JSON.stringify(result.join)}`);
  await nav(page, "/servers/play");
  await ui.stop();
  page.off("dialog", accept);
  await ui.remove();
} catch (e) {
  result.error = String(e?.stack ?? e);
  await page.screenshot({ path: `${TMP}/shulker-browser-files.png` }).catch(() => {});
}
result.pageLog = pageLog.slice(-10);
result.seconds = at();
await browser.close();
for (const c of children) c.kill();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
