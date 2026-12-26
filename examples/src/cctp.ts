/** `npm run demo:cctp`: see docs/demo.md. It spends the test USDC of a real account. */
import { Arc } from "./cctp/arc.ts";
import { prepareCctp } from "./cctp/payment.ts";
import { readCctpOptions, type CctpOptions } from "./options.ts";
import { playAll } from "./report.ts";
import { Testnet } from "./testnet.ts";

/** Longer than the wait for Circle's signature. */
const LIMIT = 25 * 60_000;

let options: CctpOptions;
try {
  options = readCctpOptions(process.argv.slice(2));
} catch (error) {
  console.error(`Usage: npm run demo:cctp [-- --amount 1 --refund G...]\n       npm run demo:cctp -- --resume 0x...\n\nFAIL: ${(error as Error).message}`);
  process.exit(1);
}
const { code } = await playAll((log) => prepareCctp(options, { net: new Testnet(log), arc: new Arc(), log }), { log: console.log, limit: LIMIT });
process.exit(code);
