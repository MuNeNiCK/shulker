// The tab's side of the tunnel to the edge (docs/tunnel.md; the edge's side is edge/src/frame.rs and host.rs). The
// edge says hello with a nonce; the tab claims its names with its key's signature of it, and asks for new ones; then
// the edge opens a stream for each player who comes to one of them. Either side sends at most WINDOW bytes of a
// stream ahead of the other's credit. Uses only WebSocket and WebCrypto: the same in a page and in Node.js.

const HELLO = 0x01;
const CLAIM = 0x02;
const NAMES = 0x03;
const RELEASE = 0x04;
const OPEN = 0x10;
const DATA = 0x11;
const CREDIT = 0x12;
const CLOSE = 0x13;
const ERROR = 0x7f;

const WINDOW = 256 * 1024;
const PIECE = 16 * 1024;
const CLAIM_CONTEXT = new TextEncoder().encode("shulker-claim:");

export const KIND_JAVA = 1;
export const KIND_BEDROCK = 2;
/** Bedrock's NetherNet signaling: an HTTP request to the guest's TCP 19132 */
export const KIND_SIGNAL = 3;
/** Bedrock's NetherNet media: the guest's UDP port (u16, big-endian), then datagrams each its length then its bytes */
export const KIND_WEBRTC = 4;
/** A stream's close: the end; the server does not take this kind of player */
export const CLOSE_END = 0;
export const CLOSE_NOT_TAKEN = 2;
export const NAME_OK = 0;
export const NAME_TAKEN = 1;
export const NAME_INVALID = 2;

/** A claim's answer for one name: the claimed ones in order, then the new ones. */
export interface NameStatus {
  status: number;
  name: string;
}

/** A player's connection, carried in the tunnel. */
export interface PlayerStream {
  readonly kind: number;
  /** the server's name the player came to */
  readonly name: string;
  /** the player's address, as the edge saw it */
  readonly peer: string;
  send(bytes: Uint8Array): void;
  /** what the player sends, and null at the end */
  onData(listener: (bytes: Uint8Array | null) => void): void;
  /** end the stream, saying why (CLOSE_END by default) */
  close(reason?: number): void;
}

/** A key the names are held by: Ed25519, kept by the page (IndexedDB) or the program. */
export function makeKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
}

const utf8 = new TextEncoder();
const text = new TextDecoder();

function short(s: string): Uint8Array {
  const b = utf8.encode(s).subarray(0, 255);
  const out = new Uint8Array(1 + b.length);
  out[0] = b.length;
  out.set(b, 1);
  return out;
}

