import fs from "node:fs";
import path from "node:path";
import { loadListed } from "./listed.mjs";
import { listGames, listPlayers, removePlayer } from "./players.mjs";
import { createTools } from "./tools.mjs";
import { json } from "./web.mjs";

const TYPES = ["foundry", "system", "world"];
const CONTENT = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp"
};

const PER_WORLD = ["system", "world", "package"];

export const typeOf = settings => String(settings?.type ?? "").toLowerCase();

export const isPerWorld = settings => PER_WORLD.includes(typeOf(settings));

export function rootOf(settings) {
  const type = typeOf(settings);
  if (!TYPES.includes(type)) throw new Error(`its "type" in launcher.json must be one of: ${[...TYPES, "package"].join(", ")}`);
  return `modules/${type}`;
}

export function loadModules(config, openDatabase, log) {
  const always = Object.entries(config.modules ?? {}).filter(([name, settings]) => {
    if (!isPerWorld(settings)) return true;
    if (typeOf(settings) !== "package" && settings.enabled !== false && ![settings.worlds ?? []].flat().length) log(`Module "${name}" has no "worlds" in launcher.json, so it will not run`);
    return false;
  });
  return loadListed("Module", rootOf, "module.mjs", Object.fromEntries(always), log, async (definition, settings, id) => {
    const running = await definition.start?.({ ...createTools(id, settings, openDatabase), listGames, listPlayers, removePlayer });
    return { client: definition.client, play: definition.play, attach: running?.attach };
  });
}

export function installModules(server, web, modules, log) {
  const working = modules.filter(module => {
    try {
      module.attach?.(server, web);
      return true;
    } catch (error) {
      log(`Module "${module.id}" could not be started: ${error.message}`);
      return false;
    }
  });

  web.use(({ req, res, url, parts }) => {
    if (parts[0] !== "launcher" || parts[1] !== "modules" || req.method !== "GET") return false;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (parts.length === 2) {
      const kind = url.searchParams.get("page") === "game" ? "play" : "client";
      json(res, 200, working.filter(module => module[kind]).map(module => `${module.id}/${module[kind]}`));
      return true;
    }
    send(res, parts[2], parts.slice(3)).catch(() => json(res, 404, { error: "Not found" }));
    return true;
  });

  async function send(res, id, names) {
    const module = working.find(entry => entry.id === id);
    const type = CONTENT[path.extname(names.at(-1) ?? "")];
    if (!module || !type || !names.every(name => /^[\w-][\w.-]*$/.test(name))) throw new Error("Not found");
    const content = await fs.promises.readFile(path.join(module.folder, "public", ...names));
    res.writeHead(200, { "Content-Type": type });
    res.end(content);
  }
}
