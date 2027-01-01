import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG, ROOT, load, resolve, saveStartup } from "./config.mjs";

const HOST = path.join(ROOT, "lib", "host.mjs");
const STOP_TIMEOUT = 60_000;
const QUICK_CRASH = 60_000;
const MAX_CRASHES = 3;
// Foundry's lock on a data folder lasts 10 seconds after it is killed
const RETRY_DELAYS = [2000, 12_000];

const args = process.argv.slice(2);
const folders = take("data");
const [configPath] = take("config");
if (folders.length && configPath) stop("Use --data or --config, not both");
const configFiles = findConfigs();
const options = args.filter(arg => arg.startsWith("--"));
let wanted = args.find(arg => !arg.startsWith("--")) ?? null;

let child = null;
let next = null;
let fallback = null;
let quitting = false;
let crashes = 0;
let notice = "";
let game = "";

function log(message) {
  console.log(`[launcher] ${message}`);
}

function stop(message) {
  log(message);
  process.exit(1);
}

// Everything after --name belongs to it, up to the next --
function take(name) {
  const values = [];
  for (;;) {
    const at = args.findIndex(arg => arg === `--${name}` || arg.startsWith(`--${name}=`));
    if (at < 0) return values;
    const [option] = args.splice(at, 1);
    const end = args.findIndex((arg, i) => i >= at && arg.startsWith("--"));
    const found = args.splice(at, (end < 0 ? args.length : end) - at);
    if (option.includes("=")) found.unshift(option.slice(option.indexOf("=") + 1));
    if (!found.length || found.includes("")) stop(`--${name} needs a path after it`);
    values.push(...found);
  }
}

// The launcher's own data folder comes first and may be empty. Each folder after it overrides the ones before
function findConfigs() {
  const wantedFiles = configPath ? [path.resolve(configPath)] : folders.map(folder => path.resolve(folder, "launcher.json"));
  for (const file of wantedFiles) {
    if (!fs.existsSync(file)) stop(`There is no ${path.basename(file)} in ${path.dirname(file)}`);
  }
  if (configPath) return wantedFiles;
  if (fs.existsSync(DEFAULT_CONFIG)) wantedFiles.unshift(DEFAULT_CONFIG);
  if (!wantedFiles.length) stop(`There is no launcher.json in ${path.dirname(DEFAULT_CONFIG)}. Add one, or use --data with a folder that has one`);
  return wantedFiles.filter((file, i) => wantedFiles.lastIndexOf(file) === i);
}

function start() {
  let target;
  try {
    target = resolve(load(configFiles), wanted);
  } catch (error) {
    log(error.message);
    process.exit(1);
  }
  const foundryOptions = [...options];
  const add = (name, value) => {
    if (value && !options.some(o => o.startsWith(`--${name}=`))) foundryOptions.push(`--${name}=${value}`);
  };
  add("dataPath", target.data);
  add("port", target.port);
  savePort(foundryOptions);

  log(`Starting ${target.label}${target.version ? ` (${target.version})` : ""}`);
  const env = { ...process.env };
  delete env.restart;
  env.LAUNCHER_FIXED_DATA = options.some(o => o.startsWith("--dataPath=")) ? "1" : "";
  env.LAUNCHER_NOTICE = notice;
  env.LAUNCHER_GAME = game;
  notice = "";
  game = "";
  const started = Date.now();
  let ready = false;
  child = spawn(process.execPath, [HOST, target.main, JSON.stringify(configFiles), target.label, ...foundryOptions], {
    env, stdio: ["inherit", "inherit", "inherit", "ipc"]
  });
  child.on("error", error => log(`Could not run Foundry: ${error.message}`));
  child.on("message", message => {
    if (message?.type === "ready") {
      ready = true;
      fallback = null;
    }
    if (message?.type === "switch" && !next && !quitting) switchTo(message.label, target.label, message.game);
  });
  child.on("close", code => {
    child = null;
    if (quitting) process.exit(0);
    if (next) {
      ({ wanted, fallback, game } = next);
      next = null;
      crashes = 0;
      return start();
    }
    if (!ready && fallback) {
      notice = `${target.label} did not start, so the launcher went back to ${fallback}`;
      log(notice);
      wanted = fallback;
      fallback = null;
      remember(wanted);
      return start();
    }
    if (code === 0) {
      log("Foundry asked to restart");
      return setTimeout(start, 1000);
    }
    crashes = Date.now() - started < QUICK_CRASH ? crashes + 1 : 1;
    if (crashes >= MAX_CRASHES) {
      log(`Foundry failed ${crashes} times in a row, stopping. Exit code: ${code}`);
      process.exit(1);
    }
    log(`Foundry stopped unexpectedly (exit code ${code}). Restarting`);
    setTimeout(start, RETRY_DELAYS[crashes - 1]);
  });
}

// Foundry 12 forgets --port when it saves its first admin password, and uses the port in options.json
function savePort(foundryOptions) {
  const value = name => foundryOptions.findLast(o => o.startsWith(`--${name}=`))?.slice(name.length + 3);
  const data = value("dataPath");
  const port = Number(value("port"));
  if (!data || !port || !(value("adminPassword") || value("adminKey"))) return;
  const folder = path.resolve(data, "Config");
  const file = path.join(folder, "options.json");
  if (fs.existsSync(path.join(folder, "admin.txt"))) return;
  try {
    const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    if (saved.port === port) return;
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...saved, port }, null, 2));
  } catch (error) {
    log(`Could not save the port: ${error.message}`);
  }
}

function remember(label) {
  try {
    saveStartup(configFiles, label);
  } catch (error) {
    log(`Could not save the version choice: ${error.message}`);
  }
}

function switchTo(label, previous, open) {
  log(`Switching from ${previous} to ${label}`);
  next = { wanted: label, fallback: previous, game: open ?? "" };
  remember(label);
  stopChild();
}

function stopChild() {
  const stoppingChild = child;
  if (stoppingChild.connected) stoppingChild.send({ type: "stop" });
  const timer = setTimeout(() => {
    log("Foundry did not stop in time, forcing it");
    stoppingChild.kill("SIGKILL");
  }, STOP_TIMEOUT);
  stoppingChild.once("close", () => clearTimeout(timer));
}

function quit() {
  if (quitting) return;
  quitting = true;
  if (!child) process.exit(0);
  log("Stopping");
  stopChild();
}

log(`Using ${configFiles.map(file => path.dirname(file)).join(", then ")}`);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, quit);
start();
