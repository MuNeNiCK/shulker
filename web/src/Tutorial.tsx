// The tutorial: how a host makes a server and shares it, how players join, how mods and plugins are added, and what to
// do when something goes wrong, in the page's language. Guide renders it, and the page on how Shulker works.

import { For, Show } from "solid-js";

import { lang } from "./i18n.ts";

export interface Section {
  id: string;
  title: string;
  /** paragraphs before the steps */
  intro?: string[];
  /** a diagram: boxes from left to right, joined by arrows */
  flow?: { title: string; text: string }[];
  /** paragraphs */
  text?: string[];
  /** numbered steps */
  steps?: string[];
  /** questions and answers */
  faq?: [string, string][];
}

export interface Doc {
  title: string;
  lead: string;
  sections: Section[];
}

const EN: Doc = {
  title: "How to play with Shulker",
  lead: "Shulker runs a real Minecraft server inside your browser tab. Your friends join it from Minecraft, as they would any server. Nothing to install, no port forwarding.",
  sections: [
    {
      id: "before",
      title: "Before you start",
      text: [
        "Use Chrome or Edge on a computer. The server runs on this computer: while it runs, it uses about 4–5 GB of memory (a Bedrock server about 2 GB) and 4 processor threads, and servers running at once add up. Close what you do not need.",
        "The server runs only while its tab is open. Keep the tab open (it may be in the background) while people play.",
        "Shulker is being tested: servers run slowly, and things may not work as expected.",
      ],
    },
    {
      id: "host",
      title: "Make a server (for the host)",
      steps: [
        "Open the Servers page and press “New server”.",
        "Choose the server software and its version. Paper is a good choice for most Java Edition worlds; Vanilla is Mojang's own server; Fabric, Quilt, Forge and NeoForge are for mods. Bedrock (BDS) is Mojang's server for Bedrock Edition (phones, tablets, Windows).",
        "Give it a name (only you see it), read and agree to the Minecraft EULA, and press “Create”.",
        "The server starts at once. The first start makes the world and takes a few minutes; later starts are faster.",
        "When the status says “Running”, copy the address next to the play button and send it to your friends.",
      ],
    },
    {
      id: "join",
      title: "Join a server (for players)",
      steps: [
        "Start Minecraft: Java Edition, of the same version as the server.",
        "Open “Multiplayer”, then “Add Server”.",
        "Paste the address (like k3x9q2.shulker.munenick.me) into “Server Address”, and press “Done”.",
        "Choose the server in the list and press “Join Server”.",
      ],
      text: [
        "Players do not need Shulker: the usual Minecraft is enough. A server with mods may need the same mods in the players' Minecraft (see “Add mods and plugins”).",
      ],
    },
    {
      id: "join-bedrock",
      title: "Join a Bedrock server (for players)",
      steps: [
        "Start Minecraft (Bedrock Edition: Windows, Android, iPhone or iPad), of the same version as the server.",
        "Open “Play”, then the “Servers” tab, and press “Add Server”.",
        "Give it any name, paste the address into “Server Address”, leave the port at 19132, and press “Save”.",
        "Choose the server and press “Join Server”.",
      ],
      text: ["Switch, PlayStation and Xbox cannot add servers of their own, so they cannot join."],
    },
    {
      id: "mods",
      title: "Add mods and plugins",
      intro: [
        "Mods and plugins are .jar files in the server's folder: mods in “mods” (Fabric, Quilt, Forge, NeoForge servers), plugins in “plugins” (Paper, Purpur, Folia servers). Vanilla and Bedrock (BDS) servers take neither.",
      ],
      steps: [
        "On your computer, download the mod or plugin for the server's software and Minecraft version, from a site such as Modrinth or CurseForge. Many mods need others (Fabric API, for instance): download those too.",
        "Open the Files tab and choose the server. If it is stopped, press “Start the machine”: the machine starts without the server, and its files can be changed.",
        "Press “mods” (or “plugins”), then “Add files”, and choose the .jar files. You can also drop them onto the list.",
        "Press “Start the server” (or Play). Mods and plugins are read when the server starts: after a change while it runs, stop it and start it again.",
      ],
    },
    {
      id: "files",
      title: "The server's files",
      text: [
        "The Files tab shows the server's whole folder. Text files (settings of the server, of mods in “config”, of plugins in “plugins/<name>”) open in the page: change them and press Save. Delete removes a file or a folder; Download saves a copy on your computer.",
        "Data packs go in “world/datapacks”. The lines of server.properties that the server's settings dialog has are written again from the dialog at each start.",
        "Players need the same mods in their Minecraft when a mod adds things they see (blocks, items, creatures). Plugins, and mods made for servers only, need nothing on their side. For a modpack, players install the same pack in the CurseForge app or the Modrinth App.",
        "The server reaches the internet only for what Shulker allows (Mojang, the server software's sites, Modrinth). Parts of a mod or plugin that need other sites (update checks, statistics, chat bridges) do not work.",
      ],
    },
    {
      id: "online",
      title: "Online mode",
      text: [
        "A new server checks that each player has a Minecraft account (online mode), as public servers do.",
        "Turn it off in the server's settings only to try things out: then anyone can join under any name.",
      ],
    },
    {
      id: "stop",
      title: "Stopping, and coming back later",
      text: [
        "Press “Stop” before you close the tab: the server saves its world and stops. Closing the tab without it loses what happened since the last automatic save (every 5 minutes).",
        "The world stays in this browser. Start the server again later: its address stays the same.",
      ],
    },
    {
      id: "keep",
      title: "Keep your address and your world",
      text: [
        "Your servers' addresses belong to a key kept in this browser. In Settings, export the key to use the same addresses from another browser, or to keep them if you clear this browser's data.",
        "In My servers, export a server's world to keep a copy or to move it to another server; import puts a world in place of the server's.",
        "An address no browser used for 90 days is given back, and may be given to someone else.",
      ],
    },
    {
      id: "help",
      title: "When something goes wrong",
      faq: [
        [
          "“This server is offline”",
          "The host has not started the server, or has closed its tab. Ask the host to open Shulker and press Play.",
        ],
        ["“There is no server at this address”", "Check the address: it may have a typo."],
        [
          "“Outdated client” or “Outdated server”",
          "The player's Minecraft and the server are of different versions. Choose the same version in the launcher.",
        ],
        [
          "The game is slow, or the server says it cannot keep up",
          "The server runs inside the browser, several times slower than on a computer of its own. Fewer players and a smaller view distance help.",
        ],
        [
          "The server does not start after adding a mod",
          "Open the Console tab and read the last lines. Most often the mod is for another Minecraft version or another kind of server, or it needs another mod. Remove it in the Files tab (start the machine first) and try again.",
        ],
        [
          "Something does not work as it should",
          "Shulker is being tested. Please report it in a GitHub issue (github.com/MuNeNiCK/shulker/issues): what you did, what happened, the server's software and version, your browser, and the last lines of the Console tab.",
        ],
        [
          "Players of the other edition cannot join",
          "A Bedrock (BDS) server takes Bedrock Edition players only. A Paper or Purpur server takes Java Edition players, and Bedrock Edition players too when its settings say so (Geyser): then both join at the same address.",
        ],
      ],
    },
  ],
};

