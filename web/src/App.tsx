// The page: the servers this browser made, one to create, and the one shown (its address, players, settings, world,
// console); the key the servers' names are held by.

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { For, Show, createMemo, createSignal, onCleanup, onSettled } from "solid-js";

import { Edge } from "./edge.ts";
import { type Phase, Runner } from "./runner.ts";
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
import { KINDS, versionsOf } from "./versions.ts";

const PHASES: Record<Phase, string> = {
  stopped: "停止中",
  booting: "マシンを起動中",
  installing: "サーバーを準備中",
  starting: "サーバーを起動中",
  running: "稼働中",
  stopping: "停止中…",
  failed: "失敗",
};

/** The settings the page offers (server.properties' keys). */
const SETTINGS: { key: string; label: string; kind: "bool" | "number" | string[] }[] = [
  { key: "online-mode", label: "正規版アカウントを確認する（オンラインモード）", kind: "bool" },
  { key: "white-list", label: "ホワイトリストの人だけ入れる", kind: "bool" },
  { key: "pvp", label: "PvP", kind: "bool" },
  { key: "max-players", label: "最大人数", kind: "number" },
  { key: "difficulty", label: "難易度", kind: ["peaceful", "easy", "normal", "hard"] },
  { key: "gamemode", label: "ゲームモード", kind: ["survival", "creative", "adventure", "spectator"] },
  { key: "view-distance", label: "描画距離", kind: "number" },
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

function Console(props: { runner: Runner }) {
  let host: HTMLDivElement | undefined;
  onSettled(() => {
    if (!host) return;
    const terminal = new Terminal({ fontSize: 13, scrollback: 5000 });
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

function Settings(props: {
  value: Record<string, string>;
  disabled?: boolean;
  onChange: (next: Record<string, string>) => void;
}) {
  const set = (key: string, value: string) => props.onChange({ ...props.value, [key]: value });
  return (
    <div class="settings">
      <For each={SETTINGS}>
        {(s) => (
          <label class={s.kind === "bool" ? "check" : ""}>
            <Show
              when={s.kind === "bool"}
              fallback={
                <>
                  <span>{s.label}</span>
                  <Show
                    when={Array.isArray(s.kind)}
                    fallback={
                      <input
                        type="number"
                        min="1"
                        value={props.value[s.key] ?? ""}
                        disabled={props.disabled}
                        onChange={(e) => set(s.key, e.currentTarget.value)}
                      />
                    }
                  >
                    <select
                      value={props.value[s.key]}
                      disabled={props.disabled}
                      onChange={(e) => set(s.key, e.currentTarget.value)}
                    >
                      <For each={s.kind as string[]}>{(o) => <option value={o}>{o}</option>}</For>
                    </select>
                  </Show>
                </>
              }
            >
              <input
                type="checkbox"
                name={s.key}
                checked={props.value[s.key] === "true"}
                disabled={props.disabled}
                onChange={(e) => set(s.key, String(e.currentTarget.checked))}
              />
              <span>{s.label}</span>
            </Show>
          </label>
        )}
      </For>
    </div>
  );
}

function Create(props: { onCreate: (c: ServerConfig) => void; onCancel: () => void }) {
  const [label, setLabel] = createSignal("マイサーバー");
  const [kind, setKind] = createSignal<Kind>("paper");
  const [versions, setVersions] = createSignal<string[]>([]);
  const [version, setVersion] = createSignal("latest");
  const [properties, setProperties] = createSignal({ ...DEFAULT_PROPERTIES });
  const [eula, setEula] = createSignal(false);
  // (in an event handler; the first list arrives later, outside the component's setup)
  const load = (k: Kind) => {
    setVersions([]);
    setVersion("latest");
    versionsOf(k).then(setVersions, () => setVersions([]));
  };
  versionsOf("paper").then(setVersions, () => {});
  return (
    <div class="panel create">
      <h2>サーバーを作る</h2>
      <label>
        名前（自分用）
        <input value={label()} onInput={(e) => setLabel(e.currentTarget.value)} />
      </label>
      <label>
        種類
        <select
          name="kind"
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
      <label>
        バージョン
        <select name="version" value={version()} onChange={(e) => setVersion(e.currentTarget.value)}>
          <option value="latest">最新</option>
          <For each={versions()}>{(v) => <option value={v}>{v}</option>}</For>
        </select>
      </label>
      <Settings value={properties()} onChange={setProperties} />
      <label class="check">
        <input type="checkbox" name="eula" checked={eula()} onChange={(e) => setEula(e.currentTarget.checked)} />
        <span>
          <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">
            Minecraft EULA
          </a>
          に同意する
        </span>
      </label>
      <div class="row">
        <button
          class="primary"
          disabled={!eula() || label().trim() === ""}
          onClick={() =>
            props.onCreate({
              id: crypto.randomUUID(),
              label: label().trim(),
              kind: kind(),
              version: version(),
              build: "latest",
              properties: properties(),
              created: Date.now(),
            })
          }
        >
          作る
        </button>
        <button onClick={() => props.onCancel()}>やめる</button>
      </div>
    </div>
  );
}

function Detail(props: { runner: Runner; edge: Edge; onRemove: () => void }) {
  const r = props.runner;
  const [copied, setCopied] = createSignal(false);
  const [busy, setBusy] = createSignal("");
  const [properties, setProperties] = createSignal(r.config.properties);
  const stopped = () => ["stopped", "failed"].includes(r.phase[0]());
  const work = async (label: string, job: () => Promise<void>) => {
    setBusy(label);
    try {
      await job();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <div class="panel detail">
      <div class="title">
        <h2>{r.config.label}</h2>
        <span class={`phase ${r.phase[0]()}`}>{PHASES[r.phase[0]()]}</span>
        <small>
          {r.config.kind} {r.config.version}
        </small>
      </div>
      <Show when={r.name[0]()}>
        {(name) => (
          <div class="address">
            <span>アドレス</span>
            <code>{props.edge.address(name())}</code>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(props.edge.address(name()));
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied() ? "コピーしました" : "コピー"}
            </button>
          </div>
        )}
      </Show>
      <Show when={r.status[0]()}>
        {(s) => (
          <p class="players">
            プレイヤー {s().online} / {s().max}
            <Show when={s().players.length > 0}>：{s().players.join("、")}</Show>
          </p>
        )}
      </Show>
      <Show when={r.detail[0]()}>
        <p class="detail-text">{r.detail[0]()}</p>
      </Show>
      <div class="row">
        <Show
          when={stopped()}
          fallback={
            <>
              <button onClick={() => void r.stop()} disabled={r.phase[0]() === "stopping"}>
                停止
              </button>
              <button
                disabled={r.phase[0]() !== "running" || busy() !== ""}
                onClick={() =>
                  void work("書き出し中…", async () => save(await r.exportWorld(), `${r.config.label}-world.tar.gz`))
                }
              >
                {busy() === "書き出し中…" ? busy() : "ワールドを書き出す"}
              </button>
              <button
                disabled={r.phase[0]() !== "running" || busy() !== ""}
                onClick={() =>
                  void work("入れ替え中…", async () => {
                    const f = await pick(".tar.gz,.tgz,application/gzip");
                    if (f && confirm("今のワールドを、このファイルのワールドで置き換えますか？")) await r.importWorld(f);
                  })
                }
              >
                ワールドを入れる
              </button>
            </>
          }
        >
          <button class="primary" onClick={() => void r.start()}>
            起動
          </button>
          <button class="danger" onClick={() => props.onRemove()}>
            削除
          </button>
        </Show>
      </div>
      <details>
        <summary>設定{stopped() ? "" : "（次の起動から）"}</summary>
        <Settings
          value={properties()}
          onChange={(next) => {
            setProperties(next);
            void r.configure(next);
          }}
        />
      </details>
      <p class="note">タブを開いている間だけ遊べます。閉じるとサーバーは止まります。</p>
      <Console runner={r} />
    </div>
  );
}

export function App(props: { edge: Edge; initial: ServerConfig[] }) {
  const edge = props.edge;
  const [runners, setRunners] = createSignal(props.initial.map((c) => new Runner(c, edge)));
  const [selected, setSelected] = createSignal<string | undefined>(props.initial[0]?.id);
  const [creating, setCreating] = createSignal(props.initial.length === 0);
  const current = createMemo(() => runners().find((r) => r.config.id === selected()));

  const create = async (c: ServerConfig) => {
    await saveServer(c);
    const r = new Runner(c, edge);
    setRunners([...runners(), r]);
    setSelected(c.id);
    setCreating(false);
    void r.start();
  };
  const remove = async (r: Runner) => {
    if (!confirm(`「${r.config.label}」とそのワールドを消しますか？`)) return;
    await deleteServer(r.config.id);
    await removeServerFiles(r.config.id);
    setRunners(runners().filter((x) => x !== r));
    setSelected(runners()[0]?.config.id);
  };
  const busy = () => runners().some((r) => !["stopped", "failed"].includes(r.phase[0]()));
  const leave = (e: BeforeUnloadEvent) => {
    if (busy()) e.preventDefault();
  };
  window.addEventListener("beforeunload", leave);
  onCleanup(() => window.removeEventListener("beforeunload", leave));

  return (
    <div class="app">
      <header>
        <h1>Shulker</h1>
        <span class={["edge", { on: edge.connected[0]() }]}>{edge.connected[0]() ? "edge に接続中" : "edge 未接続"}</span>
        <span class="spacer" />
        <button title="別のブラウザでもアドレスを使えるように、鍵をファイルに書き出す" onClick={() => void exportKey().then((b) => save(b, "shulker-key.json"))}>
          鍵を書き出す
        </button>
        <button
          title="書き出した鍵を読み込む（このブラウザの鍵と置き換わる）"
          onClick={() =>
            void pick("application/json,.json").then(async (f) => {
              if (!f || !confirm("このブラウザの鍵を、ファイルの鍵で置き換えますか？")) return;
              try {
                await importKey(f);
                location.reload();
              } catch (e) {
                alert(e instanceof Error ? e.message : String(e));
              }
            })
          }
        >
          鍵を読み込む
        </button>
      </header>
      <main>
        <aside>
          <For each={runners()}>
            {(r) => (
              <button
                class={["server", { selected: selected() === r.config.id }]}
                onClick={() => {
                  setSelected(r.config.id);
                  setCreating(false);
                }}
              >
                <strong>{r.config.label}</strong>
                <small>
                  {r.config.kind} {r.config.version}
                </small>
                <span class={`phase ${r.phase[0]()}`}>{PHASES[r.phase[0]()]}</span>
              </button>
            )}
          </For>
          <button class="add" onClick={() => setCreating(true)}>
            ＋ サーバーを作る
          </button>
        </aside>
        <section>
          <Show when={creating()}>
            <Create onCreate={(c) => void create(c)} onCancel={() => setCreating(false)} />
          </Show>
          {/* (one Detail a runner: made again when another is shown) */}
          <For each={!creating() && current() ? [current()!] : []}>
            {(r) => <Detail runner={r} edge={edge} onRemove={() => void remove(r)} />}
          </For>
        </section>
      </main>
    </div>
  );
}

export async function boot(root: HTMLElement, render: (app: () => unknown, root: HTMLElement) => void) {
  const servers = await listServers();
  render(() => <App edge={new Edge()} initial={servers} />, root);
}
