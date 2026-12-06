# Shulker

Minecraft servers in a browser tab: <https://shulker.munenick.me>. A server runs in a
[Tidemark](https://github.com/tidemarksh/tidemark) light machine (x86-64 Linux, in the page), and players join it with
their usual client at an address like `k3x9q2.shulker.munenick.me`, through one relay (the edge). Nothing to install
for the host or the players, no port forwarding.

> **Being tested.** Servers run slowly in the browser, and things may not work as expected. If something goes wrong,
> please [open an issue](https://github.com/MuNeNiCK/shulker/issues/new/choose).

- Java Edition servers: Vanilla, Paper, Folia, Purpur, Fabric, Quilt, Forge, NeoForge (Java 8, 17, 21 and 25)
- Bedrock Edition servers (BDS), at the same kind of address (port 19132); Paper and Purpur servers can take Bedrock
  players too (Geyser, Floodgate)
- Several servers, each with its own address, running at once; a console for the server's commands; the server's files
  (mods, plugins, settings) in the page; settings, worlds exported and imported; a tutorial and a page on how it works;
  English and Japanese

The design is in [docs/design-ja.md](docs/design-ja.md) (Japanese); the tunnel between a tab and the edge in
[docs/tunnel.md](docs/tunnel.md).

## Layout

| Directory | What |
| --------- | ---- |
| `image/`  | the servers' one disk image: Debian 13, JREs 8, 17, 21 and 25, the scripts that install and run a server, and the relay for Bedrock players (`image/relay`, Rust) |
| `edge/`   | the edge (Rust): routes Java and Bedrock players to the tabs, and the servers' restricted way out (Wisp) |
| `web/`    | the web app (Solid) |
| `e2e/`    | end-to-end tests (Node.js with Tidemark's SDK, Chromium; Java and Bedrock bots) |

## Building

```sh
sh image/build.sh                     # image/out/shulker-x86_64.qcow2 (needs Docker)
pnpm install
(cd edge && cargo build --release)
node e2e/server.mjs paper 26.1.2      # a server on the image, joined by a bot
node e2e/browser.mjs paper 26.1.2     # the web app in Chromium, the edge on this computer
(cd web && npx vite)                  # the web app, for development (the edge: cd edge && cargo run)
```

The Bedrock tests need a Bedrock bot: `npm install --prefix e2e/out/bedrock-bot bedrock-protocol@3.61.0`.

## License

MIT or Apache-2.0, at your option.