const JA: typeof EN = {
  title: "Shulker の使い方",
  lead: "Shulker は、ブラウザのタブの中で本物の Minecraft サーバーを動かします。友だちは、普通のサーバーと同じように Minecraft から参加できます。インストールもポート開放も要りません。",
  sections: [
    {
      id: "before",
      title: "はじめる前に",
      text: [
        "パソコンの Chrome か Edge を使ってください。サーバーはこのパソコンで動きます。動いている間、サーバー 1 台につきメモリを約 4〜5 GB（Bedrock のサーバーは約 2 GB）、プロセッサーのスレッドを 4 つ使い、同時に動かすとその分増えます。使わないものは閉じておいてください。",
        "サーバーは、そのタブを開いている間だけ動きます。遊んでいる間はタブを開いたままにしてください（裏に回っていても大丈夫です）。",
        "Shulker は試験中です。サーバーの動作は重く、想定どおりに動かないことがあります。",
      ],
    },
    {
      id: "host",
      title: "サーバーを作る（ホスト）",
      steps: [
        "「サーバー」の画面で「新しいサーバー」を押します。",
        "サーバーの種類とバージョンを選びます。Java Edition なら、ふつうは Paper がおすすめです。Vanilla は Mojang 公式のサーバー、Fabric・Quilt・Forge・NeoForge は Mod を使うときのものです。Bedrock (BDS) は Bedrock Edition（スマホ、タブレット、Windows）用の Mojang 公式のサーバーです。",
        "名前を付け（自分にだけ見えます）、Minecraft EULA を読んで同意し、「作成」を押します。",
        "サーバーはすぐに起動します。初回はワールドを作るので数分かかります。2 回目からは速くなります。",
        "状態が「稼働中」になったら、プレイボタンの右にあるアドレスをコピーして、友だちに送ります。",
      ],
    },
    {
      id: "join",
      title: "サーバーに参加する（プレイヤー）",
      steps: [
        "サーバーと同じバージョンの Minecraft: Java Edition を起動します。",
        "「マルチプレイ」を開き、「サーバーを追加」を押します。",
        "「サーバーアドレス」に、もらったアドレス（k3x9q2.shulker.munenick.me のような形）を貼り付け、「完了」を押します。",
        "一覧からサーバーを選んで「サーバーに接続」を押します。",
      ],
      text: [
        "プレイヤーは Shulker を使う必要はありません。いつもの Minecraft だけで参加できます。Mod を入れたサーバーでは、プレイヤーの Minecraft にも同じ Mod が要ることがあります（「Mod・プラグインを入れる」）。",
      ],
    },
    {
      id: "join-bedrock",
      title: "Bedrock のサーバーに参加する（プレイヤー）",
      steps: [
        "サーバーと同じバージョンの Minecraft（Bedrock Edition：Windows、Android、iPhone、iPad）を起動します。",
        "「遊ぶ」を開き、「サーバー」タブで「サーバーを追加」を押します。",
        "名前は何でもかまいません。「サーバーアドレス」にアドレスを貼り付け、ポートは 19132 のままにして「保存」を押します。",
        "サーバーを選んで「サーバーに参加」を押します。",
      ],
      text: ["Switch・PlayStation・Xbox はサーバーを自分で追加できないため、参加できません。"],
    },
    {
      id: "mods",
      title: "Mod・プラグインを入れる",
      intro: [
        "Mod やプラグインは、サーバーのフォルダーに置く .jar ファイルです。Mod は「mods」（Fabric・Quilt・Forge・NeoForge のサーバー）、プラグインは「plugins」（Paper・Purpur・Folia のサーバー）に置きます。Vanilla と Bedrock (BDS) のサーバーには入れられません。",
      ],
      steps: [
        "自分のパソコンで、サーバーの種類と Minecraft のバージョンに合う Mod やプラグインを、Modrinth や CurseForge などのサイトからダウンロードします。ほかの Mod が必要な Mod（Fabric API など）も多いので、それも一緒にダウンロードします。",
        "「ファイル」タブを開き、サーバーを選びます。サーバーが止まっていたら「マシンを起動」を押します。サーバーは起動せずにマシンだけ動き、ファイルを変えられるようになります。",
        "「mods」（または「plugins」）を押してから「ファイルを追加」を押し、.jar ファイルを選びます。一覧にドラッグ＆ドロップしても追加できます。",
        "「サーバーを起動」（またはプレイ）を押します。Mod やプラグインはサーバーの起動時に読み込まれます。動いている間に変えたときは、いったん止めてから起動し直してください。",
      ],
    },
    {
      id: "files",
      title: "サーバーのファイル",
      text: [
        "「ファイル」タブには、サーバーのフォルダー全体が出ます。文字のファイル（サーバーの設定、「config」にある Mod の設定、「plugins/<名前>」にあるプラグインの設定など）はページの中で開けるので、直して「保存」を押します。「削除」でファイルやフォルダーを消し、「ダウンロード」で自分のパソコンにコピーを保存します。",
        "データパックは「world/datapacks」に置きます。server.properties のうち、サーバーの設定画面にある項目は、起動のたびに設定画面の値で書き直されます。",
        "ブロックやアイテム、生き物など、プレイヤーに見えるものを足す Mod は、プレイヤーの Minecraft にも同じ Mod が要ります。プラグインと、サーバー専用の Mod は、プレイヤーの側には何も要りません。Mod パックなら、プレイヤーは CurseForge のアプリや Modrinth App で同じパックを入れます。",
        "サーバーがインターネットにつなげるのは、Shulker が許したところ（Mojang、サーバーソフトの配布元、Modrinth）だけです。Mod やプラグインのうち、ほかのサイトにつなぐ機能（更新の確認、統計の送信、チャットの連携など）は動きません。",
      ],
    },
    {
      id: "online",
      title: "オンラインモード",
      text: [
        "新しいサーバーは、公開のサーバーと同じく、プレイヤーが正規の Minecraft アカウントを持っているかを確かめます（オンラインモード）。",
        "サーバーの設定でこれを切るのは、試しに使うときだけにしてください。切ると、誰でも好きな名前で入れてしまいます。",
      ],
    },
    {
      id: "stop",
      title: "止める、また遊ぶ",
      text: [
        "タブを閉じる前に「停止」を押してください。サーバーがワールドを保存してから止まります。押さずに閉じると、最後の自動保存（5 分ごと）より後の変化は失われます。",
        "ワールドはこのブラウザの中に残ります。あとでまた起動すれば、同じアドレスで遊べます。",
      ],
    },
    {
      id: "keep",
      title: "アドレスとワールドを残す",
      text: [
        "サーバーのアドレスは、このブラウザの中の鍵に結び付いています。「設定」で鍵を書き出しておくと、別のブラウザでも同じアドレスを使えます。ブラウザのデータを消すときも、鍵を書き出しておけばアドレスを失いません。",
        "「マイサーバー」でワールドを書き出すと、ワールドのコピーを残したり、別のサーバーに移したりできます。ワールドを入れると、そのサーバーのワールドが置き換わります。",
        "90 日間どのブラウザからも使われなかったアドレスは回収され、ほかの人に渡ることがあります。",
      ],
    },
    {
      id: "help",
      title: "困ったときは",
      faq: [
        [
          "「This server is offline」と出る",
          "ホストがサーバーを起動していないか、タブを閉じています。ホストに Shulker を開いてプレイを押してもらってください。",
        ],
        ["「There is no server at this address」と出る", "アドレスが間違っていないか確かめてください。"],
        [
          "「Outdated client」「Outdated server」と出る",
          "プレイヤーの Minecraft とサーバーのバージョンが違います。ランチャーで同じバージョンを選んでください。",
        ],
        [
          "動きが重い、サーバーが「Can't keep up」と言う",
          "サーバーはブラウザの中で動いているので、専用のパソコンより何倍も遅くなります。人数を減らしたり、描画距離を短くしたりすると軽くなります。",
        ],
        [
          "Mod を入れたらサーバーが起動しない",
          "「コンソール」タブで最後のほうの行を読んでください。多いのは、Mod が別の Minecraft のバージョン用か別の種類のサーバー用、または、ほかの Mod が必要なときです。「ファイル」タブで（先にマシンを起動して）その Mod を消してから、もう一度試してください。",
        ],
        [
          "想定どおりに動かない、バグを見つけた",
          "Shulker は試験中です。GitHub の Issue（github.com/MuNeNiCK/shulker/issues）で教えてください。何をしたか、何が起きたか、サーバーの種類とバージョン、ブラウザ、「コンソール」タブの最後のほうの行があると助かります。",
        ],
        [
          "別のエディションの人が入れない",
          "Bedrock (BDS) のサーバーには Bedrock Edition の人だけが参加できます。Paper と Purpur のサーバーは、設定で「Bedrock Edition の人も参加できるようにする（Geyser）」をオンにすると、両方のエディションの人が同じアドレスで参加できます。",
        ],
      ],
    },
  ],
};

