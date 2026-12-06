// The page's words in English and Japanese. The language is the one chosen in the page (kept in this browser), else
// the browser's own; `?lang=en` or `?lang=ja` chooses it for one visit.

import { createSignal } from "solid-js";

export type Lang = "en" | "ja";

const en = {
  // the rail and tabs
  "nav.servers": "Servers",
  "nav.tutorial": "Tutorial",
  "nav.how": "How it works",
  "nav.settings": "Settings",
  "notice.testing": "Shulker is being tested: servers run slowly, and things may not work as expected. If something goes wrong, please tell us in a GitHub issue.",
  "notice.report": "Report an issue",
  "tab.play": "Play",
  "tab.servers": "My servers",
  "tab.console": "Console",
  "tab.files": "Files",
  "phase.open": "Machine on (server off)",
  "files.noMachine": "The machine is not running.",
  "files.offHint": "To see and change the server's files (mods, plugins, settings), start its machine. The server itself does not start.",
  "files.openMachine": "Start the machine",
  "files.startServer": "Start the server",
  "files.stopMachine": "Stop the machine",
  "files.restartHint": "Changes take effect the next time the server starts.",
  "files.root": "Server",
  "files.up": "Up",
  "files.add": "Add files",
  "files.newFolder": "New folder",
  "files.folderName": "Folder name",
  "files.reload": "Reload",
  "files.download": "Download",
  "files.delete": "Delete",
  "files.edit": "Edit",
  "files.save": "Save",
  "files.close": "Close",
  "files.saved": "Saved",
  "files.confirmDelete": "Delete “{name}”?",
  "files.confirmOverwrite": "{names} already exist here. Replace?",
  "files.uploading": "Adding {name} ({i}/{n})…",
  "files.empty": "This folder is empty.",
  "files.drop": "Drop files here to add them",
  "files.name": "Name",
  "files.size": "Size",
  "files.modified": "Modified",
  "files.propertiesHint": "The settings in the server's settings dialog replace their lines here each time it starts.",
  "files.waiting": "Waiting for the machine…",
  "edge.on": "Edge connected",
  "edge.off": "Edge not connected",
  // phases
  "phase.stopped": "Stopped",
  "phase.booting": "Starting the machine",
  "phase.installing": "Preparing the server",
  "phase.starting": "Starting the server",
  "phase.running": "Running",
  "phase.stopping": "Stopping…",
  "phase.failed": "Failed",
  // the play tab
  "play.button": "Play",
  "play.start": "Start",
  "play.stop": "Stop",
  "play.stopping": "Stopping",
  "play.wait": "Starting…",
  "play.address": "Address",
  "play.copy": "Copy",
  "play.copied": "Copied",
  "play.bedrockPort": "Bedrock: port 19132",
  "play.players": "Players {online} / {max}",
  "play.noServers": "No servers yet",
  "play.noServersHint": "Make your first server: it runs in this tab, and your friends join it from Minecraft.",
  "play.create": "New server",
  "play.keepOpen": "Players can join while this tab is open. Closing it stops the server.",
  "play.firstStart": "The first start makes the world: it takes a few minutes.",
  "play.tagline": "Minecraft servers in your browser",
  // the servers tab
  "servers.title": "My servers",
  "servers.new": "New server",
  "servers.created": "Created {date}",
  "servers.edit": "Settings",
  "servers.export": "Export world",
  "servers.exporting": "Exporting…",
  "servers.import": "Import world",
  "servers.delete": "Delete",
  "servers.confirmDelete": "Delete “{name}” and its world?",
  "servers.confirmImport": "Replace the world with the one in this file?",
  "servers.onlyRunning": "Start the server first",
  // the create dialog
  "create.title": "Create new server",
  "create.name": "Name",
  "create.defaultName": "My server",
  "create.kind": "Server software",
  "create.resources": "Runs on this computer: while it runs, a server uses about 4–5 GB of its memory and 4 processor threads. Servers running at once add up.",
  "create.resourcesBedrock": "Runs on this computer: while it runs, a Bedrock server uses about 2 GB of its memory and 4 processor threads. Servers running at once add up.",
  "create.version": "Version",
  "create.latest": "Latest",
  "create.eula": "I agree to the {eula}",
  "create.eulaLink": "Minecraft EULA",
  "create.submit": "Create",
  "create.cancel": "Cancel",
  // the settings of a server
  "settings.title": "Server settings",
  "settings.nextStart": "Used from the next start.",
  "settings.close": "Close",
  "settings.online-mode": "Check players' Minecraft accounts (online mode)",
  "settings.white-list": "Only players on the whitelist",
  "settings.pvp": "PvP",
  "settings.max-players": "Max players",
  "settings.difficulty": "Difficulty",
  "settings.gamemode": "Game mode",
  "settings.view-distance": "View distance",
  "settings.geyser": "Bedrock Edition players can join too (Geyser)",
  "value.peaceful": "Peaceful",
  "value.easy": "Easy",
  "value.normal": "Normal",
  "value.hard": "Hard",
  "value.survival": "Survival",
  "value.creative": "Creative",
  "value.adventure": "Adventure",
  "value.spectator": "Spectator",
  // the console tab
  "console.players": "Players",
  "console.none": "Nobody is playing.",
  "console.stopped": "The server is not running.",
  "error.otherTab": "This server is running in another tab of this browser.",
  "error.machine": "The machine did not start. Close other tabs and try again.",
  // the app's settings
  "prefs.title": "Settings",
  "prefs.language": "Language",
  "prefs.key": "Your key",
  "prefs.keyHelp":
    "Your servers' addresses belong to a key kept in this browser. Export it to use the same addresses from another browser, or to keep them if you clear this browser's data.",
  "prefs.exportKey": "Export key",
  "prefs.importKey": "Import key",
  "prefs.confirmImportKey": "Replace this browser's key with the one in the file?",
  "prefs.about": "About",
  "prefs.aboutText":
    "Shulker runs Minecraft servers in a browser tab with Tidemark, and lets players join them through one relay (the edge). Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.",
  "prefs.source": "Source code",
};

