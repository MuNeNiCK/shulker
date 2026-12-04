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
プレイヤー（Java: TCP 25565 / Bedrock: UDP 19132）
   │ DNS: *.shulker.munenick.me → edge
   ▼
edge（mNi、公開 IP）
   ├─ :80/tcp      Let's Encrypt の HTTP-01 の答え（edge 自身の証明書のため）
   ├─ :443/tcp     TLS（edge 自身）。下の /v1/host と /v1/wisp
   ├─ :25565/tcp   Java 版：ハンドシェイクのホスト名で振り分け
   ├─ :19132/udp   Bedrock 版：RakNet を受け持ち、Login のアドレスで振り分け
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
- プレイヤーの IP：ゲストからは全員がゲートウェイから来たように見える。BAN などに要るので、対応する種類（Paper 系、Velocity）には PROXY protocol v2 のヘッダーを付けて渡し、サーバーの設定で受け取る。

### 4.2 Bedrock 版

- Bedrock のクライアントも、入力したアドレスをログイン時のデータ（Login パケットの `ServerAddress`）に入れて送る。Bedrock 用のプロキシ WaterdogPE は、これでサーバーを振り分けている（ソースで確認）。
- ただしこれは、RakNet の接続が確立し、圧縮の取り決め（RequestNetworkSettings → NetworkSettings）を済ませた後に届く。そのため edge は RakNet を自分で受け持つ（終端する）。
  1. edge がクライアントと RakNet の接続を張り、RequestNetworkSettings に答える。圧縮の設定は、ゲストのサーバーと同じ値を返す（Shulker が server.properties の `compression-threshold` と `compression-algorithm` を決まった値にしておく）。
  2. Login を読んで名前を取り出し、そのタブへ、クライアントから来たゲームのパケットを最初から順に流す。
  3. タブは RakNet のクライアントになり、`port(19132).udp()` でゲストのサーバーにつなぐ。届いたパケットを順に渡し、ゲストが返す NetworkSettings は捨てる（edge がもう答えているので）。
  4. その後の通信は、edge もタブも中身を見ずに流す。暗号化はクライアントとゲストのサーバーの間で行われる。
- サーバー一覧の表示（RakNet の Unconnected Ping）には名前が入っていない。どのサーバー宛てか分からないので、edge 共通の表示を返す。参加はできる。
- 必要な部品：edge 側の RakNet サーバー（Rust）と、タブ側の RakNet クライアント（TypeScript か wasm）。既存の実装を使うか書くかは、ライセンスと品質を見て実装の段で決める。
- 未確認：BDS が Xbox の認証で外に出る宛先。4.4 の許可リストに要る。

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

- Cloudflare（munenick.me の DNS）に置くのは 2 件だけ。
  - `shulker.munenick.me`：Web アプリ（Cloudflare Pages。CNAME）
  - `*.shulker.munenick.me`：edge の IP（mNi のロードバランサー、160.236.116.22）。edge 自身の名前 `edge.shulker.munenick.me` もこれで引ける
- サーバーの名前が増えても、DNS のレコードは増えない。
- edge の証明書は HTTP-01 で取る：Let's Encrypt が `edge.shulker.munenick.me` の 80 番に来るのに、edge が自分で答える。DNS を書き換える鍵を edge に持たせなくてよい。
- 名前の台帳（名前 → 持ち主の公開鍵、最後に使われた時刻）は edge が持ち、mNi のボリュームに保存する。

## 7. 安全と上限

- 名前の登録には 5 章の鍵の署名が要る。他人の名前は乗っ取れない。
- Wisp は 4.4 の許可リストだけ。トンネルと Wisp の接続元は Shulker のサイトの Origin に限る（ブラウザ以外からは偽れるので、許可リストと上限が本当の守り）。
- 上限は安全装置として設定で変えられるようにする：名前ごとの帯域、同時接続数、1 つの IP からの接続の速さ、Wisp の帯域、edge 全体の帯域。初期値は規模（同時 10,000人）を妨げない値にする。
- edge は名前を知らない接続を、ハンドシェイクを読んだ時点で切る（Java）。Bedrock は RakNet の接続を張る前に、IP ごとの速さで絞る。

## 8. 軽量化

### 8.1 実験との比較

実験（2026-12-03、ツイート）：Debian の cloud image に cloud-init と apt で JDK と Paper を入れ、サーバーの起動に約 2 分、ワールドに入るまで約 10 秒。ゲストで Tailscale を userspace で動かし、WireGuard の暗号処理もゲストで計算していた。

参考：Debian の cloud image の light machine（2 CPU、2 GiB）は、作ってからゲストのエージェントが答えるまで 65 秒（2026-12-04、Tidemark の UDP の試験）。cloud-init の時間を含む。

### 8.2 共通のイメージ

- Debian の最小構成、systemd、qemu-guest-agent、curl・jq・unzip、JRE 8・17・21・25（Temurin）、Shulker の導入・起動のスクリプト。cloud-init と apt は使わない。apps/play と同じく Docker で ext4 の qcow2 を作る。
- ディスクは URL から読まれた分だけ取りに行くので（SDK の `lazy`）、選んだ種類が使う JRE だけがダウンロードされる。
- サーバーごとのディスクは、このイメージの上に重ねて OPFS に置く。ワールドと設定はそこに残る。イメージを更新するときは別の URL で出し、古い版も置いておく（既存のサーバーのディスクが古い版を参照しているため）。
- ゲストの中の通信は、Tailscale のようなトンネルを使わない。暗号処理はクライアントとゲストのサーバーの間だけになる。

