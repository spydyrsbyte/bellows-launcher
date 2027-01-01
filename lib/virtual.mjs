import { assignGeneration, flagFor, generationOf, readGames } from "./games.mjs";

export const SYSTEM = "merritt-application";

const PROTECTED = "This is part of the launcher and cannot be changed here";
const NOT_A_GAME = "Merritt Application is used by the launcher and cannot be used to create a world. Choose a game system instead";

function elsewhere(item) {
  return `"${item.title}" belongs to Foundry version ${generationOf(item)}. Look for it in the Versions tab`;
}

function withScripts(Module, scripts) {
  return class extends Module {
    _initialize(options) {
      super._initialize(options);
      Object.defineProperty(this, "esmodules", { value: new Set(scripts), configurable: true, enumerable: true, writable: true });
    }
  };
}

export function installVirtualPackages({ system, worlds, modules }, log) {
  const { packages } = globalThis;
  const { World, System, Module, backups } = packages;
  const { generation } = globalThis.release;
  const user = globalThis.paths.user;
  const arriving = new Set();
  let showAll = 0;

  const belongsElsewhere = item => {
    if (item.flags?.launcher || arriving.has(item.id)) return false;
    const owner = generationOf(item);
    return owner !== null && owner !== generation;
  };

  const types = [[System, [system]], [World, worlds], [Module, modules.map(module => module.manifest)]].map(([type, manifests]) => {
    const mine = new Map(manifests.map(manifest => [manifest.id, null]));
    const away = new Map();
    let known = null;
    const getPackages = type.getPackages;
    type.getPackages = function (...args) {
      const result = getPackages.apply(this, args);
      const list = this.packages;
      if (list !== known) {
        known = list;
        away.clear();
      }
      if (showAll) return result;
      if (type === World) {
        for (const item of [...list.values()]) {
          if (!belongsElsewhere(item)) continue;
          away.set(item.id, item);
          list.delete(item.id);
        }
      }
      for (const manifest of manifests) {
        if (list.has(manifest.id)) continue;
        const scripts = type === Module && modules.find(module => module.manifest === manifest).scripts;
        const Package = scripts ? withScripts(this, scripts) : this;
        const item = new Package(structuredClone(manifest), { installed: true });
        mine.set(manifest.id, item);
        list.set(manifest.id, item);
      }
      return result === list ? list : getPackages.apply(this, args);
    };
    type.packages = null;

    const isMine = id => mine.has(id) && type.getPackages().get(id) === mine.get(id);

    const uninstall = type.uninstall;
    type.uninstall = async function (id, ...rest) {
      if (isMine(id)) throw new Error(PROTECTED);
      if (away.has(id)) throw new Error(elsewhere(away.get(id)));
      return uninstall.call(this, id, ...rest);
    };
    const lock = type.prototype.lock;
    type.prototype.lock = function (...args) {
      if (isMine(this.id)) throw new Error(PROTECTED);
      return lock.apply(this, args);
    };
    return { type, mine, isMine, away };
  });
  const [, world, module] = types;

  const install = World.install;
  World.install = async function (id, ...rest) {
    World.getPackages();
    if (world.mine.has(id)) throw new Error(PROTECTED);
    if (world.away.has(id)) throw new Error(elsewhere(world.away.get(id)));
    arriving.add(id);
    try {
      const result = await install.call(this, id, ...rest);
      const item = World.getPackages().get(id);
      if (item && generationOf(item) !== generation) {
        assignGeneration(user, id, generation);
        item.updateSource({ flags: flagFor(generation) });
      }
      return result;
    } finally {
      arriving.delete(id);
    }
  };

  const installSystem = System.install;
  System.install = async function (id, ...rest) {
    if (id === SYSTEM) throw new Error(PROTECTED);
    const others = System.getPackages().has(id)
      ? readGames(user).filter(game => game.system === id && game.generation !== null && game.generation !== generation)
      : [];
    if (others.length) {
      const names = others.map(game => `${game.title} (version ${game.generation})`).join(", ");
      throw new Error(`Changing this system would also change it for: ${names}. Update those games first, or give that Foundry version its own data folder`);
    }
    return installSystem.call(this, id, ...rest);
  };

  const createOrUpdate = Module.createOrUpdate;
  Module.createOrUpdate = function (data, ...rest) {
    if (module.isMine(data?.id)) throw new Error(PROTECTED);
    return createOrUpdate.call(this, data, ...rest);
  };

  const create = World.create;
  World.create = function (request, ...rest) {
    for (const data of [request, request?.body]) {
      if (data?.system === SYSTEM) throw new Error(NOT_A_GAME);
      const id = data?.id || data?.name;
      if (id && world.mine.has(String(id).slugify())) throw new Error(`The name "${id}" is used by the launcher`);
    }
    return create.call(this, request, ...rest);
  };

  const update = World.update;
  World.update = function (data, ...rest) {
    if (world.isMine(data?.id)) throw new Error(PROTECTED);
    if (data?.system === SYSTEM) throw new Error(NOT_A_GAME);
    return update.call(this, data, ...rest);
  };

  async function withEverything(action) {
    showAll++;
    for (const { type, mine, away } of types) {
      type.getPackages();
      const list = type.packages;
      for (const [id, item] of mine) if (item && list.get(id) === item) list.delete(id);
      for (const [id, item] of away) if (!list.has(id)) list.set(id, item);
    }
    try {
      return await action();
    } finally {
      showAll--;
      for (const { type } of types) type.getPackages();
    }
  }

  for (const name of ["createSnapshot", "checkCreateSnapshotDiskSpace"]) {
    const original = backups[name];
    if (!original) continue;
    backups[name] = function (...args) {
      return withEverything(() => original.apply(this, args));
    };
  }

  for (const { type, mine, isMine } of types) {
    for (const id of mine.keys()) {
      type.getPackages();
      if (!isMine(id)) log(`"${id}" already exists in Foundry's Data folder, so the launcher's own is not used`);
    }
  }

  return { withEverything, isVirtualModule: module.isMine };
}
