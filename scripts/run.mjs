/**
 * Runs a command of `examples/` from a clean clone: checks what is needed,
 * installs the components inside the repository, then starts it. Plain
 * JavaScript with old syntax only, so that an old Node gets the message below
 * rather than a syntax error.
 *
 * Usage: node scripts/run.mjs <demo|lifetimes|cctp> [options]
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The one that runs TypeScript as it is, as in the package files. */
const NODE = [22, 18];
const INSTALL_LIMIT = 5 * 60000;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** Proof of the last installation: what it was made from. */
const STAMP = join(ROOT, "examples", "node_modules", ".sendrun-installed");
/** Held while installing, with the number of the process that does it. */
const LOCK = join(ROOT, ".sendrun-installing");

function fail(message) {
  console.error("\nFAIL: " + message);
  process.exit(1);
}

function filesIn(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => (entry.isDirectory() ? filesIn(join(folder, entry.name)) : [join(folder, entry.name)]));
}

/** Changes with the SDK, with any locked version, and with Node. */
function fingerprint() {
  const hash = createHash("sha256").update(process.version);
  const packages = ["sdk", "watcher", "examples"].flatMap((name) => ["package.json", "package-lock.json"].map((file) => join(ROOT, name, file)));
  for (const file of packages.concat(filesIn(join(ROOT, "sdk", "src")))) hash.update(readFileSync(file));
  return hash.digest("hex");
}

function installed() {
  const parts = [STAMP, join(ROOT, "watcher", "node_modules", "sendrun"), join(ROOT, "examples", "node_modules", "sendrun")];
  return parts.every((path) => existsSync(path)) && readFileSync(STAMP, "utf8") === fingerprint();
}

/** npm, started without a shell: its path can hold spaces. */
function npm(folder, args, deadline) {
  const cli = process.env.npm_execpath;
  if (!cli) fail("start this with npm, for instance: npm run demo");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli].concat(args), { cwd: join(ROOT, folder), stdio: ["ignore", "pipe", "pipe"], timeout: Math.max(1, deadline - Date.now()) });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.once("close", (code, signal) => {
      if (code === 0) return resolve();
      const why = signal ? "it took more than " + INSTALL_LIMIT / 60000 + " minutes" : "npm ended with code " + code;
      fail("installing " + folder + "/ failed: " + why + ". It needs access to registry.npmjs.org.\n" + output.trim().split("\n").slice(-15).join("\n"));
    });
  });
}

/** Creates the lock, or tells that another process has it. */
function lock() {
  try {
    writeFileSync(LOCK, String(process.pid), { flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") return false;
    fail("cannot write in the repository: " + error.message);
  }
  // Also after a failure, which ends the process.
  process.on("exit", unlock);
  return true;
}

function unlock() {
  process.removeListener("exit", unlock);
  rmSync(LOCK, { force: true });
}

/** Whether the lock was left by a process that was killed. */
function abandoned() {
  try {
    if (Date.now() - statSync(LOCK).mtimeMs > INSTALL_LIMIT + 60000) return true;
    // Empty for an instant, between its creation and its number.
    const owner = Number(readFileSync(LOCK, "utf8"));
    if (owner > 0) process.kill(owner, 0);
    return false;
  } catch (error) {
    // ESRCH: no such process. Otherwise it is gone already, or not ours to signal.
    return error.code === "ESRCH";
  }
}

/** Installs, unless another command started in this folder does it meanwhile. */
async function installOnce() {
  for (let told = false; !lock(); ) {
    // Not atomic: two commands started at once after a killed one can both take
    // over and install together. One then fails, and the next run repairs it:
    // too rare for the code that closing this would take.
    if (abandoned()) {
      rmSync(LOCK, { force: true });
      continue;
    }
    if (!told) console.log("Another command is installing in this folder: waiting for it to finish...");
    told = true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!installed()) await install();
  unlock();
}

async function install() {
  const start = Date.now();
  const deadline = start + INSTALL_LIMIT;
  console.log("Installing inside the repository (sdk/, watcher/, examples/), nothing global...");
  await npm("sdk", ["ci", "--ignore-scripts"], deadline);
  await npm("sdk", ["run", "build"], deadline);
  await Promise.all(["watcher", "examples"].map((folder) => npm(folder, ["ci", "--ignore-scripts"], deadline)));
  writeFileSync(STAMP, fingerprint());
  console.log("Installed in " + Math.round((Date.now() - start) / 1000) + " s\n");
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < NODE[0] || (major === NODE[0] && minor < NODE[1])) {
  fail("this needs Node " + NODE.join(".") + " or later, and this is Node " + process.versions.node + ". Get it from https://nodejs.org, then try again");
}
const [command, ...options] = process.argv.slice(2);
if (command !== "demo" && command !== "lifetimes" && command !== "cctp") fail("usage: npm run demo, npm run demo:cctp, or npm run lifetimes");
if (!installed()) await installOnce();
// The only command with a key: the others must not depend on that file.
const settings = command === "cctp" && existsSync(join(ROOT, ".env")) ? ["--env-file=" + join(ROOT, ".env")] : [];
const child = spawn(process.execPath, settings.concat(join(ROOT, "examples", "src", command + ".ts"), options), { stdio: "inherit" });
// Ctrl+C reaches the child too: its end is the one that counts.
process.on("SIGINT", () => undefined);
child.once("close", (code) => process.exit(code === null ? 1 : code));
