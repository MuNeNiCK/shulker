// Screenshots of the web app's screens in English and Japanese (the dev server, no server started), into e2e/out/screens.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { root, sleep } from "./lib.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(
  "/home/munenick/.local/share/mise/installs/npm-playwright/1.64.1/node_modules/.mise/playwright@1.64.1/node_modules/playwright",
);
const out = `${root}e2e/out/screens`;
mkdirSync(out, { recursive: true });
const vite = spawn("npx", ["vite", "--port", "5199", "--strictPort"], { cwd: `${root}web`, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ok) => vite.stdout.on("data", (d) => /Local:/.test(String(d)) && ok()));
const browser = await chromium.launch({ headless: true, executablePath: "/usr/bin/chromium" });
const errors = [];
for (const lang of ["en", "ja"]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(`${lang}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${lang}: ${m.text().slice(0, 200)}`));
  await page.goto(`http://localhost:5199/?lang=${lang}#/servers/play`);
  await sleep(1500);
  await page.screenshot({ path: `${out}/${lang}-play-empty.png` });
  await page.goto(`http://localhost:5199/?lang=${lang}#/servers/list`);
  await sleep(800);
  await page.getByTestId("new-server").click();
  await sleep(1500);
  await page.screenshot({ path: `${out}/${lang}-create.png` });
  await page.keyboard.press("Escape");
  await page.goto(`http://localhost:5199/?lang=${lang}#/tutorial`);
  await sleep(1000);
  await page.screenshot({ path: `${out}/${lang}-tutorial.png` });
  await page.goto(`http://localhost:5199/?lang=${lang}#/settings`);
  await sleep(800);
  await page.screenshot({ path: `${out}/${lang}-settings.png` });
  await page.close();
}
await browser.close();
vite.kill();
console.log(JSON.stringify({ errors }));
process.exit(0);
