# Shulker 設計書

状態：了承（2026-12-04）。設計を変える時は、実装の前に了承を得る。

## 1. 何を作るか

ブラウザのタブの中で Minecraft サーバーを建て、普通の Minecraft クライアントからそのまま遊べるようにする Web アプリ。サーバーは Tidemark の light machine（x86-64 の Linux）の中で動く。

決まっていること（利用者の判断）：

| 項目 | 内容 |
|---|---|
| リポジトリ | 個人リポジトリ（`~/workspace/shulker`、github.com/MuNeNICK/shulker の想定）。tidemarksh には置かない |
| サーバーの種類 | Paper に限らない。Java 版の各種と Bedrock 版 |
| プレイヤー | 普通のクライアントのまま。何も入れない |
| ホスト | ブラウザだけ。ポート開放、IWA、P2P は使わない |
| 公開の経路 | 中継（edge）方式。負担が厳しくなったら、ブラウザ拡張と Minekube Connect の組み合わせを考える |
| 規模 | 同時 10,000人のオーダー |
| アドレス | `<ランダムな名前>.shulker.munenick.me`。同じサーバーならずっと同じ名前。自分のドメインや SRV は扱わない |
| edge | 1 台（mNi）。サーバーから外への通信（Wisp）も edge が受け持つ |
| edge の TLS | edge 自身が持つ（`edge.shulker.munenick.me` の証明書を Let's Encrypt から取り、自分で更新する）。2026-12-04 決定 |
| GitHub | public（github.com/MuNeNiCK/shulker、edge のイメージは ghcr.io/munenick/shulker-edge）。2026-12-04 決定 |
| Bedrock | Java 版と同じアドレスで入れる。サーバー一覧の状態の表示は共通になる |

Tidemark 側で必要だったもの：タブからゲストの UDP ポートへの口（`port(n).udp()`）と、中継が切れてもタブからゲストへの TCP 接続が切れない修正。どちらも Tidemark 0.1.1（2026-12-04、npm）に入った。

## 2. 利用者から見た流れ

ホスト：

1. Shulker のサイトを開く。アカウントは無い（5 章）
2. 「サーバーを作る」で、種類・バージョン・設定を選び、Minecraft の EULA に同意する
3. 起動すると、初回はサーバー本体の導入とワールドの生成が走る。準備ができると `k3x9q2.shulker.munenick.me` のようなアドレスが出る
4. アドレスをプレイヤーに渡す。タブを開いている間だけ遊べる。閉じると止まる

プレイヤー：

- Java 版：マルチプレイの「サーバーを追加」にアドレスを入れる
- Bedrock 版：「サーバー」タブの「サーバーを追加」に同じアドレスを入れる（ポートは既定の 19132 のまま）。Switch・PS・Xbox は普通の手順では外部のサーバーを追加できない。BedrockConnect などの回避策が要るのは、どの方式でも同じ
- ホストのタブが閉じているときは、Java 版のサーバー一覧に「オフライン」と出る

## 3. 全体の構成

```
プレイヤー（Java: TCP 25565 / Bedrock: TCP・UDP 19132）
   │ DNS: *.shulker.munenick.me → edge
   ▼
edge（mNi、公開 IP）
   ├─ :80/tcp      Let's Encrypt の HTTP-01 の答え（edge 自身の証明書のため）
   ├─ :443/tcp     TLS（edge 自身）。下の /v1/host と /v1/wisp
   ├─ :25565/tcp   Java 版：ハンドシェイクのホスト名で振り分け
   ├─ :19132/tcp   Bedrock 版（NetherNet）：シグナリングの HTTP・HTTPS を、入力したアドレス（Host、TLS の SNI）で振り分け
   ├─ :19133/udp   Bedrock 版（NetherNet）：WebRTC の通信。ICE のユーザー名で、どの答えかを見分けて振り分け
   ├─ :19132/udp   Bedrock 版（RakNet、26.60 より前のクライアント）：RakNet を受け持ち、Login のアドレスで振り分け
   ├─ :53/udp      `_acme-challenge.shulker.munenick.me` の DNS（ワイルドカード証明書の DNS-01 のため）
   ├─ /v1/host     タブとのトンネル（WSS。1 本で全サーバー分）
   └─ /v1/wisp     サーバーから外への通信（宛先を絞った Wisp）
   ▲ WSS
ホストのタブ（Web アプリ）
   ├─ サーバー A：light machine ← Java は port(25565).connect()、Bedrock は port(19132).udp()
   ├─ サーバー B：…（同じ Tidemark のネットワーク上）
   └─ 状態の取得：Server List Ping をタブからゲストへ直接
```

