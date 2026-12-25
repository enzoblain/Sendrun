/**
 * Deploys the sample contract of the web app and of the demo. Its owner's key
 * is made for the occasion and lost afterwards. Then `npm run lifetimes` at the
 * root keeps it alive: without this, an idle contract is archived after a week.
 */
import { deployShops, newAccount } from "./tools.ts";

const [sample] = await deployShops(await newAccount(), 1);
console.log(`Sample contract: ${sample}`);
console.log("Write it in web/src/samples.ts and examples/src/targets.ts, then run at the root: npm run lifetimes -- --extend");
