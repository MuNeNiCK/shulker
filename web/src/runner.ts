// A server running in this tab: its machine (a Tidemark light machine on Shulker's image, its disk in OPFS over the
// image read from its URL, its way out the edge's Wisp), its settings written through the guest agent, its console,
// and its name held at the edge while it runs.

import { type Machine, type TerminalLike, createMachine, opfs } from "@tidemarksh/sdk";
import { createSignal } from "solid-js";

import { CPUS, EDGE, HEAP_MIB, IMAGE, MEMORY_MIB } from "./config.ts";
import type { Edge } from "./edge.ts";
import { t } from "./i18n.ts";
import { proxyHeader } from "./proxy.ts";
import { NotTaken } from "./carry.ts";
import { datagramLink } from "./datagrams.ts";
import { CLOSE_NOT_TAKEN, KIND_BEDROCK, KIND_SIGNAL, KIND_WEBRTC } from "./tunnel.ts";
import { askStatus, type ServerStatus } from "./status.ts";
import { type ServerConfig, saveServer } from "./store.ts";

/** "open": the machine runs without the server (its files may be seen and changed) */
export type Phase = "stopped" | "booting" | "open" | "installing" | "starting" | "running" | "stopping" | "failed";

/** A file or folder in the server's folder. */
export interface ServerFile {
  name: string;
  folder: boolean;
  size: number;
  /** when it was last changed (ms since the epoch) */
  modified: number;
}

/** The server's folder in the guest. */
const SERVER_DIR = "/srv/shulker";

/** What the console keeps for a terminal attached later. */
const HISTORY_BYTES = 512 * 1024;

/** Bedrock Dedicated Server's names for the settings the page offers. */
const BEDROCK_KEYS: Record<string, string | null> = { motd: "server-name", "white-list": "allow-list", pvp: null };

const properties = (c: ServerConfig) =>
  Object.entries({ motd: `${c.label} (Shulker)`, ...c.properties })
    .flatMap(([k, v]): [string, string][] => {
      if (c.kind !== "bedrock" || !(k in BEDROCK_KEYS)) return [[k, v]];
      const key = BEDROCK_KEYS[k];
      return key ? [[key, v]] : [];
    })
    .map(([k, v]) => `${k}=${String(v).replace(/[\r\n]/g, " ")}`)
    .join("\n") + "\n";

/** `p`, or an error saying `why` after `ms`. */
function within<T>(ms: number, why: string, p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(why)), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

/** The port of Shulker's relay for Bedrock's RakNet players, in the guest. */
const BEDROCK_RELAY = 19133;
/** The TCP port of the server's NetherNet signaling (BDS's, or Geyser's), in the guest. */
const BEDROCK_SIGNALING = 19132;

/** How often the page asks a running server for its players. */
const STATUS_MS = 10_000;

export class Runner {
  readonly phase = createSignal<Phase>("stopped");
  /** why it failed, or what it does now */
  readonly detail = createSignal("");
  /** its players, while it runs */
  readonly status = createSignal<ServerStatus | undefined>(undefined);
  private polling: ReturnType<typeof setInterval> | undefined;
  /** its name at the edge, once given */
  readonly name: ReturnType<typeof createSignal<string | undefined>>;
  config: ServerConfig;
  private readonly edge: Edge;
  private vm: Machine | undefined;
  private history: Uint8Array[] = [];
  private historyBytes = 0;
  private screen: TerminalLike | undefined;
  private input: ((data: string) => void) | undefined;
  /** what the console said since the server was started, without colours */
  private said = "";
  /** the console's last line, not ended yet */
  private line = "";
  /** a Bedrock server's players, as its console says them (its answer to a ping does not) */
  private bedrockPlayers = new Set<string>();
  /** the server reads a PROXY protocol header before each connection (this run) */
  private proxyProtocol = false;
  /** lets go of the lock that keeps this server to one tab */
  private unlock: (() => void) | undefined;
  /** what the image's scripts do beyond the first image's (/opt/shulker/features), once the machine is up */
  private features: string[] = [];

  constructor(config: ServerConfig, edge: Edge) {
    this.config = config;
    this.edge = edge;
    this.name = createSignal(config.name);
  }

  private set(phase: Phase, detail = ""): void {
    this.phase[1](phase);
    this.detail[1](detail);
  }

