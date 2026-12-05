// What the end-to-end tests share: a server on Shulker's image in a light machine of this program (Tidemark's SDK,
// Node.js), set up as the page sets it up (its settings written through the guest agent, shulker.service started),
// its console read; a bot; a clock.
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { createMachine, file } from "@tidemarksh/sdk";

const require = createRequire(import.meta.url);
export const mineflayer = require("mineflayer");

export const root = new URL("..", import.meta.url).pathname;
const t0 = Date.now();
export const at = () => (Date.now() - t0) / 1000;
export const say = (s) => process.stderr.write(`[${at().toFixed(1).padStart(6)} s] ${s}\n`);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A machine with a server of `kind`, `version`, `build` (not started yet), its files in e2e/out/`label`. */
export async function makeServer({ label, kind, version, build = "latest", net, properties = "", env = "", heap = 2048 }) {
  const out = `${root}e2e/out/${label}`;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const vm = await createMachine({
    kind: "x86_64-light",
    cpus: Number(process.env.CPUS ?? 4),
    memoryMib: Number(process.env.MEM ?? 4096),
    disks: [{ image: process.env.IMAGE ?? `${root}image/out/shulker-x86_64.qcow2`, at: file(`${out}/disk.qcow2`) }],
    ...(net !== undefined ? { net } : {}),
  });
  const s = { vm, out, text: "" };
  const waiters = [];
  vm.on("console", (bytes) => {
    const chunk = new TextDecoder().decode(bytes);
    appendFileSync(`${out}/console.log`, chunk);
    // (what is matched has no colours: the console's escapes come between the words)
    s.text += chunk.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "");
    for (const w of [...waiters]) {
      if (w.re.test(s.text.slice(w.from))) {
        waiters.splice(waiters.indexOf(w), 1);
        w.done();
      }
    }
  });
  /** Wait until the console says what `re` matches, after `from` (what it said so far). */
  s.until = (re, ms, from = s.text.length) =>
    new Promise((done, fail) => {
      if (re.test(s.text.slice(from))) return done();
      waiters.push({ re, from, done });
      setTimeout(() => fail(new Error(`not seen in ${ms / 1000} s: ${re}`)), ms);
    });
  s.sh = async (cmd) => {
    const r = await vm.exec("/bin/sh", ["-c", `${cmd} 2>&1`]);
    return { code: r.code, out: new TextDecoder().decode(r.stdout).trim() };
  };
  /** Boot, until the guest agent answers: when it did. */
  s.boot = async () => {
    await vm.start();
    for (;;) {
      try {
        await Promise.race([s.sh("true"), sleep(3000).then(() => Promise.reject(new Error("slow")))]);
        return at();
      } catch {
        if (at() > 600) throw new Error("the guest agent did not answer in 10 minutes");
        await sleep(1000);
      }
    }
  };
  s.configure = async () => {
    await vm.writeFile(
      "/etc/shulker/server.env",
      `SHULKER_KIND=${kind}\nSHULKER_VERSION=${version}\nSHULKER_BUILD=${build}\nSHULKER_EULA=true\nSHULKER_HEAP_MB=${heap}\n${env}`,
    );
    await vm.writeFile(
      "/etc/shulker/server.properties",
      `online-mode=false\nview-distance=8\nsimulation-distance=6\nspawn-protection=0\nlevel-seed=shulker\n${properties}`,
    );
  };
  /** Start the server: the seconds until it was installed, until it was ready, and what it said when it was. */
  s.start = async () => {
    const from = s.text.length;
    const t = at();
    const r = await s.sh("systemctl start shulker");
    if (r.code !== 0) throw new Error(`systemctl start shulker: ${r.out}`);
    await s.until(/\[shulker\] starting/, 1_800_000, from);
    const installed = +(at() - t).toFixed(1);
    await s.until(/Done \([\d.,]+s\)! For help|Listening on \/|Server started\./, 1_800_000, from);
    const ready = +(at() - t).toFixed(1);
    const said = (s.text.slice(from).match(/Done \([^)]*\)(?=! For help)/) ?? [""])[0];
    return { installed, ready, said };
  };
  /** Stop the server as the page does: the seconds it took, and the JVM caches it kept. */
  s.stop = async () => {
    const t = at();
    const r = await s.sh("systemctl stop shulker; ls -la /srv/shulker/.shulker/");
    const kept = r.out
      .split("\n")
      .filter((l) => /jvm\.(aot|jsa)/.test(l))
      .map((l) => {
        const f = l.trim().split(/\s+/);
        return `${f.at(-1)} ${(Number(f[4]) / 1048576).toFixed(0)} MiB`;
      });
    return { stopped: +(at() - t).toFixed(1), kept };
  };
  s.dispose = () => {
    vm.stop();
    vm.dispose();
  };
  return s;
}

/** A bot joins at `host`:`port` (the handshake naming `fakeHost` if given): seconds to spawn, chunks after 15 s. */
export async function join({ host, port, fakeHost, version, username = "shulker_bot" }) {
  const t = at();
  const bot = mineflayer.createBot({
    host,
    port,
    username,
    auth: "offline",
    ...(version ? { version } : {}),
    ...(fakeHost ? { fakeHost } : {}),
  });
  let chunks = 0;
  bot._client.on("map_chunk", () => chunks++);
  await new Promise((ok, no) => {
    bot.once("spawn", ok);
    bot.once("error", no);
    bot.once("kicked", (r) => no(new Error(`kicked: ${JSON.stringify(r).slice(0, 300)}`)));
    setTimeout(() => no(new Error("no spawn in 5 minutes")), 300_000);
  });
  const spawn = +(at() - t).toFixed(1);
  await sleep(15_000);
  const r = { spawn, chunks15s: chunks, ping: bot.player?.ping };
  bot.quit();
  await sleep(2000);
  return r;
}