### 8.3 起動を速くする

- 導入：種類とバージョンから取得元を引いて、サーバー本体だけを取ってくる（9 章）。取ったファイルはゲストの中にキャッシュする。
- JDK 25 の AOT キャッシュ（`-XX:AOTCacheOutput`）：初回に正常に止めた時に書き、2 回目から使う。JDK 17・21 は AppCDS で同じことをする。Forge・NeoForge は独自のクラスの読み込み方をするので対象外にする。
- JVM の設定：最初のヒープを小さくして必要に応じて増やす（AlwaysPreTouch を使わない）。JDK 25 では Compact Object Headers を使う。
- server.properties の初期値を軽めにする（描画距離 8、シミュレーション距離 6 の見込み）。
- prepared machine（起動済みで止めた状態から再開する）：CPU 数・メモリ量・MAC が固定され、Tidemark のモジュールの版ごとに作り直しが要る。8.2 のイメージで起動にかかる時間を測ってから、使うか決める。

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

Fabric 26.1.2：1 回目 62 秒、2 回目 7 秒（AOT キャッシュ 118 MB）。ただし 2 回目は、Fabric が自分の起動を始める前の段階で約 90 秒かかっていて、まだ原因を調べていない。

参加：bot が参加してから出現するまで 17〜146 秒（サーバーがチャンクを作る量による）、ping 6〜41 ms（edge 経由を含む）。

## 9. サーバーの種類

| 種類 | 取得元 | Java | プロキシからの転送 |
|---|---|---|---|
| Vanilla | Mojang の version manifest | manifest の `javaVersion` | 無し（プロキシの裏には置かない） |
| Paper / Folia | PaperMC の Fill API | API の最小版 | Velocity modern、BungeeCord |
| Purpur | Purpur API | manifest | 同上 |
| Fabric | Fabric meta | manifest | FabricProxy-Lite（Mod） |
| Quilt | Quilt installer | manifest | Fabric と同じ Mod |
| Forge / NeoForge | 各 maven のインストーラー | manifest | 転送用の Mod が要る（種類と版による） |
| Velocity | PaperMC の Fill API | API の最小版 | プロキシ |
| BungeeCord | md-5 の CI | 21 | プロキシ |
| Bedrock（BDS） | minecraft-services の配布 | 不要 | 無し |

- Java 版のサーバーに Geyser と Floodgate を入れて、Bedrock 版からも入れるようにする選択肢を付ける。
- Bedrock のプロキシ（WaterdogPE）は後で考える。

## 10. マルチサーバー

- 1 つのタブで複数の light machine を動かす。全部を同じ Tidemark のネットワークにつなぎ、互いに `<名前>.tidemark.internal` で届く。別のタブのマシンも、同じネットワークなら届く。
- プロキシの構成：プロキシ（Velocity / BungeeCord）を 1 台、裏のサーバーを数台。外に出すのはプロキシだけで、裏のサーバーにはアドレスを付けない。
- 転送の設定は自動で入れる：Velocity なら秘密の鍵を作り、Paper 系の裏のサーバーには `paper-global.yml` の velocity 設定を、Fabric には FabricProxy-Lite を入れる。
- 目安：ブラウザの 1 台の PC で現実的に動かせるのは 2〜3 サーバー程度（未測定）。

## 11. Web アプリ

- 画面：サーバー一覧（名前、種類と版、状態、アドレス、人数）、作成、サーバーの画面（起動・停止、アドレスのコピー、コンソール、プレイヤー、設定、ワールドの書き出しと取り込み、削除）、プロキシの構成、設定。
- 技術：Solid と `@tidemarksh/sdk`（npm の 0.1.1）。ページは cross-origin isolated にする（COOP / COEP）。
- コンソール：サーバーの標準出力をゲストのコンソール（hvc0）に出し、ページのターミナルにそのまま表示する。入力は FIFO を通してサーバーに渡す。
- 停止：サーバーの停止コマンド（`stop`、Velocity は `shutdown`、BungeeCord は `end`）を送り、正常に終わるまで待つ。タブを閉じられると待てないので、閉じる前に確認を出す。Paper などの定期保存（既定で 5 分ごと）より後の変更は失われうる。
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
4. マルチサーバーとプロキシの構成
5. Bedrock（edge とタブの RakNet、BDS、Geyser）
6. prepared machine を使うかの判断（8.3）

## 15. 進み具合（2026-12-04）

| 段 | 状態 |
|---|---|
| 1. 共通のイメージ、Node.js での計測 | 済み（8.4） |
| 2. edge、Web アプリの最小、bot での参加 | 済み（e2e/edge.mjs、e2e/browser.mjs） |
| 3. Web アプリの残り、名前の永続と鍵、mNi への設置、DNS 2 件 | 済み：設定、プレイヤー数、ワールドの書き出しと取り込み、鍵の書き出しと読み込み、mNi、Pages、R2、DNS |
| 4. マルチサーバーとプロキシ | まだ |
| 5. Bedrock | まだ |
| 6. prepared を使うかの判断 | まだ |