  /** The console's output, to the terminal shown now and to the history. */
  private output(data: Uint8Array): void {
    this.history.push(data);
    this.historyBytes += data.length;
    while (this.historyBytes > HISTORY_BYTES && this.history.length > 1) this.historyBytes -= this.history.shift()!.length;
    this.screen?.write(data);
    const text = new TextDecoder().decode(data).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    this.said += text;
    if (this.config.kind === "bedrock") this.bedrockLines(text);
    if (this.said.length > 65536) this.said = this.said.slice(-32768);
    const phase = this.phase[0]();
    if (phase === "installing" && /\[shulker\] starting/.test(this.said)) this.set("starting");
    if (phase === "starting" && /Done \([\d.,]+s\)! For help|Listening on \/|Server started\./.test(this.said)) void this.ready();
    if (/\[shulker\] [^\n]*(?:no such|has no|does not match|unknown server kind|no build|no server)[^\n]*/.test(this.said) && phase !== "failed") {
      const line = this.said.match(/\[shulker\] ([^\n]*)/g)?.at(-1) ?? "";
      this.set("failed", line.replace("[shulker] ", ""));
    }
  }

  /** Bedrock Dedicated Server's "Player connected: NAME, xuid: ..." and "Player disconnected: NAME, ...". */
  private bedrockLines(text: string): void {
    const lines = (this.line + text).split(/\r?\n/);
    this.line = lines.pop() ?? "";
    let changed = false;
    for (const l of lines) {
      const m = /Player (connected|disconnected): ([^,]+),/.exec(l);
      if (!m) continue;
      if (m[1] === "connected") this.bedrockPlayers.add(m[2]);
      else this.bedrockPlayers.delete(m[2]);
      changed = true;
    }
    if (changed && this.phase[0]() === "running") this.bedrockStatus();
  }

  private bedrockStatus(): void {
    this.status[1]({
      online: this.bedrockPlayers.size,
      max: Number(this.config.properties["max-players"]) || 10,
      players: [...this.bedrockPlayers],
      version: "",
    });
  }

  /** Show the console in `terminal` (what it said so far first); returns a function that hides it. */
  show(terminal: TerminalLike): () => void {
    for (const piece of this.history) terminal.write(piece);
    this.screen = terminal;
    const typing = terminal.onData((data) => this.input?.(data));
    return () => {
      typing.dispose();
      if (this.screen === terminal) this.screen = undefined;
    };
  }

  /** Hold this server's lock (its disk is used by one tab at a time): false if another tab holds it. */
  private lock(): Promise<boolean> {
    return new Promise((resolve) => {
      void navigator.locks.request(`shulker-server-${this.config.id}`, { ifAvailable: true }, (held) => {
        if (!held) {
          resolve(false);
          return;
        }
        resolve(true);
        return new Promise<void>((release) => (this.unlock = release));
      });
    });
  }

  /** Start the server: the machine first, unless it runs already (without the server). */
  async start(): Promise<void> {
    const phase = this.phase[0]();
    if (phase === "open") return this.launch();
    if (phase !== "stopped" && phase !== "failed") return;
    if (await this.boot()) await this.launch();
  }

  /** Start the machine alone, to see and change the server's files. */
  async open(): Promise<void> {
    const phase = this.phase[0]();
    if (phase !== "stopped" && phase !== "failed") return;
    if (!(await this.boot())) return;
    // (an image that starts the server with the machine: stopped, the page starting it when asked)
    if (!this.features.includes("manual-start")) await this.vm?.exec("/bin/systemctl", ["stop", "shulker"]);
    this.set("open");
  }

  /** The machine started and its guest agent answering: true; false, the failure shown. */
  private async boot(): Promise<boolean> {
    if (!(await this.lock())) {
      this.set("failed", t("error.otherTab"));
      return false;
    }
    this.set("booting");
    try {
      if (!this.config.name) {
        this.config = { ...this.config, name: await this.edge.newName() };
        await saveServer(this.config);
        this.name[1](this.config.name);
      }
      const vm = await within(120_000, t("error.machine"), createMachine({
        kind: "x86_64-light",
        cpus: CPUS,
        memoryMib: MEMORY_MIB,
        disks: [
          { image: this.config.image ?? IMAGE, lazy: true, at: opfs(`shulker/servers/${this.config.id}/disk.qcow2`) },
        ],
        net: { relay: `${EDGE}/v1/wisp/` },
      }));
      this.vm = vm;
      // (the console through a terminal of the runner's own: kept for a terminal shown later)
      vm.attachTerminal({
        write: (data) => this.output(typeof data === "string" ? new TextEncoder().encode(data) : data),
        onData: (listener) => {
          this.input = listener;
          return { dispose: () => (this.input = undefined) };
        },
      });
      vm.on("state", (s) => {
        if (s === "stopped" || s === "error") void this.gone(s === "error" ? "the machine stopped with an error" : "");
      });
      await within(120_000, t("error.machine"), vm.start());
      await this.agent(vm);
      // (what the image's scripts do beyond the first image's)
      this.features = await vm.readFile("/opt/shulker/features").then(
        (b) => new TextDecoder().decode(b).split("\n"),
        () => [] as string[],
      );
      return true;
    } catch (e) {
      this.fail(e);
      return false;
    }
  }

