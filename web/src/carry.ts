// A player's stream from the edge, carried to the guest's server: a connection to the server's port through the
// machine's own network (Tidemark's `port(n).connect()`), both ways until either side ends.

import type { PlayerStream } from "./tunnel.ts";

/** What `port(n).connect()` gives (Tidemark's GuestConnection). */
export interface GuestLink {
  send(bytes: Uint8Array): void;
  onData(listener: (bytes: Uint8Array | null) => void): () => void;
  close(): void;
}

/** A refusal to carry a stream, with the CLOSE's reason the edge is told. */
export class NotTaken extends Error {
  readonly reason: number;
  constructor(reason: number) {
    super("not taken");
    this.reason = reason;
  }
}

/** Carry `stream` to a connection `connect` opens for it; the stream is closed if it cannot be opened. */
export async function carry(stream: PlayerStream, connect: (stream: PlayerStream) => Promise<GuestLink>): Promise<void> {
  let link: GuestLink;
  try {
    link = await connect(stream);
  } catch (e) {
    stream.close(e instanceof NotTaken ? e.reason : 0);
    return;
  }
  let open = true;
  const end = () => {
    if (!open) return;
    open = false;
    link.close();
    stream.close();
  };
  link.onData((bytes) => (bytes === null ? end() : stream.send(bytes)));
  stream.onData((bytes) => (bytes === null ? end() : link.send(bytes)));
}
