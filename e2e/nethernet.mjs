// NetherNet through the edge (Bedrock 26.60 and later), on this computer: the edge (edge/, built) with its signaling
// (TCP) and WebRTC (UDP) ports, and the tab's side of the tunnel (web/src/tunnel.ts, in Node.js).
//
// 1. The relay, with no guest: a WebRTC peer stands for the server (werift: it answers offers over HTTP, as BDS and
//    Geyser do), the tab carries the signaling to it and the media to it (web/src/datagrams.ts); a client peer joins at
//    <name>.shulker.munenick.me through the edge: the data channel opens and a message goes each way. The server's
//    peer is not given the client's addresses, as a server cannot reach a client's: the only way is the edge's.
// 2. BDS (NetherNet) on Shulker's image: its info and its answer to an offer come back through the edge; a RakNet
//    player is told it takes Bedrock 26.60 and later only; the edge's own answers for a name it never gave.
//    (A join cannot be tested here: BDS answers no offer without the player's Minecraft identity.)
//
//   npm install --prefix e2e/out/bedrock-bot bedrock-protocol@3.61.0     (once: werift and the Bedrock bot)
//   IMAGE=... node e2e/nethernet.mjs [relay|bds|both|geyser]
// 3. (geyser) Paper with Geyser on Shulker's image, Geyser told to take logins Xbox did not sign: a WebRTC client
//    through the edge, the tab and the guest's UDP port to Geyser itself, if Geyser answers an offer with no identity.
//   PUBLIC=1 node e2e/nethernet.mjs relay       (the relay through the public edge: HTTPS signaling on 19132, its UDP)
import { spawn } from "node:child_process";
import dgram from "node:dgram";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { createRequire } from "node:module";
import { at, makeServer, root, say, sleep } from "./lib.mjs";
import { Tunnel, makeKey, NAME_OK } from "../web/src/tunnel.ts";
import { carry, NotTaken } from "../web/src/carry.ts";
import { datagramLink } from "../web/src/datagrams.ts";

const require = createRequire(import.meta.url);
const { RTCPeerConnection } = require(`${root}e2e/out/bedrock-bot/node_modules/werift`);
const which = process.argv[2] ?? "both";
const HTTP = 18790;
const SIGNALING = 19196;
const WEBRTC = 19195;
const RAKNET = 19194;
const DOMAIN = "shulker.munenick.me";
const KIND_BEDROCK = 2;
const KIND_SIGNAL = 3;
const KIND_WEBRTC = 4;
const result = {};
const PUBLIC = !!process.env.PUBLIC;
const TUNNEL = PUBLIC ? "wss://edge.shulker.munenick.me/v1/host" : `ws://127.0.0.1:${HTTP}/v1/host`;

const edgeLog = [];
const edge = PUBLIC ? { kill() {}, stderr: { on() {} } } : spawn(
  `${root}edge/target/release/shulker-edge`,
  [
    "--http", `127.0.0.1:${HTTP}`, "--java", "127.0.0.1:25595", "--bedrock", `127.0.0.1:${RAKNET}`,
    "--signaling", `127.0.0.1:${SIGNALING}`, "--webrtc", `127.0.0.1:${WEBRTC}`, "--webrtc-public", `127.0.0.1:${WEBRTC}`,
    "--names", `${process.env.TMPDIR ?? "/tmp"}/shulker-nethernet-names.json`,
  ],
  { stdio: ["ignore", "inherit", "pipe"] },
);
edge.stderr.on("data", (d) => edgeLog.push(String(d)));
await sleep(500);