  /** Start the server on the machine (up, its agent answering): its settings written first. */
  private async launch(): Promise<void> {
    const vm = this.vm;
    if (!vm) return;
    this.said = "";
    this.line = "";
    this.bedrockPlayers.clear();
    try {
      const c = this.config;
      const proxy = this.features.includes("proxy-protocol") && ["paper", "folia", "purpur"].includes(c.kind);
      const geyser = this.features.includes("geyser") && !!c.geyser && ["paper", "purpur"].includes(c.kind);
      await vm.writeFile(
        "/etc/shulker/server.env",
        `SHULKER_KIND=${c.kind}\nSHULKER_VERSION=${c.version}\nSHULKER_BUILD=${c.build}\nSHULKER_EULA=true\nSHULKER_HEAP_MB=${HEAP_MIB}\n` +
          (proxy ? "SHULKER_PROXY_PROTOCOL=true\n" : "") +
          (geyser ? "SHULKER_GEYSER=true\n" : ""),
      );
      await vm.writeFile("/etc/shulker/server.properties", properties(c));
      this.set("installing");
      const r = await vm.exec("/bin/systemctl", ["start", "shulker"]);
      if (r.code !== 0) throw new Error(new TextDecoder().decode(r.stderr) || "the server did not start");
    } catch (e) {
      this.fail(e);
    }
  }

  private fail(e: unknown): void {
    this.set("failed", e instanceof Error ? e.message : String(e));
    if (this.vm) this.vm.stop();
    else this.release();
  }

  private release(): void {
    this.unlock?.();
    this.unlock = undefined;
  }