## 4. 公開の経路

### 4.1 Java 版

- クライアントは接続の最初のパケット（Handshake）に、入力したホスト名を入れて送る。edge はそこから名前を取り出し、その名前を登録したタブへ流す。
- Forge のクライアントはホスト名の後ろに `\0FML\0` などを付けるので、取り除いてから引く。末尾の `.` も取り除く。
- 振り分けた後は、バイトを両方向に流すだけ。online-mode では暗号化がクライアントとゲストのサーバーの間で行われるので、edge に見えるのはホスト名とログインのユーザー名だけ。
- プレイヤーの IP：ゲストからは全員がゲートウェイから来たように見える。BAN などに要るので、対応する種類（Paper 系）には PROXY protocol v2 のヘッダーを付けて渡し、サーバーの設定で受け取る。

### 4.2 Bedrock 版

Bedrock 26.60（2026-10-27）から、クライアントは RakNet でつながず、NetherNet（WebRTC）だけを使う（GeyserMC のブログ、Minecraft Wiki、Mojang の NetherNet onboarding guide で確認）。RakNet の経路も残す（2026-12-05 利用者の決定：古いクライアントにも対応でき、新しい方式を妨げないため）。

#### NetherNet（今のクライアント）

1. クライアントは、追加したサーバーのアドレスとポート（19132）へ、TCP で HTTP（または HTTPS）のシグナリングを送る：`GET /v1/join`（サーバーの情報。一覧に出る）と、`POST /v1/join/{id}`（WebRTC の offer。答えの answer が返る）。
2. edge は、入力したアドレス（HTTPS なら TLS の SNI、HTTP なら Host）から名前を取り出し、その名前を持つタブへ、要求をそのまま流す（トンネルの kind 3）。タブはゲストの TCP 19132（BDS か Geyser のシグナリング）へ渡す。
3. 答え（answer）の ICE 候補（サーバーに届く住所）を、edge の WebRTC の住所（公開 IP の UDP 19133）1 つに書き換える。元の候補のポート（ゲストの UDP）と、答えの ICE のユーザー名を覚えておく。身元の署名（`a=identity`）は DTLS の指紋に掛かっていて候補には掛かっていないので、書き換えても壊れない。
4. クライアントの最初の UDP（ICE の STUN の確認）は、USERNAME の前半が答えの ICE のユーザー名になっている。edge はそれで答えを見分け、そのクライアントの住所の UDP を、タブへ流す（トンネルの kind 4：最初にゲストのポート、その後はデータグラムごとに長さと中身）。タブはゲストのその UDP ポートへ渡す（`port(n).udp()`）。サーバーからはゲートウェイの住所から来たように見え、ICE はそれを相手の住所（peer reflexive）として扱う。
5. ICE、DTLS、ゲームのデータは、クライアントとサーバーの間で暗号化されたまま。edge もタブも中身を見ない。
- 名前を持つタブが無いとき：`GET /v1/join` には、理由をサーバー名にした情報を返し（一覧に理由が出る）、`POST` は断る。
- HTTPS：クライアントは、HTTPS で正しい証明書が来れば、初回の「このサーバーを信頼するか」の確認を出さない。証明書は `*.shulker.munenick.me` のワイルドカードで、Let's Encrypt の DNS-01 で取る。`_acme-challenge.shulker.munenick.me` を NS レコードで edge に任せ、edge が自分の DNS（UDP 53）で TXT に答える。Cloudflare の鍵は edge に置かない（2026-12-05 利用者の決定：B）。DNS のレコードは 3 件になる。
- BDS：`transport=nethernet`、シグナリングは TCP 19132、通信は UDP 19132（`server-udp-ports`）。BDS は、プレイヤーの身元（Minecraft の認証サービスのトークン）の無い offer には答えない（`37` を返す。2026-12-05 に確認）ので、NetherNet での参加は bot では確かめられない。
- Geyser：`-DgeyserTransport=both`（NetherNet と RakNet）。シグナリングは TCP 19132（Geyser の組み込み）、通信は UDP 19135。

