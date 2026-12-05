// A NetherNet player's media as a stream of bytes (what the tunnel carries) on one side, and UDP datagrams to the
// guest's port on the other: the stream begins with the port (u16, big-endian), then each datagram is its length (u32,
// little-endian) then its bytes, both ways.

import type { GuestLink } from "./carry.ts";

/** What `port(n).udp()` gives (Tidemark's GuestDatagrams). */
export interface GuestDatagrams {
  send(datagram: Uint8Array): void;
  onData(listener: (datagram: Uint8Array | null) => void): () => void;
  close(): void;
}

const MAX = 65535;

/** A link that turns the stream's bytes into datagrams to the port `open` reaches (once the port is known). */
export function datagramLink(open: (port: number) => Promise<GuestDatagrams>): GuestLink {
  let buf = new Uint8Array(0);
  let udp: GuestDatagrams | undefined;
  let opening: Promise<void> | undefined;
  let closed = false;
  const queue: Uint8Array[] = [];
  const listeners: ((bytes: Uint8Array | null) => void)[] = [];
  const emit = (b: Uint8Array | null) => {
    for (const l of listeners) l(b);
  };
  const end = () => {
    if (closed) return;
    closed = true;
    udp?.close();
    emit(null);
  };
  const deliver = (d: Uint8Array) => (udp ? udp.send(d) : queue.push(d));
  const take = () => {
    for (;;) {
      if (buf.length < 4) return;
      const n = buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24);
      if (n < 0 || n > MAX) return end();
      if (buf.length < 4 + n) return;
      deliver(buf.slice(4, 4 + n));
      buf = buf.slice(4 + n);
    }
  };
  return {
    send(bytes: Uint8Array) {
      if (closed) return;
      const next = new Uint8Array(buf.length + bytes.length);
      next.set(buf);
      next.set(bytes, buf.length);
      buf = next;
      if (!opening) {
        if (buf.length < 2) return;
        const port = (buf[0] << 8) | buf[1];
        buf = buf.slice(2);
        opening = open(port).then(
          (u) => {
            if (closed) return u.close();
            udp = u;
            u.onData((d) => {
              if (d === null) return end();
              const framed = new Uint8Array(4 + d.length);
              new DataView(framed.buffer).setUint32(0, d.length, true);
              framed.set(d, 4);
              emit(framed);
            });
            for (const d of queue.splice(0)) u.send(d);
          },
          () => end(),
        );
      }
      take();
    },
    onData(listener) {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    close: end,
  };
}