  /** Wait until the guest agent answers. */
  private async agent(vm: Machine): Promise<void> {
    for (const until = Date.now() + 600_000; ; ) {
      try {
        await Promise.race([
          vm.exec("/bin/true"),
          new Promise((_, no) => setTimeout(() => no(new Error("slow")), 3000)),
        ]);
        return;
      } catch {
        if (Date.now() > until) throw new Error("the machine did not come up in 10 minutes");
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  private async ready(): Promise<void> {
    const vm = this.vm;
    const name = this.config.name;
    if (!vm || !name) return;
    this.set("running");
    clearInterval(this.polling);
    this.proxyProtocol = await vm.readFile("/run/shulker/proxy-protocol").then(
      () => true,
      () => false,
    );
    if (this.config.kind === "bedrock") {
      this.bedrockStatus();
    } else {
      const ask = () =>
        askStatus(() => this.connect(vm)).then(
          (s) => this.status[1](s),
          () => {},
        );
      void ask();
      this.polling = setInterval(() => void ask(), STATUS_MS);
    }
    try {
      await this.edge.hold(name, async (stream) => {
        switch (stream.kind) {
          case KIND_BEDROCK:
            // (RakNet players: Geyser takes them, through Shulker's relay; BDS speaks NetherNet only)
            if (this.config.kind === "bedrock") throw new NotTaken(CLOSE_NOT_TAKEN);
            return vm.port(BEDROCK_RELAY).connect();
          case KIND_SIGNAL:
            return vm.port(BEDROCK_SIGNALING).connect();
          case KIND_WEBRTC:
            return datagramLink((port) => vm.port(port).udp());
          default:
            return this.connect(vm, stream.peer);
        }
      });
    } catch (e) {
      this.detail[1](e instanceof Error ? e.message : String(e));
    }
  }

  /** Stop the server as its own stop command does (the world saved), then the machine (or the machine alone). */
  async stop(): Promise<void> {
    const vm = this.vm;
    if (!vm || this.phase[0]() === "stopping") return;
    this.set("stopping");
    if (this.config.name) this.edge.release(this.config.name);
    // (the power button: the guest stops the server, which saves its world, then powers off)
    await vm.shutdown();
  }

  /** A connection to the server's port: for a player at `peer` (as the edge saw it), or the page's own. */
  private async connect(vm: Machine, peer?: string) {
    const link = await vm.port(25565).connect();
    if (this.proxyProtocol) link.send(proxyHeader(peer));
    return link;
  }

  /** Its settings changed: kept, and used from its next start. */
  async configure(properties: Record<string, string>, geyser = this.config.geyser): Promise<void> {
    this.config = { ...this.config, properties, geyser };
    await saveServer(this.config);
  }

  /** A line to its console, as if typed there. */
  async command(line: string): Promise<void> {
    await this.vm?.exec("/opt/shulker/bin/shulker-cmd", [line]);
  }

  /** Its world as a .tar.gz: saved first, written out while it runs. */
  async exportWorld(): Promise<Blob> {
    const vm = this.vm;
    if (!vm || this.phase[0]() !== "running") throw new Error("the server is not running");
    await this.command("save-off");
    await this.command("save-all flush");
    await new Promise((r) => setTimeout(r, 5000));
    try {
      const r = await vm.exec("/bin/sh", [
        "-c",
        "cd /srv/shulker && tar -czf /tmp/world.tgz $(ls -d world world_nether world_the_end 2>/dev/null)",
      ]);
      if (r.code !== 0) throw new Error(new TextDecoder().decode(r.stderr) || "tar failed");
      const bytes = await vm.readFile("/tmp/world.tgz");
      await vm.exec("/bin/rm", ["-f", "/tmp/world.tgz"]);
      return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/gzip" });
    } finally {
      await this.command("save-on");
    }
  }

  /** Put the world in `file` (a .tar.gz `exportWorld` made) in place of the server's: the server is stopped while
   *  it is, and started again. */
  async importWorld(file: Blob): Promise<void> {
    const vm = this.vm;
    if (!vm || this.phase[0]() !== "running") throw new Error("the server is not running");
    await vm.writeFile("/tmp/world.tgz", new Uint8Array(await file.arrayBuffer()));
    this.set("stopping", "ワールドを入れ替えています");
    if (this.config.name) this.edge.release(this.config.name);
    clearInterval(this.polling);
    const r = await vm.exec("/bin/sh", [
      "-c",
      "systemctl stop shulker && cd /srv/shulker && rm -rf world world_nether world_the_end && tar -xzf /tmp/world.tgz && chown -R minecraft:minecraft /srv/shulker && rm -f /tmp/world.tgz",
    ]);
    if (r.code !== 0) {
      this.set("failed", new TextDecoder().decode(r.stderr) || "the world could not be put in place");
      return;
    }
    this.said = "";
    this.set("installing");
    await vm.exec("/bin/systemctl", ["start", "shulker"]);
  }

  /** The guest path of `path` (names under the server's folder; none may be "", "." or "..", or hold a "/"). */
  private where(path: string[]): string {
    for (const n of path) if (!n || n === "." || n === ".." || n.includes("/") || n.includes("\0")) throw new Error(`a bad name: ${n}`);
    return [SERVER_DIR, ...path].join("/");
  }

  private machine(): Machine {
    const p = this.phase[0]();
    if (!this.vm || p === "booting" || p === "stopping") throw new Error(t("files.noMachine"));
    return this.vm;
  }

  private async run(args: string[]): Promise<string> {
    const r = await this.machine().exec(args[0], args.slice(1));
    if (r.code !== 0) throw new Error(new TextDecoder().decode(r.stderr).trim() || `${args[0]} failed`);
    return new TextDecoder().decode(r.stdout);
  }

  /** The files and folders in the folder `path` of the server's folder (folders first, then by name). */
  async listFiles(path: string[]): Promise<ServerFile[]> {
    const out = await this.run(["/usr/bin/find", this.where(path), "-mindepth", "1", "-maxdepth", "1", "-printf", "%y\t%s\t%T@\t%f\\0"]);
    return out
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [type, size, modified, ...name] = line.split("\t");
        return { name: name.join("\t"), folder: type === "d", size: Number(size), modified: Number(modified) * 1000 };
      })
      .sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
  }

  /** The file `path`'s bytes. */
  async readServerFile(path: string[]): Promise<Uint8Array> {
    return this.machine().readFile(this.where(path));
  }

  /** Write `bytes` to the file `path` (its folders made), the server's own. */
  async writeServerFile(path: string[], bytes: Uint8Array): Promise<void> {
    const at = this.where(path);
    await this.run(["/usr/bin/install", "-d", "-o", "minecraft", "-g", "minecraft", this.where(path.slice(0, -1))]);
    await this.machine().writeFile(at, bytes);
    await this.run(["/usr/bin/chown", "minecraft:minecraft", at]);
  }

  /** Make the folder `path` (and those above it), the server's own. */
  async makeServerFolder(path: string[]): Promise<void> {
    await this.run(["/usr/bin/install", "-d", "-o", "minecraft", "-g", "minecraft", this.where(path)]);
  }

  /** Remove the file or folder `path` (a folder with all in it). */
  async removeServerFile(path: string[]): Promise<void> {
    if (path.length === 0) throw new Error("not the server's folder itself");
    await this.run(["/bin/rm", "-rf", "--", this.where(path)]);
  }

  private async gone(why: string): Promise<void> {
    this.release();
    clearInterval(this.polling);
    this.status[1](undefined);
    if (this.config.name) this.edge.release(this.config.name);
    this.vm?.dispose();
    this.vm = undefined;
    this.input = undefined;
    // (a machine stopped after a failure: the failure and its reason stay shown)
    if (!why && this.phase[0]() === "failed") return;
    this.set(why ? "failed" : "stopped", why);
  }
}
