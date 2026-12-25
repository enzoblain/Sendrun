/** `npm run demo`: see docs/demo.md. */
import { prepareCases, stopChildren } from "./cases.ts";
import { flag } from "./options.ts";
import { playAll } from "./report.ts";
import { writeShowcase, type Example } from "./showcase.ts";

/** The whole demo usually takes a quarter of this. */
const LIMIT = 5 * 60_000;

const save = flag("demo", "save");
const examples: Example[] = [];
const { code, stories } = await playAll((log) => prepareCases(log, save ? (example) => examples.push(example) : undefined), { log: console.log, limit: LIMIT });
stopChildren();
if (save) {
  if (code === 0) {
    const order = stories.map(({ title }) => title);
    examples.sort((a, b) => order.indexOf(a.title) - order.indexOf(b.title));
    writeShowcase({ date: new Date().toISOString().slice(0, 10), network: "testnet", examples });
    console.log("Saved in examples/showcase.json and examples/calls.txt");
  } else {
    console.log("Nothing was saved, because the demo failed");
  }
}
// Not `exitCode`: after the time limit, requests can still be running.
process.exit(code);
