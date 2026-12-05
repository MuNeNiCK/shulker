// What the page keeps in this browser (IndexedDB): the servers it made, and the key its servers' names are held by.
// The servers' disks are in the origin's private file system (OPFS), at shulker/servers/<id>/.

export type Kind =
  | "vanilla"
  | "paper"
  | "folia"
  | "purpur"
  | "fabric"
  | "quilt"
  | "forge"
  | "neoforge"
  | "bedrock";

export interface ServerConfig {
  id: string;
  /** what the host calls it */
  label: string;
  kind: Kind;
  version: string;
  build: string;
  /** its name at the edge (its address is <name>.<domain>); none until the edge gave one */
  name?: string;
  /** the disk image it was made on (its disk is over it, and names it: a server keeps its image) */
  image?: string;
  /** Bedrock Edition players join it too (Geyser and Floodgate: Paper and Purpur) */
  geyser?: boolean;
  /** server.properties' keys the page sets (the rest stay as the server wrote them) */
  properties: Record<string, string>;
  created: number;
}

/** The settings a new server starts with. */
export const DEFAULT_PROPERTIES: Record<string, string> = {
  "online-mode": "true",
  "max-players": "10",
  difficulty: "easy",
  gamemode: "survival",
  pvp: "true",
  "white-list": "false",
  "view-distance": "8",
  "simulation-distance": "6",
};

const DB = "shulker";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("servers", { keyPath: "id" });
      r.result.createObjectStore("keys");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function request<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const r = run(db.transaction(store, mode).objectStore(store));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }),
  );
}

export const listServers = () =>
  request<ServerConfig[]>("servers", "readonly", (s) => s.getAll()).then((l) =>
    l
      .map((c) => ({ ...c, properties: { ...DEFAULT_PROPERTIES, ...c.properties } }))
      .sort((a, b) => a.created - b.created),
  );
export const saveServer = (c: ServerConfig) => request("servers", "readwrite", (s) => s.put(c));
export const deleteServer = (id: string) => request("servers", "readwrite", (s) => s.delete(id));

/** The key this browser's names are held by, made the first time. */
export async function hostKey(): Promise<CryptoKeyPair> {
  const kept = await request<CryptoKeyPair | undefined>("keys", "readonly", (s) => s.get("host"));
  if (kept) return kept;
  const made = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  await request("keys", "readwrite", (s) => s.put(made, "host"));
  return made;
}

/** The key, as a file the host keeps (to hold the names from another browser). */
export async function exportKey(): Promise<Blob> {
  const key = await hostKey();
  const jwk = await crypto.subtle.exportKey("jwk", key.privateKey);
  return new Blob([JSON.stringify({ shulker: 1, key: jwk })], { type: "application/json" });
}

/** The key from a file `exportKey` made: this browser holds its names from now on. */
export async function importKey(file: Blob): Promise<void> {
  const saved = JSON.parse(await file.text()) as { shulker: number; key: JsonWebKey };
  if (saved.shulker !== 1 || saved.key?.crv !== "Ed25519" || !saved.key.d) throw new Error("not a Shulker key");
  const privateKey = await crypto.subtle.importKey("jwk", saved.key, { name: "Ed25519" }, true, ["sign"]);
  const { d: _, ...pub } = saved.key;
  const publicKey = await crypto.subtle.importKey("jwk", { ...pub, key_ops: ["verify"] }, { name: "Ed25519" }, true, [
    "verify",
  ]);
  await request("keys", "readwrite", (s) => s.put({ privateKey, publicKey }, "host"));
}

/** The server's files: its disk. */
export async function removeServerFiles(id: string): Promise<void> {
  const root = await navigator.storage.getDirectory();
  try {
    const shulker = await root.getDirectoryHandle("shulker");
    const servers = await shulker.getDirectoryHandle("servers");
    await servers.removeEntry(id, { recursive: true });
  } catch {
    // none
  }
}
