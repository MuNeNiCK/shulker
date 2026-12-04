// A Java Edition server's status (the server list's Status request), asked by the page straight at the guest's port:
// its players and version.

import type { GuestLink } from "./carry.ts";

export interface ServerStatus {
  online: number;
  max: number;
  players: string[];
  version: string;
}

function varint(v: number): number[] {
  const out: number[] = [];
  for (v >>>= 0; ; v >>>= 7) {
    if (v < 0x80) {
      out.push(v);
      return out;
    }
    out.push((v & 0x7f) | 0x80);
  }
}

function packet(id: number, body: number[]): Uint8Array {
  const inner = [...varint(id), ...body];
  return new Uint8Array([...varint(inner.length), ...inner]);
}

function readVarint(b: Uint8Array, at: number): [number, number] | null {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= b.length) return null;
    v |= (b[at + i] & 0x7f) << (7 * i);
    if (!(b[at + i] & 0x80)) return [v >>> 0, at + i + 1];
  }
  return null;
}

/** Ask the server `connect` reaches for its status (given up after `ms`). */
export async function askStatus(connect: () => Promise<GuestLink>, ms = 5000): Promise<ServerStatus> {
  const link = await connect();
  return new Promise((resolve, reject) => {
    let buf = new Uint8Array(0);
    const timer = setTimeout(() => {
      link.close();
      reject(new Error("no status"));
    }, ms);
    link.onData((piece) => {
      if (piece === null) {
        clearTimeout(timer);
        reject(new Error("closed"));
        return;
      }
      const next = new Uint8Array(buf.length + piece.length);
      next.set(buf);
      next.set(piece, buf.length);
      buf = next;
      const len = readVarint(buf, 0);
      if (!len || buf.length < len[1] + len[0]) return;
      const id = readVarint(buf, len[1]);
      const n = id && readVarint(buf, id[1]);
      clearTimeout(timer);
      link.close();
      if (!n) return reject(new Error("not a status"));
      try {
        const s = JSON.parse(new TextDecoder().decode(buf.subarray(n[1], n[1] + n[0])));
        resolve({
          online: s.players?.online ?? 0,
          max: s.players?.max ?? 0,
          players: (s.players?.sample ?? []).map((p: { name: string }) => p.name),
          version: s.version?.name ?? "",
        });
      } catch (e) {
        reject(e);
      }
    });
    const host = new TextEncoder().encode("localhost");
    // (the protocol's number does not matter to a status request)
    link.send(packet(0, [...varint(775), ...varint(host.length), ...host, 0x63, 0xdd, ...varint(1)]));
    link.send(packet(0, []));
  });
}

/** What `port(n).udp()` gives (Tidemark's GuestDatagrams). */
export interface GuestDatagrams {
  send(datagram: Uint8Array): void;
  onData(listener: (datagram: Uint8Array | null) => void): () => void;
  close(): void;
}

/** RakNet's mark of its messages before a connection. */
const RAKNET_MAGIC = [0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe, 0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78];

/** Ask a Bedrock server (its RakNet port, as `open` reaches it) for its players: RakNet's unconnected ping. */
export async function askBedrockStatus(open: () => Promise<GuestDatagrams>, ms = 5000): Promise<ServerStatus> {
  const link = await open();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      link.close();
      reject(new Error("no pong"));
    }, ms);
    link.onData((d) => {
      // the pong: 0x1C, the time (8), the server's id (8), the mark (16), the length (2), "MCPE;...;"
      if (d === null || d[0] !== 0x1c || d.length < 35) return;
      clearTimeout(timer);
      link.close();
      const fields = new TextDecoder().decode(d.subarray(35, 35 + ((d[33] << 8) | d[34]))).split(";");
      resolve({ online: Number(fields[4]) || 0, max: Number(fields[5]) || 0, players: [], version: fields[3] ?? "" });
    });
    const ping = new Uint8Array([0x01, 0, 0, 0, 0, 0, 0, 0, 1, ...RAKNET_MAGIC, 0, 0, 0, 0, 0, 0, 0, 7]);
    link.send(ping);
  });
}
