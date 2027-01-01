import { fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ownFile } from "./config.mjs";
import { databaseFile } from "./database.mjs";
import { findFolder } from "./listed.mjs";
import { isPerWorld, rootOf, typeOf } from "./modules.mjs";

const LIB = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(LIB, "module-process.mjs");
const CODE = ["module-process.mjs", "database.mjs", "tools.mjs"].map(name => path.join(LIB, name));
const START_LIMIT = 60_000;
const STOP_LIMIT = 5_000;

const list = value => [value ?? []].flat();

export function createWorldModules(configFiles, readConfig, log, { packages, broadcast, documents, known }) {
  const dataFolder = path.dirname(path.resolve(ownFile(configFiles)));
  const running = new Map();
  const leaving = new Map();
  const unloaded = new Set();
  let current = null;

  for (const file of [configFiles].flat()) {
    fs.watchFile(file, { interval: 1000, persistent: false }, () => {
      if (current) attempt(() => sync(true));
    });
  }
  process.on("exit", () => {
    for (const { child } of [...running.values(), ...leaving.values()]) child?.kill("SIGKILL");
  });

  function attempt(action) {
    try {
      action();
    } catch (error) {
      log(`Modules were left as they are: ${error.message}`);
    }
  }

  function follow(world) {
    if (world === current) return;
    current = world;
    unloaded.clear();
    for (const module of [...running.values()]) stop(module);
    if (world) attempt(() => sync(false));
  }

  function wanted(report = () => {}) {
    const found = new Map();
    for (const [name, settings] of Object.entries(readConfig().modules ?? {})) {
      if (!isPerWorld(settings) || settings.enabled === false) continue;
      const isPackage = typeOf(settings) === "package";
      const everywhere = isPackage && settings.worlds === undefined;
      if (!everywhere && !list(settings.worlds).some(id => String(id).toLowerCase() === current.id.toLowerCase())) continue;
      try {
        const active = isPackage && packages().find(entry => entry.id.toLowerCase() === name.toLowerCase());
        if (isPackage && !active) continue;
        const { id, folder } = active || findFolder(rootOf(settings), name);
        if (found.has(id)) throw new Error("it is listed twice");
        const { worlds, ...rest } = settings;
        found.set(id, { id, folder, settings: rest, key: JSON.stringify(rest) });
      } catch (error) {
        report(`Module "${name}" could not be loaded: ${error.message}`);
      }
    }
    return found;
  }

  function sync(retry) {
    const found = wanted(log);
    for (const module of [...running.values()]) {
      const next = found.get(module.id);
      if (!next || next.key !== module.key || (retry && module.state === "failed")) stop(module);
    }
    for (const next of found.values()) {
      if (!running.has(next.id) && !unloaded.has(next.id)) start(next);
    }
  }

  function start({ id, folder, settings, key }) {
    const world = { id: current.id, title: current.title, system: current.system?.id ?? null };
    const module = { id, key, title: id, state: "starting", error: null, world, spaces: [], events: new Set(), calls: new Map(), child: null };
    running.set(id, module);
    module.ready = Promise.resolve(leaving.get(id)?.gone).then(() => module.state === "starting" && launch(module, folder, settings));
    module.ready.catch(error => {
      if (module.state === "stopping") return;
      module.state = "failed";
      module.error = error.message;
      log(`Module "${id}" could not be loaded: ${error.message}`);
    });
  }

  function launch(module, folder, settings) {
    return new Promise((resolve, reject) => {
      const databases = list(settings.database).map(name => databaseFile(dataFolder, name))
        .flatMap(file => [file, `${file}-journal`, `${file}-wal`, `${file}-shm`]);
      const { SystemRoot, TZ } = process.env;
      const child = fork(RUNNER, [], {
        cwd: folder,
        env: { ...(SystemRoot && { SystemRoot }), ...(TZ && { TZ }) },
        execArgv: ["--permission",
          ...[...CODE, path.join(folder, "*"), ...databases].map(file => `--allow-fs-read=${file}`),
          ...databases.map(file => `--allow-fs-write=${file}`)],
        serialization: "advanced",
        stdio: ["ignore", "inherit", "inherit", "ipc"]
      });
      module.child = child;
      const timer = setTimeout(() => {
        reject(new Error("it took too long to start"));
        child.kill("SIGKILL");
      }, START_LIMIT);
      child.on("message", message => {
        if (message?.type === "ready" && module.state === "starting") {
          clearTimeout(timer);
          const spaces = list(message.spaces);
          const taken = spaces.find(space => [...running.values()].some(other => other !== module && (other.id === space || other.spaces.includes(space))));
          if (taken) {
            reject(new Error(`server.${taken} is already used by another module`));
            child.kill("SIGKILL");
            return;
          }
          module.spaces = spaces;
          module.state = "running";
          module.title = String(message.title);
          log(`Module loaded: ${module.title}`);
          resolve();
        } else if (message?.type === "listen") {
          for (const name of message.names) {
            if (!module.events.has(name) && !known(name)) log(`${module.id} listens for "${name}", which is not a server event`);
          }
          module.events = new Set(message.names);
        } else if (message?.type === "request") {
          fulfil(module, message);
        } else if (message?.type === "event") {
          if (module.state !== "stopping") broadcast(message.name, message.data, message.users);
        } else if (message?.type === "failed") {
          reject(new Error(String(message.error)));
        } else if (message?.type === "reply") {
          const call = module.calls.get(message.call);
          module.calls.delete(message.call);
          if (message.error === undefined) call?.resolve(message.result);
          else call?.reject(new Error(String(message.error)));
        }
      });
      child.on("error", reject);
      child.on("exit", code => {
        clearTimeout(timer);
        reject(new Error(`it stopped while starting (exit code ${code})`));
        if (module.state === "running") {
          module.state = "failed";
          module.error = `it stopped unexpectedly (exit code ${code})`;
          log(`Module "${module.id}" stopped unexpectedly (exit code ${code}). The game is not affected`);
        }
        for (const call of module.calls.values()) call.reject(new Error("The module stopped"));
        module.calls.clear();
      });
      send(module, {
        type: "start", id: module.id, file: path.join(folder, typeOf(settings) === "package" ? "server.mjs" : "module.mjs"), moduleType: typeOf(settings),
        settings, world: module.world, dataFolder
      });
    });
  }

  async function fulfil(module, { request, action, args }) {
    try {
      if (!Object.hasOwn(documents, action)) throw new Error("Unknown request");
      if (module.state === "stopping" || module.world.id !== current?.id) throw new Error("The world is closing");
      const result = await documents[action](module.id, ...args);
      if (module.child.connected) send(module, { type: "result", request, result: JSON.parse(JSON.stringify(result ?? null)) });
    } catch (error) {
      if (module.child.connected) send(module, { type: "result", request, error: String(error?.message ?? error) });
    }
  }

  const wantsEvent = name => [...running.values()].some(module => module.events.has(name));

  function deliver(name, data) {
    for (const module of running.values()) {
      if (module.events.has(name) && module.child?.connected) send(module, { type: "happened", name, data });
    }
  }

  function send(module, message) {
    module.child.send(message, error => {
      if (error && module.state === "running") log(`${module.id}: ${error.message}`);
    });
  }

  function stop(module) {
    const { id, child } = module;
    if (running.get(id) === module) running.delete(id);
    module.state = "stopping";
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const entry = { child };
    entry.gone = new Promise(done => {
      const timer = setTimeout(() => {
        log(`Module "${id}" did not stop in time, so it was ended`);
        child.kill("SIGKILL");
      }, STOP_LIMIT);
      child.once("exit", () => {
        clearTimeout(timer);
        if (leaving.get(id) === entry) leaving.delete(id);
        log(`Module unloaded: ${id}`);
        done();
      });
    });
    leaving.set(id, entry);
    if (child.connected) send(module, { type: "stop" });
    else child.kill("SIGKILL");
  }

  async function call(name, { user, data }) {
    const [id, action] = String(name).split("/");
    const owner = () => [...running.values()].find(entry => entry.spaces.includes(id)) ?? running.get(id);
    if (!owner()) await Promise.allSettled([...running.values()].filter(entry => entry.state === "starting").map(entry => entry.ready));
    const module = owner();
    if (!module || !action) throw new Error(`There is no server.${id}${action ? `.${action}` : ""}`);
    if (module.state === "starting") await module.ready;
    if (module.state !== "running") throw new Error(`The module ${id} is not running${module.error ? `: ${module.error}` : ""}`);
    return new Promise((resolve, reject) => {
      const number = module.next = (module.next ?? 0) + 1;
      module.calls.set(number, { resolve, reject });
      send(module, {
        type: "call", call: number, action: module.spaces.includes(id) ? `${id}/${action}` : action, data, world: module.world,
        user: { id: user.id, name: user.name, role: user.role }
      });
    });
  }

  async function manage(action, name) {
    if (action !== "list") {
      const module = [...wanted().values()].find(({ id }) => id.toLowerCase() === String(name).toLowerCase());
      if (!module) throw new Error("That module is not listed for this game in launcher.json");
      const old = running.get(module.id);
      if (old && (action !== "load" || old.state === "failed")) stop(old);
      if (action === "unload") {
        unloaded.add(module.id);
        await leaving.get(module.id)?.gone;
      } else {
        unloaded.delete(module.id);
        if (!running.has(module.id)) start(module);
        await running.get(module.id).ready;
      }
    }
    return [...wanted().keys()].map(id => {
      const module = running.get(id);
      return { id, title: module?.title ?? id, state: module?.state ?? "unloaded", error: module?.error ?? null };
    });
  }

  const close = async () => {
    follow(null);
    await Promise.all([...leaving.values()].map(entry => entry.gone));
  };

  const refresh = () => {
    if (current) attempt(() => sync(false));
  };

  return { follow, refresh, call, manage, close, wantsEvent, deliver };
}
