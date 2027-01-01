import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { labels, load, ownFile, resolve } from "./config.mjs";
import { loadApps } from "./apps.mjs";
import { createDatabases } from "./database.mjs";
import { createDocuments } from "./documents.mjs";
import { createEvents } from "./events.mjs";
import { installModules, loadModules, typeOf } from "./modules.mjs";
import { installVersions } from "./versions.mjs";
import { createWorldModules } from "./world-modules.mjs";
import { createWeb } from "./web.mjs";
import { installAppWorlds } from "./worlds.mjs";

const EVENT = "launcher";
const [, , main, configList, label] = process.argv;
const configFiles = JSON.parse(configList);

if (process.env.restart && !process.send) process.exit(0);

const handlers = {
  ping: ({ user, world }) => ({
    message: `Hello ${user.name}, this came from the server.`,
    world: world.id,
    gmConnected: connectedUsers().some(u => u.role >= 4)
  }),
  ...Object.fromEntries(["list", "load", "unload", "reload"].map(action => [`modules.${action}`, ({ user, data }) => {
    if (user.role < 4) throw new Error("Only a GM can do this");
    return worldModules.manage(action, data);
  }]))
};

let stopping = false;
let packages = [];

const launcher = {
  current: label,
  configFiles,
  fixedData: process.env.LAUNCHER_FIXED_DATA === "1",
  job: process.env.LAUNCHER_GAME ? { state: "opening", game: process.env.LAUNCHER_GAME } : null,
  busy: () => ["backup", "switching", "opening"].includes(launcher.job?.state),
  labels: () => labels(load(configFiles)),
  installs() {
    const config = load(configFiles);
    const others = labels(config).flatMap(name => {
      try {
        return [path.dirname(resolve(config, name).main)];
      } catch {
        return [];
      }
    });
    return [...new Set([path.dirname(main), ...others.reverse()])];
  },
  notice: process.env.LAUNCHER_NOTICE || null,
  switchTo(wanted, game) {
    const target = resolve(load(configFiles), wanted);
    if (!process.send) throw new Error("The launcher is not running");
    process.send({ type: "switch", label: target.label, game });
  }
};

function log(message) {
  console.log(`[launcher] ${message}`);
}

function connectedUsers() {
  const ids = new Set();
  for (const socket of globalThis.express.io.sockets.sockets.values()) {
    if (socket.userId) ids.add(socket.userId);
  }
  return globalThis.game.users.filter(u => ids.has(u.id));
}

async function answer(socket, action, data) {
  const { game } = globalThis;
  if (stopping || !game?.ready || !game.world) throw new Error("No world is ready");
  const user = socket.userId && game.users.find(u => u.id === socket.userId);
  if (!user || user.isBanned) throw new Error("Not logged in to this world");
  worldModules.follow(game.world);
  if (Object.hasOwn(handlers, action)) return handlers[action]({ user, world: game.world, data });
  return worldModules.call(action, { user, data });
}

// The world's system and the modules turned on in Foundry, if they have server code
async function readPackages() {
  const { game, db, paths } = globalThis;
  if (!game?.ready || !game.world) return [];
  const chosen = await db.Setting.getValue("core.moduleConfiguration") ?? {};
  const names = Object.keys(chosen).filter(id => chosen[id] === true && game.world.modules.has(id)).map(id => ["modules", id]);
  if (game.world.system) names.push(["systems", game.world.system.id]);
  return names.map(([kind, id]) => ({ id, folder: path.join(paths.data, kind, id) }))
    .filter(({ folder }) => fs.existsSync(path.join(folder, "server.mjs")))
    .map(({ id, folder }) => ({ id, folder: fs.realpathSync(folder) }));
}

async function followPackages() {
  const found = await readPackages();
  if (JSON.stringify(found) === JSON.stringify(packages)) return;
  const listed = Object.entries(load(configFiles).modules ?? {}).filter(([, settings]) => typeOf(settings) === "package").map(([name]) => name.toLowerCase());
  for (const { id } of found) {
    if (!listed.includes(id.toLowerCase())) log(`${id} has server code. To run it, add "${id}": { "type": "package" } to "modules" in launcher.json`);
  }
  packages = found;
  worldModules.refresh();
}

function broadcast(name, data, users) {
  const { game } = globalThis;
  if (!game?.ready || !game.world) return;
  const allowed = new Set(game.users.filter(user => !users || users.includes(user.id)).map(user => user.id));
  for (const socket of globalThis.express.io.sockets.sockets.values()) {
    if (allowed.has(socket.userId)) socket.emit(`${EVENT}.event`, name, data);
  }
}

function attach(server) {
  events.listen(server.io);
  server.io.on("connection", socket => {
    socket.on(EVENT, async (action, data, reply) => {
      if (typeof reply !== "function") return;
      try {
        reply({ ok: true, result: await answer(socket, action, data) });
      } catch (error) {
        reply({ ok: false, error: error.message });
      }
    });
  });
  const web = createWeb(server);
  installAppWorlds(server, web, apps, launcher, log);
  installModules(server, web, modules, log);
  installVersions(server, web, launcher, log);
  server.server.once("listening", () => {
    log("Foundry is listening");
    process.send?.({ type: "ready" });
  });
}

function onGlobalSet(name, callback) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    enumerable: true,
    get: () => undefined,
    set(value) {
      Object.defineProperty(globalThis, name, {
        configurable: true, enumerable: true, writable: true, value
      });
      callback(value);
    }
  });
}

function watchWorld() {
  let current = null;
  setInterval(() => {
    const { game } = globalThis;
    const id = game?.ready && game.world ? game.world.id : null;
    if (id === current) return;
    if (current) log(`World closed: ${current}`);
    if (id) log(`World ready: ${id}`);
    events.follow(id ? game.world : null);
    worldModules.follow(id ? game.world : null);
    current = id;
  }, 250).unref();
  setInterval(() => followPackages().catch(error => log(`Could not read the world's modules: ${error.message}`)), 1000).unref();
}

async function stop() {
  if (stopping) return;
  stopping = true;
  await Promise.race([worldModules.close(), new Promise(done => setTimeout(done, 10_000))]);
  try {
    const world = globalThis.game?.world;
    if (world) {
      log(`Closing world: ${world.id}`);
      await world.deactivate(null, { asAdmin: true });
      await world._disconnecting;
      await new Promise(done => setTimeout(done, 1000));
    }
  } catch (error) {
    log(`The world did not close cleanly: ${error.message}`);
  }
  process.exit(0);
}

process.on("message", message => {
  if (message?.type === "stop") stop();
});
process.on("disconnect", stop);

const config = load(configFiles);
const openDatabase = createDatabases(path.dirname(ownFile(configFiles)));
const events = createEvents(log, {
  wanted: name => worldModules.wantsEvent(name),
  deliver: (name, data) => worldModules.deliver(name, data)
});
const worldModules = createWorldModules(configFiles, () => load(configFiles), log, {
  packages: () => packages, broadcast, documents: createDocuments(events), known: events.known
});
const modules = await loadModules(config, openDatabase, log);
const apps = await loadApps(config, log);
// Foundry sets both of these in one step, and reading protected packages needs the options too
const waiting = new Set(["express", "options"]);
for (const name of [...waiting]) {
  onGlobalSet(name, () => {
    waiting.delete(name);
    if (!waiting.size) attach(globalThis.express);
  });
}
watchWorld();
await import(pathToFileURL(main).href);
