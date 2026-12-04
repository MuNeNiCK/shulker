# Shulker

Minecraft servers in a browser tab. A server runs in a [Tidemark](https://github.com/tidemarksh/tidemark) light
machine (x86-64 Linux, in the page), and players join it with their usual client at an address like
`k3x9q2.shulker.munenick.me`, through one relay (the edge). Nothing to install for the host or the players.

- Java Edition servers: Vanilla, Paper, Folia, Purpur, Fabric, Quilt, Forge, NeoForge; Velocity and BungeeCord for
  networks of servers in one tab
- Bedrock Edition servers (BDS), at the same address

The design is in [docs/design-ja.md](docs/design-ja.md) (Japanese).

## Layout

| Directory | What |
| --------- | ---- |
| `image/`  | the servers' one disk image: Debian 13, JREs 8, 17, 21 and 25, the scripts that install and run a server |
| `edge/`   | the edge (Rust): routes players to the tabs, and the servers' restricted way out (Wisp) |
| `web/`    | the web app |
| `e2e/`    | end-to-end tests (Node.js with Tidemark's SDK, and a bot) |

## Building

```sh
sh image/build.sh                 # image/out/shulker-x86_64.qcow2 (needs Docker)
pnpm install
node e2e/server.mjs paper 26.1.2  # a server on the image, joined by a bot
```

## License

MIT or Apache-2.0, at your option.