/** One HTTP request to the edge's signaling, as a client types `address` (raw: the Host is the player's). */
function signal(address, method, path, body = "") {
  return new Promise((ok, no) => {
    // (the public edge: over HTTPS, as a client that finds a certificate does)
    const s = PUBLIC ? tls.connect({ host: address, port: 19132, servername: address }) : net.connect(SIGNALING, "127.0.0.1");
    let got = "";
    s.on(PUBLIC ? "secureConnect" : "connect", () =>
      s.write(
        `${method} ${path} HTTP/1.1\r\nHost: ${address}:19132\r\nContent-Type: application/sdp\r\n` +
          `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      ),
    );
    s.on("data", (d) => (got += d));
    s.on("end", () => {
      const [head, ...rest] = got.split("\r\n\r\n");
      ok({ status: Number(head.split(" ")[1]), head, body: rest.join("\r\n\r\n") });
    });
    s.on("error", no);
    setTimeout(() => (s.destroy(), no(new Error("no response in 30 s"))), 30_000);
  });
}

/** A client peer as Minecraft's: two data channels, full ICE, its offer POSTed to `address`'s signaling. */
async function client(address) {
  const pc = new RTCPeerConnection({});
  pc.iceConnectionStateChange.subscribe((st) => say(`client ice: ${st}`));
  pc.connectionStateChange.subscribe((st) => say(`client connection: ${st}`));
  const reliable = pc.createDataChannel("ReliableDataChannel", { ordered: true });
  pc.createDataChannel("UnreliableDataChannel", { ordered: false, maxRetransmits: 0 });
  const opened = new Promise((ok) => reliable.stateChanged.subscribe((st) => st === "open" && ok()));
  await pc.setLocalDescription(await pc.createOffer());
  for (let i = 0; i < 100 && pc.iceGatheringState !== "complete"; i++) await sleep(50);
  const answer = await signal(address, "POST", `/v1/join/${Date.now()}`, pc.localDescription.sdp);
  return { pc, reliable, opened, answer };
}

async function relayTest() {
  // the server's peer: answers offers over HTTP, reached only on its own UDP port
  const serverPeers = [];
  const received = [];
  const fake = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      if (req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ name: "the test's server", protocol: 2225, version: "1.26.66", level: "t", players: 0, maxPlayers: 10, gameType: 0 }));
      }
      const pc = new RTCPeerConnection({});
      serverPeers.push(pc);
      pc.iceConnectionStateChange.subscribe((st) => say(`server ice: ${st}`));
      pc.connectionStateChange.subscribe((st) => say(`server connection: ${st}`));
      pc.onDataChannel.subscribe((ch) => ch.onMessage.subscribe((m) => {
        received.push(`${ch.label}: ${m}`);
        ch.send(`hello from the server, on ${ch.label}`);
      }));
      // (the client's own addresses are not reachable from a server, as on the internet: only the edge's way. They
      // stay in the offer, pointing nowhere: TEST-NET-1)
      const offer = body
        .split("\n")
        .map((l) => (l.startsWith("a=candidate") ? l.replace(/ (\S+) (\d+) typ /, " 192.0.2.1 $2 typ ") : l))
        .join("\n");
      await pc.setRemoteDescription({ type: "offer", sdp: offer });
      await pc.setLocalDescription(await pc.createAnswer());
      for (let i = 0; i < 100 && pc.iceGatheringState !== "complete"; i++) await sleep(50);
      const sdp = pc.localDescription.sdp;
      result.relay ??= {};
      result.relay.serverCandidates = sdp.split("\n").filter((l) => l.startsWith("a=candidate")).map((l) => l.trim().split(" ").slice(4, 6).join(":"));
      res.writeHead(200, { "Content-Type": "application/sdp" });
      res.end(sdp);
    });
  });
  await new Promise((ok) => fake.listen(0, "127.0.0.1", ok));
  const fakePort = fake.address().port;

  const tunnel = await Tunnel.connect(TUNNEL, await makeKey());
  const [given] = await tunnel.claim([], 1);
  if (given.status !== NAME_OK) throw new Error("no name");
  const address = tunnel.address(given.name);
  tunnel.onStream = (stream) =>
    void carry(stream, async () => {
      if (stream.kind === KIND_SIGNAL) return tcpLink(fakePort);
      if (stream.kind === KIND_WEBRTC) return datagramLink(async (port) => udpLink(port));
      throw new NotTaken(2);
    });
  const info = await signal(address, "GET", "/v1/join");
  result.relay = { ...result.relay, info: info.status, infoName: JSON.parse(info.body || "{}").name };
  const t = at();
  const c = await client(address);
  const candidates = c.answer.body.split("\n").filter((l) => l.startsWith("a=candidate")).map((l) => l.trim());
  result.relay.answerCandidates = candidates;
  await c.pc.setRemoteDescription({ type: "answer", sdp: c.answer.body });
  const state = await Promise.race([c.opened.then(() => "open"), sleep(30_000).then(() => "not open in 30 s")]);
  result.relay.channel = state;
  if (state === "open") {
    const reply = new Promise((ok) => c.reliable.onMessage.subscribe((m) => ok(String(m))));
    c.reliable.send("hello from the client");
    result.relay.reply = await Promise.race([reply, sleep(10_000).then(() => "(no reply)")]);
    result.relay.serverGot = received;
  }
  result.relay.seconds = +(at() - t).toFixed(1);
  say(`relay: ${JSON.stringify(result.relay)}`);
  await c.pc.close();
  for (const pc of serverPeers) await pc.close();
  tunnel.close();
  fake.close();
}

/** A TCP connection to 127.0.0.1:`port`, as the tab's GuestLink. */
function tcpLink(port) {
  return new Promise((ok, no) => {
    const s = net.connect(port, "127.0.0.1");
    const listeners = [];
    s.on("data", (d) => listeners.forEach((l) => l(new Uint8Array(d))));
    s.on("end", () => listeners.forEach((l) => l(null)));
    s.on("error", no);
    s.on("connect", () =>
      ok({
        send: (b) => s.write(b),
        onData: (l) => (listeners.push(l), () => {}),
        close: () => s.destroy(),
      }),
    );
  });
}

/** UDP to 127.0.0.1:`port`, as the guest's datagrams. */
const counts = { toServer: 0, fromServer: 0 };
async function udpLink(port) {
  const s = dgram.createSocket("udp4");
  await new Promise((ok) => s.bind(0, "127.0.0.1", ok));
  const listeners = [];
  result.relay.udpPort = port;
  result.relay.counts = counts;
  s.on("message", (m) => (counts.fromServer++, listeners.forEach((l) => l(new Uint8Array(m)))));
  return {
    send: (d) => (counts.toServer++, s.send(d, port, "127.0.0.1")),
    onData: (l) => (listeners.push(l), () => {}),
    close: () => s.close(),
  };
}

async function bdsTest() {
  const out = (result.bds = {});
  const s = await makeServer({
    label: "nethernet-bds",
    kind: "bedrock",
    version: "latest",
    net: { relay: `ws://127.0.0.1:${HTTP}/v1/wisp/` },
    properties: "allow-list=false\n",
  });
  try {
    await s.boot();
    await s.configure();
    out.start = await s.start();
    out.transport = (await s.sh("grep -E '^(transport|server-udp-ports)=' /srv/shulker/server.properties")).out;
    const tunnel = await Tunnel.connect(TUNNEL, await makeKey());
    const [given] = await tunnel.claim([], 1);
    const address = tunnel.address(given.name);
    tunnel.onStream = (stream) =>
      void carry(stream, async () => {
        if (stream.kind === KIND_SIGNAL) return s.vm.port(19132).connect();
        if (stream.kind === KIND_WEBRTC) return datagramLink((port) => s.vm.port(port).udp());
        if (stream.kind === KIND_BEDROCK) throw new NotTaken(2);
        throw new Error("not this test's");
      });
    const info = await signal(address, "GET", "/v1/join");
    out.info = { status: info.status, body: info.body.slice(0, 200) };
    const c = await client(address);
    out.offer = { status: c.answer.status, body: c.answer.body.slice(0, 120) };
    await c.pc.close();
    const unknown = await signal(`zzzzzz.${DOMAIN}`, "GET", "/v1/join");
    out.unknown = { status: unknown.status, name: JSON.parse(unknown.body || "{}").name };
    out.raknet = await raknetBot(address);
    say(`bds: ${JSON.stringify(out)}`);
    tunnel.close();
    await s.stop();
  } finally {
    s.dispose();
  }
}

/** A RakNet Bedrock bot (bedrock-protocol) at the edge's RakNet port, having typed `address`: what it was told. */
function raknetBot(address) {
  const bedrock = require(`${root}e2e/out/bedrock-bot/node_modules/bedrock-protocol`);
  return new Promise((done) => {
    const c = bedrock.createClient({ host: "127.0.0.1", port: RAKNET, offline: true, username: "shulker_bot", version: "1.26.60", raknetBackend: "jsp-raknet", skipPing: true });
    c.options.host = address;
    c.options.port = 19132;
    let ended = false;
    const end = (r) => {
      if (ended) return;
      ended = true;
      done(r);
      try {
        c.close();
      } catch {}
    };
    c.on("kick", (p) => end({ outcome: "kicked", message: p.message }));
    c.on("spawn", () => end({ outcome: "spawned" }));
    c.on("close", () => end({ outcome: "closed" }));
    setTimeout(() => end({ outcome: "timeout" }), 30_000);
  });
}

async function geyserTest() {
  const out = (result.geyser = {});
  const s = await makeServer({
    label: "nethernet-geyser",
    kind: "paper",
    version: "26.1.2",
    net: { relay: `ws://127.0.0.1:${HTTP}/v1/wisp/` },
    env: "SHULKER_GEYSER=true\n",
  });
  try {
    await s.boot();
    await s.configure();
    out.first = await s.start();
    await s.stop();
    // (Geyser's configuration is written at its first start: told to take logins Xbox did not sign, as the test's are)
    const cfg = "/srv/shulker/plugins/Geyser-Spigot/config.yml";
    out.config = (await s.sh(`sed -i 's/validate-bedrock-login: true/validate-bedrock-login: false/' ${cfg} && grep -c 'validate-bedrock-login: false' ${cfg}`)).out;
    out.second = await s.start();
    say(`geyser ready: ${JSON.stringify(out)}`);
    const tunnel = await Tunnel.connect(TUNNEL, await makeKey());
    const [given] = await tunnel.claim([], 1);
    const address = tunnel.address(given.name);
    let flows = 0;
    tunnel.onStream = (stream) =>
      void carry(stream, async () => {
        if (stream.kind === KIND_SIGNAL) return s.vm.port(19132).connect();
        if (stream.kind === KIND_WEBRTC) return (flows++, datagramLink((port) => s.vm.port(port).udp()));
        if (stream.kind === KIND_BEDROCK) return s.vm.port(19133).connect();
        throw new Error("not this test's");
      });
    const info = await signal(address, "GET", "/v1/join");
    out.info = { status: info.status, body: info.body.slice(0, 300) };
    const c = await client(address);
    out.offer = { status: c.answer.status, body: c.answer.body.slice(0, 160) };
    out.answerCandidates = c.answer.body.split("\n").filter((l) => l.startsWith("a=candidate")).map((l) => l.trim());
    if (/^v=0/.test(c.answer.body)) {
      await c.pc.setRemoteDescription({ type: "answer", sdp: c.answer.body.replace(/^a=identity:.*\r?\n/m, "") });
      out.channel = await Promise.race([c.opened.then(() => "open"), sleep(30_000).then(() => "not open in 30 s")]);
    }
    out.flows = flows;
    say(`geyser: ${JSON.stringify(out)}`);
    console.log("--- geyser's lines\n" + s.text.split("\n").filter((l) => /Geyser|NetherNet|WebRTC|signal/i.test(l)).slice(-12).join("\n"));
    await c.pc.close();
    tunnel.close();
    await s.stop();
  } finally {
    s.dispose();
  }
}

try {
  if (which === "geyser") await geyserTest();
  else if (which !== "bds") await relayTest();
  if (which === "bds" || which === "both") await bdsTest();
} catch (e) {
  result.error = String(e?.stack ?? e);
}
result.edgeLog = edgeLog.join("").split("\n").filter((l) => /signaling|webrtc|bedrock/.test(l)).slice(-12);
edge.kill();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
