// The PROXY protocol (version 2) header the page puts before a connection to a server that reads it: the player's
// address, as the edge saw it, so the server sees each player's own address instead of the machine's gateway. The
// page's own connections (its status questions) send the LOCAL form: no address.

const SIGNATURE = [0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a];
/** The guest's address and the server's port, as the destination. */
const GUEST = [10, 0, 2, 15];

function ipv4(text: string): number[] | undefined {
  const parts = text.split(".").map(Number);
  return parts.length === 4 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255) ? parts : undefined;
}

function ipv6(text: string): number[] | undefined {
  // (a dotted IPv4 address at the end is two groups)
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  let groups = text;
  if (tail) {
    const v4 = ipv4(tail[1]);
    if (!v4) return undefined;
    groups = `${text.slice(0, -tail[1].length)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = groups.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const bytes: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return undefined;
    const n = parseInt(g, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  return bytes;
}

/** The header for a player at `peer` ("1.2.3.4:5678" or "[2001:db8::1]:5678"); none: the LOCAL form. */
export function proxyHeader(peer?: string, port = 25565): Uint8Array {
  const local = new Uint8Array([...SIGNATURE, 0x20, 0x00, 0x00, 0x00]);
  const m = peer ? /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(peer) : null;
  if (!m) return local;
  const sport = Number(m[3]);
  let v4 = m[2] ? ipv4(m[2]) : undefined;
  const v6 = m[1] ? ipv6(m[1]) : undefined;
  // (an IPv4 address written as IPv6, ::ffff:a.b.c.d, is the IPv4 one)
  if (v6 && v6.slice(0, 10).every((b) => b === 0) && v6[10] === 0xff && v6[11] === 0xff) v4 = v6.slice(12);
  const ports = [sport >> 8, sport & 0xff, port >> 8, port & 0xff];
  if (v4) return new Uint8Array([...SIGNATURE, 0x21, 0x11, 0x00, 12, ...v4, ...GUEST, ...ports]);
  if (v6) {
    const dst = [...Array(10).fill(0), 0xff, 0xff, ...GUEST];
    return new Uint8Array([...SIGNATURE, 0x21, 0x21, 0x00, 36, ...v6, ...dst, ...ports]);
  }
  return local;
}