function join(parts: (Uint8Array | number[])[]): Uint8Array<ArrayBuffer> {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function u32(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

class Stream implements PlayerStream {
  private listeners: ((bytes: Uint8Array | null) => void)[] = [];
  private early: (Uint8Array | null)[] = [];
  /** the bytes the tab may still send the edge */
  credit = WINDOW;
  /** what waits for credit */
  queue: Uint8Array[] = [];
  ended = false;
  private readonly tunnel: Tunnel;
  readonly id: number;
  readonly kind: number;
  readonly name: string;
  readonly peer: string;

  constructor(tunnel: Tunnel, id: number, kind: number, name: string, peer: string) {
    this.tunnel = tunnel;
    this.id = id;
    this.kind = kind;
    this.name = name;
    this.peer = peer;
  }

  send(bytes: Uint8Array): void {
    if (this.ended) return;
    for (let at = 0; at < bytes.length; at += PIECE) this.queue.push(bytes.slice(at, at + PIECE));
    this.flush();
  }

  flush(): void {
    while (this.queue.length > 0 && this.credit >= this.queue[0].length) {
      const piece = this.queue.shift()!;
      this.credit -= piece.length;
      this.tunnel.post(join([[DATA], u32(this.id), piece]));
    }
  }

  onData(listener: (bytes: Uint8Array | null) => void): void {
    this.listeners.push(listener);
    for (const piece of this.early) listener(piece);
    this.early = [];
  }

  deliver(piece: Uint8Array | null): void {
    if (this.listeners.length === 0) this.early.push(piece);
    else for (const l of this.listeners) l(piece);
    // (what the edge sent is passed on at once: it may send as much again)
    if (piece !== null && piece.length > 0) this.tunnel.post(join([[CREDIT], u32(this.id), u32(piece.length)]));
  }

  close(reason = 0): void {
    if (this.ended) return;
    this.ended = true;
    this.tunnel.post(join([[CLOSE], u32(this.id), [reason]]));
    this.tunnel.forget(this.id);
  }
}

export class Tunnel {
  private readonly streams = new Map<number, Stream>();
  private claims: ((names: NameStatus[]) => void)[] = [];
  /** a player came */
  onStream: (stream: PlayerStream) => void = (s) => s.close();
  /** another tab of the same key took a name; the tunnel closed (with the edge's reason, if it said one) */
  onLost: (name: string) => void = () => {};
  onClose: (reason: string) => void = () => {};
  private readonly ws: WebSocket;
  private readonly key: CryptoKeyPair;
  private readonly nonce: Uint8Array;
  /** the domain the names are under */
  readonly domain: string;

  private constructor(ws: WebSocket, key: CryptoKeyPair, nonce: Uint8Array, domain: string) {
    this.ws = ws;
    this.key = key;
    this.nonce = nonce;
    this.domain = domain;
    let reason = "";
    ws.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      const b = new Uint8Array(event.data);
      const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
      switch (b[0]) {
        case NAMES: {
          const list: NameStatus[] = [];
          let at = 2;
          for (let k = 0; k < b[1]; k++) {
            const status = b[at];
            const n = b[at + 1];
            list.push({ status, name: text.decode(b.subarray(at + 2, at + 2 + n)) });
            at += 2 + n;
          }
          const waiting = this.claims.shift();
          if (waiting) waiting(list);
          else for (const s of list) if (s.status === NAME_TAKEN) this.onLost(s.name);
          break;
        }
        case OPEN: {
          const id = view.getUint32(1, true);
          const kind = b[5];
          const n = b[6];
          const name = text.decode(b.subarray(7, 7 + n));
          const peer = text.decode(b.subarray(8 + n, 8 + n + b[7 + n]));
          const s = new Stream(this, id, kind, name, peer);
          this.streams.set(id, s);
          this.onStream(s);
          break;
        }
        case DATA:
          this.streams.get(view.getUint32(1, true))?.deliver(b.slice(5));
          break;
        case CREDIT: {
          const s = this.streams.get(view.getUint32(1, true));
          if (s) {
            s.credit += view.getUint32(5, true);
            s.flush();
          }
          break;
        }
        case CLOSE: {
          const id = view.getUint32(1, true);
          const s = this.streams.get(id);
          if (s) {
            s.ended = true;
            this.streams.delete(id);
            s.deliver(null);
          }
          break;
        }
        case ERROR:
          reason = text.decode(b.subarray(1));
          break;
      }
    };
    ws.onclose = () => {
      for (const s of this.streams.values()) {
        s.ended = true;
        s.deliver(null);
      }
      this.streams.clear();
      for (const c of this.claims) c([]);
      this.claims = [];
      this.onClose(reason);
    };
  }

  /** Connect to the edge's tunnel at `url` (`wss://…/v1/host`), as the holder of `key`'s names. */
  static connect(url: string, key: CryptoKeyPair): Promise<Tunnel> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      ws.onerror = () => reject(new Error(`the edge at ${url} cannot be reached`));
      ws.onclose = () => reject(new Error(`the edge at ${url} closed the connection`));
      ws.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        const b = new Uint8Array(event.data);
        if (b[0] !== HELLO || b.length < 33) {
          ws.close();
          reject(new Error("the edge did not say hello"));
          return;
        }
        resolve(new Tunnel(ws, key, b.slice(1, 33), text.decode(b.subarray(33))));
      };
    });
  }

  /** Hold `names` (this key's) and `fresh` new ones: what the edge said of each. */
  async claim(names: string[], fresh = 0): Promise<NameStatus[]> {
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", this.key.publicKey));
    const signature = new Uint8Array(
      await crypto.subtle.sign({ name: "Ed25519" }, this.key.privateKey, join([CLAIM_CONTEXT, this.nonce])),
    );
    const answer = new Promise<NameStatus[]>((resolve) => this.claims.push(resolve));
    this.post(join([[CLAIM], raw, signature, [names.length], ...names.map(short), [fresh]]));
    return answer;
  }

  /** Hold `names` no more (their servers stopped): the edge answers their players "offline". */
  release(names: string[]): void {
    this.post(join([[RELEASE], [names.length], ...names.map(short)]));
  }

  /** The address players type for `name`. */
  address(name: string): string {
    return `${name}.${this.domain}`;
  }

  post(frame: Uint8Array<ArrayBuffer>): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(frame);
  }

  forget(id: number): void {
    this.streams.delete(id);
  }

  close(): void {
    this.ws.close();
  }
}