/** A guide: its title, its lead, its parts' links, and its parts (`base` names their paths: /<base>/<part>). */
export function Guide(props: { doc: Doc; base: string }) {
  return (
    <article class="tutorial">
      <h1>{props.doc.title}</h1>
      <p class="lead">{props.doc.lead}</p>
      <nav class="toc">
        <For each={props.doc.sections}>{(s) => <a href={`/${props.base}/${s.id}`}>{s.title}</a>}</For>
      </nav>
      <For each={props.doc.sections}>
        {(s) => (
          <section id={`${props.base}-${s.id}`} class="card">
            <h2>{s.title}</h2>
            <Show when={s.flow}>
              {(flow) => (
                <div class="flow">
                  <For each={flow()}>
                    {(box, i) => (
                      <>
                        <Show when={i() > 0}>
                          <span class="flow-arrow">⇄</span>
                        </Show>
                        <div class="flow-box">
                          <strong>{box.title}</strong>
                          <span>{box.text}</span>
                        </div>
                      </>
                    )}
                  </For>
                </div>
              )}
            </Show>
            <Show when={s.intro}>{(intro) => <For each={intro()}>{(p) => <p>{p}</p>}</For>}</Show>
            <Show when={s.steps}>
              {(steps) => (
                <ol class="steps">
                  <For each={steps()}>{(step) => <li>{step}</li>}</For>
                </ol>
              )}
            </Show>
            <Show when={s.text}>{(text) => <For each={text()}>{(p) => <p>{p}</p>}</For>}</Show>
            <Show when={s.faq}>
              {(faq) => (
                <dl class="faq">
                  <For each={faq()}>
                    {([q, a]) => (
                      <>
                        <dt>{q}</dt>
                        <dd>{a}</dd>
                      </>
                    )}
                  </For>
                </dl>
              )}
            </Show>
          </section>
        )}
      </For>
    </article>
  );
}

export function Tutorial() {
  return <Guide doc={lang() === "ja" ? JA : EN} base="tutorial" />;
}
