import fs from "node:fs";
import { DEFAULT, LOCK, canAdd, defaults, isShared, labels, load, locksOf, readRelease, removeVersion, resolve, saveVersion } from "./config.mjs";
import { assignGeneration, readGames, readSystem } from "./games.mjs";
import { openGame } from "./play.mjs";
import { json, readJson } from "./web.mjs";

const FILES = {
  "setup.css": "text/css",
  ...Object.fromEntries(["setup.js", "common.js", "tabs.js", "versions.js"].map(name => [name, "text/javascript"]))
};

export function installVersions(server, web, launcher, log) {
  const Express = server.constructor;
  const scripts = Object.getOwnPropertyDescriptor(Express, "CORE_VIEW_MODULES");
  Object.defineProperty(Express, "CORE_VIEW_MODULES", {
    configurable: true,
    get() {
      return [...scripts.get.call(this), "launcher/setup.js"];
    }
  });

  web.use(({ req, res, parts }) => {
    if (parts[0] !== "launcher") return false;
    handle(req, res, parts.slice(1).join("/")).catch(error => {
      log(error.stack);
      if (!res.headersSent) json(res, 500, { error: "Something went wrong. See the launcher log" });
      else res.end();
    });
    return true;
  });

  if (launcher.job?.state === "opening") {
    server.server.once("listening", () => setImmediate(openGame, launcher.job.game, launcher, log));
  }

  async function handle(req, res, name) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Launcher-Instance", web.instance);
    res.setHeader("X-Launcher-State", launcher.busy() ? "busy" : "idle");
    if (req.method === "GET" && Object.hasOwn(FILES, name)) {
      const content = await fs.promises.readFile(new URL(`setup/${name}`, import.meta.url));
      res.writeHead(200, { "Content-Type": `${FILES[name]}; charset=utf-8` });
      return res.end(content);
    }
    const open = !globalThis.config.adminPassword;
    if (!open && !web.isAdmin(req)) return json(res, 401, { error: "Log in as the administrator first" });
    if (req.method === "GET" && name === "versions") {
      return json(res, 200, { ...list(), job: launcher.job, notice: launcher.notice });
    }
    if (req.method === "POST" && ["switch", "update", "play", "save", "remove"].includes(name)) {
      if (open) return json(res, 403, { error: "Set a Foundry administrator password first" });
      if (req.headers["x-launcher"] !== "1") return json(res, 403, { error: "Not allowed" });
      let body;
      try {
        body = await readJson(req);
      } catch {
        return json(res, 400, { error: "Bad request" });
      }
      if (name === "save" || name === "remove") return change(res, name, body ?? {});
      return begin(res, name, body ?? {});
    }
    json(res, 404, { error: "Not found" });
  }

  function list() {
    const config = load(launcher.configFiles);
    const { user } = globalThis.paths;
    const current = describe(config, launcher.current);
    const versions = labels(config).map(label => {
      const entry = describe(config, label);
      if (entry.error) return { label, error: entry.error, games: [] };
      const here = launcher.fixedData || entry.data === current.data;
      const folder = here ? user : entry.data;
      return {
        label,
        version: entry.version,
        generation: entry.generation,
        current: label === launcher.current,
        here,
        games: folder && readGames(folder).filter(game => game.generation === entry.generation)
      };
    });
    const shared = versions.filter(entry => entry.here);
    const withTargets = game => ({
      ...game,
      targets: shared.filter(entry => entry.generation > (game.generation ?? 0))
        .map(entry => ({ label: entry.label, version: entry.version, warning: systemWarning(game, entry) }))
    });
    for (const entry of shared) entry.games = entry.games.map(withTargets);
    const known = new Set(shared.map(entry => entry.generation));
    const other = readGames(user).filter(game => !known.has(game.generation)).map(withTargets);
    for (const entry of versions) {
      entry.settings = settingsOf(config, entry.label);
      entry.removable = !entry.current && locksOf(config, entry.label) === 0 && !isShared(launcher.configFiles, entry.label);
    }
    const adding = canAdd(config) ? unlocked(locksOf(config, DEFAULT), {}) : null;
    return { versions, other, defaults: settingsOf(config, DEFAULT), adding };
  }

  function unlocked(locks, values) {
    const names = ["location", "data", "port"].filter(name => !(locks & LOCK[name]));
    return Object.fromEntries(names.map(name => [name, values[name] || ""]));
  }

  function settingsOf(config, label) {
    const values = label === DEFAULT ? defaults(config) : config.foundry[label];
    const settings = unlocked(locksOf(config, label), values);
    if (label === DEFAULT) delete settings.location;
    return Object.keys(settings).length ? settings : null;
  }

  function change(res, action, { label, settings, create }) {
    try {
      if (launcher.busy()) throw new Error("The launcher is already busy");
      if (typeof label !== "string") throw new Error("Give the version a name");
      if (action === "remove") {
        if (label === launcher.current) throw new Error("This version is running");
        removeVersion(launcher.configFiles, label);
        log(`Removed ${label} from the launcher`);
      } else {
        saveVersion(launcher.configFiles, label, settings ?? {}, create === true);
        log(`Saved settings for ${label}`);
      }
      json(res, 200, list());
    } catch (error) {
      json(res, 409, { error: error.message });
    }
  }

  function systemWarning(game, target) {
    const system = game.system && readSystem(globalThis.paths.user, game.system);
    if (!system) return "Its game system is not installed.";
    const name = system.title || game.system;
    const maximum = Number.parseInt(system.compatibility?.maximum, 10);
    const verified = Number.parseInt(system.compatibility?.verified, 10);
    if (maximum < target.generation) return `The installed ${name} says it does not work past version ${maximum}.`;
    if (!(verified >= target.generation)) return `The installed ${name} has not been confirmed to work on version ${target.generation}.`;
    return null;
  }

  function describe(config, label) {
    try {
      const target = resolve(config, label);
      return { ...target, ...readRelease(target.main) };
    } catch (error) {
      return { error: error.message };
    }
  }

  function begin(res, action, { label, game: id }) {
    const { versions, other } = list();
    const target = versions.find(entry => entry.label === label);
    const refuse = (status, error) => json(res, status, { error });
    if (!target) return refuse(404, "There is no version with that name");
    if (target.error) return refuse(409, target.error);
    if (globalThis.game.world) return refuse(409, "Close the running world first");
    if (launcher.busy()) return refuse(409, "The launcher is already busy");
    if (action === "switch") {
      if (target.current) return refuse(409, `${label} is already running`);
      launcher.job = { state: "switching", label };
      json(res, 202, { job: launcher.job });
      return switchSoon(label);
    }
    if (action === "play") {
      if (!target.games?.some(entry => entry.id === id)) return refuse(404, `There is no game with that name in ${label}`);
      launcher.notice = null;
      launcher.job = { state: target.current ? "opening" : "switching", label, game: id };
      json(res, 202, { job: launcher.job });
      if (target.current) openGame(id, launcher, log);
      else switchSoon(label, id);
      return;
    }
    const games = [...versions.filter(entry => entry.here).flatMap(entry => entry.games), ...other];
    const game = games.find(entry => entry.id === id);
    if (!game) return refuse(404, "There is no game with that name");
    if (!game.targets.some(entry => entry.label === label)) return refuse(409, `${game.title} cannot be updated to ${label}`);
    launcher.job = { state: "backup", label };
    json(res, 202, { job: launcher.job });
    update(game, target).catch(error => fail(label, error));
  }

  async function update(game, target) {
    log(`Updating ${game.title} to ${target.label}: taking a backup`);
    await backup(game, target);
    assignGeneration(globalThis.paths.user, game.id, target.generation);
    globalThis.packages.World.resetPackages();
    if (target.current) launcher.job = { state: "done", label: target.label };
    else {
      launcher.job = { state: "switching", label: target.label };
      switchSoon(target.label);
    }
  }

  function switchSoon(label, game) {
    setTimeout(() => {
      try {
        launcher.switchTo(label, game);
      } catch (error) {
        fail(label, error);
      }
    }, 500);
  }

  function fail(label, error) {
    log(`${label}: ${error.message}`);
    launcher.job = { state: "failed", label, error: error.message };
  }

  async function backup(game, target) {
    const { backups } = globalThis.packages;
    const note = `Before updating ${game.title} to ${target.label} (${target.version})`;
    const items = [["world", game.id]];
    if (game.system && readSystem(globalThis.paths.user, game.system)) items.push(["system", game.system]);
    await launcher.withEverything(async () => {
      for (const [type, id] of items) {
        const result = await backups.createBackup(id, type, { note });
        if (!result?.id || !backups.getBackups(id, type).some(entry => entry.id === result.id)) {
          throw new Error("The backup did not finish, so nothing was updated");
        }
      }
    });
  }
}
