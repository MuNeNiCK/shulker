// The page, laid out as a game launcher: a rail of sections on the left (servers, tutorial, settings); in Servers, tabs
// (play, my servers, console); the play tab a landscape with the server's name, and a bar with the server chooser, the
// play button and the address.

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { For, Show, createMemo, createSignal, onSettled } from "solid-js";

import { BOOK, GEAR, LOGO, TORCH, blockIcon, drawLandscape } from "./art.ts";
import { IMAGE, ISSUES } from "./config.ts";
import { Edge } from "./edge.ts";
import { LANGS, lang, setLang, t } from "./i18n.ts";
import { type Phase, Runner, type ServerFile } from "./runner.ts";
import {
  DEFAULT_PROPERTIES,
  type Kind,
  type ServerConfig,
  deleteServer,
  exportKey,
  importKey,
  listServers,
  removeServerFiles,
  saveServer,
} from "./store.ts";
import { HowItWorks } from "./HowItWorks.tsx";
import { describePage } from "./seo.ts";
import { Tutorial } from "./Tutorial.tsx";
import { GEYSER_KINDS, KINDS, kindLabel, versionsOf } from "./versions.ts";

// The route: /<section>/<tab> (the History API; the site serves the page at every path). A link of the old form,
// #/<section>/<tab>, is taken as its path.
if (location.hash.startsWith("#/")) history.replaceState(null, "", location.hash.slice(1) + location.search);
const route = () => location.pathname.replace(/^\/+/, "").split("/");
const [path, setPath] = createSignal(route());
window.addEventListener("popstate", () => {
  setPath(route());
  describePage();
});
describePage();
/** The page's language chosen: its words, and its head. */
const chooseLang = (l: Parameters<typeof setLang>[0]) => {
  setLang(l);
  describePage();
};
const go = (to: string) => {
  history.pushState(null, "", `/${to}${location.search}`);
  setPath(route());
  describePage();
  // (a link to a part of a guide, the tutorial's or how it works': shown once the page has it)
  const m = /^(tutorial|how)\/(.+)$/.exec(to);
  if (m) setTimeout(() => document.getElementById(`${m[1]}-${m[2]}`)?.scrollIntoView(), 0);
};
// (the page's own links move within it, without loading it again)
document.addEventListener("click", (e) => {
  const a = (e.target as Element | null)?.closest?.("a");
  if (!a || a.target || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname.startsWith("/image/")) return;
  e.preventDefault();
  go(url.pathname.replace(/^\/+/, ""));
});

/** The settings the page offers (server.properties' keys). */
const SETTINGS: { key: string; kind: "bool" | "number" | string[] }[] = [
  { key: "online-mode", kind: "bool" },
  { key: "white-list", kind: "bool" },
  { key: "pvp", kind: "bool" },
  { key: "max-players", kind: "number" },
  { key: "difficulty", kind: ["peaceful", "easy", "normal", "hard"] },
  { key: "gamemode", kind: ["survival", "creative", "adventure", "spectator"] },
  { key: "view-distance", kind: "number" },
];

const save = (blob: Blob, name: string) => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
};

const pick = (accept: string): Promise<File | undefined> =>
  new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0]);
    input.click();
  });

const phaseText = (p: Phase) => t(`phase.${p}` as Parameters<typeof t>[0]);
const idle = (p: Phase) => p === "stopped" || p === "failed";

function Icon(props: { kind: Kind; size?: number }) {
  return <img class="block" src={blockIcon(props.kind)} width={props.size ?? 32} height={props.size ?? 32} alt="" />;
}

function Landscape(props: { seed: number }) {
  let canvas: HTMLCanvasElement | undefined;
  onSettled(() => {
    if (canvas) drawLandscape(canvas, props.seed);
  });
  return <canvas class="landscape" ref={canvas} />;
}

