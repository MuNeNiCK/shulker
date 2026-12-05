#!/bin/sh
# The kinds of server and the Java versions, each started once on the image and joined by a bot (e2e/server.mjs with
# ROUNDS=1), two at a time; a line of results each into e2e/out/kinds.txt.
#
#   IMAGE=... sh e2e/kinds.sh [KIND:VERSION ...]
set -u
cd "$(dirname "$0")/.." || exit 1
out=e2e/out/kinds.txt
mkdir -p e2e/out
: >"$out"
one() {
  kind=${1%%:*} version=${1#*:}
  r=$(ROUNDS=1 timeout 3000 node e2e/server.mjs "$kind" "$version" 2>/dev/null | sed -n 's/^RESULT //p')
  printf '%s %s %s\n' "$kind" "$version" "$(printf '%s' "$r" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const r = JSON.parse(s);
        const j = r.firstJoin ?? {};
        console.log(r.error ? `FAILED ${r.error.split("\n")[0].slice(0, 160)}` :
          `ok: installed ${r.first?.installed} s, ready ${r.first?.ready} s (${r.first?.said || "no Done"}), joined ${j.spawn} s, ping ${j.ping} ms`);
      } catch { console.log("FAILED: no result"); }
    });')" >>"$out"
}
[ $# -eq 0 ] && set -- vanilla:1.21.1 purpur:26.1.2 folia:26.1.2 quilt:1.21.1 neoforge:1.21.1 forge:1.20.1 paper:1.16.5 forge:1.12.2
while [ $# -gt 0 ]; do
  one "$1" &
  [ $# -gt 1 ] && { one "$2" & }
  wait
  shift; [ $# -gt 0 ] && shift
done
cat "$out"
