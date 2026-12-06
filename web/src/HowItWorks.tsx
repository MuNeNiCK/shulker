// How Shulker works, in the page's language: the machine in the tab, the address and the edge, what the edge sees, the
// server's way out, and the limits.

import { lang } from "./i18n.ts";
import { type Doc, Guide } from "./Tutorial.tsx";

const EN: Doc = {
  title: "How Shulker works",
  lead: "A Minecraft server runs in a small computer emulated inside your browser tab. Players reach it through one relay on the internet, the edge, at an address of its own.",
  sections: [
    {
      id: "overview",
      title: "The whole picture",
      flow: [
        { title: "Players' Minecraft", text: "join k3x9q2.shulker.munenick.me" },
        { title: "The edge", text: "a relay on the internet: routes each player by the address typed" },
        { title: "Your browser tab", text: "the server, in its machine" },
      ],
      text: [
        "Players connect to the server's address as to any server. The address points at the edge, which finds the tab that holds it and carries the player's connection there, through the one connection the tab keeps open to the edge. The tab hands it to the server in its machine.",
        "Nothing has to be installed, and no port has to be opened: the tab connects out to the edge, and the edge takes the players.",
      ],
    },
    {
      id: "machine",
      title: "The machine in the tab",
      text: [
        "Each server runs in its own machine: an x86-64 computer running Linux, emulated in the page (Tidemark's light machines), with 4 processor threads and 4 GB of memory. With what the emulation itself needs, the tab uses about 4–5 GB of this computer's memory for a Java Edition server, about 2 GB for a Bedrock server.",
        "Its disk starts from Shulker's image (Debian, with Java 8, 17, 21 and 25, and Shulker's scripts), read from this site as needed. What the server writes (its world, its settings, its files) is kept in this browser's storage, on this computer, one disk for each server.",
        "At its first start, the server software (Vanilla, Paper, Fabric, Bedrock Dedicated Server, …) is downloaded from its makers. The server runs only while its tab is open.",
        "The machine is emulated, so the server runs several times slower than on a computer of its own.",
      ],
    },
    {
      id: "address",
      title: "Addresses",
      text: [
        "Each server gets a random name, like k3x9q2.shulker.munenick.me, kept for it from start to start. Servers run at once, each at its own address.",
        "Names belong to a key made in this browser; the edge gives a name only to the key that holds it. Export the key (Settings) to keep your addresses. A name no browser used for 90 days is given back.",
      ],
    },
    {
      id: "edge",
      title: "The edge",
      text: [
        "Java Edition players: the edge reads the address in the first message of the connection, then passes the bytes both ways.",
        "Bedrock Edition players (26.60 and later): the client first asks the server over HTTPS (port 19132) how to connect, then connects over WebRTC; the edge passes the question to the tab and the connection to the server. Older Bedrock clients (RakNet) are passed on too, to servers that take them.",
        "When no tab holds the address, the edge answers for it: the server list says the server is offline.",
        "The edge limits what each tab and each address may use (connections a minute and at once, megabytes a second), so that one server or one player cannot take it all.",
      ],
    },
    {
      id: "privacy",
      title: "What the edge sees",
      text: [
        "In online mode, the game itself is encrypted between the player's Minecraft and the server: the edge passes it without being able to read it. With online mode off, it is not encrypted.",
        "The edge does see what it needs to route a player: the address typed, the player's IP address, and when and how much. A Java Edition player's name comes before the encryption; a Bedrock player's sign-in data comes with the request to join.",
      ],
    },
    {
      id: "outside",
      title: "The server's way out",
      text: [
        "The machine reaches the internet only through the edge, and only for what a server needs: Mojang (accounts and downloads), the server software's sites, and Modrinth. Other sites are refused.",
        "So mods and plugins work, except their parts that need other sites (update checks, statistics, chat bridges).",
      ],
    },
    {
      id: "source",
      title: "Open source",
      text: [
        "Shulker's web app, edge and machine image are open source (MIT or Apache-2.0): github.com/MuNeNiCK/shulker.",
        "Shulker is being tested. Problems and ideas are welcome as GitHub issues: github.com/MuNeNiCK/shulker/issues.",
      ],
    },
  ],
};