type Key = keyof typeof en;

const ja: Record<Key, string> = {
  "nav.servers": "サーバー",
  "nav.tutorial": "チュートリアル",
  "nav.how": "仕組み",
  "nav.settings": "設定",
  "notice.testing": "Shulker は試験中です。サーバーの動作は重く、想定どおりに動かないことがあります。不具合を見つけたら、GitHub の Issue で教えてください。",
  "notice.report": "Issue を送る",
  "tab.play": "プレイ",
  "tab.servers": "マイサーバー",
  "tab.console": "コンソール",
  "tab.files": "ファイル",
  "phase.open": "マシンだけ起動中",
  "files.noMachine": "マシンが動いていません。",
  "files.offHint": "サーバーのファイル（Mod、プラグイン、設定）を見たり変えたりするには、マシンを起動します。サーバーは起動しません。",
  "files.openMachine": "マシンを起動",
  "files.startServer": "サーバーを起動",
  "files.stopMachine": "マシンを止める",
  "files.restartHint": "変更は、次にサーバーを起動したときに反映されます。",
  "files.root": "サーバー",
  "files.up": "上へ",
  "files.add": "ファイルを追加",
  "files.newFolder": "フォルダーを作る",
  "files.folderName": "フォルダーの名前",
  "files.reload": "再読み込み",
  "files.download": "ダウンロード",
  "files.delete": "削除",
  "files.edit": "編集",
  "files.save": "保存",
  "files.close": "閉じる",
  "files.saved": "保存しました",
  "files.confirmDelete": "「{name}」を削除しますか？",
  "files.confirmOverwrite": "{names} はすでにあります。置き換えますか？",
  "files.uploading": "{name} を追加中（{i}/{n}）…",
  "files.empty": "このフォルダーは空です。",
  "files.drop": "ここにファイルをドロップして追加できます",
  "files.name": "名前",
  "files.size": "大きさ",
  "files.modified": "更新日時",
  "files.propertiesHint": "設定画面にある項目は、起動のたびに設定画面の値で上書きされます。",
  "files.waiting": "マシンを待っています…",
  "edge.on": "edge に接続中",
  "edge.off": "edge 未接続",
  "phase.stopped": "停止中",
  "phase.booting": "マシンを起動中",
  "phase.installing": "サーバーを準備中",
  "phase.starting": "サーバーを起動中",
  "phase.running": "稼働中",
  "phase.stopping": "停止中…",
  "phase.failed": "失敗",
  "play.button": "プレイ",
  "play.start": "起動",
  "play.stop": "停止",
  "play.stopping": "停止中",
  "play.wait": "起動中…",
  "play.address": "アドレス",
  "play.copy": "コピー",
  "play.copied": "コピーしました",
  "play.bedrockPort": "Bedrock：ポート 19132",
  "play.players": "プレイヤー {online} / {max}",
  "play.noServers": "まだサーバーがありません",
  "play.noServersHint": "最初のサーバーを作りましょう。このタブの中で動き、友だちは Minecraft から参加できます。",
  "play.create": "サーバーを作る",
  "play.keepOpen": "このタブを開いている間だけ参加できます。閉じるとサーバーは止まります。",
  "play.firstStart": "初回の起動ではワールドを作るので、数分かかります。",
  "play.tagline": "ブラウザの中の Minecraft サーバー",
  "servers.title": "マイサーバー",
  "servers.new": "新しいサーバー",
  "servers.created": "{date} に作成",
  "servers.edit": "設定",
  "servers.export": "ワールドを書き出す",
  "servers.exporting": "書き出し中…",
  "servers.import": "ワールドを入れる",
  "servers.delete": "削除",
  "servers.confirmDelete": "「{name}」とそのワールドを消しますか？",
  "servers.confirmImport": "今のワールドを、このファイルのワールドで置き換えますか？",
  "servers.onlyRunning": "先にサーバーを起動してください",
  "create.title": "新しいサーバーを作る",
  "create.name": "名前",
  "create.defaultName": "マイサーバー",
  "create.kind": "サーバーの種類",
  "create.resources": "このパソコンで動きます。動いている間、サーバー 1 台につきメモリを約 4〜5 GB、プロセッサーのスレッドを 4 つ使います。同時に動かすと、その分増えます。",
  "create.resourcesBedrock": "このパソコンで動きます。動いている間、Bedrock のサーバー 1 台につきメモリを約 2 GB、プロセッサーのスレッドを 4 つ使います。同時に動かすと、その分増えます。",
  "create.version": "バージョン",
  "create.latest": "最新",
  "create.eula": "{eula} に同意する",
  "create.eulaLink": "Minecraft EULA",
  "create.submit": "作成",
  "create.cancel": "キャンセル",
  "settings.title": "サーバーの設定",
  "settings.nextStart": "次の起動から使われます。",
  "settings.close": "閉じる",
  "settings.online-mode": "正規版アカウントを確認する（オンラインモード）",
  "settings.white-list": "ホワイトリストの人だけ入れる",
  "settings.pvp": "PvP",
  "settings.max-players": "最大人数",
  "settings.difficulty": "難易度",
  "settings.gamemode": "ゲームモード",
  "settings.view-distance": "描画距離",
  "settings.geyser": "Bedrock Edition の人も参加できるようにする（Geyser）",
  "value.peaceful": "ピースフル",
  "value.easy": "イージー",
  "value.normal": "ノーマル",
  "value.hard": "ハード",
  "value.survival": "サバイバル",
  "value.creative": "クリエイティブ",
  "value.adventure": "アドベンチャー",
  "value.spectator": "スペクテイター",
  "console.players": "プレイヤー",
  "console.none": "誰も遊んでいません。",
  "console.stopped": "サーバーは動いていません。",
  "error.otherTab": "このサーバーは、このブラウザの別のタブで動いています。",
  "error.machine": "マシンが起動しませんでした。ほかのタブを閉じてから、もう一度試してください。",
  "prefs.title": "設定",
  "prefs.language": "言語",
  "prefs.key": "あなたの鍵",
  "prefs.keyHelp":
    "サーバーのアドレスは、このブラウザの中の鍵に結び付いています。別のブラウザで同じアドレスを使うときや、ブラウザのデータを消すときのために、鍵を書き出しておけます。",
  "prefs.exportKey": "鍵を書き出す",
  "prefs.importKey": "鍵を読み込む",
  "prefs.confirmImportKey": "このブラウザの鍵を、ファイルの鍵で置き換えますか？",
  "prefs.about": "Shulker について",
  "prefs.aboutText":
    "Shulker は、Tidemark でブラウザのタブの中に Minecraft サーバーを動かし、1 台の中継（edge）を通してプレイヤーが参加できるようにします。Minecraft の公式の製品ではありません。Mojang や Microsoft が承認したものでも、関係するものでもありません。",
  "prefs.source": "ソースコード",
};

const dictionaries: Record<Lang, Record<Key, string>> = { en, ja };
const KEPT = "shulker.lang";

function initial(): Lang {
  const asked = new URLSearchParams(location.search).get("lang");
  if (asked === "en" || asked === "ja") return asked;
  const kept = localStorage.getItem(KEPT);
  if (kept === "en" || kept === "ja") return kept;
  // (the browser's languages in the order its user put them: the first the page has; none, English)
  for (const l of navigator.languages ?? [navigator.language]) {
    const base = l.toLowerCase().split("-")[0];
    if (base === "en" || base === "ja") return base;
  }
  return "en";
}

const [lang, setLangSignal] = createSignal<Lang>(initial());
document.documentElement.lang = lang();

export { lang };

export function setLang(l: Lang): void {
  localStorage.setItem(KEPT, l);
  document.documentElement.lang = l;
  setLangSignal(l);
}

/** The words for `key` in the page's language, with `{name}` replaced by `vars`' values. */
export function t(key: Key, vars: Record<string, string | number> = {}): string {
  return dictionaries[lang()][key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}

export const LANGS: { lang: Lang; label: string }[] = [
  { lang: "en", label: "English" },
  { lang: "ja", label: "日本語" },
];
