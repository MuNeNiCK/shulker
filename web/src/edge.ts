// The page's one tunnel to the edge: the names of the servers running in this tab, and their players carried to them.
// Connected again (and the names claimed again) when it closes.

import { createSignal } from "solid-js";

import { type GuestLink, carry } from "./carry.ts";
import { EDGE } from "./config.ts";
import { hostKey } from "./store.ts";
import { NAME_OK, type PlayerStream, Tunnel } from "./tunnel.ts";

const RETRY_MS = [1000, 2000, 5000, 10000, 30000];

export class Edge {
  private tunnel: Tunnel | undefined;
  private connecting: Promise<Tunnel> | undefined;
  /** name → how to reach that server's port for a player */
  private readonly routes = new Map<string, (stream: PlayerStream) => Promise<GuestLink>>();
  private failures = 0;
  readonly connected = createSignal(false);
  /** the domain the names are under, once the edge said it */
  readonly domain = createSignal("");

  private open(): Promise<Tunnel> {
    if (this.tunnel) return Promise.resolve(this.tunnel);
    this.connecting ??= (async () => {
      try {
        const t = await Tunnel.connect(`${EDGE}/v1/host`, await hostKey());
        this.failures = 0;
        t.onStream = (stream) => {
          const route = this.routes.get(stream.name);
          if (route) void carry(stream, route);
          else stream.close();
        };
        t.onLost = (name) => this.routes.delete(name);
        t.onClose = () => {
          this.tunnel = undefined;
          this.connected[1](false);
          if (this.routes.size > 0) this.retry();
        };
        this.tunnel = t;
        this.connected[1](true);
        this.domain[1](t.domain);
        if (this.routes.size > 0) await t.claim([...this.routes.keys()]);
        return t;
      } finally {
        this.connecting = undefined;
      }
    })();
    return this.connecting;
  }

  private retry(): void {
    const wait = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)];
    setTimeout(() => void this.open().catch(() => this.retry()), wait);
  }

  /** A new name for a server. */
  async newName(): Promise<string> {
    const t = await this.open();
    const [given] = await t.claim([], 1);
    if (!given || given.status !== NAME_OK) throw new Error("the edge gave no name");
    // (held until its server runs)
    t.release([given.name]);
    return given.name;
  }

  /** Take `name`'s players to the server `connect` reaches. */
  async hold(name: string, connect: (stream: PlayerStream) => Promise<GuestLink>): Promise<void> {
    this.routes.set(name, connect);
    const t = await this.open();
    const [answer] = await t.claim([name]);
    if (!answer || answer.status !== NAME_OK) {
      this.routes.delete(name);
      throw new Error(`the edge did not give ${name} to this tab`);
    }
  }

  /** `name`'s server stopped: the edge answers its players "offline". */
  release(name: string): void {
    this.routes.delete(name);
    this.tunnel?.release([name]);
  }

  address(name: string): string {
    return `${name}.${this.domain[0]() || "…"}`;
  }
}