const varint = (v) => {
  const out = [];
  for (v >>>= 0; ; v >>>= 7) {
    if (v < 0x80) return (out.push(v), out);
    out.push((v & 0x7f) | 0x80);
  }
};
const frame = (id, body) => {
  const inner = [...varint(id), ...body];
  return Buffer.from([...varint(inner.length), ...inner]);
};

/** The server list's answer (Status) at `host`:`port` for the address `address`, as a client asks it. */
export function status({ host, port, address, protocolVersion = 775 }) {
  return new Promise((ok, no) => {
    const socket = net.connect(port, host);
    const timer = setTimeout(() => (socket.destroy(), no(new Error("no status in 30 s"))), 30_000);
    let buf = Buffer.alloc(0);
    socket.on("connect", () => {
      const name = Buffer.from(address);
      socket.write(frame(0, [...varint(protocolVersion), ...varint(name.length), ...name, 0x63, 0xdd, 1]));
      socket.write(frame(0, []));
    });
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      // length, id 0, the JSON's length, the JSON
      const read = (b, at) => {
        let v = 0;
        for (let i = 0; i < 5; i++) {
          if (at + i >= b.length) return null;
          v |= (b[at + i] & 0x7f) << (7 * i);
          if (!(b[at + i] & 0x80)) return [v, at + i + 1];
        }
        return null;
      };
      const len = read(buf, 0);
      if (!len || buf.length < len[1] + len[0]) return;
      const id = read(buf, len[1]);
      const n = read(buf, id[1]);
      clearTimeout(timer);
      socket.destroy();
      ok(JSON.parse(buf.subarray(n[1], n[1] + n[0]).toString("utf8")));
    });
    socket.on("error", (e) => (clearTimeout(timer), no(e)));
  });
}

/** Move the page to `path` as its own links do (without loading it again: its servers keep running). */
export const nav = (page, path) =>
  page.evaluate((p) => {
    history.pushState(null, "", p + location.search);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);

/** The web app, driven as a host drives it (in English): `url` the site. */
export function host(page, url) {
  const phase = () => page.getByTestId("phase").innerText();
  return {
    phase,
    /** Make a server of `kind` and `version` (online mode off: the bot has no account), called `label` if given; it
     *  starts at once. Only the page's hash changes after the first time: its servers keep running. */
    async create(kind, version, label) {
      if (!page.url().startsWith(url)) await page.goto(`${url}servers/list?lang=en`);
      else await nav(page, "/servers/list");
      await page.getByTestId("new-server").click();
      if (label) await page.locator('dialog input[name="label"]').fill(label);
      await page.getByTestId("create-kind").selectOption(kind);
      const versions = page.getByTestId("create-version");
      await versions.locator(`option[value="${version}"]`).waitFor({ state: "attached", timeout: 30_000 });
      await versions.selectOption(version);
      await page.locator('dialog input[name="online-mode"]').setChecked(false, { force: true });
      await page.locator('dialog input[name="eula"]').setChecked(true, { force: true });
      await page.getByTestId("create-submit").click();
    },
    /** Wait until the server runs: the seconds it took. */
    async running(limit = 1800) {
      const t = at();
      let last = "";
      for (;;) {
        const p = await phase();
        if (p !== last) say(`phase: ${(last = p)}`);
        if (p === "Running") return +(at() - t).toFixed(1);
        if (p === "Failed") throw new Error(`failed: ${await page.locator(".hero-text .error").innerText().catch(() => "")}`);
        if (at() - t > limit) throw new Error(`not running in ${limit} s`);
        await sleep(2000);
      }
    },
    address: async () => (await page.getByTestId("address").innerText()).trim(),
    /** Show the server called `label` on the play tab. */
    async select(label) {
      await nav(page, "/servers/play");
      await page.locator(".chooser-button").click();
      await page.locator(".chooser-list button", { hasText: label }).click();
    },
    /** Type `line` on a server's console, as a person does: the console tab, the server chosen there (`label`, or
     *  the one shown), its terminal, then Enter. */
    async type(line, label) {
      await nav(page, "/servers/console");
      if (label) {
        await page.locator(".console-tab .chooser-button").click();
        await page.locator(".console-tab .chooser-list button", { hasText: label }).click();
      }
      await page.locator(".console .xterm").click();
      await page.keyboard.type(line);
      await page.keyboard.press("Enter");
      await nav(page, "/servers/play");
    },
    /** Start the shown server again (it is stopped). */
    start: () => page.getByTestId("play-button").click(),
    /** What the shown server's console said (a development build). */
    said: (label) =>
      page.evaluate(
        (l) => (l ? window.shulker.runners().find((r) => r.config.label === l) : window.shulker.runners()[0]).said,
        label,
      ),
    players: () => page.getByTestId("players").innerText().catch(() => ""),
    async stop() {
      await page.getByTestId("play-button").click();
      for (const until = at() + 600; (await phase()) !== "Stopped"; ) {
        if (at() > until) throw new Error("not stopped in 10 minutes");
        await sleep(1000);
      }
    },
    async remove() {
      page.once("dialog", (d) => d.accept());
      await nav(page, "/servers/list");
      await page.getByTestId("delete-server").first().click();
      await sleep(1000);
    },
  };
}
