// The public deployment end to end: the web app at https://shulker.munenick.me in Chromium (headless), a server made
// in the page (its kernel from jsDelivr, its disk image from the app's host, its way out the edge on mNi); a bot joins
// at its address, <name>.shulker.munenick.me:25565, through the edge, as a player on the internet would; the page
// stops it, and the edge answers "offline". Prints `RESULT {...}`.
//
//   node e2e/public.mjs [KIND VERSION]      (default: paper 26.1.2; SITE: another site)
//   node e2e/public.mjs bedrock latest       (a Bedrock bot, bedrock-protocol under e2e/out/bedrock-bot, at port 19132)
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import tls from "node:tls";
import { at, host, join, root, say, sleep, status } from "./lib.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT ??
    "/home/munenick/.local/share/mise/installs/npm-playwright/1.64.1/node_modules/.mise/playwright@1.64.1/node_modules/playwright",
);

const [kind = "paper", version = "26.1.2"] = process.argv.slice(2);
const SITE = process.env.SITE ?? "https://shulker.munenick.me/";
const result = { site: SITE, kind, version };
/** A Bedrock bot that joins `address` on port 19132 (as a player types it): what happened. */
function bedrockBot(address, ms = 300_000) {
  const bedrock = require(`${root}e2e/out/bedrock-bot/node_modules/bedrock-protocol`);
  return new Promise((done) => {
    const t = at();
    const client = bedrock.createClient({
      host: address,
      port: 19132,
      offline: true,
      username: "shulker_bot",
      version: process.env.CLIENT_VERSION ?? "1.26.60",
      raknetBackend: "jsp-raknet",
      skipPing: true,
    });
    let ended = false;
    const end = (r) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      done({ ...r, seconds: +(at() - t).toFixed(1) });
      try {
        client.close();
      } catch {}
    };
    const timer = setTimeout(() => end({ outcome: "timeout" }), ms);
    client.on("spawn", () => end({ outcome: "spawned" }));
    client.on("kick", (p) => end({ outcome: "kicked", message: p.message }));
    client.on("error", (e) => end({ outcome: "error", message: String(e).slice(0, 300) }));
    client.on("close", () => end({ outcome: "closed" }));
  });
}

/** One HTTPS request to `address`'s signaling (port 19132), as Minecraft makes it: its status and body. */
function httpsSignal(address, method, path, body = "") {
  return new Promise((ok, no) => {
    const s = tls.connect({ host: address, port: 19132, servername: address });
    let got = "";
    s.on("secureConnect", () =>
      s.write(
        `${method} ${path} HTTP/1.1\r\nHost: ${address}:19132\r\nContent-Type: application/sdp\r\n` +
          `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      ),
    );
    s.on("data", (d) => (got += d));
    s.on("end", () => {
      const [head, ...rest] = got.split("\r\n\r\n");
      ok({ status: Number(head.split(" ")[1]), body: rest.join("\r\n\r\n").slice(0, 160), authorized: s.authorized });
    });
    s.on("error", no);
    setTimeout(() => (s.destroy(), no(new Error("no response in 30 s"))), 30_000);
  });
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium" });
const page = await browser.newPage();
const pageLog = [];
page.on("console", (m) => pageLog.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
page.on("pageerror", (e) => pageLog.push(`error: ${e.message}`.slice(0, 300)));
try {
  const ui = host(page, SITE);
  await ui.create(kind, version);
  result.isolated = await page.evaluate(() => crossOriginIsolated);
  result.ready = await ui.running();
  const address = await ui.address();
  result.address = address;
  await sleep(2000);
  if (kind === "bedrock") {
    // NetherNet (Bedrock 26.60 and later): the server's info and its answer to an offer, over HTTPS through the edge
    // (BDS answers no offer without the player's Minecraft identity: 37; a join is for a real client)
    result.info = await httpsSignal(address, "GET", "/v1/join");
    const { RTCPeerConnection } = require(`${root}e2e/out/bedrock-bot/node_modules/werift`);
    const pc = new RTCPeerConnection({});
    pc.createDataChannel("ReliableDataChannel", { ordered: true });
    await pc.setLocalDescription(await pc.createOffer());
    for (let i = 0; i < 100 && pc.iceGatheringState !== "complete"; i++) await sleep(50);
    result.offer = await httpsSignal(address, "POST", `/v1/join/${Date.now()}`, pc.localDescription.sdp);
    await pc.close();
    say(`NetherNet through the edge (HTTPS): info ${JSON.stringify(result.info)}, offer ${JSON.stringify(result.offer)}`);
    // RakNet (older clients): BDS takes NetherNet only, and the edge says so
    result.join = await bedrockBot(address);
    say(`RakNet at ${address}:19132: ${JSON.stringify(result.join)}`);
    await ui.stop();
    result.offline = await bedrockBot(address, 30_000);
    say(`stopped; a player now: ${JSON.stringify(result.offline)}`);
    await ui.remove();
    throw "done";
  }
  result.online = (await status({ host: address, port: 25565, address })).version?.name;
  say(`running at ${address} (${result.online}) ${result.ready} s after "create"`);
  const joining = join({ host: address, port: 25565, version });
  // (the screens while the bot plays: the play tab, my servers, the console)
  for (const until = at() + 300; !/Players 1 \//.test(await ui.players()); ) {
    if (at() > until) break;
    await sleep(2000);
  }
  mkdirSync(`${root}e2e/out/screens`, { recursive: true });
  await page.screenshot({ path: `${root}e2e/out/screens/public-play-running.png` });
  // (only the hash changes: a new address would reload the page, and the tab's server with it)
  const hash = (h) => page.evaluate((x) => (location.hash = x), h);
  await hash("#/servers/list");
  await sleep(1500);
  await page.screenshot({ path: `${root}e2e/out/screens/public-servers.png` });
  await page.locator(".lang-switch button", { hasText: "JA" }).click();
  await hash("#/servers/console");
  await sleep(2500);
  await page.screenshot({ path: `${root}e2e/out/screens/public-console-ja.png` });
  await page.locator(".lang-switch button", { hasText: "EN" }).click();
  await hash("#/servers/play");
  await sleep(1500);
  result.join = await joining;
  say(`joined at ${address}: ${JSON.stringify(result.join)}`);
  await ui.stop();
  result.offline = (await status({ host: address, port: 25565, address })).description?.text;
  say(`stopped; the edge says: ${result.offline}`);
  // (the server and its world are removed from this browser)
  await ui.remove();
} catch (e) {
  if (e !== "done") result.error = String(e?.stack ?? e);
  await page.screenshot({ path: "/tmp/shulker-public.png" }).catch(() => {});
}
result.pageLog = pageLog.filter((l) => !/\[vite\]/.test(l)).slice(-15);
result.seconds = at();
await browser.close();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