#### RakNet（26.60 より前のクライアント）

- クライアントは、入力したアドレスをログイン時のデータ（Login パケットの `ServerAddress`）に入れて送る。Bedrock 用のプロキシ WaterdogPE は、これでサーバーを振り分けている（ソースで確認）。ただしこれは RakNet の接続と圧縮の取り決めの後に届くので、edge は RakNet を自分で受け持つ（終端する）。
  1. edge がクライアントと RakNet の接続を張り、RequestNetworkSettings に答える（zlib、しきい値 1。プロトコル 2259 からは項目が 1 つ増える）。
  2. Login を読んで名前を取り出し、そのタブへ、クライアントから来たバッチを最初から順に流す（トンネルの kind 2）。
  3. タブはそれを、ゲストの中の Shulker の中継（`shulker-bedrock-relay`、Rust、TCP 19133）へ渡す。中継が自分で RakNet のクライアントになってゲストのサーバーにつなぎ、サーバーが返す NetworkSettings は捨てる。
- 受けるのは Geyser だけ（BDS は NetherNet か RakNet のどちらか一方しか受けられず、今のクライアントのために NetherNet にする）。BDS のサーバーに RakNet で来たクライアントには、タブが断り（CLOSE の理由 2）、edge が「Bedrock 26.60 以降だけ」と理由を返す。
- 名前を持つタブが無いときは、クライアントのプロトコルに合った形の Disconnect パケットで理由を返す。サーバー一覧の表示（Unconnected Ping）には名前が入っていないので、edge 共通の表示を返す。
- 部品：edge も中継も rust-raknet（MIT）を使う。

#### 共通

- BDS は既定で `allow-list=true` で、オンラインモードを切るなら許可リストも切る必要がある。minecraft.net はブラウザらしくない User-Agent のダウンロードを切るので、BDS の取得だけブラウザの User-Agent にする。
- Java 版のサーバー（Paper、Purpur）に Geyser と Floodgate を入れる設定を付ける。Geyser は Java 版の最新版の言葉で話すので、最新でないサーバーにも入れるよう ViaVersion も一緒に入れる。Geyser も自分の「Done」を出すので、サーバーの起動の完了は「Done (…s)! For help」で見分ける。
- BDS 1.26 の Ping への答えには人数が入っていない。ページは BDS のコンソールの「Player connected / disconnected」から人数を数える。
- BDS のダウンロードと起動に要る宛先は、今の許可リスト（minecraft.net、minecraft-services.net）と、その CNAME（Akamai）で足りた（2026-12-05）。

### 4.3 タブと edge のトンネル

- タブが edge に WSS を 1 本張り、名前ごとに登録する（5 章の鍵で署名）。
- プレイヤーが来るたびに、edge がそのトンネルの中にストリームを開く。ストリームごとに流量を制御する（送ってよい量を受け手が知らせる）。Java は TCP のバイト列、Bedrock は 4.2 のゲームのパケットの列を運ぶ。
- 切れたら、タブはつなぎ直す。中継が切れてもタブからゲストへの接続は残るので（Tidemark 0.1.1）、つなぎ直した後に新しく来たプレイヤーから受け付ける。切れた間にいたプレイヤーは落ちる。

### 4.4 サーバーから外への通信

- 外に出る必要があるのは、Java 版の online-mode の認証（sessionserver.mojang.com）、サーバー本体・Mod・ライブラリのダウンロード、Bedrock の認証（4.2 の未確認の件）。
- light machine の外への出口は、ページが指定した Wisp 中継だけ（SDK の `net: { relay }`）。これを edge の `/v1/wisp` にする。
- 誰でも使える中継にはしない。許可したドメインにだけ通す。
  - Tidemark のゲートウェイは、ゲストの DNS の問い合わせを 1.1.1.1:53 への UDP として中継に送る（`gateway.rs` の `RESOLVER`）。edge はこれに自分で答え、許可リストのドメインだけ解決し、ほかは「無い」と返す。
  - TCP の接続は、同じセッションで解決して返した IP の 80 番と 443 番にだけ許す。
