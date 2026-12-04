// The edge end to end, on this computer: the edge (edge/, built with `cargo build --release`) on local ports; a server
// on Shulker's image whose machine goes out through the edge's Wisp only (so its downloads check the edge's allow
// list); the tab's side of the tunnel (web/src/tunnel.ts, here in Node.js) holding a new name and carrying players to
// the guest's port; a bot joining at <name>.shulker.munenick.me through the edge. Then the edge's own answers: the
// server list for a name no tab holds, and for a name it never gave. Prints `RESULT {...}`.
//
//   node e2e/edge.mjs [KIND VERSION]      (default: paper 26.1.2)
import { spawn } from "node:child_process";
import { join as path } from "node:path";
import { at, join, makeServer, root, say, sleep, status } from "./lib.mjs";
import { Tunnel, makeKey, NAME_OK } from "../web/src/tunnel.ts";
import { carry } from "../web/src/carry.ts";

const [kind = "paper", version = "26.1.2"] = process.argv.slice(2);
const HTTP = 18787;
const JAVA = 25599;
const DOMAIN = "shulker.munenick.me";
const result = { kind, version };

const s = await makeServer({
  label: `edge-${kind}-${version}`,
  kind,
  version,
  net: { relay: `ws://127.0.0.1:${HTTP}/v1/wisp/` },
});
const edge = spawn(
  path(root, "edge/target/release/shulker-edge"),
  ["--http", `127.0.0.1:${HTTP}`, "--java", `127.0.0.1:${JAVA}`, "--names", `${s.out}/names.json`],
  { stdio: ["ignore", "inherit", "pipe"] },
);
const edgeLog = [];
edge.stderr.on("data", (d) => edgeLog.push(String(d)));
await sleep(500);

try {
  result.agent = await s.boot();
  say("the guest agent answers");
  // the edge's Wisp lets the guest reach Mojang, and nothing it does not know
  result.allowed = (await s.sh("curl -sS -o /dev/null -w '%{http_code}' https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")).out;
  result.refused = (await s.sh("curl -sS -o /dev/null -w '%{http_code}' --max-time 15 https://example.com/ || true")).out;
  say(`through the edge: Mojang ${result.allowed}; example.com: ${result.refused}`);

  await s.configure();
  result.start = await s.start();
  say(`ready: ${JSON.stringify(result.start)}`);

  const key = await makeKey();
  const tunnel = await Tunnel.connect(`ws://127.0.0.1:${HTTP}/v1/host`, key);
  const [given] = await tunnel.claim([], 1);
  if (given.status !== NAME_OK) throw new Error(`no name: ${JSON.stringify(given)}`);
  const address = tunnel.address(given.name);
  result.address = address;
  let streams = 0;
  tunnel.onStream = (stream) => {
    streams++;
    void carry(stream, () => s.vm.port(25565).connect());
  };
  say(`the tab holds ${address}`);

  const online = await status({ host: "127.0.0.1", port: JAVA, address });
  result.online = { version: online.version?.name, players: online.players?.max, motd: JSON.stringify(online.description).slice(0, 120) };
  say(`server list, online: ${JSON.stringify(result.online)}`);
  result.join = await join({ host: "127.0.0.1", port: JAVA, fakeHost: address, version });
  result.streams = streams;
  say(`joined through the edge: ${JSON.stringify(result.join)}`);

  // the same tab again, from a new tunnel: the name comes back to the key
  tunnel.close();
  await sleep(500);
  const offline = await status({ host: "127.0.0.1", port: JAVA, address });
  result.offline = offline.description?.text;
  const unknown = await status({ host: "127.0.0.1", port: JAVA, address: `zzzzzz.${DOMAIN}` });
  result.unknown = unknown.description?.text;
  const again = await Tunnel.connect(`ws://127.0.0.1:${HTTP}/v1/host`, key);
  result.reclaimed = (await again.claim([given.name]))[0];
  const other = await Tunnel.connect(`ws://127.0.0.1:${HTTP}/v1/host`, await makeKey());
  result.otherKey = (await other.claim([given.name]))[0];
  again.close();
  other.close();
  say(`offline: ${result.offline} / unknown: ${result.unknown} / reclaimed: ${JSON.stringify(result.reclaimed)} / other key: ${JSON.stringify(result.otherKey)}`);
  await s.stop();
} catch (e) {
  result.error = String(e?.stack ?? e);
  result.consoleTail = s.text.slice(-2000);
}
result.edgeLog = edgeLog.join("").split("\n").slice(-15);
result.seconds = at();
edge.kill();
s.dispose();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
