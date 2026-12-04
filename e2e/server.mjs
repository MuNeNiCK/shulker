// A server of KIND and VERSION on Shulker's image (image/out), in a light machine of this program (Tidemark's SDK,
// Node.js; its internet straight through this computer's sockets), as the page will run it: the settings written
// through the guest agent, shulker.service started, its console read. Then a bot (mineflayer, offline mode) joins
// through a bridge on 127.0.0.1 to the guest's port, the server is stopped as the page stops it (which writes its
// AOT cache), started again and joined again. Prints what it measured as `RESULT {...}`.
//
//   node e2e/server.mjs KIND VERSION [BUILD]     (CPUS, MEM, HEAP: the machine's processors, MiB, the server's heap)
import { mkdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
import { createMachine, file } from "@tidemarksh/sdk";

const require = createRequire(import.meta.url);
const mineflayer = require("mineflayer");

const [kind = "paper", version = "26.1.2", build = "latest"] = process.argv.slice(2);
const root = new URL("..", import.meta.url).pathname;
const out = `${root}e2e/out/${kind}-${version}`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const at = () => (Date.now() - t0) / 1000;
const say = (s) => process.stderr.write(`[${at().toFixed(1).padStart(6)} s] ${s}\n`);
const result = { kind, version, build };

const vm = await createMachine({
  kind: "x86_64-light",
  cpus: Number(process.env.CPUS ?? 4),
  memoryMib: Number(process.env.MEM ?? 4096),
  disks: [{ image: `${root}image/out/shulker-x86_64.qcow2`, at: file(`${out}/disk.qcow2`) }],
});
let consoleText = "";
const waiters = [];
vm.on("console", (bytes) => {
  const s = new TextDecoder().decode(bytes);
  // (what is matched has no colours: the console's escapes come between the words)
  consoleText += s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "");
  appendFileSync(`${out}/console.log`, s);
  for (const w of [...waiters]) if (w.re.test(consoleText.slice(w.from))) (waiters.splice(waiters.indexOf(w), 1), w.done());
});
/** Wait until the console says what `re` matches, after what it said so far. */
const until = (re, ms, from = consoleText.length) =>
  new Promise((done, fail) => {
    if (re.test(consoleText.slice(from))) return done();
    const w = { re, from, done };
    waiters.push(w);
    setTimeout(() => fail(new Error(`not seen in ${ms / 1000} s: ${re}`)), ms);
  });
const sh = async (cmd) => {
  const r = await vm.exec("/bin/sh", ["-c", `${cmd} 2>&1`]);
  return { code: r.code, out: new TextDecoder().decode(r.stdout).trim() };
};

await vm.start();
for (;;) {
  try {
    await Promise.race([sh("true"), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 3000))]);
    break;
  } catch {
    if (at() > 600) throw new Error("the guest agent did not answer in 10 minutes");
    await new Promise((r) => setTimeout(r, 1000));
  }
}
result.agent = at();
say(`the guest agent answers`);

const heap = Number(process.env.HEAP ?? 2048);
await vm.writeFile(
  "/etc/shulker/server.env",
  `SHULKER_KIND=${kind}\nSHULKER_VERSION=${version}\nSHULKER_BUILD=${build}\nSHULKER_EULA=true\nSHULKER_HEAP_MB=${heap}\n`,
);
await vm.writeFile(
  "/etc/shulker/server.properties",
  "online-mode=false\nview-distance=8\nsimulation-distance=6\nspawn-protection=0\nlevel-seed=shulker\n",
);

const start = async (label) => {
  const from = consoleText.length;
  const t = at();
  const r = await sh("systemctl start shulker");
  if (r.code !== 0) throw new Error(`systemctl start shulker: ${r.out}`);
  await until(/\[shulker\] starting/, 1_800_000, from);
  result[`${label}Install`] = +(at() - t).toFixed(1);
  say(`${label}: installed after ${result[`${label}Install`]} s`);
  await until(/Done \(\d/, 1_800_000, from);
  result[`${label}Ready`] = +(at() - t).toFixed(1);
  result[`${label}Said`] = (consoleText.slice(from).match(/Done \([^)]*\)/) ?? [""])[0];
  say(`${label}: ready after ${result[`${label}Ready`]} s (${result[`${label}Said`]})`);
};

// the bridge: this computer's port to the guest's 25565
const bridge = net.createServer(async (socket) => {
  let conn;
  try {
    conn = await vm.port(25565).connect();
  } catch (e) {
    say(`bridge: ${e}`);
    socket.destroy();
    return;
  }
  conn.onData((b) => (b === null ? socket.end() : socket.write(b)));
  socket.on("data", (b) => conn.send(new Uint8Array(b)));
  socket.on("close", () => conn.close());
  socket.on("error", () => conn.close());
});
await new Promise((r) => bridge.listen(0, "127.0.0.1", r));
const port = bridge.address().port;

const join = async (label) => {
  const t = at();
  const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: "shulker_bot", auth: "offline" });
  let chunks = 0;
  bot._client.on("map_chunk", () => chunks++);
  await new Promise((ok, no) => {
    bot.once("spawn", ok);
    bot.once("error", no);
    bot.once("kicked", (r) => no(new Error(`kicked: ${JSON.stringify(r).slice(0, 300)}`)));
    setTimeout(() => no(new Error("no spawn in 5 minutes")), 300_000);
  });
  result[`${label}Spawn`] = +(at() - t).toFixed(1);
  await new Promise((r) => setTimeout(r, 15_000));
  result[`${label}Chunks15s`] = chunks;
  result[`${label}Ping`] = bot.player?.ping;
  say(`${label}: spawned after ${result[`${label}Spawn`]} s; ${chunks} chunks 15 s later, ping ${bot.player?.ping} ms`);
  bot.quit();
  await new Promise((r) => setTimeout(r, 2000));
};

const stop = async (label) => {
  const t = at();
  const r = await sh("systemctl stop shulker; systemctl is-active shulker; ls -la /srv/shulker/.shulker/");
  result[`${label}Stop`] = +(at() - t).toFixed(1);
  result[`${label}Kept`] = r.out.split("\n").filter((l) => /jvm\.(aot|jsa)/.test(l)).map((l) => l.trim().split(/\s+/).slice(4, 5).concat(l.trim().split(/\s+/).slice(-1)).join(" "));
  say(`${label}: stopped after ${result[`${label}Stop`]} s; kept ${JSON.stringify(result[`${label}Kept`])}`);
};

try {
  await start("first");
  await join("first");
  await stop("first");
  await start("second");
  await join("second");
  await stop("second");
  result.disk = (await sh("du -sh /srv/shulker /var/cache/shulker; df -h / | tail -1")).out.split("\n");
} catch (e) {
  result.error = String(e?.stack ?? e);
  result.consoleTail = consoleText.slice(-3000);
}
bridge.close();
vm.stop();
vm.dispose();
writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 2));
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
