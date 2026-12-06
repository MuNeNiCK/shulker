// Where the page's parts are. A build for the public site names them (VITE_SHULKER_*); in development, the edge runs
// on this computer and the dev server serves the disk image (public/image, a link to image/out).

/** The edge's WebSockets: the tunnel at /v1/host, the servers' way out at /v1/wisp/. */
export const EDGE: string = import.meta.env.VITE_SHULKER_EDGE ?? "ws://127.0.0.1:8787";

/** The servers' disk image (read from its URL as the guest reads it: HTTP ranges, CORS). */
export const IMAGE: string =
  import.meta.env.VITE_SHULKER_IMAGE ?? new URL("/image/shulker-x86_64.qcow2", location.href).href;

/** A server's machine: processors, memory, and the server's heap within it. */
export const CPUS = 4;
export const MEMORY_MIB = 4096;
export const HEAP_MIB = 2048;

/** Where problems are reported. */
export const ISSUES = "https://github.com/MuNeNiCK/shulker/issues/new/choose";
