// A server of KIND and VERSION on Shulker's image (image/out), in a light machine of this program (Tidemark's SDK,
// Node.js; its internet straight through this computer's sockets), set up as the page sets it up. A bot (mineflayer,
// offline mode) joins through a bridge on 127.0.0.1 to the guest's port; the server is stopped as the page stops it
// (which writes its AOT cache), started again and joined again. Prints what it measured as `RESULT {...}`.
//
//   node e2e/server.mjs KIND VERSION [BUILD]     (CPUS, MEM: the machine's processors and MiB; AOT=off: no cache;
//                                                ROUNDS=1: the first start only)
import { writeFileSync } from "node:fs";
import net from "node:net";
import { join, makeServer, say } from "./lib.mjs";

const [kind = "paper", version = "26.1.2", build = "latest"] = process.argv.slice(2);
const aot = process.env.AOT === "off" ? "SHULKER_AOT=off\n" : "";
const result = { kind, version, build, aot: aot ? "off" : "on" };
const s = await makeServer({ label: `${kind}-${version}${aot ? "-noaot" : ""}`, kind, version, build });

// the bridge: this computer's port to the guest's 25565
const bridge = net.createServer(async (socket) => {
  let conn;
  try {
    conn = await s.vm.port(25565).connect();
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

try {
  result.agent = await s.boot();
  say("the guest agent answers");
  await s.configure();
  if (aot) await s.sh(`echo SHULKER_AOT=off >> /etc/shulker/server.env`);
  for (const label of process.env.ROUNDS === "1" ? ["first"] : ["first", "second"]) {
    result[label] = await s.start();
    say(`${label}: ${JSON.stringify(result[label])}`);
    result[`${label}Join`] = await join({ host: "127.0.0.1", port, version });
    say(`${label}: joined ${JSON.stringify(result[`${label}Join`])}`);
    result[`${label}Stop`] = await s.stop();
    say(`${label}: stopped ${JSON.stringify(result[`${label}Stop`])}`);
  }
  result.disk = (await s.sh("du -sh /srv/shulker /var/cache/shulker; df -h / | tail -1")).out.split("\n");
} catch (e) {
  result.error = String(e?.stack ?? e);
  result.consoleTail = s.text.slice(-3000);
}
bridge.close();
s.dispose();
writeFileSync(`${s.out}/result.json`, JSON.stringify(result, null, 2));
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
