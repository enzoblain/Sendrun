import { parseArgs } from "node:util";

/**
 * Reads the only option of a command. Anything else ends the program with the
 * usage, and with `FAIL` on the last line as for any failure.
 */
export function flag(command: string, name: string): boolean {
  try {
    return parseArgs({ options: { [name]: { type: "boolean" } } }).values[name] === true;
  } catch (error) {
    console.error(`Usage: npm run ${command} [-- --${name}]\n\nFAIL: ${(error as Error).message}`);
    process.exit(1);
  }
}