const JA: Doc = {
  title: "Shulker の仕組み",
  lead: "ブラウザのタブの中で小さなコンピューターを再現し、その中で Minecraft サーバーを動かします。プレイヤーは、インターネット上の中継（edge）を通って、サーバーごとのアドレスで参加します。",
  sections: [
    {
      id: "overview",
      title: "全体の流れ",
      flow: [
        { title: "プレイヤーの Minecraft", text: "k3x9q2.shulker.munenick.me に参加" },
        { title: "edge", text: "インターネット上の中継。打ったアドレスで振り分ける" },
        { title: "あなたのタブ", text: "マシンの中のサーバー" },
      ],
      text: [
        "プレイヤーは、普通のサーバーと同じようにアドレスへ接続します。アドレスの行き先は edge です。edge は、そのアドレスを持っているタブを探し、タブが edge とつないでいる 1 本の接続を通して、プレイヤーの接続をタブへ運びます。タブはそれを、マシンの中のサーバーへ渡します。",
        "インストールもポート開放も要りません。タブのほうから edge へつなぎ、プレイヤーは edge が受け付けるからです。",
      ],
    },
    {
      id: "machine",
      title: "タブの中のマシン",
      text: [
        "サーバーは 1 台ずつ、自分のマシンで動きます。ページの中で再現した x86-64 のコンピューター（Tidemark の light machine）で、Linux が動いています。マシンにはプロセッサーのスレッドを 4 つ、メモリを 4 GB 割り当てます。再現の仕組みの分も合わせて、タブはこのパソコンのメモリを、Java 版のサーバーで約 4〜5 GB、Bedrock のサーバーで約 2 GB 使います。",
        "ディスクは Shulker のイメージ（Debian、Java 8・17・21・25、Shulker のスクリプト）から始まり、必要な部分だけこのサイトから読み込みます。サーバーが書いたもの（ワールド、設定、ファイル）は、このパソコンのブラウザの保存領域に、サーバーごとのディスクとして残ります。",
        "初めて起動したときに、サーバーソフト（Vanilla、Paper、Fabric、Bedrock Dedicated Server など）を配布元からダウンロードします。サーバーは、タブを開いている間だけ動きます。",
        "マシンを再現しているので、専用のパソコンで動かすより何倍も遅くなります。",
      ],
    },
    {
      id: "address",
      title: "アドレス",
      text: [
        "サーバーごとに k3x9q2.shulker.munenick.me のようなランダムな名前が付き、起動のたびに同じ名前を使います。複数のサーバーを同時に動かせて、それぞれ自分のアドレスを持ちます。",
        "名前は、このブラウザで作った鍵に結び付いています。edge は、その名前を持つ鍵にしか名前を使わせません。アドレスを残すには「設定」で鍵を書き出してください。90 日間どのブラウザからも使われなかった名前は回収されます。",
      ],
    },
    {
      id: "edge",
      title: "edge",
      text: [
        "Java Edition のプレイヤー：edge は接続の最初のメッセージからアドレスを読み、あとはデータを両方向にそのまま流します。",
        "Bedrock Edition のプレイヤー（26.60 以降）：クライアントはまず HTTPS（ポート 19132）でサーバーに接続のしかたを問い合わせ、そのあと WebRTC でつなぎます。edge は問い合わせをタブへ、接続をサーバーへ運びます。古い Bedrock のクライアント（RakNet）も、受け付けるサーバーへ運びます。",
        "アドレスを持つタブが無いときは、edge が代わりに答えます。サーバー一覧には「オフライン」と出ます。",
        "edge は、タブごと・IP アドレスごとに使える量（1 分あたりと同時の接続の数、1 秒あたりのデータ量）を制限しています。1 台のサーバーや 1 人のプレイヤーが全部を使ってしまわないようにするためです。",
      ],
    },
    {
      id: "privacy",
      title: "edge から見えるもの",
      text: [
        "オンラインモードでは、ゲームの中身はプレイヤーの Minecraft とサーバーの間で暗号化されます。edge はそれを、読めないまま運びます。オンラインモードを切ると、暗号化されません。",
        "振り分けに必要なものは edge から見えます。打ったアドレス、プレイヤーの IP アドレス、接続した時刻と通信量です。Java Edition のプレイヤー名は暗号化の前に送られ、Bedrock のプレイヤーのサインインの情報は参加の申し込みと一緒に届きます。",
      ],
    },
    {
      id: "outside",
      title: "サーバーから外への通信",
      text: [
        "マシンがインターネットにつなげるのは edge を通してだけで、行き先もサーバーに必要なところだけです。Mojang（アカウントとダウンロード）、サーバーソフトの配布元、Modrinth です。ほかのサイトへの接続は断ります。",
        "そのため Mod やプラグインは動きますが、ほかのサイトにつなぐ機能（更新の確認、統計の送信、チャットの連携など）は動きません。",
      ],
    },
    {
      id: "source",
      title: "ソースコード",
      text: [
        "Shulker の Web アプリ、edge、マシンのイメージは、オープンソースです（MIT または Apache-2.0）：github.com/MuNeNiCK/shulker",
        "Shulker は試験中です。不具合や要望は、GitHub の Issue で教えてください：github.com/MuNeNiCK/shulker/issues",
      ],
    },
  ],
};

export function HowItWorks() {
  return <Guide doc={lang() === "ja" ? JA : EN} base="how" />;
}