- 許可リスト（初版）：Mojang（piston-meta、piston-data、libraries.minecraft.net、sessionserver、api.mojang.com、api.minecraftservices.com）、PaperMC（fill、fill-data）、Purpur、Fabric（meta、maven）、Quilt（maven、meta）、Forge（files、maven）、NeoForge（maven）、Modrinth（api、cdn）、Bedrock のダウンロード元（minecraft.net、minecraft-services）。

### 4.5 タブが閉じているとき

- edge が、Java 版の Status の問い合わせに「オフライン」の MOTD を返し、参加しようとした人には切断の理由として同じ文言を返す。
- Bedrock は 4.2 のとおり一覧の表示が共通なので、参加しようとした時に切断の理由として出す。

## 5. アドレスの名前

- システムが付けるランダムな名前（英小文字と数字、6〜8 文字の見込み）。ホストは選ばない。
- 同じサーバーならずっと同じ名前。名前はホストのブラウザの中の鍵（WebCrypto の Ed25519、IndexedDB に保存）に結び付け、edge は登録のたびに署名を確かめる。他人には取られない。
- 鍵はブラウザの中にしか無いので、ブラウザのデータを消すと名前を失う。鍵を書き出して別のブラウザに移す機能を付ける。
- 90 日使われない名前は回収する。
- 予約する名前：`www`、`edge` などの基盤用と、紛らわしいもの。

## 6. DNS と名前の台帳

- Cloudflare（munenick.me の DNS）に置くのは 3 件だけ（Bedrock の HTTPS のため、2026-12-05 に 2 件から 3 件にした。利用者の決定）。
  - `shulker.munenick.me`：Web アプリ（Cloudflare Pages。CNAME）
  - `*.shulker.munenick.me`：edge の IP（mNi のロードバランサー、160.236.116.22）。edge 自身の名前 `edge.shulker.munenick.me` もこれで引ける
  - `_acme-challenge.shulker.munenick.me`：NS で `edge.shulker.munenick.me` に任せる。edge が自分の DNS で、ワイルドカード証明書の DNS-01 の TXT に答える
- サーバーの名前が増えても、DNS のレコードは増えない。
- edge の証明書は 2 枚。どちらも、DNS を書き換える鍵を edge に持たせずに取る。
  - `edge.shulker.munenick.me`（トンネルと Wisp の WSS）：HTTP-01。Let's Encrypt が 80 番に来るのに、edge が自分で答える。
  - `*.shulker.munenick.me`（Bedrock のシグナリングの HTTPS）：DNS-01。上の NS で任された名前に、edge が自分で答える。
- 名前の台帳（名前 → 持ち主の公開鍵、最後に使われた時刻）は edge が持ち、mNi のボリュームに保存する。

## 7. 安全と上限

- 名前の登録には 5 章の鍵の署名が要る。他人の名前は乗っ取れない。
- Wisp は 4.4 の許可リストだけ。トンネルと Wisp の接続元は Shulker のサイトの Origin に限る（ブラウザ以外からは偽れるので、許可リストと上限が本当の守り）。
- 上限は安全装置として設定で変えられるようにする（`--limit-*`）。実装した既定値：1 つの IP が開ける接続は待ち受けごとに 1 分 120 本・同時 64 本、タブ 1 つの帯域 16 MiB/秒、ページ 1 つの Wisp の帯域 8 MiB/秒、edge 全体は無制限（0）。タブ 1 つの同時接続は 1024、鍵 1 つの名前は 32 まで。
- edge は名前を知らない接続を、ハンドシェイクを読んだ時点で切る（Java）。Bedrock は Login を読んだ時点で理由を返して切る。どちらも、IP ごとの上限が先にかかる。
- サーバーを動かすタブは、サーバーごとに 1 つ（Web Locks）。
- プレイヤーの IP（4.1）：Paper 系の 1.19 以降で、2 回目の起動から（Paper の設定ファイルは初回の起動で作られるため）。ページはゲストの `/run/shulker/proxy-protocol` を見て、ヘッダーを付けるかを決める。

