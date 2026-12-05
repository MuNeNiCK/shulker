// The versions offered for each kind, newest first, from the projects' own services (they allow pages: CORS). The
// guest's shulker-install resolves the version again when it installs; "latest" is always offered.

import type { Kind } from "./store.ts";

const json = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};

const stable = (v: string) => !/-(rc|pre|snapshot)|snapshot|alpha|beta/i.test(v);

async function minecraftReleases(): Promise<string[]> {
  const m = await json("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json");
  return (m.versions as { id: string; type: string }[]).filter((v) => v.type === "release").map((v) => v.id);
}

async function fill(project: string): Promise<string[]> {
  const p = await json(`https://fill.papermc.io/v3/projects/${project}`);
  return (Object.values(p.versions) as string[][]).flat().filter(stable);
}

export async function versionsOf(kind: Kind): Promise<string[]> {
  switch (kind) {
    case "paper":
    case "folia":
      return fill(kind);
    case "purpur": {
      const p = await json("https://api.purpurmc.org/v2/purpur");
      return [...(p.versions as string[])].reverse();
    }
    case "fabric": {
      const g = await json("https://meta.fabricmc.net/v2/versions/game");
      return (g as { version: string; stable: boolean }[]).filter((v) => v.stable).map((v) => v.version);
    }
    case "quilt": {
      const g = await json("https://meta.quiltmc.org/v3/versions/game");
      return (g as { version: string; stable: boolean }[]).filter((v) => v.stable).map((v) => v.version);
    }
    case "bedrock":
      // (Bedrock Dedicated Server: the newest; its list is not open to pages)
      return [];
    default:
      return minecraftReleases();
  }
}

export const KINDS: { kind: Kind; label: string }[] = [
  { kind: "paper", label: "Paper" },
  { kind: "vanilla", label: "Vanilla" },
  { kind: "purpur", label: "Purpur" },
  { kind: "folia", label: "Folia" },
  { kind: "fabric", label: "Fabric" },
  { kind: "quilt", label: "Quilt" },
  { kind: "forge", label: "Forge" },
  { kind: "neoforge", label: "NeoForge" },
  { kind: "bedrock", label: "Bedrock (BDS)" },
];

export const kindLabel = (k: Kind) => KINDS.find((x) => x.kind === k)?.label ?? k;

/** The kinds Geyser can be added to (its Spigot plugin, with Floodgate). */
export const GEYSER_KINDS: Kind[] = ["paper", "purpur"];
