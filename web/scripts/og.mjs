// The share card (public/og.png, 1200×630) that link previews show: the app's logo, landscape and pixel font, drawn
// by the dev server's page and captured with Chromium.
//
//   node web/scripts/og.mjs          (Playwright and Chromium, as the e2e tests use them)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT ??
    "/home/munenick/.local/share/mise/installs/npm-playwright/1.64.1/node_modules/.mise/playwright@1.64.1/node_modules/playwright",
);
const vite = spawn("npx", ["vite", "--port", "5192", "--strictPort"], { cwd: web, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ok) => vite.stdout.on("data", (d) => /Local:/.test(String(d)) && ok()));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto("http://localhost:5192/how?lang=en");
await page.evaluate(async () => {
  const { LOGO, drawLandscape } = await import("/src/art.ts");
  document.body.innerHTML = `
    <div id="card" style="position:fixed;inset:0;width:1200px;height:630px;overflow:hidden;background:#1e1e1e">
      <canvas id="land" style="position:absolute;inset:0;width:1200px;height:630px;image-rendering:pixelated"></canvas>
      <div style="position:absolute;inset:0;background:linear-gradient(90deg,rgba(18,18,18,.92) 0%,rgba(18,18,18,.78) 55%,rgba(18,18,18,.15) 100%)"></div>
      <div style="position:absolute;left:80px;top:120px;display:flex;align-items:center;gap:36px">
        <div style="width:150px;height:150px">${LOGO.replace("<svg ", '<svg width="150" height="150" ')}</div>
        <div style="font-family:'Pixelify Sans';font-size:120px;color:#fff;line-height:1">Shulker</div>
      </div>
      <div style="position:absolute;left:84px;top:320px;color:#f0f0f0;font-family:system-ui,sans-serif;font-size:44px;line-height:1.3">
        Minecraft servers in your browser tab
      </div>
      <div style="position:absolute;left:84px;top:384px;color:#d8d8d8;font-family:'DotGothic16',sans-serif;font-size:38px">
        ブラウザのタブで動くマイクラサーバー
      </div>
      <div style="position:absolute;left:84px;top:480px;color:#7fd34e;font-family:system-ui,sans-serif;font-size:30px">
        Java &amp; Bedrock · free · no install · no port forwarding
      </div>
    </div>`;
  drawLandscape(document.getElementById("land"), 7);
  await document.fonts.ready;
});
await page.waitForTimeout(500);
await page.locator("#card").screenshot({ path: `${web}public/og.png` });
await browser.close();
vite.kill();
process.exit(0);