## 8. 軽量化

### 8.1 実験との比較

実験（2026-12-03、ツイート）：Debian の cloud image に cloud-init と apt で JDK と Paper を入れ、サーバーの起動に約 2 分、ワールドに入るまで約 10 秒。ゲストで Tailscale を userspace で動かし、WireGuard の暗号処理もゲストで計算していた。

参考：Debian の cloud image の light machine（2 CPU、2 GiB）は、作ってからゲストのエージェントが答えるまで 65 秒（2026-12-04、Tidemark の UDP の試験）。cloud-init の時間を含む。

### 8.2 共通のイメージ

- Debian の最小構成、systemd、qemu-guest-agent、curl・jq・unzip、JRE 8・17・21・25（Temurin）、Shulker の導入・起動のスクリプト。cloud-init と apt は使わない。apps/play と同じく Docker で ext4 の qcow2 を作る。
- ディスクは URL から読まれた分だけ取りに行くので（SDK の `lazy`）、選んだ種類が使う JRE だけがダウンロードされる。
- サーバーごとのディスクは、このイメージの上に重ねて OPFS に置く。ワールドと設定はそこに残る。イメージを更新するときは別の URL で出し、古い版も置いておく（既存のサーバーのディスクが古い版を参照しているため）。サーバーは作ったときのイメージの URL を使い続ける。
- SDK は、取ってきたイメージの部分を URL ごとに OPFS の 1 つのファイルに置き、そのファイルは同時に 1 台のマシンしか開けない。複数のサーバーを同時に動かすため、サーバーごとに URL を変える（`?server=<id>`）。その分、OPFS にはサーバーごとにイメージの読まれた部分（数百 MB）が置かれる。
- ゲストの中の通信は、Tailscale のようなトンネルを使わない。暗号処理はクライアントとゲストのサーバーの間だけになる。

### 8.3 起動を速くする

- 導入：種類とバージョンから取得元を引いて、サーバー本体だけを取ってくる（9 章）。取ったファイルはゲストの中にキャッシュする。
- JDK 25 の AOT キャッシュ（`-XX:AOTCacheOutput`）：初回に正常に止めた時に書き、2 回目から使う。JDK 17・21 は AppCDS で同じことをする。Forge・NeoForge は独自のクラスの読み込み方をするので対象外にする。
- JVM の設定：最初のヒープを小さくして必要に応じて増やす（AlwaysPreTouch を使わない）。JDK 25 では Compact Object Headers を使う。
- server.properties の初期値を軽めにする（描画距離 8、シミュレーション距離 6 の見込み）。
- prepared machine（起動済みで止めた状態から再開する）：CPU 数・メモリ量・MAC が固定され、Tidemark のモジュールの版ごとに作り直しが要る。8.2 のイメージで起動にかかる時間を測ってから、使うか決める。
- **決定（2026-12-05）：prepared machine は使わない。** 8.4 の測定で、prepared が縮められるのは OS の起動（エージェントが答えるまで 8〜40 秒）だけ。時間の大半はサーバー自身の起動（JVM とワールド）で、これはサーバーごとに違うので共有の prepared には入れられない。2 回目以降の起動は 1.5〜2.5 分で、実験（約 2 分）と同じ水準なので、実用に耐えると判断した（利用者の条件：「prepared なしで実用に耐えるならどちらでもよい」）。

効果は、作った後に実験と同じ条件で測って設計書に書く。

### 8.4 測った結果（2026-12-04）

条件：この PC（32 コア）の Node.js、x86_64-light、4 CPU、4 GiB、ヒープ 2 GiB。ブラウザはヘッドレスの Chromium 155。

