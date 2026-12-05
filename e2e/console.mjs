// Typing on the machine's console reaches the server, as the page's terminal does: a server on the image (BDS by
// default: the quickest to start) is started, "list" is typed on its console through a terminal attached as the page
// attaches one, and its answer is looked for. Prints `RESULT {...}`.
//
//   node e2e/console.mjs [KIND VERSION]
import { makeServer, say, sleep } from "./lib.mjs";

const [kind = "bedrock", version = "latest"] = process.argv.slice(2);
const result = { kind, version };
const s = await makeServer({ label: `console-${kind}`, kind, version, properties: "allow-list=false\n" });
let type;
s.vm.attachTerminal({
  write: () => {},
  onData: (listener) => {
    type = listener;
    return { dispose: () => (type = undefined) };
  },
});
try {
  result.agent = await s.boot();
  await s.configure();
  result.start = await s.start();
  say(`ready: ${JSON.stringify(result.start)}`);
  await sleep(2000);
  const from = s.text.length;
  // (a line typed as a person types it, a character at a time, then Enter)
  for (const ch of "list") type(ch);
  type("\r");
  await s.until(/There are \d+/, 30_000, from);
  result.answer = (s.text.slice(from).match(/[^\n]*There are \d+[^\n]*/) ?? [""])[0].trim();
  say(`the server answered: ${result.answer}`);
  await s.stop();
} catch (e) {
  result.error = String(e?.stack ?? e);
  result.consoleTail = s.text.slice(-1500);
}
s.dispose();
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
process.exit(result.error ? 1 : 0);
