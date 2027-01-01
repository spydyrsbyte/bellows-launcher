import { pathToFileURL } from "node:url";
import { createDatabases } from "./database.mjs";
import { createTools } from "./tools.mjs";

const NAME = /^[a-z]\w*$/i;
const RESERVED = ["available", "on", "off", "then"];

const HANDLER_LIMIT = 30_000;

let module = {};
let asked = 0;
let handling = Promise.resolve();
const listeners = new Map();
const waiting = new Map();

function ask(action, ...args) {
  return new Promise((resolve, reject) => {
    const request = ++asked;
    waiting.set(request, { resolve, reject });
    process.send({ type: "request", request, action, args });
  });
}

function tellNames() {
  process.send({ type: "listen", names: [...listeners.keys()] });
}

const game = {
  on(name, listener) {
    if (typeof listener !== "function") throw new Error(`server.on("${name}") needs a function`);
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(listener);
    tellNames();
  },
  off(name, listener) {
    listeners.get(name)?.delete(listener);
    if (!listeners.get(name)?.size) listeners.delete(name);
    tellNames();
  },
  get: uuid => ask("get", uuid),
  create: (type, data, options) => ask("create", type, data, options),
  update: (uuid, changes, options) => ask("update", uuid, changes, options),
  delete: (uuid, options) => ask("delete", uuid, options)
};

async function handle({ name, data }) {
  for (const listener of [...listeners.get(name) ?? []]) {
    let timer;
    try {
      await Promise.race([listener(data), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("it took longer than 30 seconds, so the next event was started")), HANDLER_LIMIT);
      })]);
    } catch (error) {
      console.error(`[launcher] A server.on("${name}") listener failed:`, error);
    } finally {
      clearTimeout(timer);
    }
  }
}

const handlers = {
  async start({ id, file, moduleType, settings, world, dataFolder }) {
    try {
      const tools = { ...createTools(id, settings, createDatabases(dataFolder)), ...game, world };
      const url = pathToFileURL(file).href;
      if (moduleType === "package") {
        const spaces = await loadPackage(url, tools);
        process.send({ type: "ready", title: id, spaces });
        return;
      }
      const { default: definition } = await import(url);
      if (moduleType === "system") checkSystem(definition.system, world);
      module = await definition.start(tools) ?? {};
      process.send({ type: "ready", title: String(definition.title ?? id) });
    } catch (error) {
      process.send({ type: "failed", error: error.message }, () => process.exit(1));
    }
  },
  async call({ call, action, user, data, world }) {
    try {
      const { actions = {} } = module;
      if (!Object.hasOwn(actions, action)) throw new Error("Unknown action");
      process.send({ type: "reply", call, result: await actions[action]({ user, world, data }) });
    } catch (error) {
      process.send({ type: "reply", call, error: String(error?.message ?? error) });
    }
  },
  happened(message) {
    handling = handling.then(() => handle(message));
  },
  result({ request, result, error }) {
    const call = waiting.get(request);
    waiting.delete(request);
    if (error === undefined) call?.resolve(result);
    else call?.reject(new Error(error));
  },
  async stop() {
    try {
      await module.stop?.();
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  }
};

// A package's server.mjs uses the global "server" to name the functions that clients can call
async function loadPackage(url, tools) {
  const actions = {};
  const spaces = new Set();
  module = { actions };
  globalThis.server = {
    ...tools,
    define(space, functions) {
      if (!NAME.test(space) || RESERVED.includes(space)) throw new Error(`"${space}" cannot be used as a name on server`);
      if (spaces.has(space)) throw new Error(`server.${space} is defined twice`);
      spaces.add(space);
      for (const [name, action] of Object.entries(functions)) {
        if (!NAME.test(name) || name === "then" || typeof action !== "function") throw new Error(`server.${space}.${name} is not a function clients can call`);
        actions[`${space}/${name}`] = ({ data, ...context }) => action.call(functions, data, context);
      }
    },
    // Reaches everyone in the world, or only the user IDs in "users"
    send(name, data, { users = null } = {}) {
      process.send({ type: "event", name: String(name), data, users });
    }
  };
  await import(url);
  if (!spaces.size && !listeners.size) throw new Error("its server.mjs does not call server.define or server.on");
  return [...spaces];
}

function checkSystem(needed, world) {
  const needs = [needed ?? []].flat().map(system => String(system).toLowerCase());
  if (!needs.length) throw new Error('a system module must name its "system" in module.mjs');
  if (!needs.includes(String(world.system).toLowerCase())) {
    throw new Error(`it needs ${needs.join(" or ")}, but ${world.id} uses ${world.system}`);
  }
}

process.on("message", message => handlers[message.type]?.(message));
process.on("disconnect", () => process.exit(0));