| 項目 | 実験（cloud image＋cloud-init＋apt） | Shulker のイメージ |
|---|---|---|
| ゲストのエージェントが答えるまで | 56〜61 秒 | 8.2〜8.8 秒（Node.js）、11〜19 秒（ブラウザ、手元のサーバーから）、40 秒（ブラウザ、公開のサイトから） |
| Java とサーバー本体の導入 | 29〜31 秒（apt で JDK、curl で jar） | 3.5〜6 秒（JRE はイメージの中） |
| イメージの大きさ | Debian の cloud image ＋ apt で取る JDK | 300 MB（JRE 4 つ込み。読まれた分だけ取る） |

サーバーの起動（Paper 26.1.2、`Done` までの秒数。1 回目はワールドを作る）：

| | 1 回目 | 2 回目 |
|---|---|---|
| AOT キャッシュなし | 277 秒 | 141 秒 |
| AOT キャッシュあり（1 回目の停止で書く。181 MB） | 263 秒 | 95 秒 |

Fabric 26.1.2：1 回目 62 秒、2 回目 7 秒（AOT キャッシュ 118 MB）。ただし `Done` の数字が始まる前に、1 回目も 2 回目も約 150 秒かかる。そのうち約 90 秒は Mixin の初期化から Minecraft の環境の読み込みまでで、Fabric が自分のクラスローダーで Minecraft のクラスを読み込んでいる時間。JVM の AOT キャッシュは独自のクラスローダーが読むクラスには効かないので、縮められていない。

参加：bot が参加してから出現するまで 17〜146 秒（サーバーがチャンクを作る量による）、ping 6〜41 ms（edge 経由を含む）。

ブラウザ（ヘッドレスの Chromium、2026-12-05、Paper 26.1.2、ほかの試験と同時に走らせた回を含む）：1 回目の起動 443〜770 秒、2 回目 146 秒、2 回目の参加 22 秒。BDS（Node.js）：導入 21 秒、起動 48 秒、bot の出現 47 秒。

## 9. サーバーの種類

| 種類 | 取得元 | Java |
|---|---|---|
| Vanilla | Mojang の version manifest | manifest の `javaVersion` |
| Paper / Folia | PaperMC の Fill API | API の最小版 |
| Purpur | Purpur API | manifest |
| Fabric | Fabric meta | manifest |
| Quilt | Quilt installer | manifest |
| Forge / NeoForge | 各 maven のインストーラー | manifest |
| Bedrock（BDS） | minecraft-services の配布 | 不要 |

- Java 版のサーバーに Geyser と Floodgate を入れて、Bedrock 版からも入れるようにする選択肢を付ける。
- プロキシ（Velocity、BungeeCord、WaterdogPE）は扱わない（10 章）。

## 10. 複数のサーバー

- サーバーはいくつでも作れ、同時にいくつでも起動できる。どれも独立していて、それぞれ自分のアドレスを持つ。
- 1 台が PC の CPU を 4 スレッド、メモリを 4 GiB 使うので、同時に動かせる数は PC による。
- プロキシ（1 つのアドレスの裏に複数のサーバーをつなぐ構成）は作らない（2026-12-05 決定）。各サーバーが自分のアドレスを持つので要らない。

## 11. Web アプリ

- 画面：サーバー一覧（名前、種類と版、状態、アドレス、人数）、作成、サーバーの画面（起動・停止、アドレスのコピー、コンソール、プレイヤー、設定、ワールドの書き出しと取り込み、削除）、設定、チュートリアル。英語と日本語。
- 技術：Solid と `@tidemarksh/sdk`（npm の 0.1.1）。ページは cross-origin isolated にする（COOP / COEP）。
- コンソール：サーバーの標準出力をゲストのコンソール（hvc0）に出し、ページのターミナルにそのまま表示する。入力は FIFO を通してサーバーに渡す。
- 停止：サーバーの停止コマンド（`stop`）を送り、正常に終わるまで待つ。タブを閉じられると待てないので、閉じる前に確認を出す。Paper などの定期保存（既定で 5 分ごと）より後の変更は失われうる。
- 保存場所：サーバーの設定は IndexedDB、ディスクは OPFS。ディスクのロックがぶつかるので、サーバーを動かすタブは 1 つに限る（Web Locks）。

## 12. 置き場所と費用