function Console(props: { runner: Runner }) {
  let host: HTMLDivElement | undefined;
  onSettled(() => {
    if (!host) return;
    const terminal = new Terminal({
      fontSize: 13,
      scrollback: 5000,
      theme: { background: "#121212", foreground: "#e0e0e0" },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    fit.fit();
    const hide = props.runner.show(terminal);
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(host);
    // (onSettled's cleanup is what it returns)
    return () => {
      observer.disconnect();
      hide();
      terminal.dispose();
    };
  });
  return <div class="console" ref={host} />;
}

function Settings(props: { value: Record<string, string>; onChange: (next: Record<string, string>) => void }) {
  const set = (key: string, value: string) => props.onChange({ ...props.value, [key]: value });
  const label = (key: string) => t(`settings.${key}` as Parameters<typeof t>[0]);
  return (
    <div class="settings">
      <For each={SETTINGS}>
        {(s) => (
          <Show
            when={s.kind === "bool"}
            fallback={
              <label class="field">
                <span>{label(s.key)}</span>
                <Show
                  when={Array.isArray(s.kind)}
                  fallback={
                    <input
                      type="number"
                      min="1"
                      name={s.key}
                      value={props.value[s.key] ?? ""}
                      onChange={(e) => set(s.key, e.currentTarget.value)}
                    />
                  }
                >
                  <select name={s.key} value={props.value[s.key]} onChange={(e) => set(s.key, e.currentTarget.value)}>
                    <For each={s.kind as string[]}>
                      {(o) => <option value={o}>{t(`value.${o}` as Parameters<typeof t>[0])}</option>}
                    </For>
                  </select>
                </Show>
              </label>
            }
          >
            <label class="toggle">
              <input
                type="checkbox"
                name={s.key}
                checked={props.value[s.key] === "true"}
                onChange={(e) => set(s.key, String(e.currentTarget.checked))}
              />
              <span class="switch" />
              <span>{label(s.key)}</span>
            </label>
          </Show>
        )}
      </For>
    </div>
  );
}

/** A dialog shown as soon as it is made. */
function Dialog(props: { title: string; onClose: () => void; children: unknown }) {
  let dialog: HTMLDialogElement | undefined;
  onSettled(() => {
    dialog?.showModal();
  });
  return (
    <dialog class="dialog" ref={dialog} onClose={() => props.onClose()}>
      <h2>{props.title}</h2>
      {props.children as never}
    </dialog>
  );
}

function CreateDialog(props: { onCreate: (c: ServerConfig) => void; onClose: () => void }) {
  const [label, setLabel] = createSignal(t("create.defaultName"));
  const [kind, setKind] = createSignal<Kind>("paper");
  const [versions, setVersions] = createSignal<string[]>([]);
  const [version, setVersion] = createSignal("latest");
  const [properties, setProperties] = createSignal({ ...DEFAULT_PROPERTIES });
  const [geyser, setGeyser] = createSignal(false);
  const [eula, setEula] = createSignal(false);
  // (in an event handler; the first list arrives later, outside the component's setup)
  const load = (k: Kind) => {
    setVersions([]);
    setVersion("latest");
    versionsOf(k).then(setVersions, () => setVersions([]));
  };
  versionsOf("paper").then(setVersions, () => {});
  const eulaText = () => t("create.eula", { eula: "\u0000" }).split("\u0000");
  return (
    <Dialog title={t("create.title")} onClose={props.onClose}>
      <div class="create">
        <div class="create-head">
          <Icon kind={kind()} size={64} />
          <label class="field grow">
            <span>{t("create.name")}</span>
            <input name="label" value={label()} onInput={(e) => setLabel(e.currentTarget.value)} />
          </label>
        </div>
        <div class="row2">
          <label class="field">
            <span>{t("create.kind")}</span>
            <select
              name="kind"
              data-testid="create-kind"
              value={kind()}
              onChange={(e) => {
                const k = e.currentTarget.value as Kind;
                setKind(k);
                load(k);
              }}
            >
              <For each={KINDS}>{(k) => <option value={k.kind}>{k.label}</option>}</For>
            </select>
          </label>
          <label class="field">
            <span>{t("create.version")}</span>
            <select
              name="version"
              data-testid="create-version"
              value={version()}
              onChange={(e) => setVersion(e.currentTarget.value)}
            >
              <option value="latest">{t("create.latest")}</option>
              <For each={versions()}>{(v) => <option value={v}>{v}</option>}</For>
            </select>
          </label>
        </div>
        {/* (what it takes of this computer: not to be missed, not to stand out) */}
        <p class="create-note" data-testid="create-resources">
          {t(kind() === "bedrock" ? "create.resourcesBedrock" : "create.resources")}
        </p>
        <Settings value={properties()} onChange={setProperties} />
        <Show when={GEYSER_KINDS.includes(kind())}>
          <label class="toggle">
            <input
              type="checkbox"
              name="geyser"
              checked={geyser()}
              onChange={(e) => setGeyser(e.currentTarget.checked)}
            />
            <span class="switch" />
            <span>{t("settings.geyser")}</span>
          </label>
        </Show>
        <label class="toggle">
          <input type="checkbox" name="eula" checked={eula()} onChange={(e) => setEula(e.currentTarget.checked)} />
          <span class="switch" />
          <span>
            {eulaText()[0]}
            <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">
              {t("create.eulaLink")}
            </a>
            {eulaText()[1]}
          </span>
        </label>
      </div>
      <footer>
        <button class="mc" onClick={() => props.onClose()}>
          {t("create.cancel")}
        </button>
        <button
          class="mc green"
          data-testid="create-submit"
          disabled={!eula() || label().trim() === ""}
          onClick={() =>
            props.onCreate({
              id: crypto.randomUUID(),
              label: label().trim(),
              kind: kind(),
              version: version(),
              build: "latest",
              properties: properties(),
              ...(GEYSER_KINDS.includes(kind()) && geyser() ? { geyser: true } : {}),
              image: IMAGE,
              created: Date.now(),
            })
          }
        >
          {t("create.submit")}
        </button>
      </footer>
    </Dialog>
  );
}

function SettingsDialog(props: { runner: Runner; onClose: () => void }) {
  const [properties, setProperties] = createSignal(props.runner.config.properties);
  const [geyser, setGeyser] = createSignal(!!props.runner.config.geyser);
  return (
    <Dialog title={`${t("settings.title")}: ${props.runner.config.label}`} onClose={props.onClose}>
      <Show when={!idle(props.runner.phase[0]())}>
        <p class="hint">{t("settings.nextStart")}</p>
      </Show>
      <Settings
        value={properties()}
        onChange={(next) => {
          setProperties(next);
          void props.runner.configure(next);
        }}
      />
      <Show when={GEYSER_KINDS.includes(props.runner.config.kind)}>
        <label class="toggle">
          <input
            type="checkbox"
            name="geyser"
            checked={geyser()}
            onChange={(e) => {
              setGeyser(e.currentTarget.checked);
              void props.runner.configure(properties(), e.currentTarget.checked);
            }}
          />
          <span class="switch" />
          <span>{t("settings.geyser")}</span>
        </label>
      </Show>
      <footer>
        <button class="mc" onClick={() => props.onClose()}>
          {t("settings.close")}
        </button>
      </footer>
    </Dialog>
  );
}

/** The server chooser: the server shown, and a list of them all to choose another (opening up, or down). */
function ServerChooser(props: {
  runners: Runner[];
  current: Runner | undefined;
  onSelect: (id: string) => void;
  down?: boolean;
}) {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="chooser" data-testid="chooser">
      <Show when={props.current}>
        {(runner) => (
          <button class="chooser-button" onClick={() => setOpen(!open())}>
            <Icon kind={runner().config.kind} />
            <span>
              <strong>{runner().config.label}</strong>
              <small>
                {kindLabel(runner().config.kind)} {runner().config.version}
              </small>
            </span>
            <span class="caret">▾</span>
          </button>
        )}
      </Show>
      <Show when={open()}>
        <div class={["chooser-list", { down: !!props.down }]}>
          <For each={props.runners}>
            {(x) => (
              <button
                onClick={() => {
                  props.onSelect(x.config.id);
                  setOpen(false);
                }}
              >
                <Icon kind={x.config.kind} />
                <span>
                  <strong>{x.config.label}</strong>
                  <small>{phaseText(x.phase[0]())}</small>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** The play tab: the landscape, the server's name and state, and the bar below. */
function PlayTab(props: {
  runners: Runner[];
  current: Runner | undefined;
  edge: Edge;
  onSelect: (id: string) => void;
  onCreate: () => void;
}) {
  const [copied, setCopied] = createSignal(false);
  const r = () => props.current;
  const press = () => {
    const runner = r();
    if (!runner) return props.onCreate();
    const p = runner.phase[0]();
    if (idle(p) || p === "open") void runner.start();
    else if (p === "running") void runner.stop();
  };
  const buttonText = () => {
    const runner = r();
    if (!runner) return t("play.create");
    const p = runner.phase[0]();
    if (idle(p) || p === "open") return t("play.button");
    if (p === "running") return t("play.stop");
    if (p === "stopping") return t("play.stopping");
    return t("play.wait");
  };
  return (
    <div class="play">
      <div class="hero">
        <Landscape seed={7} />
        <div class="hero-text">
          <Show
            when={r()}
            fallback={
              <>
                <h2 class="pixel">{t("play.noServers")}</h2>
                <p>{t("play.noServersHint")}</p>
              </>
            }
          >
            {(runner) => (
              <>
                <h2 class="pixel">{runner().config.label}</h2>
                <p class="sub">
                  {kindLabel(runner().config.kind)} {runner().config.version === "latest" ? "" : runner().config.version}
                </p>
                <span class={`badge ${runner().phase[0]()}`} data-testid="phase">
                  {phaseText(runner().phase[0]())}
                </span>
                <Show when={runner().status[0]()}>
                  {(s) => (
                    <p class="players" data-testid="players">
                      {t("play.players", { online: s().online, max: s().max })}
                      <Show when={s().players.length > 0}>: {s().players.join(", ")}</Show>
                    </p>
                  )}
                </Show>
                <Show when={runner().detail[0]()}>
                  <p class="error">{runner().detail[0]()}</p>
                </Show>
                <Show when={["booting", "installing", "starting"].includes(runner().phase[0]())}>
                  <p class="hint">{t("play.firstStart")}</p>
                </Show>
              </>
            )}
          </Show>
        </div>
      </div>
      <div class="playbar">
        <ServerChooser runners={props.runners} current={r()} onSelect={props.onSelect} />
        <button
          class={["play-button", { stop: r()?.phase[0]() === "running" }]}
          data-testid="play-button"
          disabled={!!r() && !idle(r()!.phase[0]()) && !["running", "open"].includes(r()!.phase[0]())}
          onClick={press}
        >
          {buttonText()}
        </button>
        <div class="address-box">
          <Show when={r()?.name[0]()}>
            {(name) => (
              <>
                <small>{t("play.address")}</small>
                <code data-testid="address">{props.edge.address(name())}</code>
                <button
                  class="mc small"
                  onClick={() => {
                    void navigator.clipboard.writeText(props.edge.address(name()));
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                >
                  {copied() ? t("play.copied") : t("play.copy")}
                </button>
                <Show when={r()?.config.kind === "bedrock" || r()?.config.geyser}>
                  <small class="port">{t("play.bedrockPort")}</small>
                </Show>
              </>
            )}
          </Show>
        </div>
      </div>
      <p class="keep-open">{t("play.keepOpen")}</p>
    </div>
  );
}

function ServersTab(props: {
  runners: Runner[];
  onCreate: () => void;
  onPlay: (r: Runner) => void;
  onSettings: (r: Runner) => void;
  onRemove: (r: Runner) => void;
}) {
  const [busy, setBusy] = createSignal("");
  const work = async (id: string, job: () => Promise<void>) => {
    setBusy(id);
    try {
      await job();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <div class="servers">
      <div class="servers-head">
        <h2 class="pixel">{t("servers.title")}</h2>
        <button class="mc green" data-testid="new-server" onClick={() => props.onCreate()}>
          + {t("servers.new")}
        </button>
      </div>
      <For each={props.runners}>
        {(r) => (
          <div class="server-row" data-testid="server-row">
            <Icon kind={r.config.kind} size={40} />
            <div class="server-info">
              <strong>{r.config.label}</strong>
              <small>
                {kindLabel(r.config.kind)} {r.config.version} ·{" "}
                {t("servers.created", { date: new Date(r.config.created).toLocaleDateString(lang()) })}
              </small>
            </div>
            <span class={`badge ${r.phase[0]()}`}>{phaseText(r.phase[0]())}</span>
            <div class="server-actions">
              <button
                class="mc small green"
                disabled={!idle(r.phase[0]()) && r.phase[0]() !== "open"}
                onClick={() => props.onPlay(r)}
              >
                {t("play.button")}
              </button>
              <button class="mc small" onClick={() => props.onSettings(r)}>
                {t("servers.edit")}
              </button>
              <button
                class="mc small"
                title={r.phase[0]() === "running" ? "" : t("servers.onlyRunning")}
                disabled={r.phase[0]() !== "running" || busy() !== ""}
                onClick={() =>
                  void work(r.config.id, async () => save(await r.exportWorld(), `${r.config.label}-world.tar.gz`))
                }
              >
                {busy() === r.config.id ? t("servers.exporting") : t("servers.export")}
              </button>
              <button
                class="mc small"
                title={r.phase[0]() === "running" ? "" : t("servers.onlyRunning")}
                disabled={r.phase[0]() !== "running" || busy() !== ""}
                onClick={() =>
                  void work(r.config.id, async () => {
                    const f = await pick(".tar.gz,.tgz,application/gzip");
                    if (f && confirm(t("servers.confirmImport"))) await r.importWorld(f);
                  })
                }
              >
                {t("servers.import")}
              </button>
              <button
                class="mc small red"
                data-testid="delete-server"
                disabled={!idle(r.phase[0]())}
                onClick={() => props.onRemove(r)}
              >
                {t("servers.delete")}
              </button>
            </div>
          </div>
        )}
      </For>
    </div>
  );
}

/** Kinds whose additions are mods (in mods/), and plugins (in plugins/). */
const MOD_KINDS = ["fabric", "quilt", "forge", "neoforge"];
const PLUGIN_KINDS = ["paper", "purpur", "folia"];
/** Files opened as text, up to 1 MiB. */
const TEXT = /\.(properties|json|json5|jsonc|toml|ya?ml|txt|cfg|conf|ini|mcmeta|log|md|csv|lang|snbt|sk|js|xml|html)$/i;
const TEXT_MAX = 1024 * 1024;

const size = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;

/** The files tab: the server chooser and the machine's controls, and the server's folder. */
function FilesTab(props: { runners: Runner[]; current: Runner | undefined; onSelect: (id: string) => void }) {
  return (
    <div class="console-tab">
      <Show when={props.current} fallback={<p class="hint">{t("play.noServers")}</p>}>
        {(r) => (
          <>
            <div class="console-side">
              <ServerChooser runners={props.runners} current={r()} onSelect={props.onSelect} down />
              <p class={`phase-text ${r().phase[0]()}`}>{phaseText(r().phase[0]())}</p>
              <Show when={idle(r().phase[0]())}>
                <p class="hint">{t("files.offHint")}</p>
                <button class="mc green" data-testid="open-machine" onClick={() => void r().open()}>
                  {t("files.openMachine")}
                </button>
              </Show>
              <Show when={r().phase[0]() === "open"}>
                <div class="files-machine">
                  <button class="mc green" data-testid="start-server" onClick={() => void r().start()}>
                    {t("files.startServer")}
                  </button>
                  <button class="mc" data-testid="stop-machine" onClick={() => void r().stop()}>
                    {t("files.stopMachine")}
                  </button>
                </div>
              </Show>
              <Show when={["installing", "starting", "running"].includes(r().phase[0]())}>
                <p class="hint">{t("files.restartHint")}</p>
              </Show>
            </div>
            {/* (one browser a runner: made again when another is shown) */}
            <For each={[r()]}>{(x) => <Files runner={x} />}</For>
          </>
        )}
      </Show>
    </div>
  );
}

/** The server's folder: its files and folders, added to, removed, saved, and text files edited. */
function Files(props: { runner: Runner }) {
  const r = props.runner;
  const [path, setPath] = createSignal<string[]>([]);
  const [entries, setEntries] = createSignal<ServerFile[] | undefined>(undefined);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal("");
  const [editing, setEditing] = createSignal<{ path: string[]; text: string; saved: boolean } | undefined>(undefined);
  const [dragging, setDragging] = createSignal(false);
  const usable = () => ["open", "installing", "starting", "running"].includes(r.phase[0]());
  const shortcut = MOD_KINDS.includes(r.config.kind) ? "mods" : PLUGIN_KINDS.includes(r.config.kind) ? "plugins" : "";
  const attempt = async (what: () => Promise<void>) => {
    setError("");
    try {
      await what();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const load = (to = path()) =>
    attempt(async () => {
      const list = await r.listFiles(to);
      setPath(to);
      setEntries(list);
    });
  // (the folder read once the machine is up, and again when it comes up again)
  onSettled(() => {
    let loaded = false;
    const timer = setInterval(() => {
      if (usable() && !loaded) {
        loaded = true;
        void load();
      } else if (!usable()) {
        loaded = false;
        setEntries(undefined);
      }
    }, 500);
    return () => clearInterval(timer);
  });
  const add = (files: File[]) =>
    attempt(async () => {
      if (files.length === 0) return;
      const here = new Set((entries() ?? []).map((e) => e.name));
      const clash = files.filter((f) => here.has(f.name)).map((f) => f.name);
      if (clash.length > 0 && !confirm(t("files.confirmOverwrite", { names: clash.join(", ") }))) return;
      try {
        for (const [i, f] of files.entries()) {
          setBusy(t("files.uploading", { name: f.name, i: i + 1, n: files.length }));
          await r.writeServerFile([...path(), f.name], new Uint8Array(await f.arrayBuffer()));
        }
      } finally {
        setBusy("");
      }
      await load();
    });
  const pickFiles = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => void add([...(input.files ?? [])]);
    input.click();
  };
  const open = (e: ServerFile) => {
    if (e.folder) return void load([...path(), e.name]);
    if (TEXT.test(e.name) && e.size <= TEXT_MAX) return void edit(e);
    void download(e);
  };
  const edit = (e: ServerFile) =>
    attempt(async () => {
      const at = [...path(), e.name];
      setEditing({ path: at, text: new TextDecoder().decode(await r.readServerFile(at)), saved: false });
    });
  const download = (e: ServerFile) =>
    attempt(async () => {
      setBusy(e.name);
      try {
        const bytes = await r.readServerFile([...path(), e.name]);
        save(new Blob([bytes as Uint8Array<ArrayBuffer>]), e.name);
      } finally {
        setBusy("");
      }
    });
  const remove = (e: ServerFile) =>
    attempt(async () => {
      if (!confirm(t("files.confirmDelete", { name: e.name }))) return;
      await r.removeServerFile([...path(), e.name]);
      await load();
    });
  const folder = () =>
    attempt(async () => {
      const name = prompt(t("files.folderName"))?.trim();
      if (!name) return;
      await r.makeServerFolder([...path(), name]);
      await load();
    });
  const go = (to: string[]) => void load(to);
  return (
    <div class="files">
      <Show
        when={usable()}
        fallback={<p class="hint">{idle(r.phase[0]()) ? t("files.noMachine") : t("files.waiting")}</p>}
      >
        <Show
          when={editing()}
          fallback={
            <>
              <div class="files-bar">
                <nav class="crumbs" data-testid="crumbs">
                  <button onClick={() => go([])}>{t("files.root")}</button>
                  <For each={path()}>
                    {(name, i) => (
                      <>
                        <span>/</span>
                        <button onClick={() => go(path().slice(0, i() + 1))}>{name}</button>
                      </>
                    )}
                  </For>
                </nav>
                <span class="spacer" />
                <Show when={shortcut && path().join("/") !== shortcut}>
                  <button
                    class="mc small"
                    data-testid="files-shortcut"
                    onClick={() =>
                      void attempt(async () => {
                        await r.makeServerFolder([shortcut]);
                        await load([shortcut]);
                      })
                    }
                  >
                    {shortcut}
                  </button>
                </Show>
                <button class="mc small" disabled={path().length === 0} onClick={() => go(path().slice(0, -1))}>
                  {t("files.up")}
                </button>
                <button class="mc small" onClick={() => void folder()}>
                  {t("files.newFolder")}
                </button>
                <button class="mc small green" data-testid="files-add" onClick={pickFiles}>
                  {t("files.add")}
                </button>
                <button class="mc small" onClick={() => void load()}>
                  {t("files.reload")}
                </button>
              </div>
              <Show when={busy()}>
                <p class="hint">{busy()}</p>
              </Show>
              <Show when={error()}>
                <p class="error">{error()}</p>
              </Show>
              <div
                class={["files-list", { dragging: dragging() }]}
                data-testid="files-list"
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  void add([...(e.dataTransfer?.files ?? [])]);
                }}
              >
                <div class="files-row head">
                  <span>{t("files.name")}</span>
                  <span>{t("files.size")}</span>
                  <span>{t("files.modified")}</span>
                  <span />
                </div>
                <For each={entries() ?? []}>
                  {(e) => (
                    <div class="files-row" data-testid="file-row">
                      <button class="files-name" onClick={() => open(e)}>
                        <span class="files-icon">{e.folder ? "▸" : "·"}</span>
                        {e.name}
                      </button>
                      <span>{e.folder ? "" : size(e.size)}</span>
                      <span>{new Date(e.modified).toLocaleString(lang())}</span>
                      <span class="files-actions">
                        <Show when={!e.folder && TEXT.test(e.name) && e.size <= TEXT_MAX}>
                          <button class="mc small" onClick={() => void edit(e)}>
                            {t("files.edit")}
                          </button>
                        </Show>
                        <Show when={!e.folder}>
                          <button class="mc small" onClick={() => void download(e)}>
                            {t("files.download")}
                          </button>
                        </Show>
                        <button class="mc small red" onClick={() => void remove(e)}>
                          {t("files.delete")}
                        </button>
                      </span>
                    </div>
                  )}
                </For>
                <Show when={entries() && entries()!.length === 0}>
                  <p class="hint">{t("files.empty")}</p>
                </Show>
                <p class="files-drop">{t("files.drop")}</p>
              </div>
            </>
          }
        >
          {(ed) => (
            <div class="files-editor">
              <div class="files-bar">
                <strong>{ed().path.join("/")}</strong>
                <span class="spacer" />
                <Show when={ed().saved}>
                  <span class="hint">{t("files.saved")}</span>
                </Show>
                <button
                  class="mc small green"
                  data-testid="files-save"
                  onClick={() =>
                    void attempt(async () => {
                      const e = editing();
                      if (!e) return;
                      await r.writeServerFile(e.path, new TextEncoder().encode(e.text));
                      setEditing({ ...e, saved: true });
                    })
                  }
                >
                  {t("files.save")}
                </button>
                <button
                  class="mc small"
                  onClick={() => {
                    setEditing(undefined);
                    void load();
                  }}
                >
                  {t("files.close")}
                </button>
              </div>
              <Show when={ed().path.join("/") === "server.properties"}>
                <p class="hint">{t("files.propertiesHint")}</p>
              </Show>
              <Show when={error()}>
                <p class="error">{error()}</p>
              </Show>
              <textarea
                spellcheck={false}
                data-testid="files-text"
                value={ed().text}
                onInput={(e) => setEditing({ ...ed(), text: e.currentTarget.value, saved: false })}
              />
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}

function ConsoleTab(props: { runners: Runner[]; current: Runner | undefined; onSelect: (id: string) => void }) {
  return (
    <div class="console-tab">
      <Show when={props.current} fallback={<p class="hint">{t("play.noServers")}</p>}>
        {(r) => (
          <>
            <div class="console-side">
              {/* the server chosen is the console shown, and the one typed to */}
              <ServerChooser runners={props.runners} current={r()} onSelect={props.onSelect} down />
              <p class={`phase-text ${r().phase[0]()}`}>{phaseText(r().phase[0]())}</p>
              <h3 class="pixel">{t("console.players")}</h3>
              <Show when={r().status[0]()} fallback={<p class="hint">{t("console.stopped")}</p>}>
                {(s) => (
                  <Show when={s().players.length > 0} fallback={<p class="hint">{t("console.none")}</p>}>
                    <ul>
                      <For each={s().players}>{(p) => <li>{p}</li>}</For>
                    </ul>
                  </Show>
                )}
              </Show>
            </div>
            {/* (one console a runner: made again when another is shown) */}
            <For each={[r()]}>{(x) => <Console runner={x} />}</For>
          </>
        )}
      </Show>
    </div>
  );
}

function SettingsPage() {
  return (
    <div class="prefs">
      <h1 class="pixel">{t("prefs.title")}</h1>
      <section class="card">
        <h2>{t("prefs.language")}</h2>
        <div class="row">
          <For each={LANGS}>
            {(l) => (
              <button class={["mc", { green: lang() === l.lang }]} onClick={() => chooseLang(l.lang)}>
                {l.label}
              </button>
            )}
          </For>
        </div>
      </section>
      <section class="card">
        <h2>{t("prefs.key")}</h2>
        <p>{t("prefs.keyHelp")}</p>
        <div class="row">
          <button class="mc" onClick={() => void exportKey().then((b) => save(b, "shulker-key.json"))}>
            {t("prefs.exportKey")}
          </button>
          <button
            class="mc"
            onClick={() =>
              void pick("application/json,.json").then(async (f) => {
                if (!f || !confirm(t("prefs.confirmImportKey"))) return;
                try {
                  await importKey(f);
                  location.reload();
                } catch (e) {
                  alert(e instanceof Error ? e.message : String(e));
                }
              })
            }
          >
            {t("prefs.importKey")}
          </button>
        </div>
      </section>
      <section class="card">
        <h2>{t("prefs.about")}</h2>
        <p>{t("prefs.aboutText")}</p>
        <p>
          <a href="https://github.com/MuNeNiCK/shulker" target="_blank" rel="noreferrer">
            {t("prefs.source")}
          </a>
        </p>
      </section>
    </div>
  );
}

export function App(props: { edge: Edge; initial: ServerConfig[] }) {
  const edge = props.edge;
  const [runners, setRunners] = createSignal(props.initial.map((c) => new Runner(c, edge)));
  const [selected, setSelected] = createSignal<string | undefined>(props.initial[0]?.id);
  const [creating, setCreating] = createSignal(false);
  const [editing, setEditing] = createSignal<Runner | undefined>();
  const current = createMemo(() => runners().find((r) => r.config.id === selected()) ?? runners()[0]);
  // (the tests read the servers in a development build)
  if (import.meta.env.MODE === "development") Object.assign(window, { shulker: { runners } });
  const section = () => path()[0] || "servers";
  const tab = () => (section() === "servers" ? path()[1] || "play" : "");

  const create = async (made: ServerConfig) => {
    // (the image's URL is the server's own: the page keeps an image's fetched parts in one file for each URL, which
    // one machine at a time may open, and servers run at once)
    const c = { ...made, image: `${IMAGE}${IMAGE.includes("?") ? "&" : "?"}server=${made.id}` };
    await saveServer(c);
    const r = new Runner(c, edge);
    setRunners([...runners(), r]);
    setSelected(c.id);
    setCreating(false);
    go("servers/play");
    void r.start();
  };
  const remove = async (r: Runner) => {
    if (!confirm(t("servers.confirmDelete", { name: r.config.label }))) return;
    await deleteServer(r.config.id);
    await removeServerFiles(r.config.id);
    setRunners(runners().filter((x) => x !== r));
    if (selected() === r.config.id) setSelected(runners()[0]?.config.id);
  };
  window.addEventListener("beforeunload", (e) => {
    if (runners().some((r) => !idle(r.phase[0]()))) e.preventDefault();
  });
  // (a link to a part of a guide: /tutorial/<part>, /how/<part>)
  const scrollGuide = () => {
    const part = path()[1];
    if (part) document.getElementById(`${section()}-${part}`)?.scrollIntoView();
  };

  return (
    <div class="launcher">
      <nav class="rail">
        <a class="logo" href="/servers/play" title="Shulker">
          <span innerHTML={LOGO} />
          <span class="pixel">Shulker</span>
        </a>
        <a class={["rail-item", { on: section() === "servers" }]} href="/servers/play">
          <Show when={current()} fallback={<span class="rail-icon">▣</span>}>
            {(r) => <Icon kind={r().config.kind} size={24} />}
          </Show>
          <span>{t("nav.servers")}</span>
        </a>
        <a class={["rail-item", { on: section() === "tutorial" }]} href="/tutorial">
          <span class="rail-icon" innerHTML={BOOK} />
          <span>{t("nav.tutorial")}</span>
        </a>
        <a class={["rail-item", { on: section() === "how" }]} href="/how">
          <span class="rail-icon" innerHTML={TORCH} />
          <span>{t("nav.how")}</span>
        </a>
        <span class="spacer" />
        <div class="lang-switch">
          <For each={LANGS}>
            {(l) => (
              <button class={{ on: lang() === l.lang }} onClick={() => chooseLang(l.lang)}>
                {l.lang.toUpperCase()}
              </button>
            )}
          </For>
        </div>
        <a class={["rail-item", { on: section() === "settings" }]} href="/settings">
          <span class="rail-icon" innerHTML={GEAR} />
          <span>{t("nav.settings")}</span>
        </a>
      </nav>
      <main class="main">
        {/* (Shulker is being tested: said on every page, quietly) */}
        <div class="notice" role="note" data-testid="notice">
          <span>{t("notice.testing")}</span>
          <a href={ISSUES} target="_blank" rel="noreferrer">
            {t("notice.report")}
          </a>
        </div>
        <Show when={section() === "servers"}>
          <header class="topbar">
            <h1 class="pixel">Shulker</h1>
            <nav class="tabs">
              <a class={{ on: tab() === "play" }} href="/servers/play">
                {t("tab.play")}
              </a>
              <a class={{ on: tab() === "list" }} href="/servers/list" data-testid="tab-servers">
                {t("tab.servers")}
              </a>
              <a class={{ on: tab() === "console" }} href="/servers/console">
                {t("tab.console")}
              </a>
              <a class={{ on: tab() === "files" }} href="/servers/files" data-testid="tab-files">
                {t("tab.files")}
              </a>
            </nav>
            <span class={["edge-pill", { on: edge.connected[0]() }]}>
              {edge.connected[0]() ? t("edge.on") : t("edge.off")}
            </span>
          </header>
          <div class="tab-body">
            <Show when={tab() === "play"}>
              <PlayTab
                runners={runners()}
                current={current()}
                edge={edge}
                onSelect={setSelected}
                onCreate={() => setCreating(true)}
              />
            </Show>
            <Show when={tab() === "list"}>
              <ServersTab
                runners={runners()}
                onCreate={() => setCreating(true)}
                onPlay={(r) => {
                  setSelected(r.config.id);
                  go("servers/play");
                  void r.start();
                }}
                onSettings={(r) => setEditing(r)}
                onRemove={(r) => void remove(r)}
              />
            </Show>
            <Show when={tab() === "console"}>
              <ConsoleTab runners={runners()} current={current()} onSelect={setSelected} />
            </Show>
            <Show when={tab() === "files"}>
              <FilesTab runners={runners()} current={current()} onSelect={setSelected} />
            </Show>
          </div>
        </Show>
        <Show when={section() === "tutorial"}>
          <div class="page" ref={() => queueMicrotask(scrollGuide)}>
            <Tutorial />
          </div>
        </Show>
        <Show when={section() === "how"}>
          <div class="page" ref={() => queueMicrotask(scrollGuide)}>
            <HowItWorks />
          </div>
        </Show>
        <Show when={section() === "settings"}>
          <div class="page">
            <SettingsPage />
          </div>
        </Show>
      </main>
      <Show when={creating()}>
        <CreateDialog onCreate={(c) => void create(c)} onClose={() => setCreating(false)} />
      </Show>
      <Show when={editing()}>{(r) => <SettingsDialog runner={r()} onClose={() => setEditing(undefined)} />}</Show>
    </div>
  );
}

export async function boot(root: HTMLElement, render: (app: () => unknown, root: HTMLElement) => void) {
  // (a server made before servers kept their image was made on the first image, the one this build names)
  const servers = await Promise.all(
    (await listServers()).map(async (c) => {
      if (c.image) return c;
      const kept = { ...c, image: IMAGE };
      await saveServer(kept);
      return kept;
    }),
  );
  render(() => <App edge={new Edge()} initial={servers} />, root);
}
