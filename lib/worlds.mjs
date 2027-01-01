import fs from "node:fs";
import path from "node:path";
import { serveServerModule, serverModule } from "./server-module.mjs";
import { SYSTEM, installVirtualPackages } from "./virtual.mjs";

const BLOCKED = new Set(["", "setup", "join", "players", "stream", "create", "update"]);

export function installAppWorlds(server, web, apps, launcher, log) {
  const { packages, paths } = globalThis;
  const { World } = packages;
  let active = null;

  removeOldFolders();
  const { withEverything, isVirtualModule } = installVirtualPackages(manifests(), log);
  launcher.withEverything = withEverything;
  serveServerModule(web, isVirtualModule, log);

  const setup = World.prototype.setup;
  World.prototype.setup = async function (...args) {
    const mark = this.flags?.launcher;
    if (!mark) {
      const reason = active ? `Close ${active.title} first`
        : launcher.busy() && launcher.job.game !== this.id ? "The launcher is busy"
        : null;
      if (reason) return finish(this.id, reason);
      return setup.apply(this, args);
    }
    const app = apps.find(a => a.id === mark.app);
    const problem = !app ? `Unknown app: ${mark.app}`
      : !globalThis.config.adminPassword ? "Set a Foundry administrator password before using this app"
      : null;
    if (problem) {
      log(problem);
      return finish(this.id, problem);
    }
    active = app;
    log(`App started: ${app.title}`);
    finish(this.id);
  };

  web.use(context => !!active && route(context));
  server.server.once("listening", tidy);
  setInterval(tidy, 6 * 60 * 60 * 1000).unref();

  function tidy() {
    for (const app of apps) {
      app.tidy?.({ root: paths.data, log }).catch(error => log(`${app.title} could not tidy up: ${error.message}`));
    }
  }

  function manifests() {
    const { version } = globalThis.release;
    const compatibility = { minimum: version, verified: version };
    return {
      modules: [serverModule(compatibility)],
      system: {
        id: SYSTEM,
        title: "Merritt Application",
        description: "<p>Used by Bellows Launcher to run its applications. It is not a game system.</p>",
        version: "1.0.0",
        compatibility,
        flags: { launcher: {} }
      },
      worlds: apps.map(app => ({
        id: `launcher-${app.id}`,
        title: app.title,
        description: app.description,
        system: SYSTEM,
        systemVersion: "1.0.0",
        coreVersion: version,
        compatibility,
        flags: { launcher: { app: app.id } }
      }))
    };
  }

  function removeOldFolders() {
    const worlds = path.join(paths.data, "worlds");
    const names = fs.existsSync(worlds) ? fs.readdirSync(worlds) : [];
    const old = names.filter(name => name.startsWith("launcher-")).map(name => [path.join(worlds, name), "world.json"]);
    old.push([path.join(paths.data, "systems", SYSTEM), "system.json"]);
    for (const [dir, manifest] of old) {
      const file = path.join(dir, manifest);
      if (!isOurs(file) || fs.readdirSync(dir).length !== 1) continue;
      fs.unlinkSync(file);
      fs.rmdirSync(dir);
      log(`Removed old folder ${dir}`);
    }
  }

  function finish(worldId, error) {
    const { ACTIONS, STEPS } = CONST.SETUP_PACKAGE_PROGRESS;
    const packet = {
      action: ACTIONS.LAUNCH_WORLD, id: worldId, pct: 100,
      step: error ? STEPS.ERROR : STEPS.COMPLETE,
      ...(error && { error, message: error, stack: "" })
    };
    setTimeout(() => {
      for (const socket of server.io.sockets.sockets.values()) {
        if (socket.session?.admin || !globalThis.config.adminPassword) socket.emit("progress", packet);
      }
    }, 200);
  }

  function route({ req, res, url, parts }) {
    const { prefix } = web;
    const first = (parts[0] ?? "").toLowerCase();
    if (first !== "game" && !BLOCKED.has(first)) return false;

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'");

    if (!web.isAdmin(req)) {
      res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!DOCTYPE html><title>Foundry is busy</title><h1>Foundry is being worked on</h1>`
        + `<p>No game is running right now. Please try again later.</p>`
        + `<p><a href="${prefix}/auth">Administrator login</a></p>`);
      return true;
    }
    if (first !== "game") {
      res.writeHead(302, { Location: `${prefix}/game` }).end();
      return true;
    }
    if (req.method !== "GET" && req.headers["x-launcher"] !== "1") {
      res.writeHead(403).end();
      return true;
    }
    if (req.method === "POST" && parts[1] === "close") {
      const closing = active;
      active = null;
      Promise.resolve(closing.close?.()).catch(error => log(error.stack)).then(() => {
        for (const type of [packages.Module, packages.System, World]) type.resetPackages();
        log(`App closed: ${closing.title}`);
        res.writeHead(204).end();
      });
      return true;
    }
    active.handle({ req, res, url, parts: parts.slice(1), root: paths.data, launcher, json: web.json, readJson: web.readJson }).catch(error => {
      log(`${error.stack}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    return true;
  }
}

function isOurs(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).flags?.launcher !== undefined;
  } catch {
    return false;
  }
}