| もの | 置き場所 | 費用 |
|---|---|---|
| Web アプリ | `shulker.munenick.me`、Cloudflare Pages（プロジェクト `shulker`） | 無料 |
| ディスクのイメージ、prepared machine | Cloudflare R2（バケット `shulker-images`）。Web アプリ自身の `/image/<名前>` で配る（Pages Functions。HEAD と Range）ので、別の名前も CORS も要らない。名前に版を入れ、同じ名前で中身を変えない | 保存 10 GB まで無料 |
| Tidemark のモジュールとカーネル | jsDelivr（SDK の既定） | 無料 |
| edge と名前の台帳 | mNi（自宅） | 回線の容量 |

## 13. リポジトリの構成

```
docs/      設計書と利用の文書
image/     共通のイメージ（Dockerfile、rootfs、導入と起動のスクリプト）
edge/      edge（Rust）：振り分け、トンネル、Wisp、RakNet、名前の台帳
web/       Web アプリ（Solid）
e2e/       試験（Node.js の SDK と mineflayer、ブラウザは Playwright）
```

## 14. 作る順番

1. 共通のイメージ。Node.js の SDK で Paper と Fabric を起動し、8.1 と同じ条件で時間を測る
2. edge（Java の振り分け、トンネル、オフラインの表示、Wisp の許可リスト）と、Web アプリの最小（作成、起動、アドレスの表示）。edge を手元に立て、mineflayer の bot で edge 経由の参加を試す
3. Web アプリの残り（コンソール、設定、書き出しと取り込み）、名前の永続と鍵、mNi への edge の設置と DNS の 2 件
4. Bedrock（edge とタブの RakNet、BDS、Geyser）
5. prepared machine を使うかの判断（8.3）

（プロキシの構成は 2026-12-05 に外した。10 章）

## 15. 進み具合（2026-12-05）

| 段 | 状態 |
|---|---|
| 1. 共通のイメージ、Node.js での計測 | 済み（8.4） |
| 2. edge、Web アプリの最小、bot での参加 | 済み（e2e/edge.mjs、e2e/browser.mjs） |
| 3. Web アプリの残り、名前の永続と鍵、mNi への設置、DNS 2 件 | 済み：設定、プレイヤー数、ワールドの書き出しと取り込み、鍵の書き出しと読み込み、mNi、Pages、R2、DNS |
| Web アプリの見た目（ランチャー風）、英語と日本語、チュートリアル | 済み（利用者の指示、2026-12-04） |
| 4. Bedrock | **NetherNet 対応を作っている（2026-12-05 利用者の決定、4.2）**。以下はそれまでの経緯：RakNet の経路は作り、bot では BDS・Geyser とも参加できたが、Bedrock 26.60（2026-10-27）から本物のクライアントは RakNet でつながず、NetherNet（TCP の HTTP シグナリング `GET /v1/join`・`POST /v1/join/{id}`、その後 WebRTC/UDP）だけを使う（GeyserMC のブログ、Minecraft Wiki、Mojang の NetherNet onboarding guide で確認）。調べたこと（2026-12-05）：BDS 1.26.66 は TCP 19132 で HTTP と HTTPS のシグナリングを受ける。プレイヤーの身元（`a=identity`、Minecraft の認証サービスのトークン）の無い offer には答えず `37` を返す。作り直しの案：edge が TCP 19132 の HTTP（または HTTPS）を Host（または SNI）で振り分け、答えの ICE 候補を edge の UDP に書き換え、WebRTC の UDP を ICE のユーザー名と相手のアドレスで振り分けてタブへ運ぶ。HTTPS にするかと、証明書の取り方（Cloudflare のトークン、または `_acme-challenge` の委任）を利用者に聞いている |
| 5. prepared を使うかの判断 | 済み：使わない（8.3） |
| 安全と上限（7 章）、プレイヤーの IP、サーバーごとのイメージの固定、タブ 1 つの制限 | 済み |
| 複数のサーバーの同時起動（10 章） | 済み（e2e/browser-bedrock.mjs：1 つのタブで 2 台、それぞれのアドレスで bot が参加） |
