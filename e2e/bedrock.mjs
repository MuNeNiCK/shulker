// Bedrock Edition through the edge, on this computer: the edge (edge/, built) with its Bedrock port; a Bedrock
// Dedicated Server on Shulker's image, its machine going out through the edge's Wisp only; the tab's side of the tunnel
// (web/src/tunnel.ts, in Node.js) holding a new name and carrying Bedrock players to Shulker's relay in the guest
// (port 19133); a Bedrock bot (bedrock-protocol, offline mode) joining at <name>.shulker.munenick.me through the edge.
// Also the edge's own answer for a name it never gave. Prints `RESULT {...}`.
//
//   npm install --prefix e2e/out/bedrock-bot bedrock-protocol@3.61.0     (once: its git dependency is not pnpm's)
//   IMAGE=image/out-next/shulker-x86_64.qcow2 node e2e/bedrock.mjs [VERSION]
//   GEYSER=1 ... node e2e/bedrock.mjs [PAPER_VERSION]   (Paper with Geyser and Floodgate instead of BDS)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join as path } from "node:path";
import { at, makeServer, root, say, sleep } from "./lib.mjs";
import { Tunnel, makeKey, NAME_OK } from "../web/src/tunnel.ts";

// (a Bedrock player's stream: docs/tunnel.md)
const KIND_BEDROCK = 2;
import { carry } from "../web/src/carry.ts";

const bedrock = createRequire(import.meta.url)(`${root}e2e/out/bedrock-bot/node_modules/bedrock-protocol`);
const [version = "latest"] = process.argv.slice(2);
const HTTP = 18788;
const BEDROCK = 19199;
const DOMAIN = "shulker.munenick.me";
const CLIENT_VERSION = process.env.CLIENT_VERSION ?? "1.26.60";
const result = { version };

/** A bot that joins the edge's Bedrock port, having typed `address` (and port 19132): what happened. */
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
    // (the address the player typed, which the client puts in its login: the edge routes by it)
    client.options.host = address;
    client.options.port = 19132;
    let ended = false;
    const end = (r) => {
      // (the first outcome: closing the client says "closed" too)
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
    client.on("kick", (p) => end({ outcome: "kicked", message: p.message ?? JSON.stringify(p).slice(0, 200) }));
    client.on("error", (e) => end({ outcome: "error", message: String(e).slice(0, 300) }));
    client.on("close", (r) => end({ outcome: "closed", message: String(r ?? "").slice(0, 200) }));
  });
}

const GEYSER = !!process.env.GEYSER;
result.kind = GEYSER ? "paper+geyser" : "bedrock";
const s = await makeServer({
  label: GEYSER ? "edge-geyser" : "edge-bedrock",
  kind: GEYSER ? "paper" : "bedrock",
  version: GEYSER && version === "latest" ? "26.1.2" : version,
  net: { relay: `ws://127.0.0.1:${HTTP}/v1/wisp/` },
  // (the bot has no account: no online mode, and so no allowlist, which BDS turns on by default)
  properties: "allow-list=false\n",
  env: GEYSER ? "SHULKER_GEYSER=true\n" : "",
});
const edge = spawn(
  path(root, "edge/target/release/shulker-edge"),
  ["--http", `127.0.0.1:${HTTP}`, "--java", "127.0.0.1:25598", "--bedrock", `127.0.0.1:${BEDROCK}`, "--names", `${s.out}/names.json`],
  { stdio: ["ignore", "inherit", "pipe"] },
);
const edgeLog = [];
edge.stderr.on("data", (d) => edgeLog.push(String(d)));
await sleep(500);

try {
  result.unknown = await bot(`zzzzzz.${DOMAIN}`, 30_000);
  say(`a name the edge never gave: ${JSON.stringify(result.unknown)}`);
  result.agent = await s.boot();
  say("the guest agent answers");
  await s.configure();
  result.start = await s.start();
  say(`ready: ${JSON.stringify(result.start)}`);
  if (GEYSER) {
    // Geyser's configuration is written at its first start: the bot's login is not signed by Xbox Live, which Geyser
    // checks unless told not to
    result.firstStop = await s.stop();
    const cfg = "/srv/shulker/plugins/Geyser-Spigot/config.yml";
    result.geyserConfig = (await s.sh(`sed -i 's/validate-bedrock-login: true/validate-bedrock-login: false/' ${cfg} && grep -n 'validate-bedrock-login' ${cfg}`)).out;
    result.second = await s.start();
    say(`again, Geyser told to take unsigned logins: ${JSON.stringify(result.second)} ${result.geyserConfig}`);
  }
  result.relay = (await s.sh("systemctl is-active shulker-bedrock-relay")).out;

  const tunnel = await Tunnel.connect(`ws://127.0.0.1:${HTTP}/v1/host`, await makeKey());
  const [given] = await tunnel.claim([], 1);
  if (given.status !== NAME_OK) throw new Error(`no name: ${JSON.stringify(given)}`);
  const address = tunnel.address(given.name);
  result.address = address;
  tunnel.onStream = (stream) =>
    void carry(stream, () => s.vm.port(stream.kind === KIND_BEDROCK ? 19133 : 25565).connect());
  say(`the tab holds ${address}`);
  result.join = await bot(address);
  say(`joined through the edge: ${JSON.stringify(result.join)}`);
  tunnel.close();
  await sleep(500);
  result.offline = await bot(address, 30_000);
  say(`the tab gone: ${JSON.stringify(result.offline)}`);
  await s.stop();
} catch (e) {
  result.error = String(e?.stack ?? e);
  result.consoleTail = s.text.slice(-2500);
}
result.edgeLog = edgeLog.join("").split("\n").filter((l) => /bedrock|refused/.test(l)).slice(-25);
result.seconds = at();
edge.kill();
s.dispose();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
